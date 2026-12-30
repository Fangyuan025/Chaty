//! One large file, over a connection that breaks.
//!
//! What has come is kept in a `.part` beside the file's place, with a note of
//! which file it is a part of. The connection lost — the Wi-Fi changed, the
//! lid closed — the rest is asked for a moment later, and where that goes on
//! failing, by the next download of the same file, whenever that is. A model
//! is many gigabytes: one dropped connection used to mean all of them again.

use std::collections::BTreeSet;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use reqwest::header::{CONTENT_RANGE, ETAG, LOCATION, RANGE};
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};

/// Milliseconds before each new try, once something has come: four minutes of
/// them, enough for a router to start again. They begin anew with every byte.
const WAITS: &[u64] = if cfg!(test) { &[5, 5, 5] } else { &[1000, 2000, 4000, 8000, 15000, 30000, 30000, 30000, 60000, 60000] };
/// And where nothing has: there may be no connection at all, and that should
/// be said soon — or another place is to be tried. Not again after `SLOW`: a
/// host that is blocked lets every try run into its timeout.
const FIRST_WAITS: &[u64] = if cfg!(test) { &[5] } else { &[700, 2000] };
const SLOW: Duration = Duration::from_secs(10);
/// How often a stop is looked for while nothing arrives.
const TICK: Duration = Duration::from_millis(150);

/// Why a file did not come.
#[derive(Debug)]
pub(crate) enum Halt {
    Cancelled,
    /// The server's answer, where asking again would bring the same.
    Status(StatusCode),
    /// No connection, or none that lasted; `have` bytes are kept.
    Line { have: u64, timed_out: bool },
    /// The disk; in the window's language.
    Failed(String),
}

impl Halt {
    /// What to tell the user, in the window's language.
    pub(crate) fn words(&self) -> String {
        match self {
            Halt::Cancelled => crate::download::CANCELLED.into(),
            Halt::Status(s) => trf!("下载失败:HTTP {s}", "download failed: HTTP {s}"),
            Halt::Failed(m) => m.clone(),
            Halt::Line { have: 0, .. } => {
                trf!("连不上下载服务器，请检查网络后再试。", "Could not reach the download server. Check the connection and try again.")
            }
            Halt::Line { have, .. } => trf!(
                "网络断了，重连几次都没有成功。已下载的 {} 还在，再次下载会接着下。",
                "The connection was lost and did not come back. The {} already here is kept: download it again to go on from there.",
                size(*have)
            ),
        }
    }
}

/// What there is to show while it does.
pub(crate) enum Said {
    At { done: u64, total: u64 },
    /// The connection is gone, and is being tried again.
    Waiting,
}

/// Which file a `.part` is a part of.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
struct Mark {
    etag: String,
    total: u64,
}

enum Broke {
    Halt(Halt),
    /// The connection: worth another try.
    Line { timed_out: bool },
    /// The file is another one by now: from the start, at once.
    Changed,
}

fn beside(dest: &Path, end: &str) -> PathBuf {
    let mut name = dest.file_name().unwrap_or_default().to_os_string();
    name.push(end);
    dest.with_file_name(name)
}

/// Where a file is kept until all of it is there.
pub(crate) fn part_of(dest: &Path) -> PathBuf {
    beside(dest, ".part")
}

fn mark_of(dest: &Path) -> PathBuf {
    beside(dest, ".part.of")
}

/// How much of `dest` is here from before, and of which file.
fn kept(dest: &Path) -> Option<(u64, Mark)> {
    let mark: Mark = serde_json::from_slice(&std::fs::read(mark_of(dest)).ok()?).ok()?;
    let have = std::fs::metadata(part_of(dest)).ok()?.len();
    (have > 0 && have <= mark.total).then_some((have, mark))
}

/// Bytes of `dest` that need not be fetched: all of it, or what was kept.
pub(crate) fn present(dest: &Path) -> u64 {
    std::fs::metadata(dest).map(|m| m.len()).unwrap_or(0).max(kept(dest).map_or(0, |(n, _)| n))
}

/// Where something is being brought to now.
static BUSY: Mutex<BTreeSet<PathBuf>> = Mutex::new(BTreeSet::new());

/// A place held by the download that brings something there.
pub(crate) struct Place(PathBuf);

impl Drop for Place {
    fn drop(&mut self) {
        BUSY.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.0);
    }
}

