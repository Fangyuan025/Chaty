//! Append-only application error log (owner spec, issue-#5 follow-up):
//! panics, front-end uncaught errors, and native-crash post-mortems all land
//! in one file the user can attach to a GitHub issue.
//!
//! Location: `<app-data>/logs/chaty-error.log`, size-capped by keeping the
//! newest half when it outgrows ~1 MiB.

use std::io::Write;
use std::path::PathBuf;

/// The app's data dir (same location Tauri uses for the identifier), without
/// needing an AppHandle — engine-level code (llama guard, panic hook) runs
/// before/outside Tauri state.
pub(crate) fn chaty_data_dir() -> PathBuf {
    #[cfg(windows)]
    let base = std::env::var_os("APPDATA").map(PathBuf::from);
    #[cfg(target_os = "macos")]
    let base = std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Application Support"));
    // Before Tauri starts, logs and GPU-crash markers must use the same
    // Linux data root as app.path().app_data_dir(). Ignore relative XDG paths.
    #[cfg(all(unix, not(target_os = "macos")))]
    let base = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share")));
    let dir = base.unwrap_or_else(std::env::temp_dir).join("com.chaty.desktop");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// The app's cache folder, likewise: what is in it can be had again, and no
/// backup takes it.
pub(crate) fn chaty_cache_dir() -> PathBuf {
    #[cfg(windows)]
    let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    #[cfg(target_os = "macos")]
    let base = std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Caches"));
    #[cfg(all(unix, not(target_os = "macos")))]
    let base = std::env::var_os("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".cache")));
    base.unwrap_or_else(std::env::temp_dir).join("com.chaty.desktop")
}

pub fn error_log_path() -> PathBuf {
    let dir = chaty_data_dir().join("logs");
    let _ = std::fs::create_dir_all(&dir);
    dir.join("chaty-error.log")
}

const MAX_LOG_BYTES: u64 = 1024 * 1024;

/// Keep the file bounded: over the cap, retain the newest half.
fn rotate(path: &PathBuf) {
    let Ok(meta) = std::fs::metadata(path) else { return };
    if meta.len() <= MAX_LOG_BYTES {
        return;
    }
    if let Ok(data) = std::fs::read(path) {
        let keep = data.len() / 2;
        // Cut at a line boundary so entries stay readable.
        let start = data[data.len() - keep..]
            .iter()
            .position(|b| *b == b'\n')
            .map(|i| data.len() - keep + i + 1)
            .unwrap_or(data.len() - keep);
        let _ = std::fs::write(path, &data[start..]);
    }
}

/// Append one entry to an explicit file (testable without touching the real
/// user log — the first version's tests polluted the owner's actual
/// app-data, which is exactly the sin this module records for others).
fn append_error_to(path: &PathBuf, kind: &str, detail: &str) {
    rotate(path);
    let ts = chrono::Local::now().format("%Y-%m-%d %H:%M:%S");
    let capped: String = detail.chars().take(8000).collect();
    let entry = format!(
        "[{ts}] chaty v{} {} [{kind}]\n{capped}\n---\n",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
    );
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = f.write_all(entry.as_bytes());
    }
}

/// Append one entry. Never panics, never blocks meaningfully; detail is
/// length-capped so a runaway error can't balloon the file in one write.
pub fn append_error(kind: &str, detail: &str) {
    // Unit tests must NEVER reach the real user log — three separate test
    // runs have stamped false entries into the owner's actual log through
    // code that called this transitively. Compiled out of existence in
    // `cargo test`; tests that test appending use append_error_to directly.
    #[cfg(test)]
    {
        let _ = (kind, detail);
    }
    #[cfg(not(test))]
    append_error_to(&error_log_path(), kind, detail);
}

/// Names of crash reports for OUR app in `dir` modified after `newer_than`
/// (pure + testable). macOS writes `Chaty-<date>.ips` there when a native
/// crash (Metal, the MLX sidecar, WebKit) kills the process before any
/// in-process hook can run.
fn crash_reports_in(dir: &std::path::Path, newer_than: Option<std::time::SystemTime>) -> Vec<String> {
    let Ok(rd) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut out: Vec<String> = rd
        .flatten()
        .filter(|e| {
            let name = e.file_name().to_string_lossy().to_lowercase();
            // `chaty_lib-<hash>` is cargo's name for this crate's TEST binary.
            // Its crashes are a developer's, not the app's — and sweeping them
            // stamped a probe's deliberate abort into the owner's real log as a
            // "native crash", the same test-pollution this module guards
            // against everywhere else.
            (name.starts_with("chaty") && !name.starts_with("chaty_lib"))
                && (name.ends_with(".ips") || name.ends_with(".crash"))
                && match (newer_than, e.metadata().and_then(|m| m.modified())) {
                    (Some(mark), Ok(mtime)) => mtime > mark,
                    (None, _) => true,
                    (_, Err(_)) => false,
                }
        })
        .map(|e| e.file_name().to_string_lossy().to_string())
        .collect();
    out.sort();
    out
}

/// macOS startup post-mortem: surface new crash reports into the error log
/// so an issue report can carry the real stack. Watermarked so each report
/// is mentioned once.
#[cfg(target_os = "macos")]
pub fn sweep_native_crash_reports() {
    let Some(home) = std::env::var_os("HOME") else { return };
    let dir = std::path::PathBuf::from(home).join("Library/Logs/DiagnosticReports");
    let mark = chaty_data_dir().join("logs").join("crash-sweep.mark");
    let last = std::fs::metadata(&mark).and_then(|m| m.modified()).ok();
    for name in crash_reports_in(&dir, last) {
        append_error(
            "native-crash",
            &trf!(
                "macOS 崩溃报告(提 issue 请一并附上):~/Library/Logs/DiagnosticReports/{name}",
                "macOS crash report (attach it to an issue): ~/Library/Logs/DiagnosticReports/{name}"
            ),
        );
    }
    let _ = std::fs::create_dir_all(mark.parent().unwrap());
    let _ = std::fs::write(&mark, "swept\n");
}

// ── Inflight breadcrumbs (issue #13) ────────────────────────────────────────
// Some work can take the whole process down without unwinding: an allocation
// that fails inside a native library, a GPU driver that aborts, a stack that
// overflows. No panic hook runs, no Result is ever returned, and the window
// simply vanishes. On macOS the OS at least leaves a crash report for the
// startup sweep to find; on Windows nothing is left at all, which is how
// issue #13 arrived — "闪退没有记录错误日志", an empty log after every attempt.
//
// So the risky work says what it is doing BEFORE it does it. The marker is
// removed when the work returns, by whatever route; one still on disk at the
// next startup belongs to a run that died mid-way, and it carries enough to
// name the file and the phase it died in.

fn inflight_dir_in(base: &std::path::Path) -> PathBuf {
    let dir = base.join("logs").join("inflight");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// One marker, removed on drop. Keep it alive for as long as the work runs.
pub struct Inflight {
    path: Option<PathBuf>,
}

impl Inflight {
    fn begin_at(base: &std::path::Path, kind: &str, detail: &str) -> Self {
        let safe: String = kind
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .take(40)
            .collect();
        let path = inflight_dir_in(base).join(format!("{safe}.inflight"));
        let me = Self { path: Some(path) };
        me.update(detail);
        me
    }

    /// Begin a marker for `kind`. Inert in test builds — a `cargo test` must
    /// never leave breadcrumbs in the owner's real app-data (the same sin the
    /// error log itself has been taught three times).
    pub fn begin(kind: &str, detail: &str) -> Self {
        #[cfg(test)]
        {
            let _ = (kind, detail);
            Self { path: None }
        }
        #[cfg(not(test))]
        Self::begin_at(&chaty_data_dir(), kind, detail)
    }

    /// Replace what the marker says. Called as the work moves on, so a crash
    /// report names the phase it died in rather than only the file.
    pub fn update(&self, detail: &str) {
        let Some(p) = &self.path else { return };
        let capped: String = detail.chars().take(2000).collect();
        let _ = std::fs::write(p, capped);
    }
}

impl Drop for Inflight {
    fn drop(&mut self) {
        if let Some(p) = &self.path {
            let _ = std::fs::remove_file(p);
        }
    }
}

/// Markers left behind by a previous run, as `(kind, detail)`. Pure over a
/// base dir so the state machine is testable without the real app-data.
fn take_inflight_in(base: &std::path::Path) -> Vec<(String, String)> {
    let dir = inflight_dir_in(base);
    let Ok(rd) = std::fs::read_dir(&dir) else { return Vec::new() };
    let mut out: Vec<(String, String)> = rd
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "inflight"))
        .map(|e| {
            let kind = e
                .path()
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default();
            let detail = std::fs::read_to_string(e.path()).unwrap_or_default();
            let _ = std::fs::remove_file(e.path());
            (kind, detail)
        })
        .collect();
    out.sort();
    out
}

