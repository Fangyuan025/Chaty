//! What the llama.cpp engine keeps of conversations besides the one its KV
//! cache holds.
//!
//! The cache holds one conversation, and a prompt that did not go on from it
//! threw it away. Going back to a conversation after another read all of it
//! again: one carrying a 10 000-token document, on Qwen4 35B-A3B, waited 21 s
//! for its first word, against 0.15 s while it was the one held. And a model
//! with a recurrent part (Qwen3.5, 3.6 and 4, Mamba, Granite 4…) cannot cut its
//! cache back to an earlier position at all, its state being only the latest
//! one, so a regenerated answer or an edited question read everything again
//! too, 21 s each. Two things are kept now, as llama-server keeps them:
//!
//! - **Set aside** (its prompt cache): before a conversation is dropped from
//!   the cache, a copy of its state goes aside in memory with the tokens it
//!   holds, and a prompt that goes on from one of these starts from the copy.
//! - **Points** (its context checkpoints): on a model that cannot cut back,
//!   the recurrent state is copied at a few positions of each turn — where the
//!   turn's new text begins and before the prompt's last token — and a prompt
//!   that differs after one of them goes back to it, the attention cache cut
//!   to the same position.
//!
//! And both last past the engine: before the model is unloaded — the app
//! quitting, the same model loaded again, another kind of model taking its
//! place — what is kept goes to disk (`Store`), and the next load of the same
//! model reads back the tokens of each, its state only when a prompt goes on
//! from it. Then its file goes at once: the disk holds what the engine has
//! not taken up, and what it holds goes back there as it goes.
//!
//! A conversation with a picture in it — one attached to a message, a Code
//! session's screenshot — is held by the cache as the prompt it read, not as
//! tokens: a picture is its embeddings, which no token id spells. It is kept
//! the same way, set aside and saved with that prompt (`Media`), and taken up
//! by a prompt that goes on from it, text and pictures alike.
//!
//! This is the bookkeeping, the same whatever a state is; `llama.rs` takes the
//! states and puts them back.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

/// What a copied state weighs: in memory, and on disk.
pub trait StateBytes {
    fn byte_len(&self) -> usize;
    fn disk_len(&self) -> usize {
        0
    }
    /// The file it is in goes when it does, whatever a manifest says: the
    /// conversation it is of was deleted.
    fn release(&self) {}
}

/// A state copied out of the cache, in memory of its own: pages mapped for it
/// and unmapped when it goes. Not a `Vec`: the system allocator keeps a large
/// block it is handed back, and the next state, a few tokens bigger, does not
/// fit in it — on macOS each conversation set aside and taken up again left
/// its whole size behind in the engine (186 MB a time on Gemma-4 E4B, 2.6 GB
/// on a dense 32B model). Windows' heap gives blocks this large back itself.
pub struct Pages {
    #[cfg(unix)]
    ptr: *mut u8,
    #[cfg(not(unix))]
    buf: Vec<u8>,
    len: usize,
}

impl Pages {
    /// `len` bytes, zeroed. None when the system will not give them.
    pub fn new(len: usize) -> Option<Self> {
        #[cfg(unix)]
        {
            if len == 0 {
                return Some(Self { ptr: std::ptr::NonNull::dangling().as_ptr(), len });
            }
            // SAFETY: an anonymous private mapping; checked against MAP_FAILED.
            let ptr = unsafe {
                libc::mmap(
                    std::ptr::null_mut(),
                    len,
                    libc::PROT_READ | libc::PROT_WRITE,
                    libc::MAP_PRIVATE | libc::MAP_ANON,
                    -1,
                    0,
                )
            };
            (ptr != libc::MAP_FAILED).then(|| Self { ptr: ptr.cast(), len })
        }
        #[cfg(not(unix))]
        {
            let mut buf = Vec::new();
            buf.try_reserve_exact(len).ok()?;
            buf.resize(len, 0);
            Some(Self { buf, len })
        }
    }

    pub fn as_mut_ptr(&mut self) -> *mut u8 {
        #[cfg(unix)]
        {
            self.ptr
        }
        #[cfg(not(unix))]
        {
            self.buf.as_mut_ptr()
        }
    }

    pub fn as_slice(&self) -> &[u8] {
        #[cfg(unix)]
        {
            // SAFETY: `len` bytes mapped readable for as long as `self` lives.
            unsafe { std::slice::from_raw_parts(self.ptr, self.len) }
        }
        #[cfg(not(unix))]
        {
            &self.buf
        }
    }

    pub fn as_mut_slice(&mut self) -> &mut [u8] {
        let len = self.len;
        // SAFETY: `len` bytes mapped (or held) writable for as long as `self` lives.
        unsafe { std::slice::from_raw_parts_mut(self.as_mut_ptr(), len) }
    }

    /// A copy of `bytes`.
    fn from_bytes(bytes: &[u8]) -> std::io::Result<Self> {
        let mut p = Self::new(bytes.len()).ok_or_else(|| std::io::Error::from(std::io::ErrorKind::OutOfMemory))?;
        p.as_mut_slice().copy_from_slice(bytes);
        Ok(p)
    }

    /// `len` bytes of `file` from `off` (a multiple of `ALIGN`) to write in
    /// place: what is written goes to the file — the system writes it back
    /// as it sees fit — and holds no memory of its own.
    #[cfg(unix)]
    fn of_file_writable(file: &std::fs::File, off: u64, len: usize) -> std::io::Result<Self> {
        use std::os::unix::io::AsRawFd;
        if len == 0 {
            return Ok(Self { ptr: std::ptr::NonNull::dangling().as_ptr(), len });
        }
        // SAFETY: a shared read-write mapping of a stretch of an open file
        // the caller made long enough, checked against MAP_FAILED.
        let ptr = unsafe {
            libc::mmap(
                std::ptr::null_mut(),
                len,
                libc::PROT_READ | libc::PROT_WRITE,
                libc::MAP_SHARED,
                file.as_raw_fd(),
                off as libc::off_t,
            )
        };
        if ptr == libc::MAP_FAILED {
            return Err(std::io::Error::last_os_error());
        }
        Ok(Self { ptr: ptr.cast(), len })
    }

    /// `len` bytes of `file` from `off` (a multiple of `ALIGN`), read only.
    /// Mapped where it can be: pages read from the file are the file's, which
    /// the system takes back when it needs them without writing them anywhere.
    fn of_file(file: &std::fs::File, off: u64, len: usize) -> std::io::Result<Self> {
        #[cfg(unix)]
        {
            use std::os::unix::io::AsRawFd;
            if len == 0 {
                return Ok(Self { ptr: std::ptr::NonNull::dangling().as_ptr(), len });
            }
            // SAFETY: a private read-only mapping of an open file, checked
            // against MAP_FAILED; it outlives the descriptor, as mappings do.
            let ptr = unsafe {
                libc::mmap(std::ptr::null_mut(), len, libc::PROT_READ, libc::MAP_PRIVATE, file.as_raw_fd(), off as libc::off_t)
            };
            if ptr == libc::MAP_FAILED {
                return Err(std::io::Error::last_os_error());
            }
            // All of it is about to be read, start to end: in large reads
            // ahead of the reader, not a page at a time as it gets there.
            // SAFETY: the mapping just made.
            unsafe { libc::madvise(ptr, len, libc::MADV_SEQUENTIAL | libc::MADV_WILLNEED) };
            Ok(Self { ptr: ptr.cast(), len })
        }
        #[cfg(not(unix))]
        {
            use std::io::{Read, Seek, SeekFrom};
            let mut f = file;
            f.seek(SeekFrom::Start(off))?;
            let mut buf = Vec::new();
            buf.try_reserve_exact(len).map_err(|_| std::io::Error::from(std::io::ErrorKind::OutOfMemory))?;
            buf.resize(len, 0);
            f.read_exact(&mut buf)?;
            Ok(Self { buf, len })
        }
    }
}

impl Drop for Pages {
    fn drop(&mut self) {
        #[cfg(unix)]
        if self.len > 0 {
            // SAFETY: the mapping made in `new`, unmapped once.
            unsafe { libc::munmap(self.ptr.cast(), self.len) };
        }
    }
}

impl StateBytes for Pages {
    fn byte_len(&self) -> usize {
        self.len
    }
}

/// A file of the store's, deleted when the last state in it goes — unless a
/// manifest names it, and the next load is to read it.
pub struct DiskFile {
    path: PathBuf,
    named: std::sync::atomic::AtomicBool,
}

impl DiskFile {
    fn new(path: PathBuf) -> Arc<Self> {
        Arc::new(Self { path, named: std::sync::atomic::AtomicBool::new(false) })
    }
}

impl Drop for DiskFile {
    fn drop(&mut self) {
        if !self.named.load(std::sync::atomic::Ordering::Relaxed) {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

/// Where on disk a state is: a stretch of one of the store's files, and the
/// checksum it was written with.
#[derive(Clone)]
pub struct Region {
    pub file: Arc<DiskFile>,
    pub off: u64,
    pub len: usize,
    pub crc: u32,
}

impl Region {
    /// The bytes, checked: a file cut short or changed since (the power going
    /// as it was written) is an error, never a cache of something else.
    fn read(&self) -> std::io::Result<Pages> {
        let file = std::fs::File::open(&self.file.path)?;
        let pages = Pages::of_file(&file, self.off, self.len)?;
        if crc32fast::hash(pages.as_slice()) != self.crc {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "checksum mismatch"));
        }
        Ok(pages)
    }
}

/// A state, in memory or on disk.
pub enum Part {
    Mem(Pages),
    Disk(Region),
}

/// A state's bytes, for as long as they are read.
pub enum Opened<'a> {
    Mem(&'a Pages),
    Read(Pages),
}

impl Opened<'_> {
    pub fn as_slice(&self) -> &[u8] {
        match self {
            Opened::Mem(p) => p.as_slice(),
            Opened::Read(p) => p.as_slice(),
        }
    }
}

impl Part {
    /// What the state takes, wherever it is.
    pub fn len(&self) -> usize {
        match self {
            Part::Mem(p) => p.len,
            Part::Disk(r) => r.len,
        }
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn open(&self) -> std::io::Result<Opened<'_>> {
        match self {
            Part::Mem(p) => Ok(Opened::Mem(p)),
            Part::Disk(r) => r.read().map(Opened::Read),
        }
    }

    fn file(&self) -> Option<&Arc<DiskFile>> {
        match self {
            Part::Mem(_) => None,
            Part::Disk(r) => Some(&r.file),
        }
    }

    /// A copy in memory of its own, one on disk read back: what outlives the
    /// file it was in. Not a mapping of the file, which would hold on to its
    /// disk space after it is deleted.
    fn in_memory(&self) -> std::io::Result<Part> {
        let read = match self {
            Part::Mem(p) => return Pages::from_bytes(p.as_slice()).map(Part::Mem),
            Part::Disk(r) => r.read()?,
        };
        #[cfg(unix)]
        let read = Pages::from_bytes(read.as_slice())?;
        Ok(Part::Mem(read))
    }
}

/// Memory: a state on disk holds none, and disk.
impl StateBytes for Part {
    fn byte_len(&self) -> usize {
        match self {
            Part::Mem(p) => p.len,
            Part::Disk(_) => 0,
        }
    }

    fn disk_len(&self) -> usize {
        match self {
            Part::Mem(_) => 0,
            Part::Disk(r) => r.len,
        }
    }

    fn release(&self) {
        if let Part::Disk(r) = self {
            r.file.named.store(false, std::sync::atomic::Ordering::Relaxed);
        }
    }
}