/// One name for `dest`, however its folder is reached.
fn place_of(dest: &Path) -> PathBuf {
    match (dest.parent().and_then(|d| d.canonicalize().ok()), dest.file_name()) {
        (Some(dir), Some(name)) => dir.join(name),
        _ => dest.to_path_buf(),
    }
}

pub(crate) fn being_fetched(dest: &Path) -> bool {
    BUSY.lock().unwrap_or_else(|e| e.into_inner()).contains(&place_of(dest))
}

/// Hold `dest`, once whoever is bringing something there has. Two builds of a
/// model have one vision encoder between them: fetched at the same time, both
/// wrote into its one `.part`. None: stopped while waiting.
pub(crate) async fn hold(dest: &Path, cancel: &AtomicBool) -> Option<Place> {
    let at = place_of(dest);
    loop {
        if cancel.load(Ordering::SeqCst) {
            return None;
        }
        if BUSY.lock().unwrap_or_else(|e| e.into_inner()).insert(at.clone()) {
            return Some(Place(at));
        }
        tokio::time::sleep(TICK).await;
    }
}

/// Take away what has come of `dest`.
pub(crate) fn drop_part(dest: &Path) {
    let _ = std::fs::remove_file(part_of(dest));
    let _ = std::fs::remove_file(mark_of(dest));
}

/// Unfinished files of ours nobody has gone on with for a week, in `dir`.
pub(crate) fn drop_old_parts_in(dir: &Path) {
    const WEEK: Duration = Duration::from_secs(7 * 24 * 3600);
    let old = |p: &Path| std::fs::metadata(p).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|a| a > WEEK);
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if let Some(of) = name.strip_suffix(".part.of") {
            let dest = dir.join(of);
            if old(&part_of(&dest)) || !part_of(&dest).exists() {
                drop_part(&dest);
            }
        }
    }
}

/// Bytes, as the window writes them.
fn size(n: u64) -> String {
    if n >= 1_000_000_000 {
        format!("{:.1} GB", n as f64 / 1e9)
    } else {
        format!("{} MB", (n as f64 / 1e6).ceil())
    }
}

/// Bytes free where `dir` is, with what the system would clear away for them;
/// None where it cannot be told.
fn free_at(dir: &Path) -> Option<u64> {
    let mut at = dir;
    while !at.exists() {
        at = at.parent()?;
    }
    // A models folder can be a link to another disk. Not on Windows, where
    // the answer (\\?\C:\…) starts with no disk's name.
    #[cfg(unix)]
    let at = at.canonicalize().ok()?;
    #[cfg(not(unix))]
    let at = std::path::absolute(at).ok()?;
    let disks = sysinfo::Disks::new_with_refreshed_list();
    let told = disks
        .iter()
        .filter(|d| at.starts_with(d.mount_point()))
        .max_by_key(|d| d.mount_point().as_os_str().len())
        .map_or(0, |d| d.available_space());
    Some(told.max(crate::inference::kvkeep::free_disk(&at))).filter(|n| *n > 0)
}

fn no_room(need: u64, free: u64) -> String {
    trf!(
        "磁盘空间不够：还要下载 {}，这块磁盘只剩 {}。腾出空间后再下载。",
        "Not enough disk space: {} still to download, and this disk has {} free. Make some room, then download it again.",
        size(need),
        size(free)
    )
}

/// Is there room for `need` more bytes in `dir`? Asked before the first of
/// them: a download that did not fit filled the disk, and then failed.
pub(crate) fn room_for(dir: &Path, need: u64) -> Result<(), String> {
    match free_at(dir) {
        Some(free) if free < need => Err(no_room(need, free)),
        _ => Ok(()),
    }
}

fn write_failed(e: &std::io::Error, dir: &Path, need: u64) -> String {
    if e.kind() == std::io::ErrorKind::StorageFull {
        return no_room(need, free_at(dir).unwrap_or(0));
    }
    trf!("无法写入下载的文件:{e}", "could not write the download: {e}")
}

/// Wait for `f`, or for a stop.
async fn or_stop<T>(f: impl std::future::Future<Output = T>, cancel: &AtomicBool) -> Result<T, Broke> {
    tokio::pin!(f);
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err(Broke::Halt(Halt::Cancelled));
        }
        tokio::select! {
            biased;
            r = &mut f => return Ok(r),
            _ = tokio::time::sleep(TICK) => {}
        }
    }
}

/// "bytes 100-199/200": where it starts, and how much there is in all.
fn range_of(resp: &reqwest::Response) -> Option<(u64, u64)> {
    let said = resp.headers().get(CONTENT_RANGE)?.to_str().ok()?.strip_prefix("bytes ")?;
    let (span, total) = said.split_once('/')?;
    Some((span.split_once('-')?.0.parse().ok()?, total.parse().ok()?))
}