/// Startup: report work the previous run never finished. The entry is what
/// the next issue report will be built from, so it says plainly that the
/// process died rather than leaving a reader to infer it from a gap.
pub fn sweep_inflight() {
    for (kind, detail) in take_inflight_in(&chaty_data_dir()) {
        append_error(
            "died-during",
            &trf!(
                "上一次运行在这一步中途退出(未留下崩溃可捕获的错误),提 issue 请附上本条:\n{kind}: {detail}",
                "The previous run vanished during this step — no catchable error was raised; attach this to an issue:\n{kind}: {detail}"
            ),
        );
    }
}

thread_local! {
    /// Set while a panic is EXPECTED and will be caught — a parser that
    /// asserts its way out of a file it cannot read. The log is for faults the
    /// owner should act on; a document in an unsupported encoding is not one,
    /// and a backtrace per page of a bad PDF would bury everything that is.
    static HANDLED: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Run `f` with any panic inside it kept out of the log and off stderr.
///
/// ONLY for a panic the caller catches and turns into an error — anything
/// else must still be reported. The flag is restored even when `f` unwinds,
/// which is the whole point of doing it with a guard.
pub fn handled_panic<T>(f: impl FnOnce() -> T) -> T {
    struct Restore;
    impl Drop for Restore {
        fn drop(&mut self) {
            HANDLED.with(|h| h.set(false));
        }
    }
    HANDLED.with(|h| h.set(true));
    let _restore = Restore;
    f()
}

/// Route Rust panics into the log (the default hook still prints to stderr).
pub fn install_panic_hook() {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if HANDLED.with(|h| h.get()) {
            return;
        }
        let bt = std::backtrace::Backtrace::force_capture();
        append_error("panic", &format!("{info}\n{bt}"));
        default(info);
    }));
}