/// A state copied out of the llama.cpp engine's caches: the model's, and with
/// an MTP head at work, the head's — its draft cache follows the model's
/// position for position, and taken up without it the head would guess from
/// another conversation. A point has only the model's recurrent part: the
/// head's cache is attention alone, cut back with the model's.
pub struct Saved {
    pub model: Part,
    pub head: Option<Part>,
}

impl Saved {
    /// What it takes on disk.
    pub fn len(&self) -> usize {
        self.model.len() + self.head.as_ref().map_or(0, Part::len)
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// The store's file it is in, if it is on disk.
    pub fn file(&self) -> Option<&Arc<DiskFile>> {
        self.model.file()
    }

    /// A copy in memory of its own (see `Part::in_memory`).
    pub fn in_memory(&self) -> std::io::Result<Saved> {
        Ok(Saved { model: self.model.in_memory()?, head: self.head.as_ref().map(Part::in_memory).transpose()? })
    }
}

impl StateBytes for Saved {
    fn byte_len(&self) -> usize {
        self.model.byte_len() + self.head.as_ref().map_or(0, StateBytes::byte_len)
    }

    fn disk_len(&self) -> usize {
        self.model.disk_len() + self.head.as_ref().map_or(0, StateBytes::disk_len)
    }

    fn release(&self) {
        self.model.release();
        if let Some(h) = &self.head {
            h.release();
        }
    }
}

/// The recurrent state after the first `n` tokens. Shared: a conversation set
/// aside takes its points along while the cache it leaves keeps those it can
/// still use.
pub struct Point<S> {
    pub n: usize,
    pub state: Rc<S>,
}

impl<S> Clone for Point<S> {
    fn clone(&self) -> Self {
        Self { n: self.n, state: Rc::clone(&self.state) }
    }
}

/// What the cache holds of a conversation with pictures in it: the llama.cpp
/// engine reads one through the vision helper, which takes the prompt as text
/// with a marker where each picture goes, so what it holds is told by that
/// text and the pictures, not by tokens. A prompt that goes on from it —
/// starts with its text, its pictures first among its own — reads only what
/// follows. A conversation that goes on with no picture yet is held as tokens.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Media {
    /// The prompt it read, a marker where each picture went.
    pub prompt: String,
    /// The pictures in it, in order: who each is (the file and when it was
    /// last written), not where it is.
    pub image_keys: Vec<String>,
    /// Positions held after it.
    pub n_past: i32,
    /// Cells held beyond its positions: what the pictures in it take over the
    /// positions they advance. A model with M-RoPE (Qwen-VL, Qwen3.5) moves a
    /// picture's position by max(columns, rows) of its grid, but stores every
    /// one of its tokens — a 55×35 screenshot is 55 positions and 1925 cells.
    /// The window is cells: counting positions said a conversation carrying a
    /// few screenshots had room to spare while its cache was full, the decode
    /// found no slot ("Eval failed with code: 1"), and with the screenshot
    /// still in the history every turn after it failed the same way.
    pub extra_cells: i32,
    /// The prompt without its generation tail (the assistant's header and a
    /// thinking prefill): a place the next turn's prompt goes on from even
    /// where the tail it renders differs (Qwen3.5+'s `<think>` prefill). Empty
    /// where that place could not be seen.
    pub body: String,
    /// Positions held at the end of `body`.
    pub n_past_body: i32,
    /// Whether `prompt` and `n_past` take in the reply generated after it.
    /// Then a prompt that goes on from them adds to the cache and cuts nothing
    /// — the only way a model whose state cannot be cut back takes one up.
    pub complete: bool,
}

impl Media {
    /// What it takes of the window.
    pub fn cells(&self) -> usize {
        (self.n_past + self.extra_cells).max(0) as usize
    }

    /// Whether `self` goes on from `older`: its text, then more; its pictures,
    /// then more.
    pub fn goes_on_from(&self, older: &Media) -> bool {
        self.prompt.starts_with(older.prompt.as_str()) && self.image_keys.starts_with(&older.image_keys)
    }
}

/// A conversation set aside: the tokens its state holds, the state, and its
/// points.
pub struct Aside<T, S> {
    pub tokens: Vec<T>,
    /// For a conversation with pictures in it, what the state holds instead of
    /// `tokens` (empty then); it has no points.
    pub media: Option<Media>,
    pub state: S,
    pub points: Vec<Point<S>>,
    /// The effort steering it was read at (`steer_alpha`): another alpha reads
    /// every token differently, so it is only resumed at the same one.
    pub steer: f32,
    used: u64,
    /// Whose it is: the conversation or Code session that last went on from
    /// it (`GenParams::keep_tag`), for the model menu to say where a
    /// conversation's cache is.
    pub tag: Option<String>,
    /// When it was set aside, in ms since the epoch.
    pub at: u64,
    /// No conversation: what every new one of a kind begins with (the words
    /// Chaty opens a chat or a Code session with), read once and gone on from
    /// by each. Copied into the cache, never taken out of here; no one's, so
    /// it is not saved to disk, and short of memory it just goes.
    pub opening: bool,
}

impl<T, S: StateBytes> Aside<T, S> {
    /// Memory it holds.
    pub fn bytes(&self) -> usize {
        self.state.byte_len() + points_bytes(&self.points)
    }

    /// Disk it holds.
    pub fn disk_bytes(&self) -> usize {
        self.state.disk_len() + self.points.iter().map(|p| p.state.disk_len()).sum::<usize>()
    }

    /// When it was last set aside, against the others.
    pub fn used(&self) -> u64 {
        self.used
    }

    /// What it holds of the window: its tokens, or its cells.
    pub fn held(&self) -> usize {
        self.media.as_ref().map_or(self.tokens.len(), Media::cells)
    }
}

impl<T: PartialEq, S> Aside<T, S> {
    /// A copy of a conversation this one goes on from: stale once this is set
    /// aside. A conversation with pictures and one without never are.
    fn stale_beside(&self, tokens: &[T], media: Option<&Media>, steer: f32) -> bool {
        !self.opening
            && self.steer == steer
            && match (media, &self.media) {
                (None, None) => tokens.starts_with(&self.tokens),
                (Some(new), Some(old)) => new.goes_on_from(old),
                _ => false,
            }
    }
}

/// The most points one conversation keeps.
pub const MAX_POINTS: usize = 8;
/// A conversation is set aside only when at least this many of the tokens it
/// holds would otherwise be read again…
pub const LOSE_MIN: usize = 256;
/// …and resumed only when it gives at least this many more than the cache.
pub const GAIN_MIN: usize = 256;
/// The openings kept: a chat's, a Code session's, and one more — another
/// language, web design on.
pub const MAX_OPENINGS: usize = 3;
/// The most the copies set aside come to (llama-server's `--cache-ram`).
pub const ASIDE_CAP: usize = 8 << 30;

/// What `Keep::best_aside` found: which one, how far the prompt goes on from
/// it, and whether it stays set aside (copied into the cache, not taken up).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Found {
    used: u64,
    pub reach: usize,
    pub stays: bool,
}

pub fn points_bytes<S: StateBytes>(points: &[Point<S>]) -> usize {
    points.iter().map(|p| p.state.byte_len()).sum()
}

/// The latest point at or before `n`.
pub fn point_at<S>(points: &[Point<S>], n: usize) -> Option<&Point<S>> {
    points.iter().rev().find(|p| p.n <= n && p.n > 0)
}

pub struct Keep<T, S> {
    /// The live cache's points, by position.
    pub points: Vec<Point<S>>,
    /// Whose the conversation in the cache is (see `Aside::tag`).
    pub tag: Option<String>,
    /// The conversation in the cache was deleted (`forget`): it is neither
    /// set aside nor saved, until a turn makes it another's.
    pub gone: bool,
    aside: Vec<Aside<T, S>>,
    clock: u64,
}

impl<T, S> Default for Keep<T, S> {
    fn default() -> Self {
        Self { points: Vec::new(), tag: None, gone: false, aside: Vec::new(), clock: 0 }
    }
}

/// Now, in ms since the epoch.
pub fn wall_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

impl<T: Copy + PartialEq, S: StateBytes> Keep<T, S> {
    /// A point at `n` for the live cache. Past `MAX_POINTS` or `cap` bytes one
    /// goes — never the last two, which a regenerated answer and an edited
    /// question go back to — the one nearest the point before it, so what is
    /// kept stays spread over the conversation.
    pub fn add_point(&mut self, n: usize, state: S, cap: usize) {
        self.points.retain(|p| p.n != n);
        let at = self.points.partition_point(|p| p.n < n);
        self.points.insert(at, Point { n, state: Rc::new(state) });
        while self.points.len() > 2 && (self.points.len() > MAX_POINTS || points_bytes(&self.points) > cap) {
            let last = self.points.len() - 2;
            let gap = |i: usize| self.points[i].n - if i == 0 { 0 } else { self.points[i - 1].n };
            let i = (0..last).min_by_key(|&i| gap(i)).unwrap_or(0);
            self.points.remove(i);
        }
    }

    /// The live cache now holds only its first `n` tokens.
    pub fn drop_points_after(&mut self, n: usize) {
        self.points.retain(|p| p.n <= n);
    }

    pub fn aside_bytes(&self) -> usize {
        self.aside.iter().map(Aside::bytes).sum()
    }

    pub fn aside_disk_bytes(&self) -> usize {
        self.aside.iter().map(Aside::disk_bytes).sum()
    }

    pub fn aside_len(&self) -> usize {
        self.aside.len()
    }

    pub fn is_empty_aside(&self) -> bool {
        self.aside.is_empty()
    }

    pub fn asides(&self) -> &[Aside<T, S>] {
        &self.aside
    }

    /// When the next one set aside will have been.
    pub fn now(&self) -> u64 {
        self.clock + 1
    }

    /// A conversation read back from disk, set aside when it was saved.
    #[allow(clippy::too_many_arguments)]
    pub fn restore(&mut self, tokens: Vec<T>, media: Option<Media>, state: S, points: Vec<Point<S>>, steer: f32, used: u64, tag: Option<String>, at: u64) {
        self.clock = self.clock.max(used);
        self.aside.push(Aside { tokens, media, state, points, steer, used, tag, at, opening: false });
    }

    /// Set the live conversation aside as written to disk, with the points
    /// written with it; the live cache keeps its own up to `keep_upto`.
    #[allow(clippy::too_many_arguments)]
    pub fn set_aside_on_disk(&mut self, tokens: Vec<T>, media: Option<Media>, state: S, points: Vec<Point<S>>, steer: f32, keep_upto: usize) {
        self.drop_points_after(keep_upto);
        self.clock += 1;
        self.aside.retain(|a| !a.stale_beside(&tokens, media.as_ref(), steer));
        self.aside.push(Aside { tokens, media, state, points, steer, used: self.clock, tag: self.tag.clone(), at: wall_ms(), opening: false });
    }

    /// The conversation in memory set aside longest ago goes to disk —
    /// `write` gives it there, or None and it goes altogether. False if no
    /// conversation is in memory.
    pub fn spill_oldest(&mut self, write: impl FnOnce(&Aside<T, S>) -> Option<(S, Vec<Point<S>>)>) -> bool {
        let Some(i) = (0..self.aside.len()).filter(|&i| self.aside[i].bytes() > 0).min_by_key(|&i| self.aside[i].used) else {
            return false;
        };
        match write(&self.aside[i]) {
            Some((state, points)) => {
                self.aside[i].state = state;
                self.aside[i].points = points;
            }
            None => {
                self.aside.remove(i);
            }
        }
        true
    }

