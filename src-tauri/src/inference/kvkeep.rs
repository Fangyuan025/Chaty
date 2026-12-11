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
//! This is the bookkeeping, the same whatever a state is; `llama.rs` takes the
//! states and puts them back.

use std::rc::Rc;

/// What a copied state weighs.
pub trait StateBytes {
    fn byte_len(&self) -> usize;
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

/// A conversation set aside: the tokens its state holds, the state, and its
/// points.
pub struct Aside<T, S> {
    pub tokens: Vec<T>,
    pub state: S,
    pub points: Vec<Point<S>>,
    /// The effort steering it was read at (`steer_alpha`): another alpha reads
    /// every token differently, so it is only resumed at the same one.
    pub steer: f32,
    used: u64,
}

impl<T, S: StateBytes> Aside<T, S> {
    pub fn bytes(&self) -> usize {
        self.state.byte_len() + points_bytes(&self.points)
    }
}

/// The most points one conversation keeps.
pub const MAX_POINTS: usize = 8;
/// A conversation is set aside only when at least this many of the tokens it
/// holds would otherwise be read again…
pub const LOSE_MIN: usize = 256;
/// …and resumed only when it gives at least this many more than the cache.
pub const GAIN_MIN: usize = 256;
/// The most the copies set aside come to (llama-server's `--cache-ram`).
pub const ASIDE_CAP: usize = 8 << 30;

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
    aside: Vec<Aside<T, S>>,
    clock: u64,
}

impl<T, S> Default for Keep<T, S> {
    fn default() -> Self {
        Self { points: Vec::new(), aside: Vec::new(), clock: 0 }
    }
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

    pub fn aside_len(&self) -> usize {
        self.aside.len()
    }

    pub fn is_empty_aside(&self) -> bool {
        self.aside.is_empty()
    }

    /// The conversation set aside that this prompt can resume furthest, if it
    /// goes `GAIN_MIN` tokens beyond `live` (how far the cache already does)
    /// and keeps at least a quarter of what was set aside — a long
    /// conversation is not taken up for the few tokens it shares with a new
    /// one. `reach` says how far one can be resumed.
    pub fn best_aside(&self, steer: f32, live: usize, reach: impl Fn(&Aside<T, S>) -> usize) -> Option<usize> {
        let mut best: Option<(usize, usize)> = None;
        for (i, a) in self.aside.iter().enumerate() {
            if a.steer != steer {
                continue;
            }
            let r = reach(a);
            if r >= live + GAIN_MIN && r * 4 >= a.tokens.len() && best.is_none_or(|(_, b)| r > b) {
                best = Some((i, r));
            }
        }
        best.map(|(i, _)| i)
    }

    pub fn take_aside(&mut self, i: usize) -> Aside<T, S> {
        self.aside.remove(i)
    }

    /// Set the live conversation aside, with its points. The live cache keeps
    /// the points it can still use, those up to `keep_upto`. Copies this one
    /// goes on from are dropped as stale; then the least recently used go
    /// until it fits in `budget`. False if it does not fit at all.
    pub fn set_aside(&mut self, tokens: Vec<T>, state: S, steer: f32, keep_upto: usize, budget: usize) -> bool {
        let points = self.points.clone();
        self.drop_points_after(keep_upto);
        self.clock += 1;
        let entry = Aside { tokens, state, points, steer, used: self.clock };
        let size = entry.bytes();
        if size > budget {
            return false;
        }
        self.aside.retain(|a| !(a.steer == entry.steer && entry.tokens.starts_with(&a.tokens)));
        while self.aside_bytes() + size > budget && self.drop_oldest() {}
        self.aside.push(entry);
        true
    }

    /// The conversation set aside longest unused goes. False if none was.
    pub fn drop_oldest(&mut self) -> bool {
        match (0..self.aside.len()).min_by_key(|&i| self.aside[i].used) {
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
        assert!(k.set_aside(a.clone(), Fake(10), 0.0, 0, usize::MAX));
        assert!(k.set_aside(b.clone(), Fake(10), 0.0, 0, usize::MAX));
        // A prompt that goes on from `a`.
        let p: Vec<u32> = (0..2100).collect();
        let reach = |x: &Aside<u32, Fake>| x.tokens.iter().zip(&p).take_while(|(a, b)| a == b).count();
        let i = k.best_aside(0.0, 0, reach).expect("a is resumed");
        assert_eq!(k.take_aside(i).tokens.len(), 2000);
        // Not when the cache already gives nearly as much…
        let mut k = keep();
        k.set_aside(a.clone(), Fake(10), 0.0, 0, usize::MAX);
        assert!(k.best_aside(0.0, 1900, reach).is_none());
        // …nor at another effort's steering, nor for a quarter of a long one.
        assert!(k.best_aside(0.5, 0, reach).is_none());
        let short: Vec<u32> = (0..400).collect();
        let reach_short = |x: &Aside<u32, Fake>| x.tokens.iter().zip(&short).take_while(|(a, b)| a == b).count();
        let mut k = keep();
        k.set_aside((0..4000).collect(), Fake(10), 0.0, 0, usize::MAX);
        assert!(k.best_aside(0.0, 0, reach_short).is_none());
    }

    #[test]
    fn what_is_set_aside_fits_its_budget() {
        let mut k = keep();
        assert!(k.set_aside(vec![1, 2, 3], Fake(40), 0.0, 0, 100));
        assert!(k.set_aside(vec![9, 9, 9], Fake(40), 0.0, 0, 100));
        // A third pushes out the least recently used.
        assert!(k.set_aside(vec![7, 7, 7], Fake(40), 0.0, 0, 100));
        assert_eq!(k.aside_len(), 2);
        assert!(k.aside.iter().all(|a| a.tokens != vec![1, 2, 3]));
        // One bigger than the budget is not kept, and drops nothing.
        assert!(!k.set_aside(vec![5], Fake(500), 0.0, 0, 100));
        assert_eq!(k.aside_len(), 2);
        // A copy this one goes on from is stale.
        assert!(k.set_aside(vec![7, 7, 7, 8], Fake(10), 0.0, 0, 100));
        assert!(k.aside.iter().all(|a| a.tokens != vec![7, 7, 7]));
    }

    #[test]
    fn the_longest_unused_goes_first() {
        let mut k = keep();
        k.set_aside(vec![1; 300], Fake(10), 0.0, 0, 100);
        k.set_aside(vec![2; 300], Fake(10), 0.0, 0, 100);
        k.set_aside(vec![3; 300], Fake(10), 0.0, 0, 100);
        // Taking one up and setting it aside again makes it the newest.
        let a = k.take_aside(0);
        k.set_aside(a.tokens, a.state, 0.0, 0, 100);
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
        assert!(k.set_aside((0..1000).collect(), Fake(50), 0.0, 600, usize::MAX));
        // The cache keeps what it can still go back to; the copy has all three.
        assert_eq!(k.points.iter().map(|p| p.n).collect::<Vec<_>>(), vec![300, 600]);
        let a = k.take_aside(0);
        assert_eq!(a.points.iter().map(|p| p.n).collect::<Vec<_>>(), vec![300, 600, 900]);
        assert_eq!(a.bytes(), 50 + 15);
    }
}