fn lost(e: reqwest::Error) -> Broke {
    Broke::Line { timed_out: e.is_timeout() }
}

fn passing(s: StatusCode) -> bool {
    s.is_server_error() || matches!(s.as_u16(), 408 | 425 | 429)
}

/// One go at it, from where the last one ended.
async fn once(
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    cancel: &AtomicBool,
    say: &mut (dyn FnMut(Said) + Send),
) -> Result<u64, Broke> {
    let before = kept(dest);
    if let Some((have, mark)) = &before {
        if *have == mark.total {
            return Ok(*have);
        }
    }
    let have = before.as_ref().map_or(0, |(n, _)| *n);
    let mut req = client.get(url);
    if have > 0 {
        req = req.header(RANGE, format!("bytes={have}-"));
    }
    let mut resp = or_stop(req.send(), cancel).await?.map_err(lost)?;
    let etag = resp.headers().get(ETAG).and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
    let (mut done, total) = match resp.status() {
        // The rest of the same file? Hugging Face's CDN does not heed If-Range,
        // and sends the range of whatever is there now: its answer says which.
        StatusCode::PARTIAL_CONTENT if have > 0 => match (&before, range_of(&resp)) {
            (Some((_, m)), Some((from, all))) if from == have && all == m.total && etag == m.etag => (have, all),
            _ => {
                drop_part(dest);
                return Err(Broke::Changed);
            }
        },
        StatusCode::RANGE_NOT_SATISFIABLE if have > 0 => {
            drop_part(dest);
            return Err(Broke::Changed);
        }
        StatusCode::OK => (0, resp.content_length().unwrap_or(0)),
        s if passing(s) => return Err(Broke::Line { timed_out: false }),
        s => return Err(Broke::Halt(Halt::Status(s))),
    };
    let failed = |m: String| Broke::Halt(Halt::Failed(m));
    let dir = dest.parent().unwrap_or(Path::new("."));
    room_for(dir, total.saturating_sub(done)).map_err(failed)?;
    let part = part_of(dest);
    let mut file = if done > 0 {
        std::fs::OpenOptions::new().append(true).open(&part)
    } else {
        let _ = std::fs::remove_file(mark_of(dest));
        std::fs::File::create(&part)
    }
    .map_err(|e| failed(write_failed(&e, dir, total)))?;
    if done == 0 && total > 0 && !etag.is_empty() {
        let _ = std::fs::write(mark_of(dest), serde_json::to_vec(&Mark { etag, total }).unwrap_or_default());
    }
    say(Said::At { done, total });
    let mut last = Instant::now();
    loop {
        let Some(chunk) = or_stop(resp.chunk(), cancel).await?.map_err(lost)? else { break };
        file.write_all(&chunk).map_err(|e| failed(write_failed(&e, dir, total.saturating_sub(done))))?;
        done += chunk.len() as u64;
        if last.elapsed().as_millis() >= 200 {
            say(Said::At { done, total });
            last = Instant::now();
        }
    }
    file.flush().map_err(|e| failed(write_failed(&e, dir, 0)))?;
    if total > 0 && done != total {
        return Err(Broke::Line { timed_out: false });
    }
    say(Said::At { done, total });
    Ok(done)
}

/// Bring `url` to `dest`, whose folder is there; its size comes back. Stopped,
/// what had come is taken away; failed, it stays for the next time — if it can
/// be gone on with then.
pub(crate) async fn fetch(
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    cancel: &AtomicBool,
    say: &mut (dyn FnMut(Said) + Send),
) -> Result<u64, Halt> {
    let (mut fails, mut changes) = (0, 0);
    let mut came = kept(dest).is_some();
    let began = Instant::now();
    loop {
        let had = kept(dest).map_or(0, |(n, _)| n);
        let halt = match once(client, url, dest, cancel, say).await {
            Ok(n) => match std::fs::rename(part_of(dest), dest) {
                Ok(()) => {
                    let _ = std::fs::remove_file(mark_of(dest));
                    return Ok(n);
                }
                Err(e) => Halt::Failed(write_failed(&e, dest, 0)),
            },
            Err(Broke::Halt(h)) => h,
            Err(Broke::Changed) if changes < 3 => {
                changes += 1;
                continue;
            }
            Err(Broke::Changed) => Halt::Line { have: 0, timed_out: false },
            Err(Broke::Line { timed_out }) => {
                let have = kept(dest).map_or(0, |(n, _)| n);
                if have > had {
                    came = true;
                    fails = 0;
                }
                let waits = if came { WAITS } else { FIRST_WAITS };
                match waits.get(fails).filter(|_| came || began.elapsed() < SLOW) {
                    Some(ms) => {
                        fails += 1;
                        say(Said::Waiting);
                        match or_stop(tokio::time::sleep(Duration::from_millis(*ms)), cancel).await {
                            Ok(()) => continue,
                            Err(_) => Halt::Cancelled,
                        }
                    }
                    None => Halt::Line { have, timed_out },
                }
            }
        };
        if matches!(halt, Halt::Cancelled) || kept(dest).is_none() {
            drop_part(dest);
        }
        return Err(halt);
    }
}