    /// The conversation on disk set aside longest ago goes. False if none was.
    pub fn drop_oldest_on_disk(&mut self) -> bool {
        match (0..self.aside.len()).filter(|&i| self.aside[i].disk_bytes() > 0).min_by_key(|&i| self.aside[i].used) {
            Some(i) => {
                self.aside.remove(i);
                true
            }
            None => false,
        }
    }

    /// The conversation set aside that this prompt can resume furthest, if it
    /// goes `GAIN_MIN` tokens beyond `live` (how far the cache already does)
    /// and keeps at least a quarter of what was set aside — a long
    /// conversation is not taken up for the few tokens it shares with a new
    /// one. `reach` says how far one can be resumed. Named by its `used`,
    /// which no two share: setting the one in the cache aside may move or
    /// drop others before this one is taken up.
    pub fn best_aside(&self, steer: f32, live: usize, reach: impl Fn(&Aside<T, S>) -> usize) -> Option<Found> {
        let mut best: Option<Found> = None;
        for a in &self.aside {
            if a.steer != steer {
                continue;
            }
            let r = reach(a);
            // As far as an opening goes, the opening: the smaller copy.
            if r >= live + GAIN_MIN && r * 4 >= a.held() && best.is_none_or(|b| r > b.reach || (r == b.reach && a.opening)) {
                // An opening stays for the next conversation, and so does one
                // the prompt only begins like: taken up, it was cut there and
                // the rest of it lost, for a new conversation's first words.
                let stays = a.opening || (r * 4 < a.held() * 3 && a.held() - r >= LOSE_MIN);
                best = Some(Found { used: a.used, reach: r, stays });
            }
        }
        best
    }

    /// Take a conversation set aside up again: it is the one in the cache now.
    /// None if it went since it was found.
    pub fn take_aside(&mut self, found: Found) -> Option<Aside<T, S>> {
        let i = self.aside.iter().position(|a| a.used == found.used)?;
        let a = self.aside.remove(i);
        self.tag.clone_from(&a.tag);
        Some(a)
    }

    /// One that stays where it is, for its state to be copied into the cache:
    /// the newest now, and what the cache holds then is no one's yet.
    pub fn lend_aside(&mut self, found: Found) -> Option<&Aside<T, S>> {
        let i = self.aside.iter().position(|a| a.used == found.used)?;
        self.clock += 1;
        self.aside[i].used = self.clock;
        self.tag = None;
        self.gone = false;
        Some(&self.aside[i])
    }

    /// Whether the opening `tokens` ends on is kept — to within the last few,
    /// which the text after it can spell otherwise.
    pub fn has_opening(&self, tokens: &[T], steer: f32) -> bool {
        self.aside.iter().any(|a| {
            a.opening && a.steer == steer && a.tokens.len().abs_diff(tokens.len()) <= 4 && {
                let n = a.tokens.len().min(tokens.len());
                a.tokens[..n] == tokens[..n]
            }
        })
    }

    /// Keep what a new conversation begins with. Nothing else goes for it: it
    /// is a convenience, and takes a quarter of the budget at most.
    pub fn keep_opening(&mut self, tokens: Vec<T>, state: S, steer: f32, budget: usize) -> bool {
        let size = state.byte_len();
        if size > budget / 4 || self.aside_bytes() + size > budget {
            return false;
        }
        while self.aside.iter().filter(|a| a.opening).count() >= MAX_OPENINGS {
            let oldest = (0..self.aside.len()).filter(|&i| self.aside[i].opening).min_by_key(|&i| self.aside[i].used);
            self.aside.remove(oldest.expect("counted above"));
        }
        self.clock += 1;
        self.aside.push(Aside {
            tokens,
            media: None,
            state,
            points: Vec::new(),
            steer,
            used: self.clock,
            tag: None,
            at: wall_ms(),
            opening: true,
        });
        true
    }

    /// Set the live conversation aside, with its points. The live cache keeps
    /// the points it can still use, those up to `keep_upto`. Copies this one
    /// goes on from are dropped as stale; then the least recently used go
    /// until it fits in `budget`. False if it does not fit at all.
    pub fn set_aside(&mut self, tokens: Vec<T>, media: Option<Media>, state: S, steer: f32, keep_upto: usize, budget: usize) -> bool {
        let points = self.points.clone();
        self.drop_points_after(keep_upto);
        self.clock += 1;
        let entry = Aside { tokens, media, state, points, steer, used: self.clock, tag: self.tag.clone(), at: wall_ms(), opening: false };
        let size = entry.bytes();
        if size > budget {
            return false;
        }
        self.aside.retain(|a| !a.stale_beside(&entry.tokens, entry.media.as_ref(), entry.steer));
        while self.aside_bytes() + size > budget && self.drop_oldest() {}
        self.aside.push(entry);
        true
    }

    /// The conversation set aside longest unused goes, of those in memory —
    /// one on disk gives nothing back. False if none was.
    pub fn drop_oldest(&mut self) -> bool {
        match (0..self.aside.len()).filter(|&i| self.aside[i].bytes() > 0).min_by_key(|&i| self.aside[i].used) {
            Some(i) => {
                self.aside.remove(i);
                true
            }
            None => false,
        }
    }

    /// Everything set aside goes (memory is short).
    pub fn clear_aside(&mut self) {
        self.aside.clear();
    }

    /// The conversations and Code sessions `tags` names were deleted: what is
    /// kept of them goes, in memory and on disk, and the cache, if it holds
    /// one of them, is not kept past it. How many went.
    pub fn forget(&mut self, tags: &[String]) -> usize {
        let of = |t: &Option<String>| t.as_ref().is_some_and(|t| tags.contains(t));
        let release = |state: &S, points: &[Point<S>]| {
            state.release();
            points.iter().for_each(|p| p.state.release());
        };
        let before = self.aside.len();
        self.aside.retain(|a| {
            let goes = of(&a.tag);
            if goes {
                release(&a.state, &a.points);
            }
            !goes
        });
        let mut went = before - self.aside.len();
        if of(&self.tag) {
            self.tag = None;
            self.gone = true;
            self.points.iter().for_each(|p| p.state.release());
            went += 1;
        }
        went
    }

    /// What is kept no longer goes to disk, or starts over there: a
    /// conversation set aside on disk goes, its files with it, and a point of
    /// the cache's that is on disk. How many conversations went.
    pub fn drop_disk(&mut self) -> usize
    where
        S: StateBytes,
    {
        let on_disk = |state: &S, points: &[Point<S>]| state.disk_len() > 0 || points.iter().any(|p| p.state.disk_len() > 0);
        let before = self.aside.len();
        self.aside.retain(|a| {
            let goes = on_disk(&a.state, &a.points);
            if goes {
                a.state.release();
                a.points.iter().for_each(|p| p.state.release());
            }
            !goes
        });
        self.points.retain(|p| {
            let goes = p.state.disk_len() > 0;
            if goes {
                p.state.release();
            }
            !goes
        });
        before - self.aside.len()
    }
}

// ---- on disk -----------------------------------------------------------

/// The most what is kept takes on disk, every model's together, and never
/// more than half the disk's free space (what is kept counted as free). The
/// model gone longest ago goes first.
pub const DISK_CAP: u64 = 20 << 30;
/// The two stores, side by side in the app's cache folder: the window's, and
/// the one of the threads in other apps (acp), whose engine runs at the same
/// time. They share the cap.
pub const STORE: &str = "kv";
pub const ACP_STORE: &str = "kv-acp";

/// The store beside this one.
pub fn other_store(root: &Path) -> Option<PathBuf> {
    let other = match root.file_name()?.to_str()? {
        STORE => ACP_STORE,
        ACP_STORE => STORE,
        _ => return None,
    };
    Some(root.with_file_name(other))
}

/// What a store that holds `held` may take, the other holding `other`: what
/// the cap leaves beside it, and half the cap at least, so that the one that
/// filled up first does not leave the other nothing.
fn share(free: u64, held: u64, other: u64) -> u64 {
    let cap = DISK_CAP.min((free + held + other) / 2);
    cap.saturating_sub(other).max(cap / 2)
}

/// Where each state starts in a file: a mapping's offset is a multiple of the
/// page size, 16 KiB on Apple silicon.
const ALIGN: u64 = 64 << 10;
const MANIFEST: &str = "manifest.json";
const FORMAT: u32 = 2;

/// The folder the store is in: the app's cache folder, given to the engine
/// with each load. None: nothing is kept past the engine, nor on disk.
static STORE_DIR: Mutex<Option<PathBuf>> = Mutex::new(None);
/// Settings → Model → Cache: what is kept goes to disk (the default) or
/// stays in memory, gone with the model.
static DISK_ON: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);

pub fn set_store_dir(dir: Option<PathBuf>) {
    *STORE_DIR.lock().unwrap() = dir;
}

/// Where what is kept goes on disk; `None` while it is kept in memory only.
pub fn store_dir() -> Option<PathBuf> {
    disk_on().then(store_root).flatten()
}

/// The store's folder, whether or not anything goes there now.
pub fn store_root() -> Option<PathBuf> {
    STORE_DIR.lock().unwrap().clone()
}

pub fn set_disk_on(on: bool) {
    DISK_ON.store(on, std::sync::atomic::Ordering::SeqCst);
}

pub fn disk_on() -> bool {
    DISK_ON.load(std::sync::atomic::Ordering::SeqCst)
}

/// What every model's folder in `root` takes, in bytes.
/// Its conversations only: a folder whose manifest lists none takes nothing.
pub fn usage(root: &Path) -> u64 {
    let held = |dir: PathBuf| -> u64 {
        std::fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| e.file_name() != MANIFEST)
            .filter_map(|e| e.metadata().ok())
            .map(|m| m.len())
            .sum()
    };
    std::fs::read_dir(root).into_iter().flatten().flatten().map(|d| held(d.path())).sum()
}

/// Every model's folder in `root` deleted but `except`, the loaded model's,
/// which its engine deletes itself, in turn with what it writes there.
pub fn clear_except(root: &Path, except: Option<&Path>) {
    for d in std::fs::read_dir(root).into_iter().flatten().flatten() {
        let dir = d.path();
        if except.is_some_and(|x| x.file_name() == dir.file_name()) {
            continue;
        }
        if dir.is_dir() {
            let _ = std::fs::remove_dir_all(&dir);
        } else {
            let _ = std::fs::remove_file(&dir);
        }
    }
}

#[derive(Serialize, Deserialize, Clone)]
struct RegionMeta {
    off: u64,
    len: u64,
    crc: u32,
}

#[derive(Serialize, Deserialize, Clone)]
struct PointMeta {
    n: usize,
    model: RegionMeta,
}

#[derive(Serialize, Deserialize, Clone)]
struct EntryMeta {
    file: String,
    n_tokens: usize,
    tokens: RegionMeta,
    steer: f32,
    used: u64,
    model: RegionMeta,
    head: Option<RegionMeta>,
    points: Vec<PointMeta>,
    #[serde(default)]
    tag: Option<String>,
    #[serde(default)]
    at: u64,
    /// A conversation with pictures: what its state holds (`Media`); its
    /// tokens are none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    media: Option<Media>,
}

#[derive(Serialize, Deserialize)]
struct Manifest {
    format: u32,
    /// The model, the engine and the settings the states were made with.
    key: String,
    /// The engine binary's identity: a folder an older build saved is not
    /// read again, and goes.
    engine: String,
    /// The model's path, for the model menu (`kept_tags`).
    #[serde(default)]
    model: String,
    entries: Vec<EntryMeta>,
}