/// Front-end uncaught errors / rejections report through this.
#[tauri::command]
pub fn log_app_error(kind: String, detail: String) {
    let kind: String = kind.chars().take(40).collect();
    append_error(&format!("frontend:{kind}"), &detail);
}

/// Open the log in the OS default viewer (creating it so the open succeeds).
#[tauri::command]
pub fn open_error_log() -> Result<(), String> {
    let path = error_log_path();
    if !path.exists() {
        append_error("info", "log created — no errors recorded yet");
    }
    crate::commands::open_default(&path.to_string_lossy())
}

/// Empty the log, keeping the file so the next write and the next open both
/// still work. Offered next to "open" because the log is the one place a user
/// is asked to look at and hand over: once a report has been sent, or once an
/// old problem is fixed, everything before this point is noise that makes the
/// next real entry harder to find.
#[tauri::command]
pub fn clear_error_log() -> Result<(), String> {
    let path = error_log_path();
    if !path.exists() {
        return Ok(());
    }
    std::fs::write(&path, b"")
        .map_err(|e| trf!("清空日志失败:{}", "could not clear the log: {}", e))?;
    append_error("info", "log cleared");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The crash-report scan picks OUR reports, respects the watermark, and
    /// ignores other apps' files.
    #[test]
    fn crash_report_scan_filters_and_watermarks() {
        let dir = std::env::temp_dir().join(format!("chaty-ips-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("Chaty-2026-08-05-101010.ips"), "{}").unwrap();
        std::fs::write(dir.join("chaty-2026-08-05-090909.crash"), "x").unwrap();
        std::fs::write(dir.join("Safari-2026-08-05.ips"), "{}").unwrap();
        // A cargo test binary of this crate: not the app, never the app's log.
        std::fs::write(dir.join("chaty_lib-1b69b284be1a0ec0-2026-09-10-123310.ips"), "{}").unwrap();
        let all = crash_reports_in(&dir, None);
        assert_eq!(all.len(), 2, "ours only, and not the test binary's: {all:?}");
        assert!(all.iter().all(|n| n.to_lowercase().starts_with("chaty")));
        // Watermark in the future → nothing new.
        let future = std::time::SystemTime::now() + std::time::Duration::from_secs(3600);
        assert!(crash_reports_in(&dir, Some(future)).is_empty());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A breadcrumb survives the run that wrote it and is reported exactly
    /// once — the whole point being a crash that leaves nothing else behind.
    #[test]
    fn inflight_survives_a_death_and_is_swept_once() {
        let base = std::env::temp_dir().join(format!("chaty-inflight-{}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();

        // A run that finishes cleans up after itself, however it returns.
        {
            let _crumb = Inflight::begin_at(&base, "kb-index", "notes.pdf");
        }
        assert!(take_inflight_in(&base).is_empty(), "a completed step leaves nothing");

        // A run that dies cannot drop its guard — leak it to model that.
        let crumb = Inflight::begin_at(&base, "kb-index", "book.pdf, 12 MB");
        crumb.update("book.pdf, 12 MB — embedding chunk 240/1500");
        std::mem::forget(crumb);

        let found = take_inflight_in(&base);
        assert_eq!(found.len(), 1, "the marker outlives the process: {found:?}");
        assert_eq!(found[0].0, "kb-index");
        assert!(found[0].1.contains("240/1500"), "carries the phase: {:?}", found[0].1);
        assert!(
            take_inflight_in(&base).is_empty(),
            "swept once — a second start must not re-report it"
        );
        std::fs::remove_dir_all(&base).ok();
    }

    /// Entries append with a HUMAN-readable timestamp + separator, rotation
    /// keeps the file bounded — and the test writes ONLY to its own temp
    /// file, never the user's real log (the first version polluted it).
    #[test]
    fn append_and_rotate() {
        let dir = std::env::temp_dir().join(format!("chaty-errlog-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("chaty-error.log");
        append_error_to(&path, "test-kind", "hello 错误 world");
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("[test-kind]"));
        assert!(text.contains("hello 错误 world"));
        // Timestamp is human-readable local time, not raw unix seconds.
        assert!(
            regex::Regex::new(r"\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\]").unwrap().is_match(&text),
            "timestamp must be YYYY-MM-DD HH:MM:SS, got:\n{text}"
        );
        assert!(!text.contains("[unix:"), "raw unix timestamps are user-hostile");

        // Force a rotation with a big synthetic tail.
        let big = "x".repeat(600_000);
        append_error_to(&path, "bulk1", &big);
        append_error_to(&path, "bulk2", &big);
        append_error_to(&path, "marker-final", "the newest entry survives");
        let len = std::fs::metadata(&path).unwrap().len();
        assert!(len < MAX_LOG_BYTES + 700_000, "rotation must bound the file, got {len}");
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("marker-final"), "newest entries must survive rotation");
        std::fs::remove_dir_all(&dir).ok();
    }
}