/// Is `dest` what `url` would bring? Hugging Face names a large file by its
/// SHA-256 before it sends it anywhere: a vision encoder that came with
/// another build of the same model need not come again.
pub(crate) async fn here_already(ua: &str, url: &str, dest: &Path) -> Option<u64> {
    let len = std::fs::metadata(dest).ok().filter(|m| m.is_file())?.len();
    let client = reqwest::Client::builder()
        .user_agent(ua)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .ok()?;
    let mut at = reqwest::Url::parse(url).ok()?;
    for _ in 0..4 {
        let resp = client.head(at.clone()).send().await.ok()?;
        let said = |k: &str| resp.headers().get(k).and_then(|v| v.to_str().ok()).map(|v| v.trim_matches('"').to_string());
        if let (Some(sha), Some(size)) = (said("x-linked-etag"), said("x-linked-size")) {
            if sha.len() != 64 || size.parse() != Ok(len) {
                return None;
            }
            let file = dest.to_path_buf();
            let ours = tokio::task::spawn_blocking(move || crate::runtimes::sha256_of(&file)).await.ok()?.ok()?;
            return ours.eq_ignore_ascii_case(&sha).then_some(len);
        }
        at = at.join(resp.headers().get(LOCATION)?.to_str().ok()?).ok()?;
    }
    None
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::Read;
    use std::sync::{Arc, Mutex};

    /// What a server does with one connection.
    #[derive(Clone)]
    pub(crate) enum Does {
        /// Send this many bytes of what was asked for, then hang up.
        Cut(usize),
        /// Send all of it.
        All,
        /// Another file from now on, sent whole.
        Changed(Vec<u8>, &'static str),
        /// This status and no body.
        Say(&'static str),
        /// Nothing at all, for as long as it is waited for.
        Hang,
    }

    /// A server of one file that heeds ranges, one connection per entry; the
    /// `Range` of every request is kept.
    pub(crate) fn serve(body: Vec<u8>, does: Vec<Does>) -> (String, Arc<Mutex<Vec<String>>>) {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/m.gguf", l.local_addr().unwrap());
        let asked = Arc::new(Mutex::new(Vec::new()));
        let seen = asked.clone();
        std::thread::spawn(move || {
            let (mut body, mut etag) = (body, "\"one\"");
            for d in does {
                let Ok((mut s, _)) = l.accept() else { return };
                let mut buf = Vec::new();
                let mut b = [0u8; 1024];
                while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
                    match s.read(&mut b) {
                        Ok(n) if n > 0 => buf.extend_from_slice(&b[..n]),
                        _ => break,
                    }
                }
                let head = String::from_utf8_lossy(&buf).to_lowercase();
                let range = head.lines().find_map(|l| l.strip_prefix("range: ")).unwrap_or("").to_string();
                seen.lock().unwrap().push(range.clone());
                if let Does::Changed(b, e) = &d {
                    (body, etag) = (b.clone(), e);
                }
                match d {
                    Does::Say(status) => {
                        let _ = s.write_all(format!("HTTP/1.1 {status}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n").as_bytes());
                    }
                    Does::Hang => {
                        std::thread::sleep(Duration::from_secs(20));
                    }
                    _ => {
                        let from: usize = range.strip_prefix("bytes=").and_then(|r| r.trim_end_matches('-').parse().ok()).unwrap_or(0);
                        let status = if range.is_empty() { "200 OK" } else { "206 Partial Content" };
                        let span = if range.is_empty() {
                            String::new()
                        } else {
                            format!("content-range: bytes {from}-{}/{}\r\n", body.len() - 1, body.len())
                        };
                        let out = &body[from.min(body.len())..];
                        let _ = s.write_all(
                            format!("HTTP/1.1 {status}\r\n{span}etag: {etag}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", out.len()).as_bytes(),
                        );
                        let n = if let Does::Cut(n) = d { n.min(out.len()) } else { out.len() };
                        let _ = s.write_all(&out[..n]);
                    }
                }
            }
        });
        (url, asked)
    }

    fn file(n: u32) -> Vec<u8> {
        (0..n).flat_map(|i| i.to_le_bytes()).collect()
    }

    fn dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("chaty-fetch-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    async fn go(url: &str, dest: &Path, cancel: &AtomicBool) -> (Result<u64, Halt>, Vec<String>) {
        let mut said = Vec::new();
        let client = crate::http::download_client("test").unwrap();
        let r = fetch(&client, url, dest, cancel, &mut |s| {
            said.push(match s {
                Said::At { done, total } => format!("{done}/{total}"),
                Said::Waiting => "waiting".into(),
            })
        })
        .await;
        (r, said)
    }

    #[tokio::test]
    async fn goes_on_from_where_the_line_broke() {
        let d = dir("line");
        let dest = d.join("m.gguf");
        let body = file(50_000);
        let (url, asked) = serve(body.clone(), vec![Does::Cut(70_000), Does::Say("503 Service Unavailable"), Does::Cut(30_000), Does::All]);
        let (r, said) = go(&url, &dest, &AtomicBool::new(false)).await;
        assert_eq!(r.unwrap(), 200_000);
        assert_eq!(std::fs::read(&dest).unwrap(), body);
        let asked = asked.lock().unwrap();
        assert_eq!(asked[0], "");
        assert!(asked[1..].iter().all(|r| r.starts_with("bytes=") && r != "bytes=0-"), "{asked:?}");
        assert_eq!(said.iter().filter(|s| *s == "waiting").count(), 3);
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 1, "nothing beside it");
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[tokio::test]
    async fn keeps_what_came_for_the_next_time_and_says_so() {
        let d = dir("next");
        let dest = d.join("m.gguf");
        let body = file(50_000);
        // Cut once, and then no server at all.
        let (url, _) = serve(body.clone(), vec![Does::Cut(120_000)]);
        let (r, _) = go(&url, &dest, &AtomicBool::new(false)).await;
        let Err(h @ Halt::Line { .. }) = r else { panic!("{r:?}") };
        let m = h.words();
        assert!(m.contains("还在") || m.contains("is kept"), "{m}");
        assert!(!dest.exists());
        let had = present(&dest);
        assert!(had > 0 && had < 200_000);
        // Another day: the rest only.
        let (url, asked) = serve(body.clone(), vec![Does::All]);
        let (r, said) = go(&url, &dest, &AtomicBool::new(false)).await;
        assert_eq!(r.unwrap(), 200_000);
        assert_eq!(asked.lock().unwrap()[0], format!("bytes={had}-"));
        assert_eq!(said[0], format!("{had}/200000"), "it shows how far it was from the first");
        assert_eq!(std::fs::read(&dest).unwrap(), body);
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[tokio::test]
    async fn a_file_that_changed_meanwhile_comes_whole() {
        let d = dir("changed");
        let dest = d.join("m.gguf");
        let new: Vec<u8> = file(50_000).into_iter().rev().collect();
        let (url, asked) = serve(file(50_000), vec![Does::Cut(90_000), Does::Changed(new.clone(), "\"two\""), Does::All]);
        let (r, _) = go(&url, &dest, &AtomicBool::new(false)).await;
        assert_eq!(r.unwrap(), 200_000);
        assert_eq!(std::fs::read(&dest).unwrap(), new);
        assert_eq!(asked.lock().unwrap()[2], "", "from the start");
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[tokio::test]
    async fn stops_at_once_and_leaves_nothing() {
        let d = dir("stop");
        let dest = d.join("m.gguf");
        let (url, _) = serve(file(50_000), vec![Does::Cut(90_000), Does::Hang]);
        let cancel = Arc::new(AtomicBool::new(false));
        let c = cancel.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(600)).await;
            c.store(true, Ordering::SeqCst);
        });
        let t = Instant::now();
        let (r, _) = go(&url, &dest, &cancel).await;
        assert!(matches!(r, Err(Halt::Cancelled)));
        assert!(t.elapsed() < Duration::from_secs(2), "a server that says nothing held the stop up");
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 0);
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[tokio::test]
    async fn says_soon_that_there_is_no_connection_and_passes_a_refusal_on() {
        let d = dir("none");
        let dest = d.join("m.gguf");
        let (r, _) = go("http://127.0.0.1:9/m.gguf", &dest, &AtomicBool::new(false)).await;
        assert!(matches!(r, Err(Halt::Line { have: 0, .. })));
        let (url, asked) = serve(vec![], vec![Does::Say("404 Not Found"), Does::All]);
        let (r, _) = go(&url, &dest, &AtomicBool::new(false)).await;
        assert!(matches!(r, Err(Halt::Status(StatusCode::NOT_FOUND))));
        assert_eq!(asked.lock().unwrap().len(), 1);
        std::fs::remove_dir_all(&d).unwrap();
    }

    /// Two builds of a model, one vision encoder: the second waits for the
    /// first, and is stopped while it does.
    #[tokio::test]
    async fn one_place_is_fetched_to_by_one_at_a_time() {
        let d = dir("place");
        let dest = d.join("mmproj-F16.gguf");
        let (go_on, stop) = (AtomicBool::new(false), AtomicBool::new(true));
        let first = hold(&dest, &go_on).await.unwrap();
        assert!(being_fetched(&dest) && being_fetched(&d.join(".").join("mmproj-F16.gguf")));
        assert!(!being_fetched(&d.join("m.gguf")));
        assert!(hold(&dest, &stop).await.is_none());
        assert!(tokio::time::timeout(Duration::from_millis(400), hold(&dest, &go_on)).await.is_err(), "it waits");
        drop(first);
        let second = tokio::time::timeout(Duration::from_secs(2), hold(&dest, &go_on)).await.unwrap();
        assert!(second.is_some() && being_fetched(&dest));
        drop(second);
        assert!(!being_fetched(&dest));
        std::fs::remove_dir_all(&d).unwrap();
    }

    /// A server that never says which file it sends: what came of one cannot
    /// be gone on with, and is not left behind. And one that changes its mind
    /// with every answer is not asked for ever.
    #[tokio::test]
    async fn what_cannot_be_gone_on_with_does_not_stay() {
        let d = dir("nameless");
        let dest = d.join("m.gguf");
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/m.gguf", l.local_addr().unwrap());
        std::thread::spawn(move || {
            let (mut s, _) = l.accept().unwrap();
            let _ = s.read(&mut [0u8; 2048]);
            let _ = s.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 5000\r\nconnection: close\r\n\r\nabc");
        });
        let (r, _) = go(&url, &dest, &AtomicBool::new(false)).await;
        assert!(matches!(r, Err(Halt::Line { have: 0, .. })), "{r:?}");
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 0);

        let body = file(50_000);
        let turn = |n: usize, e: &'static str| [Does::Changed(file(50_000 + n as u32), e), Does::Cut(1000)];
        let does = [vec![Does::Cut(90_000)], (0..9).flat_map(|n| turn(n, ["\"a\"", "\"b\""][n % 2])).collect()].concat();
        let (url, asked) = serve(body, does);
        let _ = go(&url, &dest, &AtomicBool::new(false)).await;
        assert!(asked.lock().unwrap().len() < 19);
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn looks_for_room_before_it_begins() {
        let d = dir("room");
        assert!(free_at(&d).unwrap() > 0);
        assert!(room_for(&d.join("not/there/yet"), 1000).is_ok());
        let e = room_for(&d, u64::MAX / 4).unwrap_err();
        assert!(e.contains("GB"), "{e}");
        assert_eq!([size(12_345_678_901), size(3_400_000)], ["12.3 GB", "4 MB"]);
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn clears_away_what_nobody_goes_on_with() {
        let d = dir("old");
        let put = |n: &str| std::fs::write(d.join(n), "x").unwrap();
        for n in ["a.gguf.part", "a.gguf.part.of", "b.gguf.part", "b.gguf.part.of", "theirs.gguf.part", "m.gguf"] {
            put(n);
        }
        let old = std::time::SystemTime::now() - Duration::from_secs(8 * 24 * 3600);
        std::fs::File::options().write(true).open(d.join("a.gguf.part")).unwrap().set_modified(old).unwrap();
        std::fs::File::options().write(true).open(d.join("theirs.gguf.part")).unwrap().set_modified(old).unwrap();
        drop_old_parts_in(&d);
        let mut names: Vec<String> = std::fs::read_dir(&d).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        assert_eq!(names, ["b.gguf.part", "b.gguf.part.of", "m.gguf", "theirs.gguf.part"], "another program's stays");
        std::fs::remove_dir_all(&d).unwrap();
    }
}