/// A conversation read back: its tokens, its state and points on disk.
pub struct Entry<T> {
    pub tokens: Vec<T>,
    pub media: Option<Media>,
    pub state: Saved,
    pub points: Vec<Point<Saved>>,
    pub steer: f32,
    pub used: u64,
    pub tag: Option<String>,
    pub at: u64,
}

/// Where the bytes of a state to write come from: a state kept already, or
/// written in place (straight out of the engine's cache, `len` bytes).
pub enum Src<'a> {
    Part(&'a Part),
    Fill(usize, Filler<'a>),
}

/// Writes a state's bytes into the buffer it is given, all of it.
pub type Filler<'a> = Box<dyn FnMut(&mut [u8]) -> std::io::Result<()> + 'a>;

impl Src<'_> {
    fn len(&self) -> usize {
        match self {
            Src::Part(p) => p.len(),
            Src::Fill(n, _) => *n,
        }
    }
}

/// A conversation to write.
pub struct Item<'a, T> {
    pub tokens: &'a [T],
    pub media: Option<Media>,
    pub model: Src<'a>,
    pub head: Option<Src<'a>>,
    pub points: Vec<(usize, Src<'a>)>,
    pub steer: f32,
    pub used: u64,
    pub tag: Option<String>,
    pub at: u64,
}

impl<T> Item<'_, T> {
    /// What it takes on disk.
    pub fn size(&self) -> u64 {
        let n = self.tokens.len() * 4
            + self.model.len()
            + self.head.as_ref().map_or(0, Src::len)
            + self.points.iter().map(|(_, s)| s.len()).sum::<usize>();
        n as u64 + ALIGN * (3 + self.points.len() as u64)
    }

    /// Kept already, whole, in one of the store's files: written again as it is.
    fn file(&self) -> Option<&Arc<DiskFile>> {
        let Src::Part(m) = &self.model else { return None };
        let file = m.file()?;
        let in_it = |s: &Src| matches!(s, Src::Part(p) if p.file().is_some_and(|f| Arc::ptr_eq(f, file)));
        (self.head.as_ref().is_none_or(in_it) && self.points.iter().all(|(_, s)| in_it(s))).then_some(file)
    }
}

#[derive(Debug, Default)]
pub struct SaveReport {
    pub written: usize,
    pub kept: usize,
    pub left_out: usize,
    /// Older copies of a conversation saved as it is now.
    pub older: usize,
    pub bytes: u64,
}

/// What is kept, on disk: a folder per model (`root`/<hash of `key`>), with
/// a manifest and a file per conversation — written as the engine sets one
/// aside where memory has no room for it, or before it goes. A load reads
/// back its model's folder.
pub struct Store {
    root: PathBuf,
    dir: PathBuf,
    key: String,
    model: String,
    engine: String,
    /// The engine's kind (`llama`): another build's folders of the same kind go.
    kind: String,
    /// What each file the store wrote or read back holds, by its name.
    entries: std::collections::HashMap<String, EntryMeta>,
    next: u64,
}

fn region(file: &Arc<DiskFile>, m: &RegionMeta) -> Region {
    Region { file: Arc::clone(file), off: m.off, len: m.len as usize, crc: m.crc }
}

fn hash_key(key: &str) -> String {
    let mut a = crc32fast::Hasher::new();
    a.update(key.as_bytes());
    let mut b = crc32fast::Hasher::new_with_initial(0x9e37_79b9);
    b.update(key.as_bytes());
    format!("{:08x}{:08x}", a.finalize(), b.finalize())
}

/// Bytes free on the volume `path` is on (or would be, made).
pub(crate) fn free_disk(path: &Path) -> u64 {
    let mut at = path;
    while !at.exists() {
        match at.parent() {
            Some(p) => at = p,
            None => return 0,
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        let Ok(c) = std::ffi::CString::new(at.as_os_str().as_bytes()) else { return 0 };
        // SAFETY: a NUL-terminated path and a zeroed statvfs to fill in.
        let mut v: libc::statvfs = unsafe { std::mem::zeroed() };
        if unsafe { libc::statvfs(c.as_ptr(), &mut v) } != 0 {
            return 0;
        }
        v.f_bavail as u64 * v.f_frsize as u64
    }
    #[cfg(not(unix))]
    {
        // Not canonicalize: on Windows it gives \\?\C:\…, which no disk's
        // C:\ starts, and nothing would ever be saved.
        let at = std::path::absolute(at).unwrap_or_else(|_| at.to_path_buf());
        let disks = sysinfo::Disks::new_with_refreshed_list();
        disks
            .iter()
            .filter(|d| at.starts_with(d.mount_point()))
            .max_by_key(|d| d.mount_point().as_os_str().len())
            .map_or(0, |d| d.available_space())
    }
}

fn dir_size(dir: &Path) -> u64 {
    std::fs::read_dir(dir).map(|d| d.flatten().filter_map(|e| e.metadata().ok()).map(|m| m.len()).sum()).unwrap_or(0)
}

impl Store {
    /// `kind` and `engine`: the engine and its binary (see `Manifest`);
    /// `model`, the model's path.
    pub fn new(root: PathBuf, key: String, kind: &str, engine: String, model: String) -> Self {
        let dir = root.join(hash_key(&key));
        Self { root, dir, key, model, engine, kind: kind.to_string(), entries: Default::default(), next: wall_ms() }
    }

    fn files(&self) -> Vec<PathBuf> {
        std::fs::read_dir(&self.dir)
            .map(|d| d.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "kv")).collect())
            .unwrap_or_default()
    }

    /// Delete every state file of this model's no manifest names and no state
    /// in memory refers to.
    fn sweep(&self, named: &[String]) {
        for p in self.files() {
            let name = p.file_name().and_then(|n| n.to_str()).unwrap_or_default().to_string();
            if !named.contains(&name) {
                let _ = std::fs::remove_file(&p);
            }
        }
    }

    /// The conversations saved for this model, as it was saved: another key's
    /// in its folder go, as does anything a save cut short left.
    pub fn restore<T>(&mut self, from_u32: impl Fn(u32) -> T) -> Vec<Entry<T>> {
        let manifest: Option<Manifest> = std::fs::read(self.dir.join(MANIFEST)).ok().and_then(|b| serde_json::from_slice(&b).ok());
        let Some(manifest) = manifest.filter(|m| m.format == FORMAT && m.key == self.key && m.engine == self.engine) else {
            let _ = std::fs::remove_dir_all(&self.dir);
            return Vec::new();
        };
        self.sweep(&manifest.entries.iter().map(|e| e.file.clone()).collect::<Vec<_>>());
        let mut out = Vec::new();
        for e in manifest.entries {
            // Named by the manifest: kept until a save leaves it out.
            let file = DiskFile::new(self.dir.join(&e.file));
            file.named.store(true, std::sync::atomic::Ordering::Relaxed);
            let Ok(bytes) = region(&file, &e.tokens).read() else { continue };
            let tokens: Vec<T> =
                bytes.as_slice().chunks_exact(4).map(|b| from_u32(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))).collect();
            if tokens.len() != e.n_tokens {
                continue;
            }
            let state = Saved { model: Part::Disk(region(&file, &e.model)), head: e.head.as_ref().map(|h| Part::Disk(region(&file, h))) };
            let points = e
                .points
                .iter()
                .map(|p| Point { n: p.n, state: Rc::new(Saved { model: Part::Disk(region(&file, &p.model)), head: None }) })
                .collect();
            self.entries.insert(e.file.clone(), e.clone());
            out.push(Entry { tokens, media: e.media.clone(), state, points, steer: e.steer, used: e.used, tag: e.tag.clone(), at: e.at });
        }
        out
    }

    /// What this model's folder may take with `wanted` in it: what the cap
    /// and the disk leave beside the other models' folders, those gone
    /// longest ago deleted until it is `wanted` or there are none left.
    /// Folders an older build of this engine saved go first.
    pub fn room(&self, wanted: u64) -> u64 {
        let mut others: Vec<(std::time::SystemTime, PathBuf, u64)> = Vec::new();
        for d in std::fs::read_dir(&self.root).into_iter().flatten().flatten() {
            let path = d.path();
            if path == self.dir || !path.is_dir() {
                continue;
            }
            // Read loosely: the other engine writes its own manifests, with the
            // same `format` and `engine` fields. No manifest: what a session
            // that ended without saving left.
            let m: Option<serde_json::Value> = std::fs::read(path.join(MANIFEST)).ok().and_then(|b| serde_json::from_slice(&b).ok());
            let stale = m.as_ref().is_none_or(|m| {
                let engine = m["engine"].as_str().unwrap_or_default();
                engine.is_empty()
                    || (engine.split(':').next() == Some(self.kind.as_str())
                        && (m["format"].as_u64() != Some(FORMAT as u64) || engine != self.engine))
            });
            if stale {
                let _ = std::fs::remove_dir_all(&path);
                continue;
            }
            let when = std::fs::metadata(path.join(MANIFEST)).and_then(|m| m.modified()).unwrap_or(std::time::UNIX_EPOCH);
            others.push((when, path.clone(), dir_size(&path)));
        }
        others.sort();
        let mine = dir_size(&self.dir);
        let held: u64 = mine + others.iter().map(|o| o.2).sum::<u64>();
        let free = free_disk(&self.root);
        let cap = share(free, held, other_store(&self.root).map_or(0, |o| usage(&o)));
        let mut theirs: u64 = others.iter().map(|o| o.2).sum();
        for (_, path, size) in &others {
            if theirs + wanted <= cap {
                break;
            }
            let _ = std::fs::remove_dir_all(path);
            theirs -= size;
        }
        cap.saturating_sub(theirs)
    }

    /// This model's folder.
    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// A conversation taken up from `file` is in the cache now: the file goes
    /// at once, its disk space with it, and the manifest no longer names it.
    /// It goes to disk again as the engine goes (the model ejected or another
    /// taking its place), as it is then. Nothing may read the file after: a
    /// point of it kept on is read into memory first (`Saved::in_memory`).
    pub fn let_go(&mut self, file: &Arc<DiskFile>) {
        let name = file.path.file_name().and_then(|n| n.to_str()).unwrap_or_default().to_string();
        self.entries.remove(&name);
        let path = self.dir.join(MANIFEST);
        let manifest: Option<Manifest> = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok());
        if let Some(mut m) = manifest {
            let before = m.entries.len();
            m.entries.retain(|e| e.file != name);
            if m.entries.len() != before {
                let tmp = self.dir.join(format!("{MANIFEST}.tmp"));
                let written = serde_json::to_vec(&m)
                    .ok()
                    .is_some_and(|b| std::fs::write(&tmp, b).is_ok() && std::fs::rename(&tmp, &path).is_ok());
                if !written {
                    // Better the file kept than a manifest naming one gone.
                    let _ = std::fs::remove_file(&tmp);
                    return;
                }
            }
        }
        file.named.store(false, std::sync::atomic::Ordering::Relaxed);
        let _ = std::fs::remove_file(&file.path);
    }

    /// A name no file in the folder has.
    fn fresh(&mut self) -> (String, PathBuf) {
        loop {
            self.next += 1;
            let name = format!("{:x}.kv", self.next);
            let path = self.dir.join(&name);
            if !path.exists() {
                return (name, path);
            }
        }
    }

    /// Write a conversation to a file of its own; its state and points, as
    /// they are on disk now.
    pub fn write<T: Copy>(&mut self, item: Item<'_, T>, to_u32: impl Fn(T) -> u32) -> std::io::Result<(Saved, Vec<Point<Saved>>)> {
        std::fs::create_dir_all(&self.dir)?;
        let (name, path) = self.fresh();
        let file = DiskFile::new(path.clone());
        let meta = write_item(&path, item, &to_u32)?;
        let state = Saved { model: Part::Disk(region(&file, &meta.model)), head: meta.head.as_ref().map(|h| Part::Disk(region(&file, h))) };
        let points =
            meta.points.iter().map(|p| Point { n: p.n, state: Rc::new(Saved { model: Part::Disk(region(&file, &p.model)), head: None }) }).collect();
        self.entries.insert(name.clone(), EntryMeta { file: name, ..meta });
        Ok((state, points))
    }

    /// Save `items`, the most recently used first, as many as `room` leaves:
    /// one kept in a file already is named as it is, the rest written. Of a
    /// conversation, only the copy used last: an older one — the conversation
    /// before a question was edited or an answer regenerated, which the next
    /// load could take up only if it went back there — is not saved. The
    /// manifest is replaced last, in one rename — a save cut short leaves the
    /// last one whole — and names every file the next load is to read.
    pub fn save<T: Copy>(&mut self, items: Vec<Item<'_, T>>, to_u32: impl Fn(T) -> u32) -> std::io::Result<SaveReport> {
        std::fs::create_dir_all(&self.dir)?;
        let wanted: u64 = items.iter().map(Item::size).sum();
        let room = self.room(wanted);
        let mut report = SaveReport::default();
        let mut metas: Vec<EntryMeta> = Vec::new();
        let mut named: Vec<Arc<DiskFile>> = Vec::new();
        let mut seen: Vec<String> = Vec::new();
        for item in items {
            if let Some(tag) = &item.tag {
                if seen.contains(tag) {
                    report.older += 1;
                    continue;
                }
                seen.push(tag.clone());
            }
            let size = item.size();
            if report.bytes + size > room {
                report.left_out += 1;
                continue;
            }
            let used = item.used;
            if let Some(file) = item.file() {
                let name = file.path.file_name().and_then(|n| n.to_str()).unwrap_or_default().to_string();
                if let Some(meta) = self.entries.get(&name) {
                    metas.push(EntryMeta { used, tag: item.tag.clone(), at: item.at, ..meta.clone() });
                    named.push(Arc::clone(file));
                    report.kept += 1;
                    report.bytes += size;
                    continue;
                }
            }
            let (name, path) = self.fresh();
            match write_item(&path, item, &to_u32) {
                Ok(meta) => {
                    metas.push(EntryMeta { file: name, ..meta });
                    report.written += 1;
                    report.bytes += size;
                }
                Err(err) => {
                    let _ = std::fs::remove_file(&path);
                    eprintln!("kv-store: could not save a conversation ({err})");
                    report.left_out += 1;
                }
            }
        }
        let manifest = Manifest { format: FORMAT, key: self.key.clone(), engine: self.engine.clone(), model: self.model.clone(), entries: metas };
        let tmp = self.dir.join(format!("{MANIFEST}.tmp"));
        std::fs::write(&tmp, serde_json::to_vec(&manifest).map_err(std::io::Error::other)?)?;
        std::fs::rename(&tmp, self.dir.join(MANIFEST))?;
        for f in &named {
            f.named.store(true, std::sync::atomic::Ordering::Relaxed);
        }
        self.sweep(&manifest.entries.iter().map(|e| e.file.clone()).collect::<Vec<_>>());
        Ok(report)
    }
}

/// What each model's saved conversations are, by the model's path: the tag
/// of each and when it was last used (ms), from the manifests in `root` that
/// one of `engines` (the engine binaries there are now) saved — another
/// build's are not read again.
pub fn kept_tags(root: &Path, engines: &[String]) -> Vec<(String, Vec<(String, u64)>)> {
    let mut out = Vec::new();
    for d in std::fs::read_dir(root).into_iter().flatten().flatten() {
        let m: Option<serde_json::Value> = std::fs::read(d.path().join(MANIFEST)).ok().and_then(|b| serde_json::from_slice(&b).ok());
        let Some(m) = m else { continue };
        let engine = m["engine"].as_str().unwrap_or_default();
        let model = m["model"].as_str().unwrap_or_default();
        if model.is_empty() || !engines.iter().any(|e| e == engine) {
            continue;
        }
        let tags: Vec<(String, u64)> = m["entries"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|e| Some((e["tag"].as_str()?.to_string(), e["at"].as_u64().unwrap_or(0))))
            .collect();
        if !tags.is_empty() {
            out.push((model.to_string(), tags));
        }
    }
    out
}

/// The folder in `root` of the store `key` names (see `Store::new`).
pub fn folder(root: &Path, key: &str) -> PathBuf {
    root.join(hash_key(key))
}

/// The conversations and Code sessions `tags` names were deleted: what every
/// model's folder keeps of them goes, entry and files — `file`, and for MLX
/// its `<file>.…` parts. A manifest keeps its time, which says when its model
/// was last used. How many went.
pub fn forget_on_disk(root: &Path, tags: &[String]) -> usize {
    forget_on_disk_except(root, tags, None)
}

/// As `forget_on_disk`, leaving the folder `except` as it is: a conversation
/// goes on with another model, and only what the model it goes on with keeps
/// of it is kept — the folder of the model loaded now, which holds it in
/// memory and saves it when it unloads.
pub fn forget_on_disk_except(root: &Path, tags: &[String], except: Option<&Path>) -> usize {
    let mut went = 0;
    for d in std::fs::read_dir(root).into_iter().flatten().flatten() {
        let dir = d.path();
        if except.is_some_and(|x| x.file_name() == dir.file_name()) {
            continue;
        }
        let path = dir.join(MANIFEST);
        let Ok(bytes) = std::fs::read(&path) else { continue };
        let Ok(mut m) = serde_json::from_slice::<serde_json::Value>(&bytes) else { continue };
        let Some(entries) = m["entries"].as_array_mut() else { continue };
        let mut files = Vec::new();
        entries.retain(|e| {
            let goes = e["tag"].as_str().is_some_and(|t| tags.iter().any(|g| g == t));
            if goes {
                files.extend(e["file"].as_str().map(str::to_string));
            }
            !goes
        });
        if files.is_empty() {
            continue;
        }
        let when = std::fs::metadata(&path).and_then(|m| m.modified()).ok();
        let tmp = dir.join(format!("{MANIFEST}.forget"));
        let written = serde_json::to_vec(&m)
            .ok()
            .is_some_and(|b| std::fs::write(&tmp, b).is_ok() && std::fs::rename(&tmp, &path).is_ok());
        if !written {
            // The manifest still names them; better the cache than a manifest
            // that names files that are gone.
            let _ = std::fs::remove_file(&tmp);
            continue;
        }
        went += files.len();
        if let (Some(t), Ok(f)) = (when, std::fs::File::options().write(true).open(&path)) {
            let _ = f.set_modified(t);
        }
        for e in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if files.iter().any(|f| name == *f || name.strip_prefix(f.as_str()).is_some_and(|r| r.starts_with('.'))) {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
    went
}

/// A model folder as it is now: what its files come to, and when the last of
/// them was written.
pub fn dir_stamp(dir: &Path) -> String {
    let (mut size, mut newest) = (0u64, 0u64);
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        if let Ok(m) = std::fs::metadata(e.path()) {
            size += m.len();
            let t = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs());
            newest = newest.max(t);
        }
    }
    format!("{size}:{newest}")
}

/// An engine binary as it is now — `kind`, its path, its size and when it
/// was written — as a store's folder names what saved it.
pub fn engine_id(kind: &str, exe: &Path) -> String {
    let stamp = std::fs::metadata(exe)
        .map(|m| {
            let t = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs());
            format!("{}:{t}", m.len())
        })
        .unwrap_or_default();
    format!("{kind}:{}:{stamp}", exe.display())
}

/// Write one conversation's file: its tokens, state and points, each from a
/// multiple of `ALIGN`, each with its checksum.
fn write_item<T: Copy>(path: &Path, item: Item<'_, T>, to_u32: &impl Fn(T) -> u32) -> std::io::Result<EntryMeta> {
    // Read as well as written: a shared mapping to write in place needs both.
    let mut f = std::fs::OpenOptions::new().read(true).write(true).create(true).truncate(true).open(path)?;
    let mut at = 0u64;
    let mut put = |f: &mut std::fs::File, src: Src<'_>| -> std::io::Result<RegionMeta> {
        let off = at.next_multiple_of(ALIGN);
        let len = src.len();
        let crc = match src {
            Src::Part(p) => {
                let bytes = p.open()?;
                f.seek_to(off)?;
                f.write_all(bytes.as_slice())?;
                crc32fast::hash(bytes.as_slice())
            }
            Src::Fill(n, mut fill) => {
                // Straight into the file: no copy of it held in memory.
                #[cfg(unix)]
                {
                    f.set_len(off + n as u64)?;
                    let mut out = Pages::of_file_writable(f, off, n)?;
                    fill(out.as_mut_slice())?;
                    crc32fast::hash(out.as_slice())
                }
                #[cfg(not(unix))]
                {
                    let mut out = Pages::new(n).ok_or_else(|| std::io::Error::from(std::io::ErrorKind::OutOfMemory))?;
                    fill(out.as_mut_slice())?;
                    f.seek_to(off)?;
                    f.write_all(out.as_slice())?;
                    crc32fast::hash(out.as_slice())
                }
            }
        };
        at = off + len as u64;
        Ok(RegionMeta { off, len: len as u64, crc })
    };
    let tok: Vec<u8> = item.tokens.iter().flat_map(|t| to_u32(*t).to_le_bytes()).collect();
    let n_tokens = item.tokens.len();
    let tokens = put(&mut f, Src::Part(&Part::Mem(Pages::from_bytes(&tok)?)))?;
    let model = put(&mut f, item.model)?;
    let head = match item.head {
        Some(h) => Some(put(&mut f, h)?),
        None => None,
    };
    let mut points = Vec::new();
    for (n, src) in item.points {
        points.push(PointMeta { n, model: put(&mut f, src)? });
    }
    f.set_len(at)?;
    Ok(EntryMeta {
        file: String::new(),
        n_tokens,
        tokens,
        steer: item.steer,
        used: item.used,
        model,
        head,
        points,
        tag: item.tag,
        at: item.at,
        media: item.media,
    })
}

trait SeekTo {
    fn seek_to(&mut self, off: u64) -> std::io::Result<()>;
}

impl SeekTo for std::fs::File {
    fn seek_to(&mut self, off: u64) -> std::io::Result<()> {
        use std::io::Seek;
        self.seek(std::io::SeekFrom::Start(off)).map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fake(usize);
    impl StateBytes for Fake {
        fn byte_len(&self) -> usize {
            self.0
        }
    }

    fn keep() -> Keep<u32, Fake> {
        Keep::default()
    }

    #[test]
    fn pages_hold_what_is_written_and_give_their_memory_back() {
        for len in [0usize, 1, 4096, 3 << 20] {
            let mut p = Pages::new(len).expect("pages");
            assert_eq!(p.byte_len(), len);
            assert!(p.as_slice().iter().all(|&b| b == 0));
            if len > 0 {
                // SAFETY: within the `len` bytes just mapped.
                unsafe { *p.as_mut_ptr().add(len - 1) = 7 };
                assert_eq!(p.as_slice()[len - 1], 7);
            }
        }
    }

    fn take_first(k: &mut Keep<u32, Fake>) -> Aside<u32, Fake> {
        let used = k.aside[0].used;
        k.take_aside(Found { used, reach: 0, stays: false }).unwrap()
    }

    /// What every new conversation begins with is lent to each, and stays:
    /// not made stale by one that goes on from it, not taken for one, not
    /// saved, and never at another conversation's cost.
    #[test]
    fn an_opening_is_lent_to_each_new_conversation() {
        let mut k = keep();
        let opening: Vec<u32> = (0..2000).collect();
        assert!(k.keep_opening(opening.clone(), Fake(10), 0.0, 100));
        assert!(k.has_opening(&opening, 0.0) && k.has_opening(&opening[..1998], 0.0));
        assert!(!k.has_opening(&opening, 0.5) && !k.has_opening(&opening[..1000], 0.0));
        k.tag = Some("one".into());
        assert!(k.set_aside((0..2300).collect(), None, Fake(20), 0.0, 0, 100));
        assert_eq!(k.aside_len(), 2, "a conversation that begins with it does not make it stale");
        // A new conversation: as far as either goes, the opening is lent.
        let p: Vec<u32> = (0..2000).chain(9000..9100).collect();
        let reach = |x: &Aside<u32, Fake>| x.tokens.iter().zip(&p).take_while(|(a, b)| a == b).count();
        let f = k.best_aside(0.0, 0, reach).unwrap();
        assert!(f.stays && f.reach == 2000);
        assert!(k.lend_aside(f).is_some_and(|a| a.opening));
        assert_eq!((k.aside_len(), k.tag.as_deref()), (2, None));
        // Too big for its share, or over what is free: not kept, nothing goes.
        assert!(!k.keep_opening((5000..7000).collect(), Fake(26), 0.0, 100));
        assert!(!k.keep_opening((5000..7000).collect(), Fake(20), 0.0, 45));
        assert_eq!(k.aside_len(), 2);
        // No more than a few: the one longest unused goes for a new one.
        for at in [10_000u32, 20_000, 30_000] {
            assert!(k.keep_opening((at..at + 2000).collect(), Fake(1), 0.0, 100));
        }
        assert_eq!(k.aside.iter().filter(|a| a.opening).count(), MAX_OPENINGS);
        assert!(!k.has_opening(&opening, 0.0));
        assert_eq!(k.aside.iter().filter(|a| a.tag.as_deref() == Some("one")).count(), 1);
    }

    /// A conversation a new one only begins like is copied, not cut to what
    /// they share; one the prompt goes on from is taken up; and the one found
    /// is still the one taken after others went.
    #[test]
    fn one_that_only_begins_alike_stays_set_aside() {
        let mut k = keep();
        k.set_aside((0..4000).collect(), None, Fake(10), 0.0, 0, usize::MAX);
        let to = |n: usize| move |_: &Aside<u32, Fake>| n;
        assert!(k.best_aside(0.0, 0, to(2000)).unwrap().stays);
        assert!(!k.best_aside(0.0, 0, to(3900)).unwrap().stays);
        k.set_aside((7000..9000).collect(), None, Fake(10), 0.0, 0, usize::MAX);
        let second = |x: &Aside<u32, Fake>| if x.tokens[0] == 7000 { 2000 } else { 0 };
        let f = k.best_aside(0.0, 0, second).unwrap();
        assert!(k.drop_oldest(), "the first goes, and the second moves up");
        assert_eq!(k.take_aside(f).unwrap().tokens[0], 7000);
        assert!(k.take_aside(f).is_none());
    }

    #[test]
    fn points_stay_spread_and_keep_the_last_two() {
        let mut k = keep();
        for n in [100, 200, 210, 400, 800, 1600, 1610, 3200, 3300, 6400] {
            k.add_point(n, Fake(10), usize::MAX);
        }
        let ns: Vec<usize> = k.points.iter().map(|p| p.n).collect();
        assert_eq!(ns.len(), MAX_POINTS);
        // The two nearest their neighbours went (210 after 200, 1610 after 1600).
        assert_eq!(ns, vec![100, 200, 400, 800, 1600, 3200, 3300, 6400]);
        // Over the byte cap, points go until it fits — but never the last two.
        k.add_point(7000, Fake(10), 25);
        let ns: Vec<usize> = k.points.iter().map(|p| p.n).collect();
        assert_eq!(ns, vec![6400, 7000]);
    }

    #[test]
    fn a_point_goes_back_no_further_than_asked() {
        let mut k = keep();
        for n in [500, 1000, 1500] {
            k.add_point(n, Fake(1), usize::MAX);
        }
        assert_eq!(point_at(&k.points, 1499).map(|p| p.n), Some(1000));
        assert_eq!(point_at(&k.points, 1500).map(|p| p.n), Some(1500));
        assert!(point_at(&k.points, 499).is_none());
        k.drop_points_after(1200);
        assert_eq!(k.points.iter().map(|p| p.n).collect::<Vec<_>>(), vec![500, 1000]);
        // A point at the same position replaces the old one.
        k.add_point(1000, Fake(7), usize::MAX);
        assert_eq!(k.points.len(), 2);
        assert_eq!(k.points[1].state.byte_len(), 7);
    }

    #[test]
    fn the_conversation_resumed_is_the_one_that_goes_furthest() {
        let mut k = keep();
        let a: Vec<u32> = (0..2000).collect();
        let b: Vec<u32> = (0..1000).chain(5000..6000).collect();
        assert!(k.set_aside(a.clone(), None, Fake(10), 0.0, 0, usize::MAX));
        assert!(k.set_aside(b.clone(), None, Fake(10), 0.0, 0, usize::MAX));
        // A prompt that goes on from `a`.
        let p: Vec<u32> = (0..2100).collect();
        let reach = |x: &Aside<u32, Fake>| x.tokens.iter().zip(&p).take_while(|(a, b)| a == b).count();
        let i = k.best_aside(0.0, 0, reach).expect("a is resumed");
        assert!(!i.stays);
        assert_eq!(k.take_aside(i).unwrap().tokens.len(), 2000);
        // Not when the cache already gives nearly as much…
        let mut k = keep();
        k.set_aside(a.clone(), None, Fake(10), 0.0, 0, usize::MAX);
        assert!(k.best_aside(0.0, 1900, reach).is_none());
        // …nor at another effort's steering, nor for a quarter of a long one.
        assert!(k.best_aside(0.5, 0, reach).is_none());
        let short: Vec<u32> = (0..400).collect();
        let reach_short = |x: &Aside<u32, Fake>| x.tokens.iter().zip(&short).take_while(|(a, b)| a == b).count();
        let mut k = keep();
        k.set_aside((0..4000).collect(), None, Fake(10), 0.0, 0, usize::MAX);
        assert!(k.best_aside(0.0, 0, reach_short).is_none());
    }

    #[test]
    fn what_is_set_aside_fits_its_budget() {
        let mut k = keep();
        assert!(k.set_aside(vec![1, 2, 3], None, Fake(40), 0.0, 0, 100));
        assert!(k.set_aside(vec![9, 9, 9], None, Fake(40), 0.0, 0, 100));
        // A third pushes out the least recently used.
        assert!(k.set_aside(vec![7, 7, 7], None, Fake(40), 0.0, 0, 100));
        assert_eq!(k.aside_len(), 2);
        assert!(k.aside.iter().all(|a| a.tokens != vec![1, 2, 3]));
        // One bigger than the budget is not kept, and drops nothing.
        assert!(!k.set_aside(vec![5], None, Fake(500), 0.0, 0, 100));
        assert_eq!(k.aside_len(), 2);
        // A copy this one goes on from is stale.
        assert!(k.set_aside(vec![7, 7, 7, 8], None, Fake(10), 0.0, 0, 100));
        assert!(k.aside.iter().all(|a| a.tokens != vec![7, 7, 7]));
    }

    #[test]
    fn the_longest_unused_goes_first() {
        let mut k = keep();
        k.set_aside(vec![1; 300], None, Fake(10), 0.0, 0, 100);
        k.set_aside(vec![2; 300], None, Fake(10), 0.0, 0, 100);
        k.set_aside(vec![3; 300], None, Fake(10), 0.0, 0, 100);
        // Taking one up and setting it aside again makes it the newest.
        let a = take_first(&mut k);
        k.set_aside(a.tokens, None, a.state, 0.0, 0, 100);
        assert!(k.drop_oldest());
        let left: Vec<u32> = k.aside.iter().map(|a| a.tokens[0]).collect();
        assert_eq!(left, vec![3, 1]);
        assert!(k.drop_oldest() && k.drop_oldest());
        assert!(!k.drop_oldest());
    }

    #[test]
    fn points_go_aside_with_their_conversation() {
        let mut k = keep();
        for n in [300, 600, 900] {
            k.add_point(n, Fake(5), usize::MAX);
        }
        assert!(k.set_aside((0..1000).collect(), None, Fake(50), 0.0, 600, usize::MAX));
        // The cache keeps what it can still go back to; the copy has all three.
        assert_eq!(k.points.iter().map(|p| p.n).collect::<Vec<_>>(), vec![300, 600]);
        let a = take_first(&mut k);
        assert_eq!(a.points.iter().map(|p| p.n).collect::<Vec<_>>(), vec![300, 600, 900]);
        assert_eq!(a.bytes(), 50 + 15);
    }

    fn media(prompt: &str, keys: &[&str], n_past: i32) -> Media {
        Media {
            prompt: prompt.into(),
            image_keys: keys.iter().map(|k| k.to_string()).collect(),
            n_past,
            extra_cells: 100,
            body: String::new(),
            n_past_body: 0,
            complete: true,
        }
    }

    /// A conversation with pictures set aside makes stale only the copy of
    /// itself it goes on from — not the conversations without pictures (whose
    /// tokens, none here, every token list starts with), nor another one's.
    #[test]
    fn a_conversation_with_pictures_is_set_aside_beside_the_others() {
        let mut k = keep();
        assert!(k.set_aside((0..500).collect(), None, Fake(10), 0.0, 0, usize::MAX));
        assert!(k.set_aside(vec![], Some(media("a<img>what is it", &["a.png"], 400)), Fake(10), 0.0, 0, usize::MAX));
        assert!(k.set_aside(vec![], Some(media("b<img>and this", &["b.png"], 400)), Fake(10), 0.0, 0, usize::MAX));
        assert_eq!(k.aside_len(), 3);
        // `a`, a turn on: its older copy goes, the rest stay.
        assert!(k.set_aside(vec![], Some(media("a<img>what is it. red.<img>and now", &["a.png", "c.png"], 900)), Fake(10), 0.0, 0, usize::MAX));
        assert_eq!(k.aside_len(), 3);
        let prompts: Vec<_> = k.aside.iter().filter_map(|a| a.media.as_ref().map(|m| m.prompt.as_str())).collect();
        assert_eq!(prompts, vec!["b<img>and this", "a<img>what is it. red.<img>and now"]);
        // Its other pictures are another conversation's, however its text goes.
        assert!(k.set_aside(vec![], Some(media("b<img>and this, more", &["z.png"], 500)), Fake(10), 0.0, 0, usize::MAX));
        assert_eq!(k.aside_len(), 4);
        // And a conversation without pictures leaves those with them be.
        assert!(k.set_aside((0..600).collect(), None, Fake(10), 0.0, 0, usize::MAX));
        assert_eq!(k.aside_len(), 4);
        assert_eq!(k.aside.iter().filter(|a| a.media.is_some()).count(), 3);
        // What one holds is its cells, of which a prompt must take a quarter.
        let m = k.aside.iter().find(|a| a.media.is_some()).unwrap();
        assert_eq!((m.held(), m.tokens.len()), (500, 0));
        assert!(k.set_aside(vec![], Some(media("d<img>long", &["d.png"], 1900)), Fake(10), 0.0, 0, usize::MAX));
        let to = |held: usize| move |a: &Aside<u32, Fake>| if a.held() == held { 300 } else { 0 };
        assert!(k.best_aside(0.0, 0, to(500)).is_some());
        assert!(k.best_aside(0.0, 0, to(2000)).is_none());
    }

    // ---- on disk ----

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("chaty-kvstore-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    fn mem(bytes: &[u8]) -> Part {
        Part::Mem(Pages::from_bytes(bytes).unwrap())
    }

    fn bytes(p: &Part) -> Vec<u8> {
        p.open().unwrap().as_slice().to_vec()
    }

    fn pattern(n: usize, seed: u8) -> Vec<u8> {
        (0..n).map(|i| (i as u8).wrapping_mul(31).wrapping_add(seed)).collect()
    }

    /// A conversation saved — a state written in place, one copied, its
    /// points — reads back as it was, under its model's key only.
    #[test]
    fn what_is_saved_reads_back_for_the_same_model_only() {
        let root = tmp("roundtrip");
        let (model, head, point) = (pattern(300_000, 1), pattern(70_000, 2), pattern(5_000, 3));
        let pt = mem(&point);
        let tokens: Vec<u32> = (0..1000).collect();
        {
            let mut st = Store::new(root.clone(), "model-a".into(), "llama", "llama:1".into(), "m".into());
            let m = model.clone();
            let item = Item {
                tokens: &tokens,
                media: None,
                model: Src::Fill(m.len(), Box::new(move |buf: &mut [u8]| {
                    buf.copy_from_slice(&m);
                    Ok(())
                })),
                head: Some(Src::Part(&mem(&head))),
                points: vec![(512, Src::Part(&pt))],
                steer: 0.5,
                used: 7,
                tag: Some("conv-1".into()),
                at: 42,
            };
            let r = st.save(vec![item], |t| t).unwrap();
            assert_eq!((r.written, r.kept, r.left_out), (1, 0, 0));
        }
        let mut st = Store::new(root.clone(), "model-a".into(), "llama", "llama:1".into(), "m".into());
        let back = st.restore(|t| t);
        assert_eq!(back.len(), 1);
        let e = &back[0];
        assert_eq!(e.tokens, tokens);
        assert_eq!((e.steer, e.used, e.tag.as_deref(), e.at), (0.5, 7, Some("conv-1"), 42));
        // The model menu reads whose it is — for this engine build only.
        assert_eq!(kept_tags(&root, &["llama:1".into()]), vec![("m".to_string(), vec![("conv-1".to_string(), 42)])]);
        assert!(kept_tags(&root, &["llama:2".into()]).is_empty());
        assert_eq!(bytes(&e.state.model), model);
        assert_eq!(bytes(e.state.head.as_ref().unwrap()), head);
        assert_eq!(e.points.len(), 1);
        assert_eq!(e.points[0].n, 512);
        assert_eq!(bytes(&e.points[0].state.model), point);
        // On disk, it holds no memory.
        assert_eq!((e.state.byte_len(), e.state.disk_len()), (0, model.len() + head.len()));
        // Another model's load does not see it, and leaves it be.
        let mut other = Store::new(root.clone(), "model-b".into(), "llama", "llama:1".into(), "m".into());
        assert!(other.restore(|t: u32| t).is_empty());
        drop(back);
        let mut again = Store::new(root.clone(), "model-a".into(), "llama", "llama:1".into(), "m".into());
        assert_eq!(again.restore(|t: u32| t).len(), 1);
        // Another build of the engine does not read it.
        let mut newer = Store::new(root.clone(), "model-a".into(), "llama", "llama:2".into(), "m".into());
        assert!(newer.restore(|t: u32| t).is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A conversation with pictures saved reads back with what its state holds,
    /// and no tokens.
    #[test]
    fn a_conversation_with_pictures_reads_back_as_it_was() {
        let root = tmp("media");
        let state = mem(&pattern(100_000, 4));
        let m = Media { body: "a<img>what".into(), n_past_body: 300, complete: false, ..media("a<img>what is it", &["a.png|1|t"], 400) };
        {
            let mut st = Store::new(root.clone(), "k".into(), "llama", "llama:1".into(), "m".into());
            let item = Item {
                tokens: &[] as &[u32],
                media: Some(m.clone()),
                model: Src::Part(&state),
                head: None,
                points: vec![],
                steer: 0.0,
                used: 1,
                tag: Some("s".into()),
                at: 5,
            };
            assert_eq!(st.save(vec![item], |t| t).unwrap().written, 1);
        }
        let mut st = Store::new(root.clone(), "k".into(), "llama", "llama:1".into(), "m".into());
        let back = st.restore(|t: u32| t);
        assert_eq!(back.len(), 1);
        assert!(back[0].tokens.is_empty());
        assert_eq!(back[0].media.as_ref(), Some(&m));
        assert_eq!(bytes(&back[0].state.model), bytes(&state));
        // Saved again as it is, it keeps what it holds.
        let e = &back[0];
        let item = Item { tokens: &e.tokens, media: e.media.clone(), model: Src::Part(&e.state.model), head: None, points: vec![], steer: 0.0, used: 2, tag: None, at: 0 };
        assert_eq!(st.save(vec![item], |t| t).unwrap().kept, 1);
        drop(back);
        let mut again = Store::new(root.clone(), "k".into(), "llama", "llama:1".into(), "m".into());
        assert_eq!(again.restore(|t: u32| t)[0].media.as_ref(), Some(&m));
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A state changed on disk since it was written is an error, not a cache.
    #[test]
    fn a_state_changed_on_disk_is_refused() {
        let root = tmp("crc");
        let tokens: Vec<u32> = (0..10).collect();
        let mut st = Store::new(root.clone(), "k".into(), "llama", "llama:1".into(), "m".into());
        let state = mem(&pattern(200_000, 9));
        let (saved, _) = st
            .write(Item { tokens: &tokens, media: None, model: Src::Part(&state), head: None, points: vec![], steer: 0.0, used: 1, tag: None, at: 0 }, |t| t)
            .unwrap();
        let Part::Disk(r) = &saved.model else { panic!("not on disk") };
        let mut f = std::fs::OpenOptions::new().write(true).open(&r.file.path).unwrap();
        f.seek_to(r.off + 1000).unwrap();
        f.write_all(&[0xff; 8]).unwrap();
        drop(f);
        assert!(saved.model.open().is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Saved again unchanged, a conversation read back keeps its file; one
    /// set aside on disk and then let go takes its file with it.
    #[test]
    fn files_are_kept_while_named_and_go_with_their_state() {
        let root = tmp("files");
        let tokens: Vec<u32> = (0..300).collect();
        let state = mem(&pattern(100_000, 4));
        let mut st = Store::new(root.clone(), "k".into(), "llama", "llama:1".into(), "m".into());
        st.save(vec![Item { tokens: &tokens, media: None, model: Src::Part(&state), head: None, points: vec![], steer: 0.0, used: 1, tag: None, at: 0 }], |t| t).unwrap();
        let mut st = Store::new(root.clone(), "k".into(), "llama", "llama:1".into(), "m".into());
        let back = st.restore(|t: u32| t);
        let e = &back[0];
        let item = Item { tokens: &e.tokens, media: None, model: Src::Part(&e.state.model), head: None, points: vec![], steer: e.steer, used: 2, tag: None, at: 0 };
        let r = st.save(vec![item], |t| t).unwrap();
        assert_eq!((r.written, r.kept), (0, 1));
        let dir = st.dir.clone();
        let files = || std::fs::read_dir(&dir).unwrap().flatten().filter(|d| d.path().extension().is_some_and(|x| x == "kv")).count();
        assert_eq!(files(), 1);
        // Named by the manifest: dropping the state leaves the file.
        drop(back);
        assert_eq!(files(), 1);
        // Written for a conversation set aside this session, never named.
        let (written, _) =
            st.write(Item { tokens: &tokens, media: None, model: Src::Part(&state), head: None, points: vec![], steer: 0.0, used: 3, tag: None, at: 0 }, |t| t).unwrap();
        assert_eq!(files(), 2);
        drop(written);
        assert_eq!(files(), 1);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Of a conversation, the save keeps the copy used last only — the one
    /// before an edited question goes, on disk already or not — and leaves
    /// copies with no tag as they are.
    #[test]
    fn only_the_copy_of_a_conversation_used_last_is_saved() {
        let root = tmp("older");
        let (t_new, t_old): (Vec<u32>, Vec<u32>) = ((0..400).collect(), (1000..1300).collect());
        let (a_new, a_old, b, u1, u2) =
            (mem(&pattern(50_000, 1)), mem(&pattern(40_000, 2)), mem(&pattern(30_000, 3)), mem(&pattern(20_000, 4)), mem(&pattern(20_000, 5)));
        fn item<'a>(tokens: &'a [u32], state: &'a Part, used: u64, tag: Option<&str>) -> Item<'a, u32> {
            Item { tokens, media: None, model: Src::Part(state), head: None, points: vec![], steer: 0.0, used, tag: tag.map(str::to_string), at: 0 }
        }
        let key = || Store::new(root.clone(), "k".into(), "llama", "llama:1".into(), "m".into());
        let mut st = key();
        // An earlier session saved the old copy of A.
        st.save(vec![item(&t_old, &a_old, 1, Some("A"))], |t| t).unwrap();
        let mut st = key();
        let back = st.restore(|t: u32| t);
        let old_on_disk = &back[0].state.model;
        let r = st
            .save(
                vec![
                    item(&t_new, &a_new, 9, Some("A")),
                    item(&t_new, &b, 8, Some("B")),
                    item(&t_old, old_on_disk, 1, Some("A")),
                    item(&t_new, &u1, 7, None),
                    item(&t_old, &u2, 6, None),
                ],
                |t| t,
            )
            .unwrap();
        assert_eq!((r.written, r.kept, r.older), (4, 0, 1));
        drop(back);
        let saved = key().restore(|t: u32| t);
        let a: Vec<_> = saved.iter().filter(|e| e.tag.as_deref() == Some("A")).collect();
        assert_eq!(a.len(), 1);
        assert_eq!(a[0].tokens, t_new);
        assert_eq!(bytes(&a[0].state.model), pattern(50_000, 1));
        assert_eq!(saved.iter().filter(|e| e.tag.is_none()).count(), 2);
        // The old copy's file went with it.
        let files = std::fs::read_dir(&st.dir).unwrap().flatten().filter(|d| d.path().extension().is_some_and(|x| x == "kv")).count();
        assert_eq!(files, 4);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A conversation taken up from disk goes from it at once — its file and
    /// its manifest entry, the others' left as they are — and its points,
    /// read into memory first, outlive the file; the save as the engine goes
    /// writes it again.
    #[test]
    fn a_conversation_taken_up_from_disk_goes_from_it() {
        let root = tmp("letgo");
        let tokens: Vec<u32> = (0..300).collect();
        let (a, b, pa) = (mem(&pattern(70_000, 1)), mem(&pattern(70_000, 2)), mem(&pattern(9_000, 3)));
        let key = || Store::new(root.clone(), "k".into(), "llama", "llama:1".into(), "m".into());
        let mut st = key();
        st.save(
            vec![
                Item { tokens: &tokens, media: None, model: Src::Part(&a), head: None, points: vec![(120, Src::Part(&pa))], steer: 0.0, used: 2, tag: Some("A".into()), at: 0 },
                Item { tokens: &tokens, media: None, model: Src::Part(&b), head: None, points: vec![], steer: 0.0, used: 1, tag: Some("B".into()), at: 0 },
            ],
            |t| t,
        )
        .unwrap();
        let dir = st.dir.clone();
        let files = || std::fs::read_dir(&dir).unwrap().flatten().filter(|d| d.path().extension().is_some_and(|x| x == "kv")).count();
        let named = || kept_tags(&root, &["llama:1".into()]).into_iter().flat_map(|(_, t)| t).map(|(t, _)| t).collect::<Vec<_>>();
        assert_eq!((files(), named().len()), (2, 2));

        let mut st = key();
        let back = st.restore(|t: u32| t);
        let ea = back.iter().find(|e| e.tag.as_deref() == Some("A")).unwrap();
        let file = ea.state.file().cloned().unwrap();
        assert!(ea.state.model.open().is_ok());
        let point = ea.points[0].state.in_memory().unwrap();
        st.let_go(&file);
        assert_eq!(files(), 1);
        assert_eq!(named(), vec!["B".to_string()]);
        // What was read into memory is whole; the file is not there to read.
        assert_eq!(bytes(&point.model), pattern(9_000, 3));
        assert!(ea.state.model.open().is_err());
        drop(back);
        drop(file);
        assert_eq!(files(), 1);
        // The next load reads back the other only.
        let mut again = key();
        let left = again.restore(|t: u32| t);
        assert_eq!(left.iter().map(|e| e.tag.clone().unwrap()).collect::<Vec<_>>(), vec!["B".to_string()]);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A conversation deleted goes from what is kept: from a folder's
    /// manifest and its file for a model not loaded, and from what a loaded
    /// one read back, file and all; the cache, if it was the one, is kept no
    /// longer.
    #[test]
    fn a_deleted_conversation_goes_from_memory_and_disk() {
        let root = tmp("forget");
        let tokens: Vec<u32> = (0..300).collect();
        let (a, b) = (mem(&pattern(60_000, 1)), mem(&pattern(60_000, 2)));
        let item = |state, tag: &str| Item {
            tokens: &tokens,
            media: None,
            model: Src::Part(state),
            head: None,
            points: vec![],
            steer: 0.0,
            used: 1,
            tag: Some(tag.into()),
            at: 0,
        };
        let mut st = Store::new(root.clone(), "k".into(), "llama", "llama:1".into(), "m".into());
        st.save(vec![item(&a, "a"), item(&b, "b")], |t| t).unwrap();
        let dir = st.dir.clone();
        drop(st);
        let files = || std::fs::read_dir(&dir).unwrap().flatten().filter(|d| d.path().extension().is_some_and(|x| x == "kv")).count();
        assert_eq!(files(), 2);
        let gone = |t: &str| vec![t.to_string()];
        assert_eq!(forget_on_disk(&root, &gone("a")), 1);
        assert_eq!(files(), 1);
        let left = kept_tags(&root, &["llama:1".to_string()]);
        assert_eq!(left[0].1.iter().map(|(t, _)| t.as_str()).collect::<Vec<_>>(), ["b"]);
        assert_eq!(forget_on_disk(&root, &gone("a")), 0);

        let mut st = Store::new(root.clone(), "k".into(), "llama", "llama:1".into(), "m".into());
        let mut keep: Keep<u32, Saved> = Keep::default();
        for e in st.restore(|t: u32| t) {
            keep.restore(e.tokens, e.media, e.state, e.points, e.steer, e.used, e.tag, e.at);
        }
        keep.tag = Some("c".into());
        assert_eq!(keep.forget(&["x".to_string()]), 0);
        assert_eq!(files(), 1);
        assert_eq!(keep.forget(&["b".to_string(), "c".to_string()]), 2);
        assert!(keep.is_empty_aside() && keep.gone && keep.tag.is_none());
        assert_eq!(files(), 0);

        // MLX's folder: an entry's file is its id, its parts `<id>.…`.
        let mlx = root.join("mlxmodel");
        std::fs::create_dir_all(&mlx).unwrap();
        let manifest = serde_json::json!({ "format": 2, "key": "k", "engine": "mlx:1", "model": "m",
            "entries": [{ "file": "1a", "tag": "a" }, { "file": "1ab", "tag": "b" }] });
        std::fs::write(mlx.join(MANIFEST), manifest.to_string()).unwrap();
        for f in ["1a.safetensors", "1a.p0.safetensors", "1ab.safetensors", "1abc.safetensors"] {
            std::fs::write(mlx.join(f), b"x").unwrap();
        }
        assert_eq!(forget_on_disk(&root, &gone("a")), 1);
        let mut names: Vec<String> = std::fs::read_dir(&mlx).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        assert_eq!(names, ["1ab.safetensors", "1abc.safetensors", "manifest.json"]);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A conversation went on with A, then B, and now goes on with C: only
    /// what C keeps of it is kept — A's and B's go, C's folder is left be,
    /// and the other conversations they keep stay.
    #[test]
    fn a_conversation_keeps_the_cache_of_the_model_it_went_on_with_only() {
        let root = tmp("wenton");
        let tokens: Vec<u32> = (0..300).collect();
        let (x, y) = (mem(&pattern(60_000, 3)), mem(&pattern(60_000, 4)));
        let item = |state, tag: &str| Item {
            tokens: &tokens,
            media: None,
            model: Src::Part(state),
            head: None,
            points: vec![],
            steer: 0.0,
            used: 1,
            tag: Some(tag.into()),
            at: 0,
        };
        let engines = ["llama:1".to_string()];
        let mut dirs = Vec::new();
        for key in ["A", "B", "C"] {
            let mut st = Store::new(root.clone(), key.into(), "llama", engines[0].clone(), key.into());
            st.save(vec![item(&x, "x"), item(&y, "y")], |t| t).unwrap();
            assert_eq!(st.dir, folder(&root, key));
            dirs.push(st.dir.clone());
        }
        let held = |tag: &str| {
            let mut m: Vec<String> = kept_tags(&root, &engines)
                .into_iter()
                .filter(|(_, tags)| tags.iter().any(|(t, _)| t == tag))
                .map(|(m, _)| m)
                .collect();
            m.sort();
            m
        };
        assert_eq!(held("x"), ["A", "B", "C"]);
        assert_eq!(forget_on_disk_except(&root, &["x".to_string()], Some(&dirs[2])), 2);
        assert_eq!(held("x"), ["C"]);
        assert_eq!(held("y"), ["A", "B", "C"]);
        for d in &dirs[..2] {
            assert_eq!(std::fs::read_dir(d).unwrap().flatten().filter(|e| e.path().extension().is_some_and(|x| x == "kv")).count(), 1);
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Settings → Cache off, or cleared: what is set aside on disk goes, its
    /// files with it, what is set aside in memory stays; every model's
    /// folder goes but the loaded one's, which its engine deletes itself.
    #[test]
    fn off_disk_what_is_there_goes() {
        let root = tmp("diskoff");
        let tokens: Vec<u32> = (0..300).collect();
        let x = mem(&pattern(60_000, 6));
        let item = |tag: &str| Item {
            tokens: &tokens,
            media: None,
            model: Src::Part(&x),
            head: None,
            points: vec![],
            steer: 0.0,
            used: 1,
            tag: Some(tag.into()),
            at: 0,
        };
        let mut a = Store::new(root.clone(), "A".into(), "llama", "llama:1".into(), "A".into());
        a.save(vec![item("x")], |t| t).unwrap();
        let mut b = Store::new(root.clone(), "B".into(), "llama", "llama:1".into(), "B".into());
        b.save(vec![item("y")], |t| t).unwrap();
        assert!(usage(&root) >= 120_000);
        let only_manifests = tmp("diskoff-manifests");
        Store::new(only_manifests.clone(), "C".into(), "llama", "llama:1".into(), "C".into()).save(vec![], |t: u32| t).unwrap();
        assert!(std::fs::read_dir(&only_manifests).unwrap().count() > 0);
        assert_eq!(usage(&only_manifests), 0);
        let _ = std::fs::remove_dir_all(&only_manifests);

        let mut keep: Keep<u32, Saved> = Keep::default();
        for e in a.restore(|t: u32| t) {
            keep.restore(e.tokens, e.media, e.state, e.points, e.steer, e.used, e.tag, e.at);
        }
        let in_memory = Saved { model: mem(&pattern(1_000, 7)), head: None };
        assert!(keep.set_aside((0..280).rev().collect(), None, in_memory, 0.0, 0, usize::MAX));
        assert_eq!(keep.asides().len(), 2);
        assert_eq!(keep.drop_disk(), 1);
        assert_eq!(keep.asides().len(), 1);
        assert_eq!(keep.asides()[0].state.disk_len(), 0);

        clear_except(&root, Some(a.dir()));
        let left: Vec<PathBuf> = std::fs::read_dir(&root).unwrap().flatten().map(|d| d.path()).collect();
        assert_eq!(left, [a.dir().to_path_buf()]);
        clear_except(&root, None);
        assert_eq!(usage(&root), 0);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Room for one model's conversations is made by deleting the folders of
    /// the models used longest ago, and those another build saved.
    #[test]
    fn the_disk_a_folder_is_on_has_room() {
        assert!(free_disk(&tmp("free")) > 0);
        const G: u64 = 1 << 30;
        assert_eq!(share(10 * G, 2 * G, 0), 6 * G, "half of what is free, what is kept counted in");
        assert_eq!(share(10 * G, 0, 2 * G), 4 * G, "less what the other store holds");
        assert_eq!(share(6 * G, 0, 6 * G), 3 * G, "and half of it where the other has filled up");
        assert_eq!(share(400 * G, 5 * G, 5 * G), 15 * G, "20 GB between them");
        assert_eq!(other_store(Path::new("/c/kv")), Some("/c/kv-acp".into()));
        assert_eq!(other_store(Path::new("/c/kv-acp")), Some("/c/kv".into()));
        assert_eq!(other_store(Path::new("/c/elsewhere")), None);
    }

    #[test]
    fn room_is_made_from_the_models_used_longest_ago() {
        let root = tmp("room");
        let tokens: Vec<u32> = (0..10).collect();
        let state = mem(&pattern(50_000, 5));
        let save = |key: &str, engine: &str| {
            let mut st = Store::new(root.clone(), key.into(), "llama", engine.into(), "m".into());
            st.save(vec![Item { tokens: &tokens, media: None, model: Src::Part(&state), head: None, points: vec![], steer: 0.0, used: 1, tag: None, at: 0 }], |t| t).unwrap();
            st.dir.clone()
        };
        let old_build = save("a", "llama:0");
        let older = save("b", "llama:1");
        std::thread::sleep(std::time::Duration::from_millis(20));
        let newer = save("c", "llama:1");
        let me = Store::new(root.clone(), "d".into(), "llama", "llama:1".into(), "m".into());
        // Asked for nothing: only the other build's folder goes.
        me.room(0);
        assert!(!old_build.exists() && older.exists() && newer.exists());
        // Asked for more than the disk holds: the others go, the oldest first.
        me.room(u64::MAX / 4);
        assert!(!older.exists() && !newer.exists());
        let _ = std::fs::remove_dir_all(&root);
    }
}
