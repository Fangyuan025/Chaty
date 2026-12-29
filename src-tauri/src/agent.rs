//! Agentic coding tools — the "Code" mode's hands: file read/write/edit, dir
//! listing, glob, content grep, and a sandboxed bash. Everything is confined to
//! a single **workspace** directory the user chooses; paths that try to escape
//! (absolute or `..`) are rejected. On macOS, bash additionally runs under an
//! `sandbox-exec` (seatbelt) profile that only permits writes inside the
//! workspace (+ temp) — a real kernel sandbox. Approval/bypass is enforced by
//! the frontend before these commands are ever invoked.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use crate::hostenv::HostEnv;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;

/// Keep Windows console children invisible: a GUI-subsystem app spawning a
/// console process (cmd, taskkill, python …) pops a black console window for
/// every call without CREATE_NO_WINDOW. No-op elsewhere.
pub(crate) fn hide_console(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// The active workspace root (absolute, canonicalized). `None` until the user
/// opens a folder for the coding session.
static WORKSPACE: Mutex<Option<PathBuf>> = Mutex::new(None);

/// The one language the backend speaks — model-visible tool output, and every
/// error and message the user reads. Historically every string carried both
/// languages ("已写入 … (wrote …)"), which taxes small local models with
/// tokens on every single step; now each renders in ONE language: the UI's,
/// set by the frontend from before its first paint and kept on disk for what
/// is said before the window exists. Default Zh keeps the existing
/// Chinese-asserting tests (and old frontends that never call set_lang) green.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Lang {
    Zh,
    En,
}
static LANG: Mutex<Lang> = Mutex::new(Lang::Zh);

/// The app's UI language, from the frontend: used now and kept for the next
/// launch. Only the app saves it — a bench driving the headless binary in
/// another language must not change what the owner's app starts in.
#[tauri::command]
pub fn agent_set_lang(lang: String) {
    let next = set_lang(&lang);
    #[cfg(not(test))]
    {
        let path = lang_file();
        let word = if next == Lang::En { "en" } else { "zh" };
        if std::fs::read_to_string(&path).ok().as_deref() != Some(word) {
            let _ = std::fs::write(&path, word);
        }
    }
    #[cfg(test)]
    let _ = next;
}

/// Switch the language for this process only.
pub fn set_lang(lang: &str) -> Lang {
    let next = if lang == "en" { Lang::En } else { Lang::Zh };
    *LANG.lock().unwrap() = next;
    next
}

fn lang_file() -> PathBuf {
    crate::errlog::chaty_data_dir().join("ui-lang")
}

/// At launch, before the window: the language the UI was last in — what a
/// dialog or an error at startup is written in. A first launch has none yet
/// and gets the UI's own default, English.
pub fn load_saved_lang() {
    let saved = std::fs::read_to_string(lang_file()).unwrap_or_default();
    *LANG.lock().unwrap() = if saved.trim() == "zh" { Lang::Zh } else { Lang::En };
}

/// Hashline anchor mode: read_file prefixes every line with `N:hh→` and the
/// edit_lines tool becomes the documented editor (exact-string edit_file stays
/// executable as a fallback). Off by default; flipped per session by the
/// frontend, or by the CHATY_EDIT_ANCHORS env var (bench A/B, headless boot).
static EDIT_ANCHORS: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
pub fn agent_set_edit_anchors(on: bool) {
    EDIT_ANCHORS.store(on, std::sync::atomic::Ordering::Relaxed);
}

pub(crate) fn anchors_on() -> bool {
    EDIT_ANCHORS.load(std::sync::atomic::Ordering::Relaxed)
}

/// Pick the session-language variant of a model-visible string.
pub(crate) fn tr(zh: &str, en: &str) -> String {
    match *LANG.lock().unwrap() {
        Lang::Zh => zh.to_string(),
        Lang::En => en.to_string(),
    }
}

/// `tr` for format-heavy call sites: `trf!("已写入 {}", "wrote {}", path)`.
/// Crate-wide: browser.rs used to keep an identical copy under another name.
macro_rules! trf {
    ($zh:literal, $en:literal $(, $arg:expr)* $(,)?) => {
        if crate::agent::lang_is_en() {
            format!($en $(, $arg)*)
        } else {
            format!($zh $(, $arg)*)
        }
    };
}

/// What went wrong with a file, in the language of the interface. The system's
/// own words are English in every one, and end in a number: "读取失败: No such
/// file or directory (os error 2)".
pub(crate) fn io_said(e: std::io::Error) -> String {
    use std::io::ErrorKind as K;
    // macOS keeps a folder from an app with this one, and does not say where
    // it is allowed.
    if cfg!(target_os = "macos") && e.raw_os_error() == Some(1) {
        return tr(
            "系统不允许访问（可在 系统设置 → 隐私与安全性 → 文件与文件夹 中允许）",
            "the system does not allow it (System Settings → Privacy & Security → Files and Folders)",
        );
    }
    match e.kind() {
        K::NotFound => tr("没有这个文件或文件夹", "no such file or folder"),
        K::PermissionDenied => tr("没有权限", "permission denied"),
        K::IsADirectory => tr("这是一个文件夹", "that is a folder"),
        K::NotADirectory => tr("路径中有一段不是文件夹", "part of the path is not a folder"),
        K::AlreadyExists => tr("已经存在", "it exists already"),
        K::DirectoryNotEmpty => tr("文件夹不是空的", "the folder is not empty"),
        K::StorageFull => tr("磁盘已满", "the disk is full"),
        K::ReadOnlyFilesystem => tr("所在的磁盘是只读的", "the disk it is on is read-only"),
        K::InvalidData if e.to_string().contains("UTF-8") => tr("不是文本文件", "it is not a text file"),
        _ => e.to_string(),
    }
}

pub(crate) fn lang_is_en() -> bool {
    *LANG.lock().unwrap() == Lang::En
}

/// Session-scoped extra directories the user granted beyond the workspace
/// (absolute, canonicalized). Cleared when the workspace/session changes.
static GRANTED_DIRS: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

/// Error-marker protocol for out-of-workspace access: the frontend recognizes
/// this prefix, asks the user, grants the directory on approval, and retries.
/// Format: `NEED_DIR_GRANT\t<absolute dir>\t<human message>`.
pub(crate) const NEED_DIR_GRANT: &str = "NEED_DIR_GRANT";

fn need_grant_err(target: &Path, raw: &str) -> String {
    // Suggest the closest directory: the path itself if it's an existing dir,
    // else its parent (works for files about to be created too).
    let dir = if target.is_dir() {
        target.to_path_buf()
    } else {
        target.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| target.to_path_buf())
    };
    trf!(
        "{NEED_DIR_GRANT}\t{}\t路径在工作区外，需要用户授权: {raw}",
        "{NEED_DIR_GRANT}\t{}\tpath is outside the workspace — needs the user's approval: {raw}",
        dir.display()
    )
}

fn in_granted_dirs(p: &Path) -> bool {
    GRANTED_DIRS.lock().unwrap().iter().any(|g| p.starts_with(g))
}

const MAX_READ_BYTES: usize = 400 * 1024; // per-file read cap
const MAX_OUTPUT_BYTES: usize = 60 * 1024; // bash stdout/stderr cap (each)
const MAX_GREP_MATCHES: usize = 300;
const MAX_GLOB_HITS: usize = 1000;
const SKIP_DIRS: &[&str] = &[".git", "node_modules", "target", "dist", "build", ".venv", "__pycache__"];

fn workspace() -> Result<PathBuf, String> {
    WORKSPACE
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| tr("尚未打开工作区", "no workspace opened"))
}

/// Resolve `..`/`.` textually (without touching the filesystem, so it works for
/// paths that don't exist yet, e.g. a file about to be created).
fn lexical_normalize(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in p.components() {
        match comp {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// The canonical form of a path, tolerating paths that don't exist yet: a
/// missing file canonicalizes its parent and re-appends the name (so `/var/…`
/// and `/private/var/…` spellings compare equal for new files too); a fully
/// non-existent chain stays lexical.
fn canonical_or_lexical(p: &Path) -> PathBuf {
    if let Ok(c) = p.canonicalize() {
        return c;
    }
    // The deepest ancestor that exists, canonical, with the part not yet
    // created put back on. Only the parent was tried before, so a new file in
    // a new folder, named by its absolute path through an alias (a workspace
    // under macOS's /var or /tmp, a symlinked projects folder), kept its alias
    // spelling, did not start with the canonical root, and was refused as
    // outside the workspace — the model was told the user had denied access
    // to its own workspace. What does not exist yet cannot be a symlink, and
    // the path is already free of `..`.
    let mut tail: Vec<&std::ffi::OsStr> = Vec::new();
    let mut cur = p;
    while let (Some(parent), Some(name)) = (cur.parent(), cur.file_name()) {
        tail.push(name);
        if let Ok(mut out) = parent.canonicalize() {
            out.extend(tail.iter().rev());
            return out;
        }
        cur = parent;
    }
    p.to_path_buf()
}

/// Resolve a user/model-supplied path against the workspace and confine it.
/// Relative paths join the root; absolute paths must land inside the workspace
/// or inside a directory the user granted this session. Anything else returns
/// a `NEED_DIR_GRANT` marker error so the frontend can ask the user and retry
/// (instead of the old flat rejection). The check runs on the CANONICAL path,
/// so a symlink can't smuggle a path out of the allowed roots — and alias
/// spellings (macOS `/var` → `/private/var`) compare correctly.
fn resolve(rel: &str) -> Result<PathBuf, String> {
    if rel.trim().is_empty() {
        return Err(tr("路径为空，请提供文件路径", "empty path — provide a file path"));
    }
    let root = workspace()?;
    let p = Path::new(rel);
    let joined = if p.is_absolute() { p.to_path_buf() } else { root.join(p) };
    let norm = lexical_normalize(&joined);
    let checked = canonical_or_lexical(&norm);
    if checked.starts_with(&root) || in_granted_dirs(&checked) {
        return Ok(checked);
    }
    Err(need_grant_err(&checked, rel))
}

/// Render a path relative to the workspace for display (falls back to the raw
/// path if it somehow isn't under the root).
fn rel_display(root: &Path, p: &Path) -> String {
    p.strip_prefix(root).unwrap_or(p).to_string_lossy().replace('\\', "/")
}

// ---------------------------------------------------------------------------
// Workspace
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn agent_set_workspace(path: String) -> Result<String, String> {
    let p = PathBuf::from(&path);
    if !p.is_dir() {
        return Err(tr("不是有效的文件夹", "not a directory"));
    }
    let canon = p.canonicalize().map_err(|e| e.to_string())?;
    let shown = canon.to_string_lossy().to_string();
    let changed = WORKSPACE.lock().unwrap().replace(canon.clone()) != Some(canon);
    if changed {
        // Checkpoints, dir grants and the browser belong to the previous
        // workspace. Background jobs do not: each belongs to the session that
        // started it and keeps running, in its own workspace, until that
        // session stops it or is deleted, or the app quits.
        cp_clear();
        dl_clear();
        GRANTED_DIRS.lock().unwrap().clear();
        crate::browser::shutdown();
    }
    Ok(shown)
}

#[tauri::command]
pub fn agent_get_workspace() -> Option<String> {
    WORKSPACE.lock().unwrap().as_ref().map(|p| p.to_string_lossy().to_string())
}

// ---------------------------------------------------------------------------
// Session directory grants (access beyond the workspace, user-approved)
// ---------------------------------------------------------------------------

/// Grant access to a directory outside the workspace for this session.
/// Returns the canonical path actually granted.
#[tauri::command]
pub fn agent_grant_dir(path: String) -> Result<String, String> {
    let p = PathBuf::from(&path);
    if !p.is_dir() {
        return Err(tr("不是有效的文件夹", "not a directory"));
    }
    let canon = p.canonicalize().map_err(|e| e.to_string())?;
    let mut dirs = GRANTED_DIRS.lock().unwrap();
    if !dirs.contains(&canon) {
        dirs.push(canon.clone());
    }
    Ok(canon.to_string_lossy().to_string())
}

/// Revoke a previously granted directory (one-click from the UI).
#[tauri::command]
pub fn agent_revoke_dir(path: String) {
    let p = PathBuf::from(&path);
    GRANTED_DIRS.lock().unwrap().retain(|d| *d != p);
}

/// The directories granted this session (for the UI chips).
#[tauri::command]
pub fn agent_list_grants() -> Vec<String> {
    GRANTED_DIRS.lock().unwrap().iter().map(|d| d.to_string_lossy().to_string()).collect()
}

/// Clear every grant — a new session in the same workspace starts clean.
#[tauri::command]
pub fn agent_clear_grants() {
    GRANTED_DIRS.lock().unwrap().clear();
}

// ---------------------------------------------------------------------------
// File tools
// ---------------------------------------------------------------------------

/// Read a text file with line-window paging. Optional 1-based `offset` line
/// and `limit` line count; long files get an actionable footer telling the
/// model exactly which offset continues the read (instead of a blind cut that
/// forced it to guess its way through page after page).
#[tauri::command(async)]
pub fn agent_read_file(
    path: String,
    offset: Option<usize>,
    limit: Option<usize>,
    max_chars: Option<usize>,
    symbol: Option<String>,
) -> Result<String, String> {
    // Symbol mode: return the definition body + its callers instead of the
    // raw file — a big file becomes one focused, ready-to-reason context.
    if let Some(sym) = symbol.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        return read_symbol_context(&path, sym);
    }
    const MAX_READ_LINES: usize = 12000; // hard per-call line ceiling

    // The caller (frontend) sizes the budget from the model's ACTUAL context
    // window, so a normal source file fits in ONE call; the default only
    // applies to callers that don't say (tests, older paths).
    let budget = max_chars.unwrap_or(24_000).clamp(4_000, 400_000);

    let abs = resolve(&path)?;
    let meta = std::fs::metadata(&abs).map_err(crate::agent::io_said).map_err(|e| trf!("读取失败: {e}", "read failed: {e}"))?;
    if meta.is_dir() {
        return Err(tr("这是一个目录，请用 list_dir", "that's a directory — use list_dir"));
    }
    // The WHOLE file, a line at a time: a page can start anywhere in it and
    // the total is the file's own. It used to be cut at 400 KB before it was
    // split into lines, so everything past that could not be reached — the
    // footer's offsets stopped at the cut, and the total it quoted was the
    // cut's, with nothing to say the file went on.
    use std::io::BufRead;
    let file = std::fs::File::open(&abs).map_err(crate::agent::io_said)?;
    let mut reader = std::io::BufReader::new(file);
    // A NUL in the first 8 KB means binary (git's test). Its "lines" were
    // returned as mojibake full of NUL bytes, which no model can read — and a
    // NUL cannot cross into llama.cpp at all.
    if reader.fill_buf().map_err(|e| e.to_string())?.iter().take(8192).any(|&b| b == 0) {
        return Ok(trf!(
            "(这是二进制文件,{} 字节,不能按文本读取。要看它是什么类型用 bash 的 file,要看内容用 xxd。)",
            "(this is a binary file, {} bytes — it cannot be read as text. Use `file` in bash to see what it is, or `xxd` to see its bytes.)",
            meta.len()
        ));
    }
    let start = offset.unwrap_or(1).max(1) - 1;
    let want = limit.unwrap_or(MAX_READ_LINES).clamp(1, MAX_READ_LINES);

    let anchors = anchors_on();
    let mut out = String::new();
    let mut end = start; // exclusive
    let mut filled = false; // the page is done; the rest is only counted
    let mut total = 0usize;
    let mut buf = Vec::new();
    loop {
        buf.clear();
        if reader.read_until(b'\n', &mut buf).map_err(|e| e.to_string())? == 0 {
            break;
        }
        let i = total;
        total += 1;
        if filled || i < start {
            continue;
        }
        if i >= start + want {
            filled = true;
            continue;
        }
        let mut bytes = &buf[..];
        if let Some(b) = bytes.strip_suffix(b"\n") {
            bytes = b.strip_suffix(b"\r").unwrap_or(b);
        }
        let display = read_line_display(i + 1, &String::from_utf8_lossy(bytes), anchors);
        if !out.is_empty() && out.len() + display.len() + 1 > budget {
            filled = true;
            continue;
        }
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(&display);
        end = i + 1;
    }
    if start >= total && total > 0 {
        return Ok(trf!(
            "(offset 超出范围:文件共 {total} 行)",
            "(offset beyond EOF: file has {total} lines)"
        ));
    }
    // Said in words: an empty result read as a read that failed, and Qwen3.5
    // 9B read an empty `__init__.py` sixteen times running.
    if total == 0 {
        return Ok(trf!("(空文件,0 行)", "(empty file, 0 lines)"));
    }

    if end < total {
        out.push_str(&trf!(
            "\n\n[文件共 {total} 行,本次显示第 {}-{end} 行;继续阅读请用 offset={}]",
            "\n\n[file has {total} lines, shown {}-{end}; continue with offset={}]",
            start + 1,
            end + 1,
        ));
    }
    Ok(out)
}

/// One line as read_file shows it. A line past MAX_LINE_CHARS (minified JS,
/// a data blob) is cut and says so — it used to stop mid-token as if that
/// were the whole line. In hashline mode the anchor is the WHOLE line's: an
/// edit checks it against the line on disk, so an anchor taken from the cut
/// could never match.
fn read_line_display(line1: usize, line: &str, anchors: bool) -> String {
    const MAX_LINE_CHARS: usize = 4000; // bytes, at a char boundary
    let shown = if line.len() > MAX_LINE_CHARS {
        let mut cut = MAX_LINE_CHARS;
        while !line.is_char_boundary(cut) {
            cut -= 1;
        }
        let head = &line[..cut];
        let n = line.chars().count();
        let m = head.chars().count();
        format!(
            "{head}{}",
            trf!(
                "…[此行共 {n} 字符,只显示了前 {m} 个;其余部分可用 bash 截取]",
                "…[this line is {n} characters; only the first {m} are shown — use bash to extract the rest]"
            )
        )
    } else {
        line.to_string()
    };
    if anchors {
        format!("{}→{}", anchor_of(line1, line), shown)
    } else {
        shown
    }
}

/// A file's text as it is on disk, for the before and after of a diff card:
/// no anchors, no page footer, no cut lines — up to MAX_READ_BYTES. It went
/// through read_file, which pages: a file past 12,000 lines had the page
/// footer written into its snapshot as if it were file content, and in
/// hashline mode every line carried its anchor.
#[tauri::command(async)]
pub fn agent_read_file_raw(path: String) -> Result<String, String> {
    use std::io::Read;
    let abs = resolve(&path)?;
    let file = std::fs::File::open(&abs).map_err(crate::agent::io_said).map_err(|e| trf!("读取失败: {e}", "read failed: {e}"))?;
    let mut bytes = Vec::new();
    file.take(MAX_READ_BYTES as u64).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

// ---------------------------------------------------------------------------
// Background downloads (progress-tracked; the agent keeps working meanwhile)
// ---------------------------------------------------------------------------

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DlInfo {
    pub id: u64,
    pub url: String,
    /// Workspace-relative destination for display.
    pub path: String,
    pub downloaded: u64,
    /// Content-Length when the server sent one.
    pub total: Option<u64>,
    pub done: bool,
    pub error: Option<String>,
}

struct DlState {
    info: DlInfo,
    reported: bool,
}

static DOWNLOADS: Mutex<Option<std::collections::HashMap<u64, DlState>>> = Mutex::new(None);
static DL_NEXT_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

fn dl_update(id: u64, f: impl FnOnce(&mut DlState)) {
    if let Some(map) = DOWNLOADS.lock().unwrap().as_mut() {
        if let Some(st) = map.get_mut(&id) {
            f(st);
        }
    }
}

/// Start a BACKGROUND download of a URL into the workspace: returns
/// immediately with an id, streams to disk with live progress (UI badge), and
/// is picked up by `agent_dl_reap` when finished so the model gets notified
/// without ever blocking on the transfer. Sandboxed through the same `resolve`
/// as every other write, and journaled so rewind removes the file.
#[tauri::command]
pub async fn agent_web_download(url: String, path: String) -> Result<String, String> {
    const CAP: u64 = 100 * 1024 * 1024;
    let abs = resolve(&path)?;
    if abs.is_dir() {
        return Err(trf!("目标是一个目录: {path}", "target is a directory: {path}"));
    }
    let root = workspace()?;
    let rel = rel_display(&root, &abs);
    let id = DL_NEXT_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    {
        let mut guard = DOWNLOADS.lock().unwrap();
        guard.get_or_insert_with(Default::default).insert(
            id,
            DlState {
                info: DlInfo {
                    id,
                    url: url.trim().to_string(),
                    path: rel.clone(),
                    downloaded: 0,
                    total: None,
                    done: false,
                    error: None,
                },
                reported: false,
            },
        );
    }

    let url_owned = url.trim().to_string();
    tokio::spawn(async move {
        let finish = |err: Option<String>| {
            dl_update(id, |st| {
                st.info.done = true;
                st.info.error = err;
            });
        };
        let client = match reqwest::Client::builder()
            .user_agent(crate::http::BROWSER_UA)
            .timeout(std::time::Duration::from_secs(600))
            .build()
        {
            Ok(c) => c,
            Err(e) => return finish(Some(e.to_string())),
        };
        let resp = match client.get(&url_owned).send().await {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => return finish(Some(format!("HTTP {}", r.status()))),
            Err(e) => return finish(Some(e.to_string())),
        };
        let total = resp.content_length();
        dl_update(id, |st| st.info.total = total);
        if total.is_some_and(|t| t > CAP) {
            return finish(Some(trf!("文件过大 ({} MB),上限 100 MB", "file too large ({} MB) — the cap is 100 MB", total.unwrap() / 1024 / 1024)));
        }
        cp_record(&abs);
        if let Some(parent) = abs.parent() {
            if let Err(e) = std::fs::create_dir_all(parent) {
                return finish(Some(e.to_string()));
            }
        }
        let tmp = abs.with_extension("part");
        let mut file = match std::fs::File::create(&tmp) {
            Ok(f) => f,
            Err(e) => return finish(Some(trf!("写入失败: {e}", "write failed: {e}"))),
        };
        let mut resp = resp;
        let mut written: u64 = 0;
        loop {
            match resp.chunk().await {
                Ok(Some(chunk)) => {
                    written += chunk.len() as u64;
                    if written > CAP {
                        let _ = std::fs::remove_file(&tmp);
                        return finish(Some(tr("文件过大,上限 100 MB", "file too large — the cap is 100 MB")));
                    }
                    if let Err(e) = std::io::Write::write_all(&mut file, &chunk) {
                        let _ = std::fs::remove_file(&tmp);
                        return finish(Some(trf!("写入失败: {e}", "write failed: {e}")));
                    }
                    dl_update(id, |st| st.info.downloaded = written);
                }
                Ok(None) => break,
                Err(e) => {
                    let _ = std::fs::remove_file(&tmp);
                    return finish(Some(e.to_string()));
                }
            }
        }
        drop(file);
        if let Err(e) = std::fs::rename(&tmp, &abs) {
            let _ = std::fs::remove_file(&tmp);
            return finish(Some(trf!("写入失败: {e}", "write failed: {e}")));
        }
        dl_update(id, |st| st.info.downloaded = written);
        finish(None);
    });

    let u = url.trim();
    Ok(trf!(
        "已开始后台下载 #{id}: {u} → {rel}。下载不会阻塞你,继续做别的;完成或失败时系统会自动通知你,也可随时继续当前任务。",
        "download #{id} started in the background: {u} → {rel}. It won't block you — keep working; you'll be notified when it finishes or fails, and you can keep going meanwhile."
    ))
}

/// Live status of all downloads this session (UI progress badge).
#[tauri::command]
pub fn agent_dl_list() -> Vec<DlInfo> {
    DOWNLOADS
        .lock()
        .unwrap()
        .as_ref()
        .map(|m| m.values().map(|s| s.info.clone()).collect())
        .unwrap_or_default()
}

/// Finished-but-unreported downloads: marks them reported and returns them —
/// the agent loop injects these as tool results so the model learns the outcome.
#[tauri::command]
pub fn agent_dl_reap() -> Vec<DlInfo> {
    let mut out = Vec::new();
    if let Some(map) = DOWNLOADS.lock().unwrap().as_mut() {
        for st in map.values_mut() {
            if st.info.done && !st.reported {
                st.reported = true;
                out.push(st.info.clone());
            }
        }
    }
    out
}

/// Forget all download records (workspace switch — files stay where they are).
fn dl_clear() {
    *DOWNLOADS.lock().unwrap() = None;
}

/// One-call repo orientation: README lede, manifest summary, a two-level
/// directory tree, entry points, and a language census — the "walk around the
/// codebase for ten steps" a fresh session used to spend on list_dir chains.
#[tauri::command(async)]
pub fn agent_understand_repo() -> Result<String, String> {
    let root = workspace()?;
    let mut out = String::new();

    // README lede.
    for name in ["README.md", "README", "readme.md", "README.zh.md"] {
        if let Ok(text) = std::fs::read_to_string(root.join(name)) {
            let lede: String = text
                .lines()
                .filter(|l| !l.trim().is_empty())
                .take(6)
                .collect::<Vec<_>>()
                .join("\n");
            out.push_str(&format!("[{name}]\n{}\n\n", lede.chars().take(600).collect::<String>()));
            break;
        }
    }

    // Manifests → project identity + how to run/test it.
    if let Ok(pkg) = std::fs::read_to_string(root.join("package.json")) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&pkg) {
            let name = v.get("name").and_then(|x| x.as_str()).unwrap_or("?");
            let scripts = v
                .get("scripts")
                .and_then(|x| x.as_object())
                .map(|m| m.keys().take(10).cloned().collect::<Vec<_>>().join(", "))
                .unwrap_or_default();
            out.push_str(&format!("[package.json] name={name} · scripts: {scripts}\n"));
        }
    }
    for (mf, label) in [
        ("Cargo.toml", "rust crate"),
        ("pyproject.toml", "python project"),
        ("requirements.txt", "python requirements"),
        ("go.mod", "go module"),
    ] {
        if root.join(mf).is_file() {
            out.push_str(&format!("[{mf}] {label}\n"));
        }
    }

    // Two-level tree + language census + entry points.
    let mut tree = String::new();
    let mut census: HashMap<String, usize> = HashMap::new();
    let mut entries_found: Vec<String> = Vec::new();
    let mut listed = 0;
    for entry in walkdir::WalkDir::new(&root)
        .max_depth(2)
        .follow_links(false)
        .sort_by_file_name()
        .into_iter()
        .filter_entry(|e| walked(e, false))
        .flatten()
    {
        if entry.depth() == 0 {
            continue;
        }
        let rel = rel_display(&root, entry.path());
        if entry.file_type().is_dir() {
            let count = std::fs::read_dir(entry.path()).map(|d| d.count()).unwrap_or(0);
            if listed < 60 {
                tree.push_str(&format!("{}{}/ ({count})\n", "  ".repeat(entry.depth() - 1), entry.file_name().to_string_lossy()));
                listed += 1;
            }
        } else {
            if listed < 60 && entry.depth() == 1 {
                tree.push_str(&format!("{}\n", entry.file_name().to_string_lossy()));
                listed += 1;
            }
            let stem = entry.file_name().to_string_lossy().to_lowercase();
            if matches!(
                stem.as_str(),
                "main.py" | "app.py" | "index.ts" | "index.js" | "main.ts" | "main.js" | "main.rs" | "lib.rs" | "app.tsx" | "main.go"
            ) {
                entries_found.push(rel.clone());
            }
        }
    }
    // Census over the whole workspace (extensions of source files).
    for entry in walk_files(&root, false) {
        if let Some(ext) = entry.path().extension().and_then(|s| s.to_str()) {
            let ext = ext.to_lowercase();
            if matches!(ext.as_str(), "rs" | "ts" | "tsx" | "js" | "jsx" | "py" | "go" | "swift" | "java" | "c" | "cpp" | "h" | "rb" | "php" | "css" | "html" | "vue" | "kt") {
                *census.entry(ext).or_insert(0) += 1;
            }
        }
    }
    let mut census: Vec<(String, usize)> = census.into_iter().collect();
    census.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let census_str = census
        .iter()
        .take(6)
        .map(|(e, n)| format!(".{e}×{n}"))
        .collect::<Vec<_>>()
        .join(" · ");

    // An empty workspace says so: a heading with nothing under it, and the
    // model was left to wonder whether the listing had failed.
    if tree.is_empty() {
        out.push_str(&tr(
            "\n[工作区是空的] 还没有任何文件——要做的东西从头新建即可(用 write_file 写第一个文件)。",
            "\n[the workspace is empty] there are no files yet — create what the task needs from scratch (write_file for the first one).",
        ));
        return Ok(out);
    }
    out.push_str(&trf!("\n[目录 (top 2 levels)]\n{tree}", "\n[directory, top 2 levels]\n{tree}"));
    if !census_str.is_empty() {
        out.push_str(&trf!("\n[语言构成] {census_str}\n", "\n[language mix] {census_str}\n"));
    }
    if !entries_found.is_empty() {
        entries_found.truncate(8);
        let entries = entries_found.join(", ");
        out.push_str(&trf!("[入口候选] {entries}\n", "[entry-point candidates] {entries}\n"));
    }
    if out.trim().is_empty() {
        out = tr("(空工作区)", "(empty workspace)");
    }
    Ok(out)
}

/// Smart minimal validation: figure out which tests relate to the changed
/// Filters go AFTER `--`. Cargo itself takes a single TESTNAME, so
/// `cargo test browser agent` is an argument error ("unexpected argument
/// 'agent' found") and runs nothing; libtest, which reads what follows `--`,
/// takes any number of them and matches a test that contains ANY. At most
/// three, in the order the files were touched.
fn cargo_test_cmd(stems: &[String]) -> String {
    let mut seen: Vec<&str> = Vec::new();
    for s in stems {
        if !seen.contains(&s.as_str()) {
            seen.push(s.as_str());
        }
        if seen.len() == 3 {
            break;
        }
    }
    if seen.is_empty() {
        return "cargo test".into();
    }
    format!("cargo test -- {}", seen.join(" "))
}

/// files, run JUST those, and summarize failures — the find/filter/interpret
/// work the model used to burn steps on. Targets default to the files touched
/// this turn (checkpoint journal).
#[tauri::command]
pub async fn agent_validate_change(files: Option<Vec<String>>) -> Result<String, String> {
    let root = workspace()?;
    let mut targets: Vec<PathBuf> = Vec::new();
    match files {
        Some(fs) if !fs.is_empty() => {
            for f in fs {
                targets.push(resolve(&f)?);
            }
        }
        _ => {
            // The newest checkpoint that changed a file still there. Every
            // message opens one, "Continue" too: a page written, a pause for
            // a repeat, Continue, and validate_change was told nothing had
            // been changed, about a file it had just written.
            let cps = CHECKPOINTS.lock().unwrap();
            if let Some(cp) = cps.iter().rev().find(|cp| cp.entries.iter().any(|e| e.path.is_file())) {
                for e in &cp.entries {
                    targets.push(e.path.clone());
                }
            }
        }
    }
    targets.retain(|p| p.is_file());
    // Empty journal (fresh session, restarted app, or a caller that passed
    // nothing) must not dead-end: Swift verification is whole-project anyway,
    // so when the workspace has Swift sources, validate those instead of
    // bouncing the model back to hand-rolled bash (CalendarApp repro round 2).
    let mut swift_fallback = false;
    if targets.is_empty() {
        swift_fallback = walkdir::WalkDir::new(&root)
            .max_depth(4)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| !e.file_name().to_string_lossy().starts_with('.'))
            .flatten()
            .any(|e| {
                e.file_type().is_file() && e.path().extension().is_some_and(|x| x == "swift")
            });
        if !swift_fallback {
            return Ok(tr(
                "本轮还没有记录到文件改动;可传 files 参数明确指定要验证的文件",
                "no tracked changes this turn — pass files explicitly to validate them",
            ));
        }
    }
    let stems: Vec<String> = targets
        .iter()
        .filter_map(|p| p.file_stem().and_then(|s| s.to_str()).map(|s| s.to_lowercase()))
        .filter(|s| s.len() >= 3)
        .collect();
    let rels: Vec<String> = targets.iter().map(|p| rel_display(&root, p)).collect();

    // Related test files: conventional test names whose CONTENT mentions one
    // of the changed stems (cheap import/usage heuristic).
    let mut py_tests: Vec<String> = Vec::new();
    let mut js_tests: Vec<String> = Vec::new();
    for entry in walk_files(&root, false) {
        if !entry.file_type().is_file() || py_tests.len() + js_tests.len() >= 12 {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_lowercase();
        let is_py = (name.starts_with("test_") || name.ends_with("_test.py")) && name.ends_with(".py");
        let is_js = name.contains(".test.") || name.contains(".spec.") ||
            entry.path().components().any(|c| c.as_os_str() == "__tests__");
        if !is_py && !is_js {
            continue;
        }
        if entry.metadata().map(|m| m.len() > SEARCH_MAX_FILE).unwrap_or(true) {
            continue;
        }
        let Ok(body) = std::fs::read_to_string(entry.path()) else { continue };
        let lower = body.to_lowercase();
        let rel = rel_display(&root, entry.path());
        // A test relates if it mentions a changed stem — or IS a changed file.
        let related = stems.iter().any(|st| lower.contains(st.as_str()))
            || rels.contains(&rel);
        if !related {
            continue;
        }
        if is_py {
            py_tests.push(rel);
        } else if is_js {
            js_tests.push(rel);
        }
    }

    let mut ran_any = false;
    let mut out = if swift_fallback {
        tr(
            "验证目标: (本轮无改动记录——验证工作区全部 Swift 源)\n",
            "validating: (no tracked changes — validating all Swift sources in the workspace)\n",
        )
    } else {
        trf!("验证目标: {}\n", "validating: {}\n", rels.join(", "))
    };
    let timeout = Duration::from_secs(180);
    let run_cmd = |title: &str, cmd: String, out: &mut String| {
        out.push_str(&format!("\n$ {cmd}\n"));
        match run_bash(&root, &cmd, timeout, None, true, None) {
            Ok(r) => {
                let merged = format!("{}\n{}", r.stdout, r.stderr);
                // Failure digest: the lines a human would read first.
                let fails: Vec<&str> = merged
                    .lines()
                    .filter(|l| {
                        let t = l.trim_start();
                        t.starts_with("FAILED") || t.starts_with("ERROR") || t.contains("AssertionError")
                            || t.starts_with("✗") || t.starts_with("×") || t.contains("FAIL ")
                            || (t.contains("failed") && t.contains("passed"))
                            || t.starts_with("test result:")
                            || t.contains("error:") || t.contains("BUILD FAILED")
                    })
                    .take(14)
                    .collect();
                if r.timed_out {
                    out.push_str(&trf!("✗ 超时({title})\n", "✗ timed out ({title})\n"));
                } else if r.code == 0 {
                    out.push_str(&tr("✓ 通过\n", "✓ passed\n"));
                } else {
                    out.push_str(&trf!("✗ 失败 (exit {})\n", "✗ failed (exit {})\n", r.code));
                }
                if !fails.is_empty() {
                    out.push_str(&format!("{}\n", fails.join("\n")));
                }
                if r.code != 0 && !r.timed_out {
                    // Tail carries the actual assertion/context.
                    let tail: String = merged
                        .lines()
                        .rev()
                        .take(20)
                        .collect::<Vec<_>>()
                        .into_iter()
                        .rev()
                        .collect::<Vec<_>>()
                        .join("\n");
                    out.push_str(&trf!("--- 输出尾部 ---\n{}\n", "--- output tail ---\n{}\n", tail.chars().take(1800).collect::<String>()));
                }
            }
            Err(e) => out.push_str(&trf!("(无法运行: {e})\n", "(could not run: {e})\n")),
        }
    };

    if !py_tests.is_empty() {
        py_tests.truncate(6);
        // Fresh PYTHONPYCACHEPREFIX per run: .pyc validation keys on
        // (mtime-seconds, size), so an agent that edits and validates within
        // the same second would otherwise execute STALE bytecode.
        run_cmd(
            "pytest",
            format!(
                "PYTHONPYCACHEPREFIX=$(mktemp -d) python3 -m pytest -x -q {}",
                py_tests.join(" ")
            ),
            &mut out,
        );
        ran_any = true;
    }
    if !js_tests.is_empty() {
        js_tests.truncate(6);
        let pkg = std::fs::read_to_string(root.join("package.json")).unwrap_or_default();
        let runner = if pkg.contains("\"vitest\"") {
            Some(format!("npx vitest run {}", js_tests.join(" ")))
        } else if pkg.contains("\"jest\"") {
            Some(format!("npx jest {}", js_tests.join(" ")))
        } else {
            None
        };
        match runner {
            Some(cmd) => {
                run_cmd("js tests", cmd, &mut out);
                ran_any = true;
            }
            None => out.push_str(&tr(
                "\n(找到 JS/TS 测试文件但未识别出 vitest/jest——请用 bash 跑项目自己的测试命令)\n",
                "\n(JS/TS test files found but no vitest/jest detected — run the project's own test command via bash)\n",
            )),
        }
    }
    // TypeScript without tests still deserves a COMPILE check — "no related
    // tests found" on a tsx project bounces the model to hand-rolled bash
    // (or worse, syntax-only probes). Same pattern as the Swift branch:
    // whole-project, the project's own config.
    if !ran_any
        && targets.iter().any(|p| {
            p.extension().is_some_and(|e| e == "ts" || e == "tsx" || e == "mts" || e == "cts")
        })
        && root.join("tsconfig.json").is_file()
    {
        run_cmd("tsc", "npx tsc --noEmit -p tsconfig.json".into(), &mut out);
        ran_any = true;
    }
    // Go: `go build` is cheap and is the compile truth for the module.
    if targets.iter().any(|p| p.extension().is_some_and(|e| e == "go"))
        && root.join("go.mod").is_file()
    {
        run_cmd("go build", "go build ./...".into(), &mut out);
        ran_any = true;
    }
    if root.join("Cargo.toml").is_file()
        && targets.iter().any(|p| p.extension().is_some_and(|e| e == "rs"))
    {
        // `cargo test a b` is not two filters, it is an argument error
        // ("unexpected argument 'b' found") — every Rust verification that
        // touched two source files reported failure without having run a
        // single test.
        run_cmd("cargo test", cargo_test_cmd(&stems), &mut out);
        ran_any = true;
    }

    // Swift: no test-file convention covers it, and the CalendarApp audit
    // showed what happens without a real checker here — the model falls back
    // to `swiftc -parse` (syntax only; type errors sail through) and ships
    // code that doesn't compile. Prefer a real xcodebuild when a project file
    // exists (catches pbxproj mistakes too); else `swift build` for SwiftPM;
    // else whole-set `swiftc -typecheck` (Swift type errors are cross-file,
    // so checking only the changed files would miss most of them).
    if swift_fallback
        || targets.iter().any(|p| p.extension().is_some_and(|e| e == "swift"))
        || rels.iter().any(|r| r.contains(".xcodeproj"))
    {
        let bin_ok = |bin: &str, flag: &str| -> bool {
            let mut c = Command::new(bin);
            c.arg(flag).stdout(Stdio::null()).stderr(Stdio::null());
            hide_console(&mut c);
            #[cfg(unix)]
            c.host_env().env("PATH", augmented_path());
            c.status().map(|s| s.success()).unwrap_or(false)
        };
        let xcodeproj: Option<PathBuf> = walkdir::WalkDir::new(&root)
            .max_depth(2)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| !e.file_name().to_string_lossy().starts_with('.'))
            .flatten()
            .find(|e| {
                e.file_type().is_dir() && e.path().extension().is_some_and(|x| x == "xcodeproj")
            })
            .map(|e| e.into_path());
        if let Some(proj) =
            xcodeproj.filter(|_| cfg!(target_os = "macos") && bin_ok("xcodebuild", "-version"))
        {
            let proj_rel = rel_display(&root, &proj);
            // -disable-sandbox everywhere Swift compiles in here: the macro
            // plugin server (SwiftData @Model, @Observable…) applies its OWN
            // sandbox, and nested sandboxing inside the agent's seatbelt dies
            // with "sandbox_apply: Operation not permitted" → phantom
            // "external macro implementation could not be found" errors on
            // perfectly valid code. The seatbelt remains the real boundary.
            run_cmd(
                "xcodebuild",
                format!(
                    "xcodebuild -project \"{proj_rel}\" -alltargets -configuration Debug build CODE_SIGNING_ALLOWED=NO ENABLE_USER_SCRIPT_SANDBOXING=NO OTHER_SWIFT_FLAGS=-disable-sandbox"
                ),
                &mut out,
            );
            ran_any = true;
        } else if root.join("Package.swift").is_file()
            && root.join("Sources").is_dir()
            && bin_ok("swift", "--version")
        {
            // --disable-sandbox is required: SwiftPM tries to apply its OWN
            // sandbox to manifest compilation, and nested sandboxing is
            // forbidden ("sandbox_apply: Operation not permitted") inside the
            // agent's seatbelt jail — which remains the actual boundary.
            run_cmd(
                "swift build",
                "swift build --disable-sandbox -Xswiftc -disable-sandbox".into(),
                &mut out,
            );
            ran_any = true;
        } else if bin_ok("swiftc", "--version") {
            // Skip *Tests dirs: XCTest isn't importable by bare swiftc, and a
            // false "no such module 'XCTest'" would teach the model to distrust
            // the tool.
            let mut swifts: Vec<String> = Vec::new();
            for entry in walkdir::WalkDir::new(&root)
                .follow_links(false)
                .into_iter()
                .filter_entry(|e| {
                    let name = e.file_name().to_string_lossy();
                    !(name.starts_with('.') && e.depth() > 0)
                        && !(e.file_type().is_dir()
                            && (SKIP_DIRS.contains(&name.as_ref()) || name.ends_with("Tests")))
                })
                .flatten()
            {
                if swifts.len() >= 120 {
                    break;
                }
                // Package manifests import PackageDescription, which only the
                // SwiftPM toolchain provides — bare swiftc reports a phantom
                // "no such module" on perfectly fine projects.
                let name = entry.file_name().to_string_lossy();
                if entry.file_type().is_file()
                    && entry.path().extension().is_some_and(|x| x == "swift")
                    && !(name == "Package.swift" || name.starts_with("Package@swift-"))
                {
                    swifts.push(rel_display(&root, entry.path()));
                }
            }
            if !swifts.is_empty() {
                let files =
                    swifts.iter().map(|s| format!("\"{s}\"")).collect::<Vec<_>>().join(" ");
                run_cmd(
                    "swiftc -typecheck",
                    format!("swiftc -typecheck -disable-sandbox {files}"),
                    &mut out,
                );
                ran_any = true;
            }
        }
    }

    if !ran_any {
        // A page has no tests to find, and "run its own test command" sent a
        // 35B writing one through a dozen steps of servers, curl and grep.
        // What checks a page is opening it once.
        let page = targets
            .iter()
            .find(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("html") || x.eq_ignore_ascii_case("htm")));
        if let Some(page) = page {
            let url = crate::browser::file_url(page);
            out.push_str(&trf!(
                "\n这是页面文件,没有测试可跑。验证它只要用 browser_navigate 打开 {url} 看一次渲染和控制台报错;不需要起服务器,也不需要 curl 或 grep 检查。",
                "\nthis is a page — there are no tests to run. To check it, open {url} once with browser_navigate and look at what renders and at the console's errors; no server, curl or grep is needed."
            ));
        } else {
            out.push_str(&tr(
                "\n没有发现与改动相关的测试(按 test_*.py / *.test.* / *.spec.* / cargo 约定查找)。如果项目有自己的测试命令,请直接用 bash 运行。",
                "\nno tests related to the change were found (looked for test_*.py / *.test.* / *.spec.* / cargo conventions) — if the project has its own test command, run it via bash.",
            ));
        }
    }
    Ok(out)
}

/// What a checker found, without what it says of itself. Its last six lines
/// used to be kept: of Node's they were a caret, the message and Node's own
/// stack and version, with the line and the code on it cut away, and a model
/// told "Identifier 'fileName' has already been declared" had to look for it.
fn checker_says(abs: &Path, stderr: &str) -> String {
    let name = abs.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let real = std::fs::canonicalize(abs).map(|c| c.to_string_lossy().to_string()).unwrap_or_default();
    let mut text = stderr.replace("\r\n", "\n");
    for full in [real.as_str(), &abs.to_string_lossy()] {
        if !full.is_empty() {
            text = text.replace(full, &name);
        }
    }
    let lines: Vec<&str> = text.lines().collect();
    // swiftc draws the code under each error; the first few are enough, the
    // rest mostly follow from them.
    let errors: Vec<&str> = lines.iter().copied().filter(|l| l.starts_with(&name) && l.contains(": error:")).take(3).collect();
    let kept: Vec<&str> = if errors.is_empty() {
        // Python: the way to the file through our own one-liner comes first.
        let from = lines.iter().rposition(|l| l.starts_with("  File \"")).unwrap_or(0);
        lines[from..]
            .iter()
            .copied()
            .filter(|l| {
                let t = l.trim_start();
                !(t.is_empty() || t.starts_with("at ") && l.starts_with(' ') || t.starts_with("Node.js v") || t.starts_with("(node:"))
            })
            .take(6)
            .collect()
    } else {
        errors
    };
    kept.iter().map(|l| l.chars().take(200).collect::<String>()).collect::<Vec<_>>().join("\n")
}

/// Cheap post-edit syntax gate. Returns None when no checker exists for the
/// file type; Some(Err(msg)) when the file fails to parse. Checkers are
/// millisecond-cheap: pure-Rust parsing for JSON/TOML, `python3 -m
/// py_compile` / `bash -n` / `node --check` when those binaries exist.
/// (.ts/.rs need whole-project context — deliberately unchecked.)
pub(crate) fn syntax_check(abs: &Path) -> Option<Result<(), String>> {
    let ext = abs.extension().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
    let run = |bin: &str, args: &[&str]| -> Option<Result<(), String>> {
        let mut cmd = Command::new(bin);
        cmd.args(args).stdout(Stdio::null()).stderr(Stdio::piped());
        hide_console(&mut cmd); // post-edit checks would flash a console per edit
        // augmented_path is unix-only (GUI launches lack brew/nvm paths);
        // Windows inherits the parent environment as-is.
        #[cfg(unix)]
        cmd.host_env().env("PATH", augmented_path());
        let out = cmd.output().ok()?; // binary missing → no checker
        if out.status.success() {
            Some(Ok(()))
        } else {
            Some(Err(checker_says(abs, &String::from_utf8_lossy(&out.stderr))))
        }
    };
    let p = abs.to_string_lossy();
    match ext.as_str() {
        "json" => {
            let text = std::fs::read_to_string(abs).ok()?;
            Some(serde_json::from_str::<serde_json::Value>(&text).map(|_| ()).map_err(|e| e.to_string()))
        }
        // Syntax-ONLY parse as a post-edit gate (appbench wave 3: an edit
        // left an extraneous `}` and the turn capped before any build could
        // catch it). `-parse` is banned as VERIFICATION — as a brace-balance
        // tripwire it is exactly right. Declaration files parse as library
        // (an @main file is not a "main file"); `main.swift` keeps top-level
        // code semantics.
        "swift" => {
            let file = abs.to_string_lossy();
            if abs.file_name().is_some_and(|n| n == "main.swift") {
                run("swiftc", &["-parse", &file])
            } else {
                run("swiftc", &["-parse-as-library", "-parse", &file])
            }
        }
        "toml" => {
            let text = std::fs::read_to_string(abs).ok()?;
            Some(text.parse::<toml::Value>().map(|_| ()).map_err(|e| e.to_string()))
        }
        // compile() instead of py_compile: no __pycache__ dropped into the
        // user's workspace.
        "py" => {
            let args: &[&str] =
                &["-c", "import sys; compile(open(sys.argv[1], 'rb').read(), sys.argv[1], 'exec')", &p];
            // Windows official installers ship `python.exe` (no python3);
            // worse, the Microsoft-Store stub NAMED python3 exists on stock
            // installs and exits non-zero with a store hint — which would
            // flag every .py edit as a syntax error. Prefer `python`, and
            // treat a failure that mentions the store stub as "no checker".
            #[cfg(windows)]
            {
                let looks_like_stub = |r: &Result<(), String>| {
                    r.as_ref()
                        .err()
                        .map_or(false, |e| e.contains("Microsoft Store") || e.contains("app store") || e.contains("AppData\\Local\\Microsoft\\WindowsApps"))
                };
                let first = run("python", args);
                match first {
                    Some(ref r) if looks_like_stub(r) => run("python3", args).filter(|r| !looks_like_stub(r)),
                    Some(r) => Some(r),
                    None => run("python3", args).filter(|r| !looks_like_stub(r)),
                }
            }
            #[cfg(not(windows))]
            run("python3", args)
        }
        "sh" | "bash" => run("bash", &["-n", &p]),
        "js" | "mjs" | "cjs" => run("node", &["--check", &p]),
        _ => None,
    }
}

/// The syntax note appended to a successful write/edit: silent when clean or
/// uncheckable; loud when THIS edit broke a previously-parsable file; softer
/// when the file was already broken before the edit.
// Flat-scope "possibly undefined name" scan: every bound name anywhere in the
// file (assignments, params, defs, imports, targets) forms one permissive set;
// loads outside it ∪ builtins are almost always TYPOS — the class of bug the
// syntax gate can't see (a misspelled variable compiles fine). Star imports
// disable the scan; findings are a soft note, never an error.
const PY_NAME_SCAN: &str = r#"
import sys, ast, builtins
try:
    tree = ast.parse(open(sys.argv[1], 'rb').read(), sys.argv[1])
except SyntaxError:
    sys.exit(0)
for n in ast.walk(tree):
    if isinstance(n, ast.ImportFrom) and any(a.name == '*' for a in n.names):
        sys.exit(0)
bound = set(dir(builtins)) | {'__file__', '__name__', '__doc__', '__builtins__', '__spec__', '__loader__', '__package__', '__debug__', '__all__', '__version__', '__class__'}
for n in ast.walk(tree):
    if isinstance(n, ast.Name) and not isinstance(n.ctx, ast.Load):
        bound.add(n.id)
    elif isinstance(n, ast.arg):
        bound.add(n.arg)
    elif isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
        bound.add(n.name)
    elif isinstance(n, ast.alias):
        bound.add((n.asname or n.name).split('.')[0])
    elif isinstance(n, (ast.Global, ast.Nonlocal)):
        bound.update(n.names)
    elif isinstance(n, ast.ExceptHandler) and n.name:
        bound.add(n.name)
seen, out = set(), []
for n in ast.walk(tree):
    if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Load) and n.id not in bound and n.id not in seen:
        seen.add(n.id)
        out.append(f"{n.id}:{n.lineno}")
        if len(out) >= 5:
            break
print('\n'.join(out))
"#;

/// Undefined-name findings for a .py file, or empty. Best-effort: no python,
/// no findings.
fn py_undefined_names(abs: &Path) -> Vec<(String, usize)> {
    let ext = abs.extension().and_then(|s| s.to_str()).unwrap_or("");
    if !ext.eq_ignore_ascii_case("py") {
        return Vec::new();
    }
    let p = abs.to_string_lossy();
    let mut cmd = Command::new(if cfg!(windows) { "python" } else { "python3" });
    cmd.args(["-c", PY_NAME_SCAN, &p]).stdout(Stdio::piped()).stderr(Stdio::null());
    hide_console(&mut cmd);
    #[cfg(unix)]
    cmd.host_env().env("PATH", augmented_path());
    let Ok(out) = cmd.output() else { return Vec::new() };
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|l| {
            let (name, line) = l.rsplit_once(':')?;
            Some((name.to_string(), line.parse().ok()?))
        })
        .collect()
}

/// The offending region with line numbers, parsed out of a checker message —
/// saves the model the re-read it would otherwise spend locating the error.
fn error_context(abs: &Path, err: &str) -> String {
    // "line 3" of Python, bash, JSON and TOML; "x.js:3" of Node; "x.swift:3:9: error" of swiftc.
    let re = regex::Regex::new(r"(?im)\bline (\d+)|\.\w+:(\d+)(?::\d+)?(?::|\s*$)").unwrap();
    let line = re.captures(err).and_then(|c| c.get(1).or(c.get(2)).and_then(|m| m.as_str().parse::<usize>().ok()));
    let Some(line1) = line else {
        return String::new();
    };
    let Ok(text) = std::fs::read_to_string(abs) else { return String::new() };
    trf!("\n出错位置:\n{}", "\nAt the error site:\n{}", numbered_context(&text, line1.saturating_sub(1), 1))
        + &declared_before(&text, err, line1)
}

/// Where the name a second declaration repeats was declared first: an edit
/// that wrote again what stood above it was answered with the second place
/// alone, and that one was written anew three times over.
fn declared_before(text: &str, err: &str, line1: usize) -> String {
    let twice = regex::Regex::new(r"Identifier '([^']+)' has already been declared").unwrap();
    let Some(name) = twice.captures(err).map(|c| c[1].to_string()) else { return String::new() };
    let word = regex::escape(&name);
    let Ok(declares) = regex::Regex::new(&format!(r"^\s*(?:export\s+)?(?:(?:const|let|var|class|(?:async\s+)?function\*?)\s+(?:[\[{{][^=]*)?|import\s[^'\x22]*){word}(?:[^\w$]|$)")) else {
        return String::new();
    };
    let Some((i, line)) = text.lines().enumerate().find(|(i, l)| i + 1 != line1 && declares.is_match(l)) else {
        return String::new();
    };
    let line: String = line.trim().chars().take(160).collect();
    trf!(
        "`{name}` 在第 {} 行已经声明过:{line}\n两处只留一处,把多出来的那处删掉。\n",
        "`{name}` is already declared on line {}: {line}\nKeep one of the two and delete the other.\n",
        i + 1
    )
}

fn syntax_note(abs: &Path, was_clean: Option<bool>) -> String {
    match syntax_check(abs) {
        Some(Err(e)) => {
            let ctx = error_context(abs, &e);
            match was_clean {
                Some(true) => trf!(
                    "\n语法检查失败——本次编辑把一个原本可解析的文件改坏了:\n{e}{ctx}\n先把这里修好,再做别的。",
                    "\nSyntax check failed — this edit BROKE a previously-parsable file:\n{e}{ctx}\nFix this before anything else."
                ),
                _ => trf!("\n语法检查失败:\n{e}{ctx}", "\nSyntax check failed:\n{e}{ctx}"),
            }
        }
        _ => {
            let names = py_undefined_names(abs);
            if names.is_empty() {
                return String::new();
            }
            let list = names
                .iter()
                .map(|(n, l)| trf!("{n}(第 {l} 行)", "{n} (line {l})"))
                .collect::<Vec<_>>()
                .join(", ");
            trf!(
                "\n提示:可能未定义的名字: {list} —— 若是笔误请一并修正;若在别处动态定义可忽略。",
                "\nNote: possibly undefined name(s): {list} — fix if these are typos; ignore if defined dynamically elsewhere."
            )
        }
    }
}


thread_local! {
    /// Set while a change is only worked out (see `worked_out`), and what it
    /// came to.
    static ONLY_WORK_OUT: std::cell::RefCell<Option<Option<(PathBuf, String)>>> = const { std::cell::RefCell::new(None) };
}

/// What `change`, a call of one of the commands that change a file, would
/// write and where, with nothing written: the user sees it before allowing it.
pub fn worked_out<T>(change: impl FnOnce() -> Result<T, String>) -> Option<(PathBuf, String)> {
    /// Whatever happens in `change`, this thread writes again after it.
    struct Again;
    impl Drop for Again {
        fn drop(&mut self) {
            ONLY_WORK_OUT.set(None);
        }
    }
    let _again = Again;
    ONLY_WORK_OUT.set(Some(None));
    let _ = change();
    ONLY_WORK_OUT.take().flatten()
}

fn only_working_out() -> bool {
    ONLY_WORK_OUT.with_borrow(Option::is_some)
}

/// The one way those commands write a file.
fn write_text(abs: &Path, text: &str) -> Result<(), String> {
    if only_working_out() {
        ONLY_WORK_OUT.set(Some(Some((abs.to_path_buf(), text.to_string()))));
        return Err(String::new());
    }
    if let Some(parent) = abs.parent() {
        std::fs::create_dir_all(parent).map_err(crate::agent::io_said)?;
    }
    std::fs::write(abs, text.as_bytes()).map_err(crate::agent::io_said).map_err(|e| trf!("写入失败: {e}", "write failed: {e}"))
}

#[tauri::command(async)]
pub fn agent_write_file(path: String, content: String) -> Result<String, String> {
    let abs = resolve(&path)?;
    // A whole file on one line with its line breaks spelled out (see
    // edit_match::spelled_out_breaks) is a file of real lines.
    let (content, spelled) = match crate::edit_match::spelled_out_breaks(&content, "") {
        Some(fixed) => (fixed, true),
        None => (content, false),
    };
    if abs.is_dir() {
        return Err(trf!(
            "目标是一个目录，不能写入；请提供文件路径: {path}",
            "target is a directory — give a file path: {path}"
        ));
    }
    cp_record(&abs);
    let was_clean = abs.is_file().then(|| syntax_check(&abs)).flatten().map(|r| r.is_ok());
    let cut = half_a_page(&abs, &content);
    write_text(&abs, &content)?;
    let root = workspace()?;
    Ok(trf!(
        "已写入 {} ({} 字节){}{}{cut}",
        "wrote {} ({} bytes){}{}{cut}",
        rel_display(&root, &abs),
        content.len(),
        if spelled { spelled_note() } else { String::new() },
        syntax_note(&abs, was_clean)
    ))
}

/// A page whose text stops before its end, about to be written: said, for a
/// browser shows such a page blank and without a word. A 4B wrote the first
/// 50 of 241 lines over a finished one. Not of a page that did without
/// `</html>` before, which it may.
fn half_a_page(abs: &Path, content: &str) -> String {
    let page = abs.extension().and_then(|e| e.to_str()).is_some_and(|e| matches!(e.to_ascii_lowercase().as_str(), "html" | "htm"));
    let ends = |t: &str| t.to_ascii_lowercase().contains("</html");
    if !page || !content.to_ascii_lowercase().contains("<html") || ends(content) {
        return String::new();
    }
    let before = std::fs::read_to_string(abs).unwrap_or_default();
    if !before.is_empty() && !ends(&before) {
        return String::new();
    }
    let lines = content.lines().count();
    let was = match before.lines().count() {
        0 => String::new(),
        n => trf!(",原来有 {n} 行", ", where there were {n}"),
    };
    let last = content.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("").trim().chars().take(80).collect::<String>();
    trf!(
        "\n注意:页面没有写完——只有 {lines} 行{was},停在「{last}」,后面到 </html> 的部分都没有。用 edit_file 从这一行接着补完,或者把整页重新写一遍。",
        "\nNote: the page is not finished — it has {lines} lines{was} and stops at \"{last}\", with nothing after it up to </html>. Go on from that line with edit_file, or write the whole page again."
    )
}

/// Said whenever `\n` written as two characters was taken as a line break.
fn recipe_tab_note() -> String {
    tr(
        "(Makefile 的配方行必须以 Tab 开头,新写的配方行没有缩进,已补上 Tab)",
        " (a Makefile recipe line must start with a tab; the new recipe lines had none, so one was added)",
    )
}

fn retabbed_note() -> String {
    tr(
        "(新写的行用空格缩进,而这个文件只用 Tab 缩进,已改成 Tab 写入)",
        " (the new lines were indented with spaces in a file indented only with tabs, so they were written with tabs)",
    )
}

fn spelled_note() -> String {
    tr(
        "(内容里的 \\n、\\t 是写出来的两个字符、值里没有真正的换行,已按换行/制表符写入;这个工具的参数值原样书写,直接换行即可)",
        " (the value spelled line breaks out as the two characters \\n / \\t and held no real one, so they were written as line breaks and tabs; this tool takes values as written — just break the line)",
    )
}

/// Exact-string edit (like a str-replace). `old_string` must appear exactly once
/// unless `replace_all` is set.
#[tauri::command(async)]
pub fn agent_edit_file(
    path: String,
    old_string: String,
    new_string: String,
    replace_all: Option<bool>,
) -> Result<String, String> {
    // Empty is not "identical": it is an old_string that never arrived, and
    // calling it identical sent a model off the tool for good.
    if old_string.is_empty() {
        return Err(tr(
            "old_string 为空:要替换的原文没有传进来(多处修改请用 edits 数组)",
            "old_string is empty — the text to replace never arrived (for several changes pass an edits array)",
        ));
    }
    if old_string == new_string {
        return Err(tr(
            "old_string 与 new_string 一字不差,没有要改的:这一处现在就是你写的样子。不用改就去做下一步;要改就把 new_string 写成改后的文字。",
            "old_string and new_string are word for word the same, so there is nothing to change: this place already reads as you wrote it. If it is right, go on to the next step; if not, write what it should become in new_string.",
        ));
    }
    let (new_string, spelled) = match crate::edit_match::spelled_out_breaks(&new_string, &old_string) {
        Some(fixed) => (fixed, true),
        None => (new_string, false),
    };
    let abs = resolve(&path)?;
    let text = std::fs::read_to_string(&abs).map_err(crate::agent::io_said).map_err(|e| trf!("读取失败: {e}", "read failed: {e}"))?;
    let (new_string, retabbed) = match crate::edit_match::tabbed_like_file(&new_string, &old_string, &text) {
        Some(fixed) => (fixed, Some(retabbed_note())),
        None => match crate::edit_match::makefile_recipe_tabs(&new_string, &old_string, &path) {
            Some(fixed) => (fixed, Some(recipe_tab_note())),
            None => (new_string, None),
        },
    };
    let spelled = format!(
        "{}{}",
        if spelled { spelled_note() } else { String::new() },
        retabbed.unwrap_or_default()
    );
    cp_record(&abs);
    let was_clean = syntax_check(&abs).map(|r| r.is_ok());
    let count = text.matches(&old_string).count();
    if count == 0 {
        // Not verbatim. A retyped old_string drifts in ways that say nothing
        // about which lines it means (see edit_match): the one place it
        // clearly names is taken, and the lines it kept stay as the file has
        // them.
        let m = crate::edit_match::locate(&text, &old_string, &new_string).map_err(miss_message)?;
        write_text(&abs, &m.text)?;
        let root = workspace()?;
        return Ok(format!(
            "{}{}{}\n{}{}",
            located_note(&rel_display(&root, &abs), &m),
            spelled,
            trf!("修改后该处内容:", " The region now reads:"),
            numbered_context(&m.text, m.start_line, m.span),
            syntax_note(&abs, was_clean)
        ));
    }
    let all = replace_all.unwrap_or(false);
    if count > 1 && !all {
        let at = occurrence_lines(&text, &old_string);
        return Err(trf!(
            "old_string 出现 {count} 次(第 {at} 行),不唯一。要全部替换就加 replace_all: true;只改其中一处就多带一行能区分位置的上下文。",
            "old_string is not unique ({count} matches, lines {at}). To change every one, pass replace_all: true; to change one, add a neighbouring line that tells them apart."
        ));
    }
    let pos = text.find(&old_string).unwrap_or(0);
    let start_line = text[..pos].matches('\n').count();
    let updated = if all {
        text.replace(&old_string, &new_string)
    } else {
        text.replacen(&old_string, &new_string, 1)
    };
    write_text(&abs, &updated)?;
    let root = workspace()?;
    // Echo the edited neighborhood back so the model can confirm the result
    // without spending another read_file step.
    let span = new_string.matches('\n').count() + 1;
    Ok(trf!(
        "已编辑 {}（替换 {} 处）{}。修改后该处内容:\n{}{}",
        "edited {} ({} replacement(s)){}. The region now reads:\n{}{}",
        rel_display(&root, &abs),
        if all { count } else { 1 },
        spelled,
        numbered_context(&updated, start_line, span),
        syntax_note(&abs, was_clean)
    ))
}

// ── Hashline anchors (ported from xai-org/grok-build's hashline scheme) ──
// Anchor = "LINE:HASH", HASH = 3 lowercase letters from a whitespace-normalized
// FNV-1a-32 of the line. Line numbers alone go stale after any edit above;
// exact-string patches pay for uniqueness in tokens. The anchor pins identity
// (hash) to position (line) so an edit names its target in ~8 characters.

/// Whitespace-normalized FNV-1a-32: trim + collapse internal whitespace runs.
/// Stable across formatter-only churn; distinguishes real content changes.
fn line_hash(line: &str) -> u32 {
    const FNV_OFFSET: u32 = 2_166_136_261;
    const FNV_PRIME: u32 = 16_777_619;
    let mut h = FNV_OFFSET;
    let mut prev_ws = false;
    for byte in line.trim().bytes() {
        if byte.is_ascii_whitespace() {
            if !prev_ws {
                h ^= b' ' as u32;
                h = h.wrapping_mul(FNV_PRIME);
                prev_ws = true;
            }
        } else {
            h ^= byte as u32;
            h = h.wrapping_mul(FNV_PRIME);
            prev_ws = false;
        }
    }
    h
}

/// Three lowercase letters, one per byte region of the hash.
fn encode_line_hash(hash: u32) -> String {
    (0..3).map(|i| (((hash >> (i * 8)) % 26) as u8 + b'a') as char).collect()
}

/// `"22:abc"` for 1-based line `idx1` with content `line`.
pub(crate) fn anchor_of(idx1: usize, line: &str) -> String {
    format!("{idx1}:{}", encode_line_hash(line_hash(line)))
}

/// A parsed `"LINE:HASH"` anchor from model input.
struct ParsedAnchor {
    line1: usize,
    hash: String,
}

fn parse_anchor(s: &str) -> Option<ParsedAnchor> {
    // Models paste the whole prefixed line as the anchor ("142:qzh→  user.save()")
    // — every anchor-smoke edit failed on exactly this. Take what's left of the
    // arrow, then of any whitespace; the line content is redundant, not wrong.
    let s = s.trim();
    let s = s.split('→').next().unwrap_or(s);
    let s = s.split_whitespace().next().unwrap_or(s);
    let (l, h) = s.split_once(':')?;
    let line1: usize = l.trim().parse().ok()?;
    let hash = h.trim().to_ascii_lowercase();
    if line1 == 0 || hash.is_empty() || hash.len() > 4 || !hash.bytes().all(|b| b.is_ascii_lowercase()) {
        return None;
    }
    Some(ParsedAnchor { line1, hash })
}

const ANCHOR_SHIFT_RADIUS: usize = 20;

/// Resolve an anchor against current lines: exact line+hash, else a unique
/// hash match within ±ANCHOR_SHIFT_RADIUS (edits above shift everything).
/// Ok(0-based index, shifted?) — Err(reason) when missing or ambiguous.
fn resolve_anchor(a: &ParsedAnchor, lines: &[&str]) -> Result<(usize, bool), String> {
    let idx0 = a.line1 - 1;
    if idx0 < lines.len() && encode_line_hash(line_hash(lines[idx0])) == a.hash {
        return Ok((idx0, false));
    }
    let lo = idx0.saturating_sub(ANCHOR_SHIFT_RADIUS);
    let hi = (idx0 + ANCHOR_SHIFT_RADIUS + 1).min(lines.len());
    let hits: Vec<usize> = (lo..hi)
        .filter(|&i| encode_line_hash(line_hash(lines[i])) == a.hash)
        .collect();
    match hits.len() {
        1 => Ok((hits[0], true)),
        0 => Err(trf!(
            "锚点 {}:{} 不匹配当前文件(该行已被改动或行号越界)",
            "anchor {}:{} does not match the current file (line changed or out of range)",
            a.line1, a.hash
        )),
        n => Err(trf!(
            "锚点 {}:{} 有歧义:附近 {n} 行有相同哈希,请 read_file 后用新锚点",
            "anchor {}:{} is ambiguous — {n} nearby lines share this hash; re-read and use fresh anchors",
            a.line1, a.hash
        )),
    }
}

/// `N:hh→content` lines for [line0, line0+span) with ±3 context — the fresh
/// anchors the model needs for its NEXT edit, no re-read required.
fn anchored_context(text: &str, line0: usize, span: usize) -> String {
    let lines: Vec<&str> = text.lines().collect();
    let s = line0.saturating_sub(3);
    let e = (line0 + span + 3).min(lines.len());
    let mut out = String::new();
    for (i, line) in lines.iter().enumerate().take(e).skip(s) {
        let l: String = line.chars().take(200).collect();
        out.push_str(&format!("{}→{}\n", anchor_of(i + 1, line), l));
    }
    out
}

/// One resolved hashline op: replace [start,end) with new_lines (insert when
/// start == end).
struct ResolvedOp {
    start: usize,
    end: usize,
    new_lines: Vec<String>,
}

/// Batch line edits addressed by hashline anchors. `edits` is the model's
/// JSON: an array of {op:"replace",anchor,end_anchor?,content} /
/// {op:"insert_after",anchor,content} — anchor "0" = BOF, "EOF" = EOF for
/// insert_after. Tolerates a stringified array (models double-encode).
#[tauri::command(async)]
pub fn agent_edit_lines(path: String, edits: serde_json::Value) -> Result<String, String> {
    let abs = resolve(&path)?;
    let text = std::fs::read_to_string(&abs).map_err(crate::agent::io_said).map_err(|e| trf!("读取失败: {e}", "read failed: {e}"))?;
    let had_trailing_nl = text.ends_with('\n');
    let lines: Vec<&str> = text.lines().collect();

    // Accept array | single object | stringified array.
    let arr: Vec<serde_json::Value> = match edits {
        serde_json::Value::Array(a) => a,
        serde_json::Value::String(s) => serde_json::from_str(&s)
            .map_err(|e| trf!("edits 不是合法的 JSON 数组: {e}", "edits is not a valid JSON array: {e}"))?,
        v @ serde_json::Value::Object(_) => vec![v],
        _ => return Err(tr("edits 必须是编辑操作数组", "edits must be an array of edit operations")),
    };
    if arr.is_empty() {
        return Err(tr("edits 为空", "edits is empty"));
    }

    let as_str = |v: &serde_json::Value, k: &str| v.get(k).and_then(|x| x.as_str()).map(str::to_string);
    let mut ops: Vec<ResolvedOp> = Vec::new();
    let mut shifted_notes: Vec<String> = Vec::new();
    for (i, e) in arr.iter().enumerate() {
        let op = as_str(e, "op").unwrap_or_default();
        let content = as_str(e, "content").unwrap_or_default();
        // Anchor prefixes pasted into content = the model copied read_file
        // output verbatim; applying it would corrupt the file.
        for (ln, l) in content.lines().enumerate() {
            let t = l.trim_start();
            if let Some((before, _)) = t.split_once('→') {
                if before.len() <= 8 && before.contains(':') && !before.contains(' ') {
                    return Err(trf!(
                        "content 第 {} 行仍带着锚点前缀(如 \"22:abc→\")。请去掉每行的前缀和 → 分隔符,只保留文件内容后重试",
                        "content line {} still carries an anchor prefix (like \"22:abc→\"). Strip the prefix and the → separator from every line, keep only the file content, and retry",
                        ln + 1
                    ));
                }
            }
        }
        let new_lines: Vec<String> = if content.is_empty() {
            Vec::new()
        } else {
            content.lines().map(str::to_string).collect()
        };
        let anchor_raw = as_str(e, "anchor").unwrap_or_default();
        match op.as_str() {
            "replace" => {
                let a = parse_anchor(&anchor_raw).ok_or_else(|| trf!(
                    "第 {} 个操作的 anchor 无效:应为 read_file 里看到的 \"行号:哈希\"(如 \"22:abc\")",
                    "op {}: invalid anchor — use the \"LINE:HASH\" shown by read_file (e.g. \"22:abc\")",
                    i + 1
                ))?;
                let (s0, sh) = resolve_anchor(&a, &lines)?;
                if sh { shifted_notes.push(trf!("{}:{} → 第 {} 行", "{}:{} → line {}", a.line1, a.hash, s0 + 1)); }
                let e0 = match as_str(e, "end_anchor") {
                    Some(ea) if !ea.trim().is_empty() => {
                        let b = parse_anchor(&ea).ok_or_else(|| tr("end_anchor 无效", "invalid end_anchor"))?;
                        let (idx, sh2) = resolve_anchor(&b, &lines)?;
                        if sh2 { shifted_notes.push(trf!("{}:{} → 第 {} 行", "{}:{} → line {}", b.line1, b.hash, idx + 1)); }
                        if idx < s0 {
                            return Err(tr("end_anchor 在 anchor 之前", "end_anchor precedes anchor"));
                        }
                        idx + 1
                    }
                    _ => s0 + 1,
                };
                ops.push(ResolvedOp { start: s0, end: e0, new_lines });
            }
            "insert_after" => {
                let at = match anchor_raw.trim() {
                    "0" | "0:" => 0,
                    "EOF" | "eof" => lines.len(),
                    s => {
                        let a = parse_anchor(s).ok_or_else(|| trf!(
                            "第 {} 个操作的 anchor 无效:\"行号:哈希\"、\"0\"(文件头)或 \"EOF\"(文件尾)",
                            "op {}: invalid anchor — \"LINE:HASH\", \"0\" (BOF) or \"EOF\"",
                            i + 1
                        ))?;
                        let (idx, sh) = resolve_anchor(&a, &lines)?;
                        if sh { shifted_notes.push(trf!("{}:{} → 第 {} 行", "{}:{} → line {}", a.line1, a.hash, idx + 1)); }
                        idx + 1
                    }
                };
                if new_lines.is_empty() {
                    return Err(tr("insert_after 的 content 不能为空", "insert_after needs non-empty content"));
                }
                ops.push(ResolvedOp { start: at, end: at, new_lines });
            }
            other => {
                return Err(trf!(
                    "未知 op \"{other}\":支持 replace / insert_after",
                    "unknown op \"{other}\": supported ops are replace / insert_after"
                ));
            }
        }
    }

    // Overlap check, then bottom-up application so indices stay valid.
    let mut order: Vec<usize> = (0..ops.len()).collect();
    order.sort_by_key(|&i| (ops[i].start, ops[i].end));
    for w in order.windows(2) {
        let (a, b) = (&ops[w[0]], &ops[w[1]]);
        if b.start < a.end {
            return Err(tr("编辑区间重叠,请拆成不重叠的操作", "edit ranges overlap — split into non-overlapping ops"));
        }
    }
    cp_record(&abs);
    let was_clean = syntax_check(&abs).map(|r| r.is_ok());
    let mut new_lines_all: Vec<String> = lines.iter().map(|s| s.to_string()).collect();
    for &i in order.iter().rev() {
        let op = &ops[i];
        new_lines_all.splice(op.start..op.end, op.new_lines.iter().cloned());
    }
    let mut updated = new_lines_all.join("\n");
    if had_trailing_nl && !updated.ends_with('\n') {
        updated.push('\n');
    }
    write_text(&abs, &updated)?;

    let root = workspace()?;
    let first = order.first().map(|&i| ops[i].start).unwrap_or(0);
    let span: usize = ops.iter().map(|o| o.new_lines.len().max(1)).sum();
    let shifted = if shifted_notes.is_empty() {
        String::new()
    } else {
        trf!(
            "\n(部分锚点行号已漂移,按内容对齐: {})",
            "\n(some anchors had shifted and were matched by content: {})",
            shifted_notes.join(", ")
        )
    };
    Ok(trf!(
        "已编辑 {}({} 个操作)。{}修改后该区域(含新锚点):\n{}{}",
        "edited {} ({} op(s)).{} The region now reads (fresh anchors included):\n{}{}",
        rel_display(&root, &abs),
        ops.len(),
        shifted,
        anchored_context(&updated, first, span),
        syntax_note(&abs, was_clean)
    ))
}

/// A few numbered lines around [line0, line0+span) — edit confirmations and
/// mismatch hints both use this.
fn numbered_context(text: &str, line0: usize, span: usize) -> String {
    let lines: Vec<&str> = text.lines().collect();
    let s = line0.saturating_sub(3);
    let e = (line0 + span + 3).min(lines.len());
    let mut out = String::new();
    for (i, line) in lines.iter().enumerate().take(e).skip(s) {
        let l: String = line.chars().take(200).collect();
        out.push_str(&format!("{:>5}  {}\n", i + 1, l));
    }
    out
}

/// The 1-based lines where `needle` starts in `text`, the first several.
fn occurrence_lines(text: &str, needle: &str) -> String {
    let mut lines: Vec<String> = text
        .match_indices(needle)
        .take(8)
        .map(|(at, _)| (text[..at].matches('\n').count() + 1).to_string())
        .collect();
    if text.matches(needle).count() > 8 {
        lines.push("…".into());
    }
    lines.join(", ")
}

/// What the model is told when an edit's old_string could not be placed.
fn miss_message(m: crate::edit_match::Miss) -> String {
    match m {
        crate::edit_match::Miss::NotFound(report) => report,
        crate::edit_match::Miss::Ambiguous(at) => {
            let at = at.iter().map(|l| l.to_string()).collect::<Vec<_>>().join(", ");
            trf!(
                "old_string 不逐字匹配;忽略空白后它出现在多处(第 {at} 行),无法确定是哪一处 —— 请逐字复制,并多带一行能区分位置的上下文",
                "old_string is not verbatim, and once whitespace is set aside it matches several places (lines {at}) — copy it exactly, with a neighbouring line that tells them apart"
            )
        }
    }
}

/// How a loose match was taken, for the result the model reads.
fn located_note(file: &str, m: &crate::edit_match::Located) -> String {
    use crate::edit_match::Tier;
    let (a, b) = m.lines;
    match m.tier {
        Tier::Normalized => trf!(
            "已编辑 {file}(old_string 和文件在空白/缩进、引号、不可见字符或抄来的行号上不一致,已按唯一对得上的第 {a}-{b} 行替换;你保留未改的行按文件原样保留)。",
            "edited {file} (old_string differed from the file in whitespace, quotes, invisible characters or copied line numbers; the one place its lines match, lines {a}-{b}, was replaced — the lines you kept stay as the file has them)."
        ),
        Tier::Unescaped => trf!(
            "已编辑 {file}(old_string 里的 \\n、\\\" 是写出来的转义符,文件里对应的是真实的换行/引号;已按还原后唯一匹配的第 {a}-{b} 行替换)。",
            "edited {file} (old_string spelled out escapes such as \\n or \\\" where the file has a real newline or quote; the one place the unescaped text matches, lines {a}-{b}, was replaced)."
        ),
        Tier::Pattern => trf!(
            "已编辑 {file}(old_string 里的 \\s 是正则写法——edit_file 按原文逐字匹配,不是正则搜索;这次按空白通配唯一对上了第 {a}-{b} 行,已替换。下次直接从文件原样抄写)。",
            "edited {file} (old_string used \\s, a regular-expression class — edit_file matches the text as written, it is not a pattern search; read as whitespace it matched one place, lines {a}-{b}, which was replaced. Next time copy the text as it is)."
        ),
        Tier::Respaced => trf!(
            "已编辑 {file}(old_string 和第 {a}-{b} 行是同样的字,只是换行或空格不同;你改的那几个字已改到文件里,其余按文件原来的排版保留)。",
            "edited {file} (old_string has the same text as lines {a}-{b}, with other line breaks or spaces; the words you changed were changed in the file, and the rest keeps the file's own layout)."
        ),
        Tier::Similar => {
            let pct = (m.similarity * 100.0).round() as u32;
            trf!(
                "已编辑 {file}:old_string 没有逐字匹配,但第 {a}-{b} 行与它 {pct}% 相似且明显是唯一最接近的一处,已替换(你保留未改的行按文件原样保留)。请核对下面的结果是否符合本意。",
                "edited {file}: old_string did not match exactly, but lines {a}-{b} are {pct}% alike and clearly the one place it means, so they were replaced (the lines you kept stay as the file has them). Check below that this is what you meant."
            )
        }
    }
}

/// Can the edit being written still land? Asked WHILE the model writes it:
/// with `done` false, `old_string` is what has arrived so far (its complete
/// lines are judged); with `done` true it is finished and new_string has not
/// been written yet. `prior` are the edits of the same call already complete,
/// applied first as multi_edit would.
///
/// An Err is the same message the finished call would have earned, so the
/// caller can stop the generation there instead of paying for new_string —
/// on a long block that is most of the call. The judgement is the one the
/// edit itself makes (edit_match), so nothing that would have landed is cut:
/// a partial old_string is failed only when no place in the file keeps every
/// line so far above the floor that even the loosest match requires.
/// Anything this cannot judge — a path outside the workspace, an unreadable
/// file, a prior edit that fails — is left for the call itself to report.
#[tauri::command(async)]
pub fn agent_edit_check(path: String, prior: Vec<EditOp>, old_string: String, done: bool) -> Result<(), String> {
    let Ok(abs) = resolve(&path) else { return Ok(()) };
    let Ok(mut cur) = std::fs::read_to_string(&abs) else { return Ok(()) };
    for (i, e) in prior.iter().enumerate() {
        if e.old_string.is_empty() {
            return Ok(());
        }
        match apply_one(&cur, e, &prior[..i]) {
            Ok(next) => cur = next,
            Err(_) => return Ok(()),
        }
    }
    if old_string.trim().is_empty() || cur.contains(&old_string) {
        return Ok(());
    }
    // The old_string as the edits before it would have it (see `rebased`).
    let again = rebased(
        &EditOp { old_string: old_string.clone(), new_string: String::new(), replace_all: false },
        &prior,
    )
    .map(|r| r.old_string);
    if done {
        let found = |o: &str| cur.contains(o) || crate::edit_match::locate(&cur, o, "").is_ok();
        if again.as_deref().is_some_and(found) || crate::edit_match::named_but_for_spacing(&cur, &old_string) {
            return Ok(());
        }
        return crate::edit_match::locate(&cur, &old_string, "").map(|_| ()).map_err(miss_message);
    }
    if crate::edit_match::prefix_viable(&cur, &old_string)
        || again.as_deref().is_some_and(|o| crate::edit_match::prefix_viable(&cur, o))
    {
        return Ok(());
    }
    // What would be said of the lines written so far — they are already wrong.
    let complete = &old_string[..old_string.rfind('\n').unwrap_or(0)];
    Err(match crate::edit_match::locate(&cur, complete, "") {
        Err(miss) => miss_message(miss),
        Ok(_) => return Ok(()),
    })
}

/// Why one edit of a multi-edit did not apply.
enum EditFail {
    Miss(crate::edit_match::Miss),
    NotUnique(usize, String),
}

/// A later edit written against the file as it WAS, after an earlier edit of
/// the same call already changed that text. Small models plan a rename this
/// way — every `qty` to `quantity` first, then a line that still says
/// `line.qty * line.unit` — and in order, the later edit finds nothing. Its
/// old_string with the earlier replacements applied is the text it means;
/// its new_string gets them too where it still speaks the old way. None when
/// no earlier edit touches it.
fn rebased(e: &EditOp, earlier: &[EditOp]) -> Option<EditOp> {
    let (mut old, mut new) = (e.old_string.clone(), e.new_string.clone());
    let mut touched = false;
    for k in earlier {
        // Only an edit whose text holds the earlier one's AND more is written
        // against the text before it. The same old_string again is the same
        // target named twice: rebased, it became "replace what the first edit
        // wrote" — with a second new_string the model had garbled to nothing,
        // that deleted the line the first edit had just fixed.
        if k.old_string.is_empty() || e.old_string == k.old_string || !old.contains(&k.old_string) {
            continue;
        }
        let apply = |t: &str| {
            if k.replace_all {
                t.replace(&k.old_string, &k.new_string)
            } else {
                t.replacen(&k.old_string, &k.new_string, 1)
            }
        };
        old = apply(&old);
        if new.contains(&k.old_string) && !new.contains(&k.new_string) {
            new = apply(&new);
        }
        touched = true;
    }
    (touched && old != new).then_some(EditOp { old_string: old, new_string: new, replace_all: e.replace_all })
}

/// One edit applied to the text so far — the judgement multi_edit makes, and
/// the one the streaming check makes of the edits before the one it judges,
/// so a stream is never stopped for something the call itself would take.
fn apply_one(cur: &str, e: &EditOp, earlier: &[EditOp]) -> Result<String, EditFail> {
    let direct = |e: &EditOp| -> Result<String, EditFail> {
        let count = cur.matches(&e.old_string).count();
        match count {
            0 => crate::edit_match::locate(cur, &e.old_string, &e.new_string)
                .map(|m| m.text)
                .map_err(EditFail::Miss),
            1 => Ok(cur.replacen(&e.old_string, &e.new_string, 1)),
            _ if e.replace_all => Ok(cur.replace(&e.old_string, &e.new_string)),
            n => Err(EditFail::NotUnique(n, occurrence_lines(cur, &e.old_string))),
        }
    };
    // The very same edit again: done already, by the first one.
    if earlier.iter().any(|k| k.old_string == e.old_string && k.new_string == e.new_string) && !cur.contains(&e.old_string) {
        return Ok(cur.to_string());
    }
    match direct(e) {
        Err(EditFail::Miss(miss)) => match rebased(e, earlier) {
            Some(r) => direct(&r).map_err(|_| EditFail::Miss(miss)),
            None => Err(EditFail::Miss(miss)),
        },
        other => other,
    }
}

#[derive(serde::Deserialize)]
pub struct EditOp {
    pub old_string: String,
    pub new_string: String,
    #[serde(default)]
    pub replace_all: bool,
}

/// Several exact-match edits to ONE file, applied atomically: every edit is
/// validated against the in-memory result of the previous ones, and the file
/// is only written when all of them land — a failure changes nothing.
#[tauri::command(async)]
pub fn agent_multi_edit(path: String, edits: Vec<EditOp>) -> Result<String, String> {
    if edits.is_empty() {
        return Err(tr("edits 为空", "no edits given"));
    }
    let abs = resolve(&path)?;
    let text = std::fs::read_to_string(&abs).map_err(crate::agent::io_said).map_err(|e| trf!("读取失败: {e}", "read failed: {e}"))?;
    let mut cur = text;
    let total = edits.len();
    // An edit that changes nothing is no reason to refuse the others: with two
    // good ones beside it, a 4B was told "nothing applied", took it that only
    // the third had failed, sent that one five times and then rewrote the file.
    let same: Vec<usize> = (1..=total).filter(|n| !edits[n - 1].old_string.is_empty() && edits[n - 1].old_string == edits[n - 1].new_string).collect();
    if same.len() == total {
        return Err(trf!(
            "{total} 条编辑的 old_string 与 new_string 都一字不差,没有要改的:文件现在就是你写的样子。不用改就去做下一步;要改就把 new_string 写成改后的文字。",
            "in all {total} edits old_string and new_string are word for word the same, so there is nothing to change: the file already reads as you wrote it. If it is right, go on to the next step; if not, write what it should become in new_string."
        ));
    }
    let mut fixed_before: Vec<EditOp> = Vec::with_capacity(edits.len());
    for (i, e) in edits.iter().enumerate() {
        let n = i + 1;
        if e.old_string.is_empty() {
            return Err(trf!("第 {n}/{total} 条 old_string 为空;未应用任何修改", "edit {n}/{total} has an empty old_string — nothing changed"));
        }
        if e.old_string == e.new_string {
            continue;
        }
        let fixed = crate::edit_match::spelled_out_breaks(&e.new_string, &e.old_string).unwrap_or_else(|| e.new_string.clone());
        let fixed = crate::edit_match::tabbed_like_file(&fixed, &e.old_string, &cur)
            .or_else(|| crate::edit_match::makefile_recipe_tabs(&fixed, &e.old_string, &path))
            .unwrap_or(fixed);
        let e = &EditOp { old_string: e.old_string.clone(), new_string: fixed, replace_all: e.replace_all };
        // replace_all with no verbatim match still takes one unique loose match
        // (an E4B's retyped block, indented six where the file has four, failed
        // only because it also asked for replace_all), and an edit written
        // against text an earlier edit already changed is rebased onto it.
        match apply_one(&cur, e, &fixed_before) {
            Ok(next) => cur = next,
            Err(EditFail::Miss(miss)) => {
                return Err(trf!(
                    "第 {n}/{total} 条编辑失败,整个 multi_edit 原子回退、文件未改动(前 {} 条都对得上,修好这一条即可):\n{}",
                    "edit {n}/{total} failed — multi_edit is atomic, nothing changed (the {} before it matched; fix this one):\n{}",
                    n - 1,
                    miss_message(miss)
                ));
            }
            Err(EditFail::NotUnique(count, at)) => {
                return Err(trf!(
                    "第 {n}/{total} 条 old_string 出现 {count} 次(第 {at} 行),不唯一;文件未改动。要全部替换就给这一条加 \"replace_all\": true,只改其中一处就多带一行能区分位置的上下文。",
                    "edit {n}/{total} is not unique ({count} matches, lines {at}) — nothing changed. To change every one, give this edit \"replace_all\": true; to change one, add a neighbouring line that tells them apart."
                ));
            }
        }
        fixed_before.push(EditOp {
            old_string: e.old_string.clone(),
            new_string: e.new_string.clone(),
            replace_all: e.replace_all,
        });
    }
    cp_record(&abs);
    let was_clean = syntax_check(&abs).map(|r| r.is_ok());
    write_text(&abs, &cur)?;
    let root = workspace()?;
    if !same.is_empty() {
        let which = same.iter().map(usize::to_string).collect::<Vec<_>>().join(", ");
        return Ok(trf!(
            "已编辑 {}(应用 {} 处修改;第 {which} 条的新旧内容一样,那里不用改){}",
            "edited {} ({} edits applied; in edit {which} old and new are the same, so there was nothing to change there){}",
            rel_display(&root, &abs),
            total - same.len(),
            syntax_note(&abs, was_clean)
        ));
    }
    Ok(trf!(
        "已编辑 {}(应用全部 {total} 处修改){}",
        "edited {} (all {total} edits applied){}",
        rel_display(&root, &abs),
        syntax_note(&abs, was_clean)
    ))
}

// ---- Browser automation tools (CDP; see browser.rs) ----

#[tauri::command]
pub async fn browser_navigate(url: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || crate::browser::navigate(&url))
        .await
        .map_err(|e| trf!("浏览器任务异常: {e}", "browser task failed: {e}"))?
}

/// Reload the current page, cache ignored — after editing local files the
/// loaded DOM is stale and re-screenshotting it proves nothing.
#[tauri::command]
pub async fn browser_refresh() -> Result<String, String> {
    tokio::task::spawn_blocking(crate::browser::refresh)
        .await
        .map_err(|e| trf!("浏览器任务异常: {e}", "browser task failed: {e}"))?
}

/// Tall full-page captures get SEGMENTED, never squeezed: a 1:4 page pushed
/// through a total-pixel vision budget lands at ~350 px wide — the model
/// misread prices and invented a product off exactly that strip (owner
/// walkthrough, the Hello-Kitty page). Tiles are viewport-proportioned so
/// each one downscales to a fully legible image, and EVERY pixel of the page
/// stays in the set — full-page semantics, zero information loss. Encode
/// transients also shrink: N small ViT passes replace one giant one.
/// Returns the tile bounds (y, height) top-to-bottom. A page up to 1.35 tiles
/// tall stays a single image, so normal pages are untouched.
///
/// `pick_cut` is an optional content-aware boundary chooser:
/// given a candidate cut row, it returns the FLATTEST row nearby (whitespace
/// between page sections). A hard cut at a fixed offset halved a product
/// card and the model saw it in NEITHER half; overlapping tiles duplicated
/// content and diluted multi-image attention (both measured on the owner's
/// Hello-Kitty page). Cutting in section gaps splits nothing and adds
/// nothing.
fn tile_bounds_with(
    width: u32,
    height: u32,
    pick_cut: Option<&dyn Fn(u32) -> u32>,
) -> Vec<(u32, u32)> {
    let tile_h = ((width as f64) * 0.72) as u32;
    if height as f64 <= tile_h as f64 * 1.35 {
        return vec![(0, height)];
    }
    let mut out = Vec::new();
    let mut y = 0u32;
    while y < height {
        let remaining = height - y;
        // Trailing sliver (<40% of a tile) folds into the final tile.
        if remaining < tile_h + (tile_h * 2) / 5 {
            out.push((y, remaining));
            break;
        }
        let target = y + tile_h;
        let cut = pick_cut.map(|f| f(target)).unwrap_or(target).clamp(y + tile_h / 2, height);
        out.push((y, cut - y));
        y = cut;
    }
    out
}

/// The flattest row (lowest horizontal variance ≈ blank/gap) within ±20% of
/// a tile around `target` — sampled sparsely, cost is negligible even on a
/// 27 MP capture.
fn flattest_row_near(img: &image::DynamicImage, target: u32, window: u32) -> u32 {
    use image::GenericImageView;
    let (w, h) = (img.width(), img.height());
    let lo = target.saturating_sub(window).max(1);
    let hi = (target + window).min(h - 1);
    let mut best = (u64::MAX, target);
    let mut row = lo;
    while row <= hi {
        let mut sum = 0u64;
        let mut sum2 = 0u64;
        let mut n = 0u64;
        let mut x = 0u32;
        while x < w {
            let p = img.get_pixel(x, row);
            let lum = (p[0] as u64 + p[1] as u64 + p[2] as u64) / 3;
            sum += lum;
            sum2 += lum * lum;
            n += 1;
            x += 16;
        }
        let var = sum2 / n - (sum / n) * (sum / n);
        if var < best.0 {
            best = (var, row);
        }
        row += 6;
    }
    best.1
}

/// Full-page screenshot (auto-scrolls to trigger lazy content).
///
/// Returns the WHOLE page as line 0, marked `full:<path>`, then one temp PNG
/// path per SEGMENT (top to bottom) — one segment for normal pages, several
/// for tall ones. The two audiences want different things from one capture:
/// the model is fed segments, because a picture is read in a single forward
/// pass and a tall page as one image is an allocation no engine wants; the
/// step card wants the page. Handing the card `shots[0]` gave it the top
/// segment, which reads exactly like a viewport snapshot and is why a
/// full-page capture appeared to take none of the page below the fold.
#[tauri::command]
pub async fn browser_screenshot() -> Result<String, String> {
    let png = tokio::task::spawn_blocking(crate::browser::screenshot)
        .await
        .map_err(|e| trf!("浏览器任务异常: {e}", "browser task failed: {e}"))??;
    let img = match image::load_from_memory(&png) {
        Ok(i) => i,
        // Undecodable capture: hand it over untouched rather than failing.
        Err(_) => {
            let p = write_shot(png)?;
            return Ok(format!("full:{p}\n{p}"));
        }
    };
    let (w, h) = (img.width(), img.height());
    let tile_h = ((w as f64) * 0.72) as u32;
    let window = tile_h / 5;
    let picker = |target: u32| flattest_row_near(&img, target, window);
    let tiles = tile_bounds_with(w, h, Some(&picker));
    // The untiled capture, kept whatever the tiling decides — it is what the
    // card previews and what a download hands over.
    let full = write_shot(png)?;
    if tiles.len() == 1 {
        return Ok(format!("full:{full}\n{full}"));
    }
    let mut paths = Vec::new();
    for (i, (y, th)) in tiles.iter().enumerate() {
        let tile = img.crop_imm(0, *y, w, *th);
        let mut buf = std::io::Cursor::new(Vec::new());
        tile.to_rgb8()
            .write_to(&mut buf, image::ImageFormat::Png)
            .map_err(|e| trf!("截图分段失败: {e}", "screenshot tiling failed: {e}"))?;
        let path = crate::pictures::shot_path(Some(i));
        std::fs::write(&path, buf.into_inner())
            .map_err(|e| trf!("写入失败: {e}", "write failed: {e}"))?;
        paths.push(path.to_string_lossy().to_string());
    }
    Ok(format!("full:{full}\n{}", paths.join("\n")))
}

/// Snapshot of just the current viewport (immediate) — for lazy-load pages,
/// after scrolling. Returns a temp PNG path attached to the next turn.
#[tauri::command]
pub async fn browser_snapshot() -> Result<String, String> {
    let png = tokio::task::spawn_blocking(crate::browser::snapshot)
        .await
        .map_err(|e| trf!("浏览器任务异常: {e}", "browser task failed: {e}"))??;
    write_shot(png)
}

/// Scroll the page (to "bottom"/"top" or by pixels) to trigger lazy loading.
#[tauri::command]
pub async fn browser_scroll(to: Option<String>, by: Option<f64>) -> Result<String, String> {
    tokio::task::spawn_blocking(move || crate::browser::scroll_page(to, by))
        .await
        .map_err(|e| trf!("浏览器任务异常: {e}", "browser task failed: {e}"))?
}

fn write_shot(png: Vec<u8>) -> Result<String, String> {
    let path = crate::pictures::shot_path(None);
    std::fs::write(&path, png).map_err(crate::agent::io_said).map_err(|e| trf!("写入失败: {e}", "write failed: {e}"))?;
    Ok(path.to_string_lossy().to_string())
}

/// The current Code session's browser tabs: list, new, select, close.
#[tauri::command]
pub async fn browser_tabs(action: Option<String>, index: Option<usize>, url: Option<String>) -> Result<String, String> {
    tokio::task::spawn_blocking(move || crate::browser::tabs(action.as_deref().unwrap_or("list"), index, url))
        .await
        .map_err(|e| trf!("浏览器任务异常: {e}", "browser task failed: {e}"))?
}

#[tauri::command]
pub async fn browser_eval(expression: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || crate::browser::eval(&expression))
        .await
        .map_err(|e| trf!("浏览器任务异常: {e}", "browser task failed: {e}"))?
}

#[tauri::command]
pub async fn browser_click(
    selector: Option<String>,
    text: Option<String>,
    // One call, several clicks in order (form flows / wizards).
    steps: Option<Vec<ClickStep>>,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || match steps {
        Some(s) if !s.is_empty() => {
            crate::browser::click_seq(s.into_iter().map(|c| (c.selector, c.text)).collect())
        }
        _ => crate::browser::click(selector, text),
    })
    .await
    .map_err(|e| trf!("浏览器任务异常: {e}", "browser task failed: {e}"))?
}

#[derive(serde::Deserialize)]
pub struct ClickStep {
    pub selector: Option<String>,
    pub text: Option<String>,
}

#[derive(serde::Deserialize)]
pub struct TypeStep {
    pub selector: Option<String>,
    pub label: Option<String>,
    pub text: String,
}

#[tauri::command]
pub async fn browser_key(
    keys: Option<Vec<String>>,
    key: Option<String>,
    selector: Option<String>,
    label: Option<String>,
) -> Result<String, String> {
    // `key` and `keys` are the same thing: models write one or the other, and
    // refusing the wrong shape costs a round trip to learn nothing.
    let keys: Vec<String> = keys
        .filter(|k| !k.is_empty())
        .or_else(|| key.map(|k| vec![k]))
        .unwrap_or_default();
    if keys.is_empty() {
        return Err(trf!(
            "browser_key 需要 \"key\"(如 \"Enter\")或 \"keys\"",
            "browser_key needs \"key\" (e.g. \"Enter\") or \"keys\""
        ));
    }
    tokio::task::spawn_blocking(move || crate::browser::press_keys(keys, selector, label))
        .await
        .map_err(|e| trf!("浏览器任务异常: {e}", "browser task failed: {e}"))?
}

#[tauri::command]
pub async fn browser_type(
    selector: Option<String>,
    label: Option<String>,
    text: Option<String>,
    // One call, several fields filled in order (a whole form at once).
    steps: Option<Vec<TypeStep>>,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || match steps {
        Some(s) if !s.is_empty() => {
            crate::browser::type_seq(s.into_iter().map(|t| (t.selector, t.label, t.text)).collect())
        }
        _ => crate::browser::type_text(selector, label, text.unwrap_or_default()),
    })
    .await
    .map_err(|e| trf!("浏览器任务异常: {e}", "browser task failed: {e}"))?
}

#[tauri::command]
pub async fn browser_console() -> Result<String, String> {
    tokio::task::spawn_blocking(crate::browser::console)
        .await
        .map_err(|e| trf!("浏览器任务异常: {e}", "browser task failed: {e}"))?
}

/// Digest of the current page's interactive elements (links/buttons/inputs),
/// or, given a selector, the elements it matches.
#[tauri::command]
pub async fn browser_read(selector: Option<String>) -> Result<String, String> {
    tokio::task::spawn_blocking(move || crate::browser::read_page(selector))
        .await
        .map_err(|e| trf!("浏览器任务异常: {e}", "browser task failed: {e}"))?
}

/// Close this Code session's tabs — and the browser, when no other session
/// has one open.
#[tauri::command]
pub async fn browser_close() -> Result<String, String> {
    tokio::task::spawn_blocking(|| {
        crate::browser::close_for(&current_session());
        tr("已关闭浏览器", "browser closed")
    })
    .await
    .map_err(|e| trf!("浏览器任务异常: {e}", "browser task failed: {e}"))
}

/// Settings → Code: run the agent's browser hidden (headless). Applies the
/// next time the browser starts.
#[tauri::command]
pub fn browser_set_headless(on: bool) {
    crate::browser::set_headless(on);
}

/// Result of rendering a Canvas HTML string headlessly: a screenshot path + the
/// page's console output/errors — the model's "visual + console" pair.
#[derive(serde::Serialize)]
pub struct CanvasCapture {
    pub image: String,
    pub console: String,
}

/// Render a self-contained HTML string in a dedicated HEADLESS browser (never
/// pops a window) and return both a screenshot path and the page's console —
/// the Canvas "see the current page + its errors" path. Writes the PNG under
/// the app cache dir, not the workspace.
#[tauri::command]
pub async fn browser_render_html(app: tauri::AppHandle, html: String) -> Result<CanvasCapture, String> {
    use tauri::Manager;
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("canvas-shots");
    std::fs::create_dir_all(&dir).map_err(crate::agent::io_said).map_err(|e| trf!("写入失败: {e}", "write failed: {e}"))?;
    let html_path = dir.join("canvas.html");
    std::fs::write(&html_path, html).map_err(crate::agent::io_said).map_err(|e| trf!("写入失败: {e}", "write failed: {e}"))?;
    let url = format!("file://{}", html_path.display());
    let (png, console) = tokio::task::spawn_blocking(move || crate::browser::capture_headless(&url))
        .await
        .map_err(|e| trf!("浏览器任务异常: {e}", "browser task failed: {e}"))??;
    let png_path = dir.join("canvas-shot.png");
    std::fs::write(&png_path, png).map_err(crate::agent::io_said).map_err(|e| trf!("写入失败: {e}", "write failed: {e}"))?;
    Ok(CanvasCapture { image: png_path.to_string_lossy().to_string(), console })
}

/// Resolve a workspace-relative image path to a confined absolute path for the
/// `view_image` tool. Enforces the same sandbox as every other file tool, and
/// checks the file exists and is a supported image — so the vision model only
/// ever sees images from inside the workspace.
/// Extract readable text (and cached embedded images) from a document in the
/// workspace — pdf / docx / xlsx / pptx. `read_file` routes here from the
/// frontend so the Code agent reads documents the same way chat attachments
/// do. Scanned / image-only PDFs with almost no text layer get a few embedded
/// images OCR'd automatically so text-only models still see the content;
/// vision models can additionally `view_image` the cached page images.
#[tauri::command]
pub async fn agent_read_doc(app: tauri::AppHandle, path: String, offset: Option<usize>) -> Result<String, String> {
    use tauri::Manager as _;
    read_doc(&path, app.path().app_data_dir().ok().map(|d| d.join("ocr-models")), offset).await
}

/// A document's text from line `offset` (1-based) on, up to `cap` characters
/// and ended with a line: the text, its first and last line, and how many
/// there are.
fn doc_page(text: &str, offset: Option<usize>, cap: usize) -> (String, usize, usize, usize) {
    let lines: Vec<&str> = text.lines().collect();
    let first = offset.unwrap_or(1).clamp(1, lines.len().max(1));
    let (mut out, mut used, mut last) = (String::new(), 0usize, first - 1);
    for l in &lines[(first - 1).min(lines.len())..] {
        let n = l.chars().count() + 1;
        if used + n > cap && used > 0 {
            break;
        }
        if used > 0 {
            out.push('\n');
        }
        // One line longer than all of it: its start.
        out.extend(l.chars().take(cap));
        used += n;
        last += 1;
    }
    (out, first, last.max(first), lines.len().max(1))
}

/// `agent_read_doc` for a caller that has no window (toolserver).
pub(crate) async fn read_doc(path: &str, models_dir: Option<PathBuf>, offset: Option<usize>) -> Result<String, String> {
    read_doc_core(resolve(path)?, models_dir, offset).await
}

/// Testable core of `agent_read_doc` — `models_dir` enables the scanned-PDF
/// OCR fallback (None in contexts without an app handle).
pub(crate) async fn read_doc_core(
    abs: PathBuf,
    models_dir: Option<PathBuf>,
    offset: Option<usize>,
) -> Result<String, String> {
    const DOC_MAX_CHARS: usize = 40_000;

    if !abs.is_file() {
        return Err(trf!("文件不存在: {}", "file not found: {}", abs.display()));
    }
    let ext = abs.extension().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
    let abs_str = abs.to_string_lossy().to_string();
    // A scan's pages, where a PDF has no text: read and looked at below. Its
    // error was given back as it came, and that part never reached.
    let mut scan: Option<String> = None;
    let text = match ext.as_str() {
        "pdf" => {
            let p = abs_str.clone();
            let read = tokio::task::spawn_blocking(move || crate::rag::extract_pdf(&p)).await.map_err(|e| e.to_string())?;
            match read {
                Err(e) if crate::rag::is_scan(&e) => {
                    scan = Some(e);
                    String::new()
                }
                other => other?,
            }
        }
        "docx" => crate::rag::extract_docx(&abs_str)?,
        "xlsx" => crate::rag::extract_xlsx(&abs_str)?,
        "pptx" => crate::rag::extract_pptx(&abs_str)?,
        _ => {
            return Err(trf!(
                "不支持的文档类型: .{ext} — 文本文件请直接用 read_file",
                "unsupported document type: .{ext} — for plain text use read_file"
            ))
        }
    };

    let images = {
        let p = abs_str.clone();
        let pages = scan.is_some();
        tokio::task::spawn_blocking(move || {
            if pages {
                crate::docimg::pdf_page_images(&p, 8, &crate::pictures::dir())
            } else {
                crate::docimg::extract_embedded_images(&p, 8, &crate::pictures::dir())
            }
        })
        .await
        .unwrap_or_default()
    };
    if let (Some(why), true) = (&scan, images.is_empty()) {
        return Err(why.clone());
    }

    let whole = text.trim();
    let total = whole.chars().count();
    let (text, first, last, lines) = doc_page(whole, offset, DOC_MAX_CHARS);

    // Scanned document: the text layer is empty/thin but pages exist as
    // images — OCR a few so the content is readable without vision.
    let mut ocr_note = String::new();
    if total < 200 && !images.is_empty() {
        if let Some(models_dir) = models_dir {
            for (i, img) in images.iter().take(4).enumerate() {
                if let Ok(t) = crate::ocr::ocr_image(models_dir.clone(), img.clone()).await {
                    let t = t.trim().to_string();
                    if !t.is_empty() {
                        ocr_note.push_str(&format!("\n--- 图片 {} OCR ---\n{t}\n", i + 1));
                    }
                }
            }
        }
    }

    let mut out = trf!(
        "[.{ext} 文档已提取 {total} 字符{}]\n{text}",
        "[.{ext} document text extracted, {total} chars{}]\n{text}",
        if first > 1 || last < lines {
            trf!(",第 {first}-{last} 行,共 {lines} 行", ", lines {first}-{last} of {lines}")
        } else {
            String::new()
        }
    );
    // It said that it was cut, and there was no way to the rest.
    if last < lines {
        out.push_str(&trf!(
            "\n\n[后面还有 {} 行;继续阅读请用 offset={}]",
            "\n\n[{} more lines; continue with offset={}]",
            lines - last,
            last + 1
        ));
    }
    if !ocr_note.is_empty() {
        out.push_str(&tr(
            "\n\n[文本层极少——已自动 OCR 内嵌图片:]",
            "\n\n[scanned document — embedded images were OCR'd:]",
        ));
        out.push_str(&ocr_note);
    }
    if !images.is_empty() {
        out.push_str(&trf!(
            "\n\n[内嵌图片 ×{} 已缓存——需要看图表/照片内容时,用 view_image 打开这些路径:]\n{}",
            "\n\n[{} embedded image(s) cached — open these paths with view_image to see charts/photos:]\n{}",
            images.len(),
            images.join("\n")
        ));
    }
    Ok(out)
}

#[tauri::command(async)]
pub fn agent_resolve_image(path: String) -> Result<String, String> {
    // Images extracted from documents (agent_read_doc / chat attachments)
    // live in the app's own folder — no directory grant needed. Guard
    // against `..` escapes by re-checking the CANONICAL path's prefix.
    if let Ok(canon) = std::fs::canonicalize(&path) {
        if crate::pictures::is_ours(&canon) && canon.is_file() {
            return Ok(canon.to_string_lossy().to_string());
        }
    }
    let abs = resolve(&path)?;
    let ext = abs
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    if !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "bmp" | "gif") {
        return Err(trf!(
            "不是支持的图片格式: {path} — 支持 png/jpg/jpeg/webp/bmp/gif",
            "not a supported image: {path} — png/jpg/jpeg/webp/bmp/gif only"
        ));
    }
    if !abs.is_file() {
        return Err(trf!("图片不存在: {path}", "image not found: {path}"));
    }
    Ok(abs.to_string_lossy().to_string())
}

/// File outline: the definition lines (functions/classes/structs/…) with line
/// numbers, so the model can navigate a big file without reading it whole.
/// Regex-free keyword heuristics that cover Rust/TS/JS/Python/Go/Swift/etc.
#[tauri::command(async)]
pub fn agent_outline(path: String) -> Result<String, String> {
    let abs = resolve(&path)?;
    if abs.is_dir() {
        return Err(tr("这是一个目录，请用 list_dir", "that's a directory — use list_dir"));
    }
    let text = std::fs::read_to_string(&abs).map_err(crate::agent::io_said).map_err(|e| trf!("读取失败: {e}", "read failed: {e}"))?;
    let mut out = String::new();
    let mut n = 0;
    for (i, line) in text.lines().enumerate() {
        if !is_symbol_line(line.trim_start()) {
            continue;
        }
        let sig: String = line.trim_end().chars().take(160).collect();
        out.push_str(&format!("{:>5}  {sig}\n", i + 1));
        n += 1;
        if n >= 300 {
            out.push_str(&tr("… (更多定义已省略)\n", "… (more omitted)\n"));
            break;
        }
    }
    if out.is_empty() {
        return Ok(tr(
            "(未识别到符号定义 — 用 read_file 直接查看)",
            "(no definitions recognized — read the file directly with read_file)",
        ));
    }
    Ok(out)
}

/// `read_file` with `symbol`: the enclosing definition (brace-matched for
/// {}-languages, indentation-scoped for Python), plus every call site in the
/// workspace — target + callers in one round trip.
fn read_symbol_context(path: &str, sym: &str) -> Result<String, String> {
    let root = workspace()?;
    let abs = resolve(path)?;
    let text = std::fs::read_to_string(&abs).map_err(crate::agent::io_said).map_err(|e| trf!("读取失败: {e}", "read failed: {e}"))?;
    let lines: Vec<&str> = text.lines().collect();

    // Locate the definition line: a symbol line that names `sym`.
    let word_hit = |line: &str| -> bool {
        line.match_indices(sym).any(|(i, _)| {
            let before = line[..i].chars().next_back();
            let after = line[i + sym.len()..].chars().next();
            !matches!(before, Some(c) if c.is_alphanumeric() || c == '_')
                && !matches!(after, Some(c) if c.is_alphanumeric() || c == '_')
        })
    };
    let def_idx = lines.iter().position(|l| is_symbol_line(l.trim_start()) && word_hit(l));
    let Some(def_idx) = def_idx else {
        // Help the model recover: list the definitions this file DOES have.
        let mut have = Vec::new();
        for (i, l) in lines.iter().enumerate() {
            if is_symbol_line(l.trim_start()) {
                have.push(format!("  L{}: {}", i + 1, l.trim().chars().take(120).collect::<String>()));
                if have.len() >= 20 {
                    break;
                }
            }
        }
        return Err(trf!(
            "文件里没有名为 {sym} 的定义。该文件的定义有:\n{}",
            "no definition named {sym} in {path}. The file's definitions are:\n{}",
            have.join("\n")
        ));
    };

    // Block extent: brace matching from the def line; if the def line opens no
    // brace (Python etc.), take the indentation-scoped suite instead.
    let def_indent = lines[def_idx].len() - lines[def_idx].trim_start().len();
    let mut end_idx = def_idx;
    let mut depth = 0i32;
    let mut saw_brace = false;
    'outer: for (i, line) in lines.iter().enumerate().skip(def_idx) {
        for ch in line.chars() {
            match ch {
                '{' => {
                    depth += 1;
                    saw_brace = true;
                }
                '}' => {
                    depth -= 1;
                    if saw_brace && depth == 0 {
                        end_idx = i;
                        break 'outer;
                    }
                }
                _ => {}
            }
        }
        if i > def_idx + 400 {
            end_idx = i;
            break;
        }
        end_idx = i;
    }
    if !saw_brace {
        // Indentation scope (def foo(): …) — run until a non-blank line at or
        // below the definition's indentation.
        end_idx = def_idx;
        for (i, line) in lines.iter().enumerate().skip(def_idx + 1) {
            if line.trim().is_empty() {
                end_idx = i;
                continue;
            }
            let ind = line.len() - line.trim_start().len();
            if ind <= def_indent {
                break;
            }
            end_idx = i;
            if i > def_idx + 400 {
                break;
            }
        }
        while end_idx > def_idx && lines[end_idx].trim().is_empty() {
            end_idx -= 1;
        }
    }

    let mut out = trf!("[符号 {sym} · {path} L{}-L{}]\n", "[symbol {sym} · {path} L{}-L{}]\n", def_idx + 1, end_idx + 1);
    for (i, line) in lines.iter().enumerate().take(end_idx + 1).skip(def_idx) {
        out.push_str(&format!("{:>5}  {}\n", i + 1, line.trim_end()));
    }

    // Call sites across the workspace (word-boundary, def line excluded).
    let rel_self = rel_display(&root, &abs);
    let mut callers = Vec::new();
    'walk: for entry in walkdir::WalkDir::new(&root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| walked(e, false))
        .flatten()
    {
        if !entry.file_type().is_file() {
            continue;
        }
        if entry.metadata().map(|m| m.len() > SEARCH_MAX_FILE).unwrap_or(true) {
            continue;
        }
        let Ok(bytes) = std::fs::read(entry.path()) else { continue };
        if bytes.iter().take(512).any(|&b| b == 0) {
            continue;
        }
        let ftext = String::from_utf8_lossy(&bytes);
        if !ftext.contains(sym) {
            continue;
        }
        let frel = rel_display(&root, entry.path());
        for (i, line) in ftext.lines().enumerate() {
            if frel == rel_self && i >= def_idx && i <= end_idx {
                continue; // the definition itself
            }
            if word_hit(line) {
                callers.push(format!("{frel}:{}: {}", i + 1, line.trim().chars().take(140).collect::<String>()));
                if callers.len() >= 12 {
                    break 'walk;
                }
            }
        }
    }
    if callers.is_empty() {
        out.push_str(&tr(
            "\n调用者: 工作区内没有其它引用\n",
            "\ncallers: no other references in the workspace\n",
        ));
    } else {
        out.push_str(&trf!("\n调用者 ({} 处):\n{}\n", "\ncallers ({}):\n{}\n", callers.len(), callers.join("\n")));
    }
    Ok(out)
}

fn is_symbol_line(t: &str) -> bool {
    let t = t
        .trim_start_matches("export ")
        .trim_start_matches("default ")
        .trim_start_matches("declare ")
        .trim_start_matches("pub(crate) ")
        .trim_start_matches("pub ")
        .trim_start_matches("unsafe ")
        .trim_start_matches("async ")
        .trim_start_matches("static ")
        .trim_start_matches("abstract ")
        .trim_start_matches("public ")
        .trim_start_matches("private ")
        .trim_start_matches("protected ");
    const KEYWORDS: [&str; 13] = [
        "fn ", "def ", "class ", "struct ", "enum ", "trait ", "impl ", "interface ", "type ",
        "function ", "func ", "mod ", "macro_rules!",
    ];
    if KEYWORDS.iter().any(|k| t.starts_with(k)) {
        return true;
    }
    // JS/TS arrow-function or function-expression bindings.
    (t.starts_with("const ") || t.starts_with("let ") || t.starts_with("var "))
        && (t.contains("=>") || t.contains("function"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
}

/// One level of directory listing (directories first, then files, sorted).
#[tauri::command(async)]
pub fn agent_list_dir(path: Option<String>) -> Result<Vec<DirEntry>, String> {
    let abs = match path {
        Some(p) if !p.trim().is_empty() && p != "." => resolve(&p)?,
        _ => workspace()?,
    };
    let rd = std::fs::read_dir(&abs).map_err(crate::agent::io_said).map_err(|e| trf!("列目录失败: {e}", "list failed: {e}"))?;
    let mut out: Vec<DirEntry> = Vec::new();
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
        let size = e.metadata().map(|m| m.len()).unwrap_or(0);
        out.push(DirEntry { name, is_dir, size });
    }
    out.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });
    Ok(out)
}

/// Glob files by pattern (relative to the workspace, e.g. `src/**/*.rs`).
/// Matches are confined the way every other file tool's paths are: an
/// absolute pattern replaces the root outright when joined, and `../` walks
/// out of it, so the results — not the pattern — are checked, and a pattern
/// that only reaches outside asks for the directory the way a read does.
#[tauri::command(async)]
pub fn agent_glob(pattern: String) -> Result<Vec<String>, String> {
    let root = workspace()?;
    let full = root.join(&pattern);
    let full = full.to_str().ok_or_else(|| tr("无效的模式", "invalid pattern"))?;
    let mut hits: Vec<String> = Vec::new();
    let mut outside: Option<PathBuf> = None;
    for entry in glob::glob(full).map_err(|e| e.to_string())?.flatten() {
        if !entry.is_file() {
            continue;
        }
        let checked = canonical_or_lexical(&lexical_normalize(&entry));
        if !(checked.starts_with(&root) || in_granted_dirs(&checked)) {
            if outside.is_none() {
                outside = Some(checked);
            }
            continue;
        }
        hits.push(rel_display(&root, &checked));
        if hits.len() >= MAX_GLOB_HITS {
            break;
        }
    }
    if hits.is_empty() {
        if let Some(out) = outside {
            return Err(need_grant_err(&out, &pattern));
        }
    }
    hits.sort();
    Ok(hits)
}

/// How far the filename search looks once it has as many hits as were asked
/// for: far enough to see any ordinary workspace whole.
const LIST_ENOUGH: usize = 50_000;

/// Fast filename listing for the composer's @-mention picker: the workspace's
/// files (VCS/build dirs and hidden ones left out), optionally those whose
/// relative path contains `query`, best first — the name starts with it, the
/// name has it, a folder on the way has it — and the shortest path first
/// among equals. Ranked before it is cut: the first dozen hits of the walk
/// used to be all there was, and the file meant was often not among them.
#[tauri::command(async)]
pub fn agent_list_files(query: Option<String>, limit: Option<usize>) -> Result<Vec<String>, String> {
    let root = workspace()?;
    let q = query.unwrap_or_default().to_lowercase();
    let cap = limit.unwrap_or(200).min(1000);
    let mut hits: Vec<(u8, usize, String)> = Vec::new();
    for (seen, entry) in walk_files(&root, false).enumerate() {
        if seen >= LIST_ENOUGH && hits.len() >= cap {
            break;
        }
        let rel = rel_display(&root, entry.path());
        let low = rel.to_lowercase();
        if !low.contains(&q) {
            continue;
        }
        let name = low.rsplit('/').next().unwrap_or(&low);
        let tier = if name.starts_with(&q) {
            0
        } else if name.contains(&q) {
            1
        } else {
            2
        };
        hits.push((tier, rel.len(), rel));
    }
    hits.sort();
    hits.truncate(cap);
    Ok(hits.into_iter().map(|(_, _, rel)| rel).collect())
}

/// Which of `paths` — as the agent wrote them, relative or absolute — are no
/// longer there. Asked after an `rm`, of the files written this turn. One
/// that cannot be looked at is not reported gone.
#[tauri::command(async)]
pub fn agent_gone_files(paths: Vec<String>) -> Result<Vec<String>, String> {
    let root = workspace()?;
    let gone = |p: &String| {
        std::fs::symlink_metadata(root.join(p)).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
    };
    Ok(paths.into_iter().filter(gone).collect())
}

// ---------------------------------------------------------------------------
// Checkpoints: a per-turn journal of every file's FIRST-touch original state
// (written by the agent's write/edit tools). Reverting restores the originals
// newest-turn-first, so "rewind to before turn N" is safe. Session-scoped,
// bash side effects are not journaled (same trade-off as Claude Code rewind).
// ---------------------------------------------------------------------------

struct CpEntry {
    path: PathBuf,
    /// The file's bytes before the first agent touch this turn; `None` = the
    /// file did not exist (revert deletes it).
    original: Option<Vec<u8>>,
}
struct Checkpoint {
    id: u64,
    entries: Vec<CpEntry>,
}
static CHECKPOINTS: Mutex<Vec<Checkpoint>> = Mutex::new(Vec::new());
static CP_NEXT_ID: AtomicU64 = AtomicU64::new(1);
const CP_MAX: usize = 40;
const CP_MAX_FILE: u64 = 8 * 1024 * 1024; // don't journal giant files

/// Record `abs`'s current state into the active checkpoint (first touch only).
fn cp_record(abs: &Path) {
    if only_working_out() {
        return;
    }
    let mut cps = CHECKPOINTS.lock().unwrap();
    let Some(cp) = cps.last_mut() else { return };
    if cp.entries.iter().any(|e| e.path == abs) {
        return;
    }
    if std::fs::metadata(abs).map(|m| m.len() > CP_MAX_FILE).unwrap_or(false) {
        return;
    }
    let original = std::fs::read(abs).ok();
    cp.entries.push(CpEntry { path: abs.to_path_buf(), original });
}

/// Open a new checkpoint for the coming turn; returns its id.
#[tauri::command]
pub fn agent_checkpoint_begin() -> u64 {
    let mut cps = CHECKPOINTS.lock().unwrap();
    let id = CP_NEXT_ID.fetch_add(1, Ordering::Relaxed);
    cps.push(Checkpoint { id, entries: Vec::new() });
    if cps.len() > CP_MAX {
        cps.remove(0);
    }
    id
}

/// Restore the workspace to the state BEFORE checkpoint `id`: every checkpoint
/// with id >= `id` is reverted, newest first.
#[tauri::command(async)]
pub fn agent_checkpoint_revert_to(id: u64) -> Result<String, String> {
    let mut cps = CHECKPOINTS.lock().unwrap();
    let mut restored = 0usize;
    let mut removed = 0usize;
    while cps.last().map(|c| c.id >= id).unwrap_or(false) {
        let cp = cps.pop().unwrap();
        for e in cp.entries.iter().rev() {
            match &e.original {
                Some(bytes) => {
                    if let Some(parent) = e.path.parent() {
                        let _ = std::fs::create_dir_all(parent);
                    }
                    if std::fs::write(&e.path, bytes).is_ok() {
                        restored += 1;
                    }
                }
                None => {
                    if std::fs::remove_file(&e.path).is_ok() {
                        removed += 1;
                    }
                }
            }
        }
    }
    Ok(trf!(
        "已回滚：恢复 {restored} 个文件，删除 {removed} 个新建文件",
        "reverted: {restored} file(s) restored, {removed} new file(s) removed"
    ))
}

fn cp_clear() {
    CHECKPOINTS.lock().unwrap().clear();
}

/// One file a turn changed, net: what it held before the turn first touched
/// it, and what it holds now.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CpChange {
    /// Absolute path — what undo is keyed by.
    pub path: String,
    /// As the card shows it: relative to the workspace when inside it.
    pub rel: String,
    /// Text before the turn (absent when the turn created it, or not text).
    pub before: Option<String>,
    /// Text now (absent when it no longer exists, or not text).
    pub after: Option<String>,
    pub created: bool,
    pub deleted: bool,
    /// Not text: counted as changed, shown without a diff.
    pub binary: bool,
}

fn cp_text(bytes: &[u8]) -> Option<String> {
    if bytes.contains(&0) {
        return None;
    }
    String::from_utf8(bytes.to_vec()).ok()
}

/// Every file checkpoint `id`'s turn changed — net of edits it made and then
/// took back — for the summary card at the end of the turn.
#[tauri::command(async)]
pub fn agent_checkpoint_changes(id: u64) -> Vec<CpChange> {
    let cps = CHECKPOINTS.lock().unwrap();
    let Some(cp) = cps.iter().find(|c| c.id == id) else {
        return Vec::new();
    };
    let root = workspace().ok();
    let mut out = Vec::new();
    for e in &cp.entries {
        let now = std::fs::read(&e.path).ok();
        if now == e.original {
            continue;
        }
        let rel = root
            .as_ref()
            .and_then(|r| e.path.strip_prefix(r).ok())
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|| e.path.to_string_lossy().to_string());
        let before = e.original.as_deref().map(cp_text);
        let after = now.as_deref().map(cp_text);
        let binary = matches!(before, Some(None)) || matches!(after, Some(None));
        out.push(CpChange {
            path: e.path.to_string_lossy().to_string(),
            rel,
            before: before.flatten(),
            after: after.flatten(),
            created: e.original.is_none(),
            deleted: now.is_none(),
            binary,
        });
    }
    out
}

/// Put `path` back as it was: `original` written out, or the file removed
/// when there was none.
fn cp_put_back(path: &Path, original: Option<&[u8]>) -> Result<(), String> {
    match original {
        Some(bytes) => {
            if let Some(parent) = path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            std::fs::write(path, bytes).map_err(crate::agent::io_said)
        }
        None => match std::fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.to_string()),
        },
    }
}

/// Undo one file of checkpoint `id`'s turn: back to what it held before the
/// turn first touched it, byte for byte — or gone, if the turn created it.
#[tauri::command(async)]
pub fn agent_checkpoint_revert_file(id: u64, path: String) -> Result<(), String> {
    let cps = CHECKPOINTS.lock().unwrap();
    let entry = cps
        .iter()
        .find(|c| c.id == id)
        .and_then(|c| c.entries.iter().find(|e| e.path.to_string_lossy() == path.as_str()))
        .ok_or_else(|| {
            tr(
                "这一轮的改动记录已经不在了(应用重启过,或切换过工作区)",
                "this turn's record is gone (the app restarted, or the workspace changed)",
            )
        })?;
    cp_put_back(&entry.path, entry.original.as_deref())
}

/// Undo one file from what the summary card kept of it, for a turn whose
/// checkpoint the app no longer holds: `content` written back, or the file
/// removed when it is None (the turn created it). Confined to the workspace,
/// and not journaled — this is the user taking an edit back, not the agent
/// making one.
#[tauri::command(async)]
pub fn agent_restore_file(path: String, content: Option<String>) -> Result<(), String> {
    let abs = resolve(&path)?;
    cp_put_back(&abs, content.as_deref().map(str::as_bytes))
}

// ---------------------------------------------------------------------------
// Ranked code search (BM25 over line-window chunks) — a "which file handles X?"
// tool that beats grep for the model: multi-term, ranked, typo-tolerant-ish.
// ---------------------------------------------------------------------------

const SEARCH_MAX_FILE: u64 = 200 * 1024; // skip huge files
const SEARCH_MAX_TOTAL: usize = 24 * 1024 * 1024; // stop scanning past this much text
const SEARCH_CHUNK_LINES: usize = 30;
const SEARCH_CHUNK_OVERLAP: usize = 8;

/// Lowercased alphanumeric tokens, with camelCase / snake_case split so
/// `getUserName` matches "user name".
fn code_tokens(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    each_code_token(s, |t| out.push(t.to_string()));
    out
}

/// `code_tokens`, one at a time and without keeping them: counting a
/// repository's words needs no list of them.
fn each_code_token(s: &str, mut token: impl FnMut(&str)) {
    fn flush(word: &mut String, token: &mut impl FnMut(&str)) {
        if word.len() > 1 {
            if word.is_ascii() {
                word.make_ascii_lowercase();
                token(word);
            } else {
                token(&word.to_lowercase());
            }
        }
        word.clear();
    }
    let mut word = String::new();
    let mut prev_lower = false;
    for c in s.chars() {
        if !c.is_alphanumeric() {
            flush(&mut word, &mut token);
            prev_lower = false;
            continue;
        }
        // split camelCase boundaries
        if prev_lower && c.is_uppercase() {
            flush(&mut word, &mut token);
        }
        prev_lower = c.is_lowercase();
        word.push(c);
    }
    flush(&mut word, &mut token);
}

/// Ranked code search: BM25 over line-window chunks, AGGREGATED PER FILE and
/// fused with a filename-match signal and an exact-phrase boost, then dressed
/// with the file's matching definition lines (same heuristic as `outline`).
/// One call answers "which files handle X, and through which functions?" —
/// the decide/filter work small models used to do across many grep rounds.
#[tauri::command(async)]
pub fn agent_search_code(query: String, k: Option<usize>) -> Result<String, String> {
    let root = workspace()?;
    let q_tokens = code_tokens(&query);
    if q_tokens.is_empty() {
        return Err(tr("查询为空", "empty query"));
    }
    let q_lower = query.to_lowercase();
    let top_files = k.unwrap_or(6).clamp(1, 20);

    struct Chunk {
        file: usize,
        /// Its lines in the file, 0-based, the end left out.
        lines: std::ops::Range<usize>,
        /// How often each of the query's tokens occurs in it.
        tf: Vec<u32>,
        len: u32,
    }
    let mut files: Vec<(String, String)> = Vec::new(); // (rel, full text)
    let mut chunks: Vec<Chunk> = Vec::new();
    // In how many chunks each of the query's tokens occurs.
    let mut df: Vec<u32> = vec![0; q_tokens.len()];
    let mut scanned = 0usize;
    crate::par::in_order(
        FILE_BATCH,
        walk_files(&root, false),
        |entry| {
            if entry.metadata().map(|m| m.len() > SEARCH_MAX_FILE).unwrap_or(true) {
                return None;
            }
            let bytes = std::fs::read(entry.path()).ok()?;
            if bytes.iter().take(512).any(|&b| b == 0) {
                return None; // binary
            }
            let text = String::from_utf8_lossy(&bytes).into_owned();
            let lines: Vec<&str> = text.lines().collect();
            let mut found = Vec::new();
            let mut start = 0usize;
            while start < lines.len() {
                let end = (start + SEARCH_CHUNK_LINES).min(lines.len());
                let mut tf = vec![0u32; q_tokens.len()];
                let mut len = 0u32;
                for line in &lines[start..end] {
                    each_code_token(line, |t| {
                        len += 1;
                        for (n, q) in tf.iter_mut().zip(&q_tokens) {
                            *n += (q == t) as u32;
                        }
                    });
                }
                if len > 0 {
                    found.push((start..end, tf, len));
                }
                if end == lines.len() {
                    break;
                }
                start = end - SEARCH_CHUNK_OVERLAP;
            }
            Some((rel_display(&root, entry.path()), text, found))
        },
        |got| {
            let Some((rel, text, found)) = got else { return true };
            scanned += text.len();
            for (lines, tf, len) in found {
                for (d, n) in df.iter_mut().zip(&tf) {
                    *d += (*n > 0) as u32;
                }
                chunks.push(Chunk { file: files.len(), lines, tf, len });
            }
            files.push((rel, text));
            scanned <= SEARCH_MAX_TOTAL
        },
    );

    if chunks.is_empty() {
        return Ok(tr("(没有匹配的代码)", "(no matches)"));
    }
    let n = chunks.len() as f32;
    let avg_len: f32 = chunks.iter().map(|c| c.len as f32).sum::<f32>() / n;
    let (k1, b) = (1.4f32, 0.75f32);
    let score_of = |c: &Chunk| -> f32 {
        let mut score = 0f32;
        for (&tf, &dfi) in c.tf.iter().zip(&df) {
            if tf == 0 {
                continue;
            }
            let dfi = dfi as f32;
            let idf = ((n - dfi + 0.5) / (dfi + 0.5) + 1.0).ln();
            let tf = tf as f32;
            score += idf * (tf * (k1 + 1.0)) / (tf + k1 * (1.0 - b + b * c.len as f32 / avg_len));
        }
        score
    };

    // Per-file aggregation: sum of the two best chunks + fusion signals.
    struct FileRank {
        best: Option<usize>, // index of best chunk
        top2: [f32; 2],
        hits: usize,
    }
    let mut ranks: Vec<FileRank> = files.iter().map(|_| FileRank { best: None, top2: [0.0; 2], hits: 0 }).collect();
    for (i, c) in chunks.iter().enumerate() {
        let s = score_of(c);
        if s <= 0.0 {
            continue;
        }
        let r = &mut ranks[c.file];
        r.hits += 1;
        if s > r.top2[0] {
            r.top2[1] = r.top2[0];
            r.top2[0] = s;
            r.best = Some(i);
        } else if s > r.top2[1] {
            r.top2[1] = s;
        }
    }
    let max_chunk = ranks.iter().map(|r| r.top2[0]).fold(0f32, f32::max).max(f32::EPSILON);

    let mut scored: Vec<(usize, f32, bool, bool)> = Vec::new(); // (fid, score, name_hit, exact_hit)
    for (fid, r) in ranks.iter().enumerate() {
        let mut score = r.top2[0] + r.top2[1];
        // Filename signal: query tokens appearing in the path outrank body-only
        // matches ("auth" should surface auth.ts even with sparse text hits).
        let name_toks = code_tokens(&files[fid].0);
        let name_hit = q_tokens.iter().any(|t| name_toks.contains(t));
        if name_hit {
            score += 0.6 * max_chunk;
        }
        // Exact-phrase boost: a literal (case-insensitive) occurrence of the
        // whole query is grep-grade evidence.
        let exact_hit = q_tokens.len() > 1 && files[fid].1.to_lowercase().contains(&q_lower);
        if exact_hit {
            score += 0.8 * max_chunk;
        }
        if score > 0.0 {
            scored.push((fid, score, name_hit, exact_hit));
        }
    }
    if scored.is_empty() {
        return Ok(tr("(没有匹配的代码)", "(no matches)"));
    }
    scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    scored.truncate(top_files);

    let mut out = tr("相关文件 (ranked):\n", "relevant files (ranked):\n");
    for (rank, (fid, score, name_hit, exact_hit)) in scored.iter().enumerate() {
        let (rel, text) = &files[*fid];
        let mut tags = Vec::new();
        if *name_hit {
            tags.push(tr("文件名匹配", "name match"));
        }
        if *exact_hit {
            tags.push(tr("精确短语", "exact phrase"));
        }
        let tag_str = if tags.is_empty() { String::new() } else { format!(" · {}", tags.join(" · ")) };
        out.push_str(&trf!(
            "\n{}. {rel}  (score {:.2} · {} 处命中{tag_str})\n",
            "\n{}. {rel}  (score {:.2} · {} hit(s){tag_str})\n",
            rank + 1,
            score,
            ranks[*fid].hits
        ));
        // Matching definition lines — the file's API surface for this query.
        let mut syms = 0;
        for (i, line) in text.lines().enumerate() {
            let t = line.trim_start();
            if !is_symbol_line(t) {
                continue;
            }
            let lt = t.to_lowercase();
            if q_tokens.iter().any(|q| lt.contains(q.as_str())) {
                out.push_str(&format!("   定义 L{}: {}\n", i + 1, t.chars().take(140).collect::<String>()));
                syms += 1;
                if syms >= 4 {
                    break;
                }
            }
        }
        if let Some(ci) = ranks[*fid].best {
            let c = &chunks[ci];
            let body = text.lines().skip(c.lines.start).take(c.lines.len()).collect::<Vec<_>>().join("\n");
            out.push_str(&format!(
                "   ── {rel}:{} ──\n{}\n",
                c.lines.start + 1,
                body.chars().take(500).collect::<String>()
            ));
        }
    }
    Ok(out)
}

/// The most files read ahead of what a search has taken.
const FILE_BATCH: usize = 1024;
/// How much of a file is looked at to tell text from binary.
const TEXT_PROBE: usize = 8000;

/// Run `line(number, text)` over a text file's lines, 1-based, until it says
/// stop. False when the file is binary (a NUL near its start) or unreadable.
///
/// Read as it goes, never whole: a workspace can hold a model or a video of
/// tens of gigabytes, and a search used to load each one into memory only to
/// see that it was binary.
fn each_text_line(path: &Path, mut line: impl FnMut(usize, &str) -> bool) -> bool {
    use std::io::{BufRead, Read};
    let Ok(file) = std::fs::File::open(path) else { return false };
    let mut head = Vec::with_capacity(TEXT_PROBE);
    if (&file).take(TEXT_PROBE as u64).read_to_end(&mut head).is_err() || head.contains(&0) {
        return false;
    }
    let mut rd = std::io::BufReader::with_capacity(64 * 1024, std::io::Cursor::new(head).chain(file));
    let mut buf = Vec::new();
    let mut n = 0;
    loop {
        buf.clear();
        match rd.read_until(b'\n', &mut buf) {
            Ok(0) => return true,
            Ok(_) => {}
            Err(_) => return false,
        }
        n += 1;
        if buf.last() == Some(&b'\n') {
            buf.pop();
            if buf.last() == Some(&b'\r') {
                buf.pop();
            }
        }
        if !line(n, &String::from_utf8_lossy(&buf)) {
            return true;
        }
    }
}

/// Whether a walk goes into `e`, or lists it: not VCS, dependency and build
/// folders, nor anything hidden unless `hidden`. Where the walk starts always
/// counts, whatever it is called: a workspace that is itself named `build`,
/// or a search pointed at `dist`, used to find nothing at all.
fn walked(e: &walkdir::DirEntry, hidden: bool) -> bool {
    if e.depth() == 0 {
        return true;
    }
    let name = e.file_name().to_string_lossy();
    (hidden || !name.starts_with('.')) && !(e.file_type().is_dir() && SKIP_DIRS.contains(&name.as_ref()))
}

/// Every file under `start`, in walk order.
fn walk_files(start: &Path, hidden: bool) -> impl Iterator<Item = walkdir::DirEntry> {
    walkdir::WalkDir::new(start)
        .into_iter()
        .filter_entry(move |e| walked(e, hidden))
        .flatten()
        .filter(|e| e.file_type().is_file())
}

/// Regex content search over the workspace (skips VCS/build/binary dirs).
#[tauri::command(async)]
pub fn agent_grep(
    pattern: String,
    path: Option<String>,
    glob: Option<String>,
) -> Result<String, String> {
    let root = workspace()?;
    let start = match path {
        Some(p) if !p.trim().is_empty() && p != "." => resolve(&p)?,
        _ => root.clone(),
    };
    let re = regex::Regex::new(&pattern).map_err(|e| trf!("正则无效: {e}", "bad regex: {e}"))?;
    let glob_matcher = match glob {
        Some(g) if !g.trim().is_empty() => Some(
            glob::Pattern::new(&g).map_err(|e| trf!("glob 无效: {e}", "bad glob: {e}"))?,
        ),
        _ => None,
    };

    let files = walk_files(&start, true).filter_map(|e| {
        let rel = rel_display(&root, e.path());
        glob_matcher.as_ref().is_none_or(|g| g.matches(&rel)).then(|| (e.into_path(), rel))
    });
    let mut out = String::new();
    let mut n = 0usize;
    crate::par::in_order(
        FILE_BATCH,
        files,
        |(path, rel)| {
            let mut hits: Vec<String> = Vec::new();
            let read = each_text_line(&path, |i, line| {
                if re.is_match(line) {
                    let shown: String = line.chars().take(300).collect();
                    hits.push(format!("{rel}:{i}: {}\n", shown.trim_end()));
                }
                hits.len() < MAX_GREP_MATCHES
            });
            if read { hits } else { Vec::new() }
        },
        |hits| {
            for hit in hits {
                out.push_str(&hit);
                n += 1;
                if n >= MAX_GREP_MATCHES {
                    out.push_str(&tr("… (更多结果已省略)\n", "… (more matches omitted)\n"));
                    return false;
                }
            }
            true
        },
    );
    if n == 0 {
        out.push_str("(无匹配 / no matches)");
    }
    Ok(out)
}

/// Quick locate: find files whose PATH contains `query`, and (unless
/// `names_only`) lines whose CONTENT contains `query` — literal, case-
/// insensitive, no regex. Fills the gap between `glob` (name PATTERNS) and
/// `grep` (content REGEX): "find anything to do with X" in one call.
#[tauri::command(async)]
pub fn agent_search_files(
    query: String,
    path: Option<String>,
    names_only: Option<bool>,
) -> Result<String, String> {
    const MAX_NAME_HITS: usize = 60;
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return Err(tr("query 为空", "empty query"));
    }
    let root = workspace()?;
    let start = match path {
        Some(p) if !p.trim().is_empty() && p != "." => resolve(&p)?,
        _ => root.clone(),
    };
    let contents = !names_only.unwrap_or(false);

    let mut name_hits: Vec<String> = Vec::new();
    let mut content_out = String::new();
    let mut content_n = 0usize;
    let mut name_capped = false;

    crate::par::in_order(
        FILE_BATCH,
        walk_files(&start, true),
        |entry| {
            let rel = rel_display(&root, entry.path());
            let mut hits: Vec<String> = Vec::new();
            let read = contents
                && each_text_line(entry.path(), |i, line| {
                    if line.to_lowercase().contains(&needle) {
                        let shown: String = line.chars().take(300).collect();
                        hits.push(format!("{rel}:{i}: {}\n", shown.trim_end()));
                    }
                    hits.len() < MAX_GREP_MATCHES
                });
            (rel, if read { hits } else { Vec::new() })
        },
        |(rel, hits)| {
            // Name match on the workspace-relative path.
            if name_hits.len() < MAX_NAME_HITS {
                if rel.to_lowercase().contains(&needle) {
                    name_hits.push(rel);
                }
            } else {
                name_capped = true;
            }
            for hit in hits {
                content_out.push_str(&hit);
                content_n += 1;
                if content_n >= MAX_GREP_MATCHES {
                    content_out.push_str(&tr("… (更多结果已省略)\n", "… (more matches omitted)\n"));
                    return false;
                }
            }
            true
        },
    );

    if name_hits.is_empty() && content_n == 0 {
        return Ok(tr("(无匹配)", "(no matches)"));
    }

    let mut out = String::new();
    if !name_hits.is_empty() {
        out.push_str(&trf!("文件名匹配 ({} 个):\n", "file-name matches ({}):\n", name_hits.len()));
        for h in &name_hits {
            out.push_str(&format!("  {h}\n"));
        }
        if name_capped {
            out.push_str(&tr("  … (更多文件名已省略)\n", "  … (more names omitted)\n"));
        }
    }
    if contents {
        out.push_str(&trf!(
            "\n内容匹配{}:\n{}",
            "\nfile-content matches{}:\n{}",
            if content_n == 0 { tr(", 无", ", none") } else { String::new() },
            content_out
        ));
    }
    Ok(out.trim_end().to_string())
}

// ---------------------------------------------------------------------------
// Sandboxed bash
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BashResult {
    pub stdout: String,
    pub stderr: String,
    pub code: i32,
    pub timed_out: bool,
    /// Set when the still-running command was auto-moved to the background
    /// (dev-server signature in its output): the background job's id. The
    /// old behavior — wait out the full timeout, then KILL the server the
    /// model just started — cost the whole timeout AND the server.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bg_id: Option<u64>,
    /// With `bg_id`: the command stopped to ask for input (or is a program
    /// that only works typed into) and kept running in the background, where
    /// bg_input answers it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub awaiting_input: bool,
    /// The line it stopped on, when one reads as a question.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    /// It waits for keys, not a line: its terminal is in key-by-key mode (a
    /// menu, an editor), where typed words are keystrokes too.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub key_mode: bool,
    /// With `bg_id`: the command itself FINISHED (`code` is its exit) and what
    /// went on running is something it left behind — a `cmd &` child, or a
    /// helper a tool forks off (Homebrew does) — adopted so it is reaped like
    /// any other job. Not a server the command became.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub detached: bool,
}

/// macOS seatbelt profile: allow everything by default, then deny all writes and
/// re-allow only inside the workspace, the user's session-granted directories,
/// and the standard temp dirs. Reads, exec and network stay available (agents
/// need `git`, `npm`, compilers). Built per bash call, so a fresh grant applies
/// to the next command immediately.
#[cfg(target_os = "macos")]
fn seatbelt_profile(root: &Path) -> String {
    let grants: String = GRANTED_DIRS
        .lock()
        .unwrap()
        .iter()
        .map(|d| format!(" (subpath \"{}\")", d.display()))
        .collect();
    // Build caches that live OUTSIDE the workspace: xcodebuild unconditionally
    // writes DerivedData + its log store under ~/Library/Developer, so without
    // these every xcodebuild dies on "You don't have permission to save
    // 'Build' in the folder 'Logs'" and the model degrades to syntax-only
    // checks (CalendarApp audit). SwiftPM keeps its caches under ~/Library too.
    let home = std::env::var("HOME").unwrap_or_default();
    let build_caches = if home.is_empty() {
        String::new()
    } else {
        // The full class, not one victim at a time (calculator/minesweeper
        // audits): every mainstream toolchain keeps registries/caches under
        // $HOME, and a denied write there reads as "the sandbox forbids this
        // language" to a model. Tool HOMES (registries, toolchains, stores)
        // plus per-tool cache dirs — nothing here holds user documents or
        // credentials; the hard edge (Documents, dotfiles, ~/.ssh, system
        // paths, other apps' data) stays denied.
        let tool_homes = [
            "Library/Developer",          // Xcode DerivedData/logs
            "Library/org.swift.swiftpm",  // SwiftPM
            "Library/pnpm",               // pnpm store
            ".cargo", ".rustup",          // Rust registry + toolchains
            "go",                         // Go module cache (~/go/pkg/mod)
            ".gradle", ".m2",             // JVM builds
            ".pub-cache",                 // Dart/Flutter
            ".gem",                       // Ruby user gems
            ".bun", ".cocoapods", ".composer",
            ".npm",                       // npm (env-redirected too; belt+braces)
            ".cache",                     // Linux-convention caches (uv, pre-commit, huggingface…)
        ];
        let tool_caches = [
            "com.apple.dt.Xcode", "org.swift.swiftpm", "pip", "go-build",
            "Yarn", "deno", "uv", "pypoetry", "composer", "CocoaPods",
            "ms-playwright", "puppeteer", "node-gyp", "pnpm",
        ];
        let mut s = String::new();
        for d in tool_homes {
            s.push_str(&format!(" (subpath \"{home}/{d}\")"));
        }
        for d in tool_caches {
            s.push_str(&format!(" (subpath \"{home}/Library/Caches/{d}\")"));
        }
        s
    };
    format!(
        "(version 1)\n(allow default)\n(deny file-write*)\n(allow file-write* \
         (subpath \"{root}\"){grants}{build_caches} (subpath \"/private/tmp\") (subpath \"/tmp\") \
         (subpath \"/private/var/folders\") (subpath \"/var/folders\") \
         (literal \"/dev/null\") (literal \"/dev/stdout\") (literal \"/dev/stderr\") \
         (literal \"/dev/dtracehelper\") (literal \"/dev/tty\"))",
        root = root.display()
    )
}

/// A Finder-launched GUI app inherits a minimal PATH (`/usr/bin:/bin:…`) that
/// misses Homebrew, cargo, nvm, … — so `npm`, `node`, `python3` from user
/// installs "don't exist" inside agent shells. Build a PATH that prepends the
/// common tool locations (only those that exist) to whatever we inherited.
#[cfg(unix)]
fn augmented_path() -> String {
    let home = std::env::var("HOME").unwrap_or_default();
    let mut dirs: Vec<String> = vec![
        "/opt/homebrew/bin".into(),
        "/opt/homebrew/sbin".into(),
        "/usr/local/bin".into(),
        format!("{home}/.cargo/bin"),
        format!("{home}/.local/bin"),
        format!("{home}/.bun/bin"),
        format!("{home}/.deno/bin"),
        format!("{home}/go/bin"),
    ];
    // nvm keeps node under versioned dirs — add the newest one if present.
    let nvm = PathBuf::from(format!("{home}/.nvm/versions/node"));
    if let Ok(entries) = std::fs::read_dir(&nvm) {
        let mut versions: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
        // Numeric, not lexicographic: as strings "v9.x" sorts AFTER "v20.x".
        versions.sort_by_key(|p| {
            let name = p.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
            let mut parts = name.trim_start_matches('v').split('.').map(|s| s.parse::<u64>().unwrap_or(0));
            (parts.next().unwrap_or(0), parts.next().unwrap_or(0), parts.next().unwrap_or(0))
        });
        if let Some(latest) = versions.last() {
            dirs.push(latest.join("bin").to_string_lossy().to_string());
        }
    }
    let mut path: Vec<String> = dirs.into_iter().filter(|d| Path::new(d).is_dir()).collect();
    // The user's own PATH: an AppImage's start script puts its own folders
    // ahead of it (`hostenv`).
    if let Some(cur) = crate::hostenv::var("PATH") {
        for p in cur.split(':') {
            if !path.iter().any(|x| x == p) {
                path.push(p.to_string());
            }
        }
    }
    path.join(":")
}

/// Stream a pipe into a shared, tail-capped buffer — incremental on purpose:
/// the run_bash poll loop can inspect output WHILE the command runs, which is
/// what makes dev-server detection and mid-run background conversion possible.
/// `truncated` flips the first time old bytes are dropped to honor the cap.
fn shared_stream(
    mut r: impl Read + Send + 'static,
    buf: Arc<Mutex<Vec<u8>>>,
    truncated: Arc<AtomicBool>,
    // Where a command's streams are also merged in arrival order — the screen
    // a command waiting for input is read from.
    tee: Option<Arc<Mutex<Vec<u8>>>>,
    // Bytes read so far, across the command's streams: a buffer at its cap
    // stops growing, so its length cannot say whether output is still coming.
    seen: Option<Arc<AtomicU64>>,
) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut chunk = [0u8; 4096];
        while let Ok(n) = r.read(&mut chunk) {
            if n == 0 {
                break;
            }
            {
                let mut b = buf.lock().unwrap();
                b.extend_from_slice(&chunk[..n]);
                if b.len() > MAX_OUTPUT_BYTES {
                    let cut = b.len() - MAX_OUTPUT_BYTES;
                    b.drain(..cut);
                    truncated.store(true, Ordering::Relaxed);
                }
            }
            if let Some(tee) = &tee {
                append_capped(tee, &chunk[..n]);
            }
            if let Some(seen) = &seen {
                seen.fetch_add(n as u64, Ordering::Relaxed);
            }
        }
    })
}

/// Append to a live buffer, keeping its newest MAX_OUTPUT_BYTES.
fn append_capped(buf: &Arc<Mutex<Vec<u8>>>, bytes: &[u8]) {
    let mut b = buf.lock().unwrap();
    b.extend_from_slice(bytes);
    if b.len() > MAX_OUTPUT_BYTES {
        let cut = b.len() - MAX_OUTPUT_BYTES;
        b.drain(..cut);
    }
}

/// Decode captured console bytes for the model. Valid UTF-8 passes through.
/// Anything else on Windows is in the machine's own code page — console
/// programs (`dir`, cmd's error messages) write in the OEM one. This used to
/// assume GBK, which is right on a Simplified Chinese machine and mojibake on
/// every other: Japanese (Shift-JIS), Korean, Traditional Chinese, Russian…
fn decode_console_bytes(slice: &[u8]) -> String {
    #[cfg(windows)]
    return match std::str::from_utf8(slice) {
        Ok(ok) => ok.to_owned(),
        Err(_) => console_encoding().decode(slice).0.into_owned(),
    };
    #[cfg(not(windows))]
    String::from_utf8_lossy(slice).into_owned()
}

/// The encoding this Windows machine's console output is in: the OEM code
/// page, else the ANSI one when the OEM page is one encoding_rs does not
/// implement (the DOS pages 437/850 of Western machines), else windows-1252.
#[cfg(windows)]
fn console_encoding() -> &'static encoding_rs::Encoding {
    static ENC: std::sync::OnceLock<&'static encoding_rs::Encoding> = std::sync::OnceLock::new();
    ENC.get_or_init(|| {
        // SAFETY: plain queries with no arguments.
        let (oem, ansi) = unsafe {
            (windows::Win32::Globalization::GetOEMCP(), windows::Win32::Globalization::GetACP())
        };
        codepage::to_encoding(oem as u16)
            .or_else(|| codepage::to_encoding(ansi as u16))
            .unwrap_or(encoding_rs::WINDOWS_1252)
    })
}


/// Final decode of a shared (already tail-capped) buffer. The buffer keeps the
/// TAIL on overflow — for shell output that's the right end to keep (the error
/// is at the bottom), and the tool registry's cap policy for bash agrees.
fn shared_cap_decode(buf: &Arc<Mutex<Vec<u8>>>, truncated: &Arc<AtomicBool>) -> String {
    let s = decode_console_bytes(&buf.lock().unwrap());
    if truncated.load(Ordering::Relaxed) {
        trf!("… (前面输出已截断)\n{s}", "… (earlier output truncated)\n{s}")
    } else {
        s
    }
}

/// Last few KB of a live shared buffer as text — the window the dev-server
/// signature check reads. Small on purpose: it runs inside the poll loop.
fn shared_tail(buf: &Arc<Mutex<Vec<u8>>>) -> String {
    let b = buf.lock().unwrap();
    let start = b.len().saturating_sub(6 * 1024);
    String::from_utf8_lossy(&b[start..]).into_owned()
}

/// Any live members left in the command's process group? A shell that exits
/// after `server &` leaves the server running in the group — untracked, it
/// becomes a port-squatting zombie that survives the session (live-app bug).
fn group_alive(pgid: u32) -> bool {
    #[cfg(unix)]
    unsafe {
        libc::kill(-(pgid as i32), 0) == 0
    }
    #[cfg(not(unix))]
    {
        let _ = pgid;
        false
    }
}

/// Ground truth for "this command is a server": its process group holds a
/// LISTENING TCP socket. Output banners are only the fast path — the live-app
/// walkthrough caught `python3 -m http.server` block-buffering its banner
/// under a pipe, so the text never arrives and a banner-only detector waits
/// out the full timeout and kills the server.
fn listening_socket(pgid: u32) -> bool {
    !listening_ports(pgid).is_empty()
}

/// The TCP ports a process group listens on, lowest first; none where that
/// cannot be told (Windows, or no lsof).
fn listening_ports(pgid: u32) -> Vec<u16> {
    #[cfg(unix)]
    {
        let Ok(out) = std::process::Command::new("lsof")
            .host_env()
            .args(["-nP", "-a", "-g", &pgid.to_string(), "-iTCP", "-sTCP:LISTEN", "-Fn"])
            .stdin(Stdio::null())
            .output()
        else {
            return Vec::new();
        };
        let mut ports: Vec<u16> = String::from_utf8_lossy(&out.stdout)
            .lines()
            .filter_map(|l| l.strip_prefix('n')?.rsplit(':').next()?.parse().ok())
            .collect();
        ports.sort_unstable();
        ports.dedup();
        ports
    }
    #[cfg(not(unix))]
    {
        let _ = pgid;
        Vec::new()
    }
}

/// Dev-server heartbeat in command output: a local origin URL or an explicit
/// "listening" line. The FAST path only (vite/next print instantly);
/// `listening_socket` is the authoritative check for banner-silent servers.
fn server_signature(tail: &str) -> bool {
    let t = tail.to_ascii_lowercase();
    const URLS: [&str; 5] = [
        "http://localhost",
        "https://localhost",
        "http://127.0.0.1",
        "http://0.0.0.0",
        "http://[::1]",
    ];
    const PHRASES: [&str; 6] = [
        "listening on",
        "serving http",
        "accepting connections",
        "development server running",
        "server running at",
        "uvicorn running on",
    ];
    URLS.iter().any(|u| t.contains(u)) || PHRASES.iter().any(|p| t.contains(p))
}

/// Does this shell command invoke `sudo` (as a command word, not a substring
/// of an unrelated token like "sudoers")?
pub(crate) fn command_uses_sudo(command: &str) -> bool {
    let b = command.as_bytes();
    let mut i = 0;
    while let Some(pos) = command[i..].find("sudo") {
        let s = i + pos;
        let before_ok = s == 0 || matches!(b[s - 1], b' ' | b'\t' | b'\n' | b';' | b'&' | b'|' | b'(');
        let after = s + 4;
        let after_ok = after >= b.len() || matches!(b[after], b' ' | b'\t' | b'\n');
        if before_ok && after_ok {
            return true;
        }
        i = s + 4;
    }
    false
}

/// How many times the foreground commands were stopped (`stop_commands`): one
/// that sees it change while it runs is ended.
static STOPS: AtomicU64 = AtomicU64::new(0);

/// End the commands a turn is waiting on: the turn was cancelled, and an
/// editor waits for the agent to be done with it. What runs in the background
/// goes on.
pub fn stop_commands() {
    STOPS.fetch_add(1, Ordering::SeqCst);
    // Now, not at its next look: the process may be about to end.
    for pid in foreground().iter() {
        kill_tree(*pid);
    }
}

/// The commands running in the foreground, by their shell's pid.
static FOREGROUND: Mutex<Vec<u32>> = Mutex::new(Vec::new());

fn foreground() -> std::sync::MutexGuard<'static, Vec<u32>> {
    FOREGROUND.lock().unwrap_or_else(|p| p.into_inner())
}

/// A command counted among them until it has ended, or gone to the
/// background.
struct InForeground(u32);

impl InForeground {
    fn new(pid: u32) -> Self {
        foreground().push(pid);
        Self(pid)
    }
}

impl Drop for InForeground {
    fn drop(&mut self) {
        foreground().retain(|p| *p != self.0);
    }
}

fn run_bash(
    root: &Path,
    command: &str,
    timeout: Duration,
    // Some(password) for an approved sudo run: fed to `sudo -S` on stdin (never
    // in argv / the command string / logs) and the command runs UN-sandboxed
    // (a privileged action the user explicitly approved — it can't work inside
    // the seatbelt write-jail anyway).
    stdin: Option<String>,
    sandboxed: bool,
    // Some(grace): after this long, a still-running command whose output shows
    // a dev-server signature is MOVED to the background registry instead of
    // blocking to the timeout and then being killed. None disables conversion
    // (validate_change, sudo runs).
    bg_convert: Option<Duration>,
) -> Result<BashResult, String> {
    // A program that is a conversation or a screen — a REPL, an editor, a
    // scaffolder's questionnaire — starts in a terminal of its own.
    if bg_convert.is_some() && stdin.is_none() && crate::terminal::interactive_command(command) {
        return run_in_terminal(root, command, timeout);
    }
    let mut cmd = build_command(root, command, sandboxed);
    // Any other command that asks something gets to wait for the answer: its
    // stdin is a terminal (unix) or an open pipe (Windows) instead of nothing,
    // and one that stops on a question moves to the background below. Not for
    // test runners, which become watchers that never exit when stdin is a
    // terminal, nor PowerShell, which waits for its stdin to close.
    let asks = bg_convert.is_some()
        && stdin.is_none()
        && !crate::terminal::test_command(command)
        && !(cfg!(windows) && runs_powershell(command));
    #[cfg(unix)]
    let mut tty: Option<std::fs::File> = None;
    #[cfg(unix)]
    let input_stdio = if stdin.is_some() {
        Stdio::piped()
    } else if asks {
        match crate::terminal::stdin_tty() {
            Ok((master, slave)) => {
                tty = Some(master);
                Stdio::from(slave)
            }
            Err(_) => Stdio::null(),
        }
    } else {
        Stdio::null()
    };
    #[cfg(not(unix))]
    let input_stdio = if stdin.is_some() || asks { Stdio::piped() } else { Stdio::null() };
    cmd.current_dir(root).stdin(input_stdio).stdout(Stdio::piped()).stderr(Stdio::piped());
    // Own process group, same as background jobs: killing the shell alone
    // leaves its children running. A model that runs `python -c` with an
    // accidental infinite loop would otherwise leave a core spinning FOREVER
    // after the timeout returned — observed burning 100% CPU for 80+ minutes,
    // starving everything else on the machine (found via a bench run whose
    // generation slowed 10x).
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }

    let mut child = cmd.spawn().map_err(|e| trf!("启动命令失败: {e}", "spawn failed: {e}"))?;
    // The command holds its end of the terminal now; ours would keep it open.
    drop(cmd);
    #[cfg(not(unix))]
    let mut input: Option<JobInput> = None;
    if let Some(pw) = stdin {
        if let Some(mut sink) = child.stdin.take() {
            let _ = sink.write_all(pw.as_bytes());
            // drop `sink` → EOF, so `sudo -S` stops waiting for more input.
        }
    } else if asks {
        #[cfg(not(unix))]
        {
            input = child.stdin.take().map(JobInput::Pipe);
        }
    }
    let out_buf: Arc<Mutex<Vec<u8>>> = Arc::new(Mutex::new(Vec::new()));
    let err_buf: Arc<Mutex<Vec<u8>>> = Arc::new(Mutex::new(Vec::new()));
    let out_trunc = Arc::new(AtomicBool::new(false));
    let err_trunc = Arc::new(AtomicBool::new(false));
    let timeline: Arc<Mutex<Vec<u8>>> = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::new(AtomicU64::new(0));
    let out_h = shared_stream(
        child.stdout.take().unwrap(),
        out_buf.clone(),
        out_trunc.clone(),
        Some(timeline.clone()),
        Some(seen.clone()),
    );
    let err_h = shared_stream(
        child.stderr.take().unwrap(),
        err_buf.clone(),
        err_trunc.clone(),
        Some(timeline.clone()),
        Some(seen.clone()),
    );
    // What the terminal itself shows — the echo of a typed answer — joins the
    // command's merged output.
    #[cfg(unix)]
    let mut input: Option<JobInput> = tty.take().map(|master| {
        if let Ok(r) = master.try_clone() {
            let _ = shared_stream(
                r,
                Arc::new(Mutex::new(Vec::new())),
                Arc::new(AtomicBool::new(false)),
                Some(timeline.clone()),
                Some(seen.clone()),
            );
        }
        JobInput::Tty(master)
    });
    let mut last_seen = 0u64;
    let mut quiet_since = Instant::now();
    let mut eof_sent = false;

    let started = Instant::now();
    let pid_for_group = child.id();
    let stops = STOPS.load(Ordering::SeqCst);
    let _counted = InForeground::new(pid_for_group);
    let mut tick: u32 = 0;
    let mut convert = bg_convert;
    let (code, timed_out) = loop {
        match child.try_wait() {
            Ok(Some(status)) => break (status.code().unwrap_or(-1), false),
            Ok(None) => {
                // Dev-server check: ~1 Hz once the grace period has passed. A
                // running command that already printed a server banner is not
                // going to exit — waiting longer only stalls the agent, and
                // the old timeout path would then KILL the very server the
                // model was asked to start.
                if let Some(grace) = convert {
                    if started.elapsed() >= grace
                        && tick.is_multiple_of(25)
                        && (server_signature(&shared_tail(&out_buf))
                            || server_signature(&shared_tail(&err_buf))
                            // Every ~3s ask the OS directly: banner-silent
                            // servers (buffered python http.server, custom
                            // node listeners) never print anything we match.
                            || (tick.is_multiple_of(75) && listening_socket(child.id())))
                    {
                        let screen = input.is_some().then(|| (timeline.clone(), true));
                        match convert_running_to_bg(child, command, started, &out_buf, &err_buf, input.take(), screen, seen.clone()) {
                            Ok(id) => {
                                return Ok(BashResult {
                                    stdout: shared_cap_decode(&out_buf, &out_trunc),
                                    stderr: shared_cap_decode(&err_buf, &err_trunc),
                                    code: 0,
                                    timed_out: false,
                                    bg_id: Some(id),
                                    awaiting_input: false,
                                    prompt: None,
                                    key_mode: false,
                                    detached: false,
                                });
                            }
                            Err((back, kept)) => {
                                // Registry full — child handed back; fall back
                                // to plain timeout semantics for this run.
                                child = back;
                                input = kept;
                                convert = None;
                            }
                        }
                    }
                }
                // ── A command that stopped to ask ── it has printed nothing for
                // a moment and its last line reads as a question, or it has put
                // its terminal into key-by-key mode (a menu, a line editor).
                // Like a dev server it goes on in the background, where the
                // model answers it with bg_input.
                if input.is_some() && tick.is_multiple_of(6) {
                    let now_seen = seen.load(Ordering::Relaxed);
                    if now_seen != last_seen {
                        last_seen = now_seen;
                        quiet_since = Instant::now();
                    }
                    let quiet = quiet_since.elapsed();
                    if convert.is_some()
                        && started.elapsed() >= Duration::from_millis(1000)
                        && quiet >= Duration::from_millis(1500)
                    {
                        let tail = crate::terminal::plain_log(&buffer_tail(&timeline, 4096));
                        let raw = input.as_ref().is_some_and(JobInput::raw);
                        // A line that only ends in ':' or '?' may be a label the
                        // command prints before it works: believed after longer.
                        let asked = crate::terminal::prompt(&tail)
                            .filter(|p| p.strong || quiet >= Duration::from_secs(3))
                            .map(|p| p.line);
                        if (asked.is_some() || raw) && !server_signature(&tail) {
                            // A menu's last line is an option, not a question.
                            let prompt = asked;
                            let screen = Some((timeline.clone(), true));
                            match convert_running_to_bg(child, command, started, &out_buf, &err_buf, input.take(), screen, seen.clone()) {
                                Ok(id) => {
                                    return Ok(BashResult {
                                        stdout: shared_cap_decode(&out_buf, &out_trunc),
                                        stderr: shared_cap_decode(&err_buf, &err_trunc),
                                        code: 0,
                                        timed_out: false,
                                        bg_id: Some(id),
                                        awaiting_input: true,
                                        prompt,
                                        key_mode: raw,
                                        detached: false,
                                    });
                                }
                                Err((back, kept)) => {
                                    child = back;
                                    input = kept;
                                    convert = None;
                                }
                            }
                        }
                    }
                    // Nothing asked and nothing printed for a while: a command
                    // still reading its input gets the end of it, as it always
                    // did when stdin was empty.
                    if !eof_sent && quiet >= Duration::from_secs(6) && !input.as_ref().is_some_and(JobInput::raw) {
                        eof_sent = true;
                        match input.take() {
                            #[cfg(unix)]
                            Some(JobInput::Tty(mut master)) => {
                                let _ = master.write_all(&[4]);
                                input = Some(JobInput::Tty(master));
                            }
                            // Closing the pipe is its end.
                            Some(JobInput::Pipe(pipe)) => drop(pipe),
                            other => input = other,
                        }
                    }
                }
                if STOPS.load(Ordering::SeqCst) != stops {
                    kill_tree(child.id());
                    let _ = child.kill();
                    let _ = child.wait();
                    break (-1, false);
                }
                if started.elapsed() >= timeout {
                    // Kill the GROUP (negative pid), not just the shell.
                    kill_tree(child.id());
                    let _ = child.kill();
                    let _ = child.wait();
                    break (-1, true);
                }
                tick = tick.wrapping_add(1);
                std::thread::sleep(Duration::from_millis(40));
            }
            Err(e) => return Err(trf!("等待命令失败: {e}", "wait failed: {e}")),
        }
    };
    drop(input);
    // Orphan adoption: the shell exited, but `cmd &` children it detached
    // live on in the process group — with OUR pipe fds, so the shared buffers
    // keep streaming. Untracked they become port-squatting zombies that
    // outlive the session (live-app bug: stale servers kept old workspaces'
    // content on 8080/8081/8098). Register the survivors as a background job
    // so workspace switch / app exit reaps them like everything else.
    // NOTE: don't join the readers first — the orphans still hold the write
    // ends, so the reader threads only finish when the orphans die.
    let mut bg_id = None;
    if !timed_out && convert.is_some() && group_alive(pid_for_group) {
        // Reuse the conversion plumbing: a synthetic "job" holding the same
        // live buffers, killable by group id.
        let mut reg = BG_JOBS.lock().unwrap();
        let jobs = reg.get_or_insert_with(HashMap::new);
        if jobs.values().filter(|j| j.code.is_none()).count() < BG_MAX_JOBS {
            let label = format!("[detached] {command}");
            let id = bg_new_id(&current_session(), &label, pid_for_group);
            jobs.insert(
                id,
                BgJob::new(
                    label,
                    started,
                    out_buf.clone(),
                    Some(err_buf.clone()),
                    pid_for_group,
                ),
            );
            drop(reg);
            // Monitor: poll the group until it empties, then mark finished.
            std::thread::spawn(move || {
                while group_alive(pid_for_group) {
                    std::thread::sleep(Duration::from_millis(500));
                }
                bg_mark_ended(id, 0);
            });
            bg_id = Some(id);
        }
    }
    if bg_id.is_none() {
        // No survivors (the common case): safe to wait for the readers.
        let _ = out_h.join();
        let _ = err_h.join();
    }
    Ok(BashResult {
        stdout: shared_cap_decode(&out_buf, &out_trunc),
        stderr: shared_cap_decode(&err_buf, &err_trunc),
        code,
        timed_out,
        bg_id,
        awaiting_input: false,
        prompt: None,
        key_mode: false,
        detached: bg_id.is_some(),
    })
}

/// SwiftPM and the Swift compiler apply their OWN sandbox to child processes,
/// and nested sandboxing inside the agent's seatbelt dies with
/// "sandbox_apply: Operation not permitted" — a raw `swift build` can never
/// succeed in the jail. validate_change already passes the disable flags;
/// the model's own bash commands deserve the same ground truth (minesweeper
/// session audit: the model concluded "the sandbox forbids Swift" and
/// defected to Electron). The outer seatbelt remains the security boundary.
#[cfg(target_os = "macos")]
pub(crate) fn defuse_nested_sandbox(command: &str) -> String {
    // A command that already carries any disable-sandbox flag is left alone —
    // the model (or a skill recipe) made its own arrangements.
    if command.contains("disable-sandbox") {
        return command.to_string();
    }
    let spm = regex::Regex::new(r"\bswift\s+(build|run|test|package)\b").unwrap();
    let out = spm.replace_all(command, "swift $1 --disable-sandbox").into_owned();
    let swiftc = regex::Regex::new(r"\bswiftc\s").unwrap();
    let out = swiftc.replace_all(&out, "swiftc -disable-sandbox ").into_owned();
    // xcodebuild: script phases run under Xcode's own sandbox (nested death),
    // and Swift macro expansion needs the compiler flag threaded through.
    // Skip when the command already sets either knob itself.
    if out.contains("ENABLE_USER_SCRIPT_SANDBOXING") || out.contains("OTHER_SWIFT_FLAGS") {
        return out;
    }
    let xcb = regex::Regex::new(r"\bxcodebuild\b").unwrap();
    xcb.replace_all(&out, "xcodebuild ENABLE_USER_SCRIPT_SANDBOXING=NO OTHER_SWIFT_FLAGS=-disable-sandbox")
        .into_owned()
}

/// The shell the user picked in Settings (by id), or None for this platform's
/// default. Windows ships cmd, where a model writing bash gets nothing it
/// meant (issue #19); Git Bash and PowerShell are usually there to pick.
static SHELL_CHOICE: Mutex<Option<String>> = Mutex::new(None);

/// A shell Chaty can run commands in.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ShellInfo {
    /// Stable key stored in settings ("cmd", "powershell", "git-bash", "bash"…).
    pub id: String,
    /// What it calls itself, for the menu.
    pub name: String,
    /// Where it was found.
    pub path: String,
    /// The one used when nothing is chosen.
    pub default: bool,
}

/// The shells present on this machine, the default first. A choice that is no
/// longer installed falls back to the default, so a settings file that moves
/// between machines cannot leave commands unrunnable.
#[tauri::command(async)]
pub fn agent_shells() -> Vec<ShellInfo> {
    fn add(out: &mut Vec<ShellInfo>, id: &str, name: &str, path: PathBuf, default: bool) {
        if path.exists() && !out.iter().any(|s| s.id == id) {
            out.push(ShellInfo {
                id: id.to_string(),
                name: name.to_string(),
                path: path.to_string_lossy().into_owned(),
                default,
            });
        }
    }
    let mut out: Vec<ShellInfo> = Vec::new();
    #[cfg(windows)]
    {
        add(&mut out, "cmd", "命令提示符 (cmd)", PathBuf::from(windows_shell()), true);
        let sysroot = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
        add(
            &mut out,
            "powershell",
            "Windows PowerShell",
            PathBuf::from(&sysroot).join("System32/WindowsPowerShell/v1.0/powershell.exe"),
            false,
        );
        for p in which_all("pwsh.exe") {
            add(&mut out, "pwsh", "PowerShell 7", p, false);
        }
        // Git for Windows: the bash models actually write for.
        for base in [
            std::env::var_os("ProgramFiles").map(PathBuf::from),
            std::env::var_os("ProgramFiles(x86)").map(PathBuf::from),
            std::env::var_os("LocalAppData").map(|d| PathBuf::from(d).join("Programs")),
        ]
        .into_iter()
        .flatten()
        {
            add(&mut out, "git-bash", "Git Bash", base.join("Git/bin/bash.exe"), false);
        }
        for p in which_all("bash.exe") {
            add(&mut out, "git-bash", "Git Bash", p, false);
        }
    }
    #[cfg(unix)]
    {
        for p in ["/bin/bash", "/usr/bin/bash", "/opt/homebrew/bin/bash", "/usr/local/bin/bash"] {
            add(&mut out, "bash", "bash", PathBuf::from(p), true);
        }
        for p in ["/bin/zsh", "/usr/bin/zsh"] {
            add(&mut out, "zsh", "zsh", PathBuf::from(p), false);
        }
        for p in ["/usr/bin/fish", "/opt/homebrew/bin/fish", "/usr/local/bin/fish"] {
            add(&mut out, "fish", "fish", PathBuf::from(p), false);
        }
        for p in ["/bin/sh", "/usr/bin/sh"] {
            let only = out.is_empty();
            add(&mut out, "sh", "sh", PathBuf::from(p), only);
        }
    }
    out
}

/// Every `name` on PATH (Windows: the first few are plenty).
#[cfg(windows)]
fn which_all(name: &str) -> Vec<PathBuf> {
    std::env::var_os("PATH")
        .map(|p| {
            std::env::split_paths(&p)
                .map(|dir| dir.join(name))
                .filter(|c| c.exists())
                .take(3)
                .collect()
        })
        .unwrap_or_default()
}

/// Pick the shell commands run in. `None` (or an id that is not installed)
/// means this platform's default.
#[tauri::command]
pub fn agent_set_shell(id: Option<String>) -> Vec<ShellInfo> {
    let shells = agent_shells();
    let keep = id.filter(|want| shells.iter().any(|s| &s.id == want));
    *SHELL_CHOICE.lock().unwrap() = keep;
    shells
}

/// The chosen shell, if it is still installed.
fn chosen_shell() -> Option<ShellInfo> {
    let want = SHELL_CHOICE.lock().unwrap().clone()?;
    agent_shells().into_iter().find(|s| s.id == want)
}

/// How a shell is told to run one command.
fn shell_flags(id: &str) -> Vec<String> {
    match id {
        "cmd" => vec!["/C".into()],
        "powershell" | "pwsh" => vec!["-NoLogo".into(), "-NoProfile".into(), "-Command".into()],
        // `xpg_echo` keeps `echo "a\nb"` printing two lines, as /bin/sh did.
        "bash" | "git-bash" => vec!["-O".into(), "xpg_echo".into(), "-c".into()],
        _ => vec!["-c".into()],
    }
}

/// Whether the shell commands run in reads its stdin to the end before it
/// exits — PowerShell does, so a command run through it must keep the old
/// empty stdin rather than being given a terminal to talk to.
fn shell_swallows_stdin() -> bool {
    chosen_shell().is_some_and(|s| s.id == "powershell" || s.id == "pwsh")
}

/// The shell a command runs in, and the arguments before the command itself.
///
/// The tool is called `bash`, and models write bash: `echo -e`, `[[ ]]`,
/// arrays, `{1..3}`, `source`. It used to be `/bin/sh` — bash in POSIX mode on
/// macOS, dash on most Linux — where `echo -e "Ada\n36" | python3 ask.py`
/// answered "-e Ada" and a 35B reported success. Bash wherever it is installed;
/// `xpg_echo` keeps what `echo "a\nb"` printed under /bin/sh (two lines),
/// which commands already written for it rely on — outside POSIX mode `echo`
/// still takes -e and -n.
#[cfg(unix)]
fn shell() -> (String, Vec<String>) {
    if let Some(picked) = chosen_shell() {
        return (picked.path.clone(), shell_flags(&picked.id));
    }
    if Path::new("/bin/bash").exists() {
        ("/bin/bash".into(), shell_flags("bash"))
    } else {
        ("/bin/sh".into(), shell_flags("sh"))
    }
}

/// A non-interactive bash reads the file `BASH_ENV` names before the command
/// (and sh reads `ENV` in some modes): whatever the user's own environment
/// set there would run ahead of every agent command.
#[cfg(unix)]
fn clear_startup_files(cmd: &mut Command) {
    cmd.env_remove("BASH_ENV").env_remove("ENV");
}

#[cfg(target_os = "macos")]
fn build_command(root: &Path, command: &str, sandboxed: bool) -> Command {
    let (sh, flags) = shell();
    let mut cmd = if sandboxed {
        let command = defuse_nested_sandbox(command);
        let mut c = Command::new("/usr/bin/sandbox-exec");
        c.arg("-p").arg(seatbelt_profile(root)).arg(sh).args(flags).arg(&command);
        c
    } else {
        // Un-sandboxed (approved sudo): a privileged action can't run in the
        // write-jail. Confinement is the explicit user approval.
        let mut c = Command::new(sh);
        c.args(flags).arg(command);
        c
    };
    clear_startup_files(&mut cmd);
    cmd.host_env().env("PATH", augmented_path());
    redirect_tool_caches(&mut cmd);
    cmd
}

#[cfg(all(unix, not(target_os = "macos")))]
fn build_command(_root: &Path, command: &str, _sandboxed: bool) -> Command {
    // No seatbelt off macOS — confinement is the working directory + approval.
    let (sh, flags) = shell();
    let mut cmd = Command::new(sh);
    cmd.args(flags).arg(command);
    clear_startup_files(&mut cmd);
    cmd.host_env().env("PATH", augmented_path());
    redirect_tool_caches(&mut cmd);
    cmd
}

/// Package-manager caches live OUTSIDE the workspace (`~/.npm`,
/// `~/Library/Caches/electron`), where the seatbelt denies writes — so a
/// plain `npm install` (or electron's postinstall download) can never work
/// in-sandbox, and the CalendarApp repro watched the model burn steps
/// discovering that with EPERMs. Redirect them to temp dirs the profile
/// already allows. Always override: any inherited value points outside the
/// jail (npx itself injects npm_config_cache=~/.npm into child env), which
/// in-sandbox is a guaranteed EPERM — a user who really wants a custom cache
/// can still env-prefix the command itself, which the shell applies last.
// Portable (std env + temp_dir only) — the cfg(unix) gate it used to carry
// is exactly why Windows silently skipped the redirect for its whole life.
fn redirect_tool_caches(cmd: &mut Command) {
    for (var, dir) in [
        ("npm_config_cache", "chaty-npm-cache"),
        ("ELECTRON_CACHE", "chaty-electron-cache"),
    ] {
        cmd.env(var, std::env::temp_dir().join(dir));
    }
}

/// The Windows shell, by its full path. CreateProcessW — which is how a
/// command started in a terminal of its own is spawned — does not append
/// `.exe` to a program it is handed, so a bare "cmd" is not a thing it can
/// start; `%ComSpec%` is the path Windows itself uses.
#[cfg(windows)]
fn windows_shell() -> std::ffi::OsString {
    std::env::var_os("ComSpec").unwrap_or_else(|| "C:\\Windows\\System32\\cmd.exe".into())
}

#[cfg(windows)]
fn build_command(_root: &Path, command: &str, _sandboxed: bool) -> Command {
    // The user's shell if they picked one (issue #19: cmd is what Windows
    // ships, bash is what models write), cmd otherwise.
    let (program, flags) = match chosen_shell() {
        Some(picked) => (std::ffi::OsString::from(picked.path.clone()), shell_flags(&picked.id)),
        None => (windows_shell(), shell_flags("cmd")),
    };
    let mut cmd = Command::new(program);
    cmd.args(&flags).arg(command).host_env();
    hide_console(&mut cmd); // every agent step would flash a console otherwise
    // Same cache redirect the unix variants apply — Windows was the one
    // platform that forgot, caught the first time this test actually RAN on
    // a Windows CI runner. Keeps agent npm/electron caches self-contained
    // under %TEMP% instead of scattered through the user profile.
    redirect_tool_caches(&mut cmd);
    cmd
}

/// If `command` runs sudo, make it read its password from stdin (`sudo -S`) so
/// an approved password can be piped in non-interactively. Returns the possibly
/// rewritten command (unchanged when there's no sudo or `-S` is already there).
fn ensure_sudo_stdin(command: &str) -> String {
    if !command_uses_sudo(command) || command.contains("sudo -S") || command.contains("sudo --stdin") {
        return command.to_string();
    }
    command.replacen("sudo ", "sudo -S ", 1)
}

/// Run a shell command inside the workspace. On macOS it is sandboxed (writes
/// confined to the workspace); elsewhere it runs in the workspace dir. The
/// frontend gates this behind per-command approval (or bypass mode).
///
/// `sudo_password`: present only when the user approved a `sudo` command in the
/// dedicated dialog and entered a password — it is piped to `sudo -S` on stdin
/// (never placed in argv, the command string, or any log), and such a command
/// runs UN-sandboxed since a privileged action can't work in the write-jail.
#[tauri::command]
pub async fn agent_bash(
    command: String,
    timeout_secs: Option<u64>,
    sudo_password: Option<String>,
) -> Result<BashResult, String> {
    let root = workspace()?;
    // 0 means the user turned the limit off in Settings. The 600-second ceiling
    // was written here on top of a slider that already stopped at 300, so a
    // build, a test suite or a long install had two caps above it and no way to
    // raise either — the command just died mid-run. A day is not "no timeout",
    // but it is past anything a person is waiting on, and it still guarantees
    // the process cannot be orphaned forever.
    const NO_LIMIT: u64 = 24 * 60 * 60;
    let timeout = Duration::from_secs(match timeout_secs {
        Some(0) => NO_LIMIT,
        Some(n) => n.clamp(1, NO_LIMIT),
        None => 120,
    });
    let is_sudo = command_uses_sudo(&command);
    let (command, stdin, sandboxed) = if is_sudo {
        let cmd = if sudo_password.is_some() { ensure_sudo_stdin(&command) } else { command };
        let stdin = sudo_password.map(|p| if p.ends_with('\n') { p } else { format!("{p}\n") });
        (cmd, stdin, false)
    } else {
        (command, None, true)
    };
    let piped_password = stdin.is_some();
    let convert = if piped_password { None } else { Some(Duration::from_secs(10)) };
    let port_command = command.clone();
    let mut res = tokio::task::spawn_blocking(move || {
        run_bash(&root, &command, timeout, stdin, sandboxed, convert)
    })
        .await
        .map_err(|e| trf!("命令任务异常: {e}", "command task panicked: {e}"))??;
    // sudo's retry loop hits end-of-input after a rejected password, so its
    // LAST stderr line is "no password was provided" — which reads as if the
    // password never arrived. When we know it did, say what actually happened.
    if piped_password && res.code != 0 && res.stderr.contains("no password was provided") {
        res.stderr.push_str(&tr(
            "\n[Chaty] 密码已通过安全通道送达,但被 sudo 拒绝——上面的 \"no password was provided\" 只是 sudo 重试时读到输入结束的提示。请检查密码是否正确后重试。",
            "\n[Chaty] The password WAS delivered over the secure channel but sudo rejected it — the \"no password was provided\" line above is just sudo hitting end-of-input on retry. Check the password and try again.",
        ));
    }
    if res.code != 0 {
        if let Some(note) = port_conflict_note(&format!("{}\n{}", res.stdout, res.stderr), &port_command) {
            res.stderr.push_str(&note);
        }
    }
    if let Some(note) = nothing_listening_note(&port_command) {
        res.stderr.push_str(&note);
    }
    Ok(res)
}

// ---------------------------------------------------------------------------
// Background commands (dev servers, long builds): start now, get told later.
// ---------------------------------------------------------------------------

struct BgJob {
    command: String,
    started: Instant,
    /// Live, capped output. bash_bg-born jobs merge stdout+stderr here; jobs
    /// converted from a foreground bash carry stdout here and stderr in
    /// `stderr_extra` (their reader threads were already attached per-pipe).
    output: Arc<Mutex<Vec<u8>>>,
    /// Converted jobs only: the live stderr buffer.
    stderr_extra: Option<Arc<Mutex<Vec<u8>>>>,
    /// Exit code once the process ends (`None` while running).
    code: Option<i32>,
    /// The finished result was already handed to the agent loop.
    reported: bool,
    /// For `bg_kill`: the child's pid (the sandbox wrapper's process group).
    pid: u32,
    /// When the process ended — so a finished job's running time stops counting
    /// instead of growing for as long as the app stays open.
    ended: Option<Instant>,
    /// Ended because someone stopped it, not because it failed.
    killed: bool,
    /// Cleared from the tasks panel; kept only until the agent loop has been
    /// told the job finished.
    cleared: bool,
    /// The Code session the job was started for.
    session: String,
    /// The workspace it was started in.
    root: Option<PathBuf>,
    /// Where typed input goes (bg_input), for a job that takes it.
    input: Option<JobInput>,
    /// A job whose output is read as a terminal screen: the buffer, and
    /// whether its lines end in a bare `\n` (streams that came through pipes).
    screen: Option<(Arc<Mutex<Vec<u8>>>, bool)>,
    /// Bytes the job has written so far (see shared_stream).
    seen: Arc<AtomicU64>,
}

/// A running job's keyboard.
enum JobInput {
    /// A terminal of its own. The writer is shared with the thread reading the
    /// terminal, which answers its questions (see pty_stream).
    Pty {
        writer: Arc<Mutex<Box<dyn Write + Send>>>,
        master: Box<dyn portable_pty::MasterPty + Send>,
    },
    /// A foreground command's stdin terminal (unix): the master side.
    #[cfg(unix)]
    Tty(std::fs::File),
    /// A foreground command's stdin pipe (Windows).
    #[cfg_attr(unix, allow(dead_code))]
    Pipe(std::process::ChildStdin),
}

impl JobInput {
    /// Whether keys go to a terminal (Enter is `\r`, ^C is a byte) rather
    /// than down a pipe.
    fn terminal(&self) -> bool {
        !matches!(self, JobInput::Pipe(_))
    }

    fn send(&mut self, bytes: &[u8]) -> std::io::Result<()> {
        match self {
            JobInput::Pty { writer, .. } => {
                let mut w = writer.lock().unwrap();
                w.write_all(bytes)?;
                w.flush()
            }
            #[cfg(unix)]
            JobInput::Tty(f) => f.write_all(bytes),
            JobInput::Pipe(p) => {
                p.write_all(bytes)?;
                p.flush()
            }
        }
    }

    /// Whether the program has put its terminal out of line mode (unix).
    fn raw(&self) -> bool {
        #[cfg(unix)]
        {
            match self {
                JobInput::Pty { master, .. } => master.as_raw_fd().is_some_and(crate::terminal::fd_raw),
                JobInput::Tty(f) => crate::terminal::tty_raw(f),
                JobInput::Pipe(_) => false,
            }
        }
        #[cfg(not(unix))]
        {
            false
        }
    }
}

impl BgJob {
    fn new(
        command: String,
        started: Instant,
        output: Arc<Mutex<Vec<u8>>>,
        stderr_extra: Option<Arc<Mutex<Vec<u8>>>>,
        pid: u32,
    ) -> Self {
        BgJob {
            command,
            started,
            output,
            stderr_extra,
            code: None,
            reported: false,
            pid,
            ended: None,
            killed: false,
            cleared: false,
            session: current_session(),
            root: workspace().ok(),
            input: None,
            screen: None,
            seen: Arc::new(AtomicU64::new(0)),
        }
    }

    /// What the UI and the agent loop are told about this job.
    fn info(&self, id: u64, tail: String) -> BgInfo {
        BgInfo {
            id,
            command: self.command.clone(),
            running: self.code.is_none(),
            code: self.code,
            killed: self.killed,
            elapsed_secs: self
                .ended
                .unwrap_or_else(Instant::now)
                .duration_since(self.started)
                .as_secs(),
            tail,
            interactive: self.code.is_none() && self.input.is_some(),
            terminal: self.code.is_none() && matches!(self.input, Some(JobInput::Pty { .. })),
            key_mode: self.code.is_none() && self.input.as_ref().is_some_and(JobInput::raw),
            listening: None,
        }
    }

    /// Everything the job's buffers still hold — each capped at
    /// MAX_OUTPUT_BYTES, newest kept — for the tasks panel.
    fn log(&self) -> String {
        // Its own terminal's output carries the terminal's escapes and redraws.
        if matches!(self.input, Some(JobInput::Pty { .. })) || (self.input.is_none() && self.screen.as_ref().is_some_and(|s| !s.1)) {
            return crate::terminal::plain_log(&self.output.lock().unwrap());
        }
        let mut t = String::from_utf8_lossy(&self.output.lock().unwrap()).into_owned();
        if let Some(err) = &self.stderr_extra {
            let e = String::from_utf8_lossy(&err.lock().unwrap()).into_owned();
            if !e.trim().is_empty() {
                t.push_str("\n[stderr]\n");
                t.push_str(&e);
            }
        }
        t
    }

    /// Model-facing tail of the job's output (both channels for converted jobs).
    /// A job that reads a keyboard is shown as the screen a person would see.
    fn tail(&self) -> String {
        if let Some((buf, lf_only)) = &self.screen {
            let bytes = buf.lock().unwrap();
            let screen = crate::terminal::render_screen(&bytes, *lf_only);
            // A terminal whose screen renders to nothing while it HAS written
            // something: show what it wrote. The model reading an empty screen
            // of a job that is plainly talking is the worst of both.
            if screen.trim().is_empty() && !bytes.is_empty() {
                return crate::terminal::plain_log(&bytes);
            }
            return screen;
        }
        let mut t = bg_tail(&self.output);
        if let Some(err) = &self.stderr_extra {
            let e = bg_tail(err);
            if !e.trim().is_empty() {
                t.push_str("\n[stderr]\n");
                t.push_str(&e);
            }
        }
        t
    }
}

static BG_JOBS: Mutex<Option<HashMap<u64, BgJob>>> = Mutex::new(None);
/// Finished jobs stay readable after they are reported, but they were never
/// dropped: a long session kept every command it had ever backgrounded, each
/// holding its capped output for the life of the app. Keep the recent ones —
/// far more than anything reads back — and let the rest go.
const BG_KEEP_FINISHED: usize = 50;

/// Drop all but the newest `BG_KEEP_FINISHED` jobs that have finished AND been
/// reported. Ids increase, so the smallest are the oldest.
fn bg_evict_finished(jobs: &mut HashMap<u64, BgJob>) {
    let mut done: Vec<u64> = jobs
        .iter()
        .filter(|(_, j)| j.code.is_some() && j.reported)
        .map(|(id, _)| *id)
        .collect();
    if done.len() <= BG_KEEP_FINISHED {
        return;
    }
    done.sort_unstable();
    for id in &done[..done.len() - BG_KEEP_FINISHED] {
        jobs.remove(id);
    }
}
/// Ids for jobs with no history row (no database: headless runs, tests) —
/// numbered far past anything the history's own ids reach.
static BG_NEXT_ID: AtomicU64 = AtomicU64::new(1 << 40);

/// Where jobs are written down: each Code session's task history, kept in the
/// app database so it outlives the app. None in headless runs and tests, where
/// jobs live in memory only.
static BG_DB: Mutex<Option<rusqlite::Connection>> = Mutex::new(None);
/// The Code session the agent is working for; the UI sets it on every switch.
static SESSION: Mutex<String> = Mutex::new(String::new());
/// Output kept per job in the history — the newest, like the live buffers.
const BG_HISTORY_OUTPUT: usize = 64 * 1024;
/// Jobs kept per session in the history.
const BG_HISTORY_KEEP: i64 = 100;

const BG_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS code_bg_tasks (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id   TEXT NOT NULL,
    command      TEXT NOT NULL,
    started_at   INTEGER NOT NULL,
    elapsed_secs INTEGER,
    code         INTEGER,
    killed       INTEGER NOT NULL DEFAULT 0,
    output       TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_code_bg_tasks_session ON code_bg_tasks(session_id, id);
";

/// Open the task history in the app database (once, at startup).
pub fn init_bg_history(path: &Path) {
    let Ok(conn) = rusqlite::Connection::open(path) else {
        return;
    };
    let _ = conn.busy_timeout(Duration::from_secs(2));
    if conn.execute_batch(BG_SCHEMA).is_ok() {
        // The process group each job runs in (added after the table shipped;
        // an existing column makes this a no-op error).
        let _ = conn.execute("ALTER TABLE code_bg_tasks ADD COLUMN pid INTEGER", []);
        #[cfg(unix)]
        reap_leftover_jobs(&conn);
        *BG_DB.lock().unwrap() = Some(conn);
    }
}

/// Jobs a previous run of the app started and never saw end. The app went away
/// without its exit handler — killed, crashed, replaced by an update — so their
/// servers kept running and kept their ports: a server stopped long ago still
/// held its port when a new session started one on it (owner report). Each is
/// killed only if its process group is still there running the command it was
/// started with; a pid the system has since given to something else is left
/// alone. Either way the row is closed, so the panel stops calling it running.
#[cfg(unix)]
fn reap_leftover_jobs(conn: &rusqlite::Connection) {
    let rows: Vec<(i64, String, i64)> = match conn
        .prepare("SELECT id, command, pid FROM code_bg_tasks WHERE code IS NULL AND killed = 0 AND pid IS NOT NULL")
    {
        Ok(mut st) => st
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map(|it| it.filter_map(|x| x.ok()).collect())
            .unwrap_or_default(),
        Err(_) => return,
    };
    if rows.is_empty() {
        return;
    }
    let table = process_table();
    for (id, command, pid) in rows {
        let key = command_key(&command);
        let alive = !key.is_empty() && table.iter().any(|(_, pgid, cmd)| *pgid == pid as i32 && cmd.contains(&key));
        if alive {
            kill_tree(pid as u32);
        }
        let _ = conn.execute("UPDATE code_bg_tasks SET killed = 1 WHERE id = ?1", [id]);
    }
}

/// The part of a job's command a process listing still shows: the first two
/// words, quotes and the `[detached]` label left off.
fn command_key(command: &str) -> String {
    let c = command.trim_start_matches("[detached]").trim();
    c.split(['>', '&', '|', ';'])
        .next()
        .unwrap_or("")
        .split_whitespace()
        .take(2)
        .map(|w| w.trim_matches(|q| q == '"' || q == '\''))
        .collect::<Vec<_>>()
        .join(" ")
}

/// Every process as (pid, process group, command line).
#[cfg(unix)]
fn process_table() -> Vec<(i32, i32, String)> {
    let Ok(out) = std::process::Command::new("ps").host_env().args(["-A", "-o", "pid=,pgid=,command="]).output() else {
        return Vec::new();
    };
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|l| {
            let mut parts = l.split_whitespace();
            let pid = parts.next()?.parse().ok()?;
            let pgid = parts.next()?.parse().ok()?;
            Some((pid, pgid, parts.collect::<Vec<_>>().join(" ")))
        })
        .collect()
}

/// Kill the background jobs when the app is told to terminate. A SIGTERM — a
/// quit from a script, a relaunch, an installer replacing the app — skipped the
/// exit events that stop them, so every server the agent had started outlived
/// the app. The handler only writes a byte (all a signal handler may safely
/// do); a thread waiting on the other end does the work, then leaves the same
/// way the exit handler does (`_exit`, clear of ggml's teardown).
#[cfg(unix)]
pub fn install_termination_cleanup() {
    use std::sync::atomic::AtomicI32;
    static WRITE_FD: AtomicI32 = AtomicI32::new(-1);
    extern "C" fn on_signal(_: libc::c_int) {
        let fd = WRITE_FD.load(Ordering::Relaxed);
        if fd >= 0 {
            unsafe {
                libc::write(fd, [1u8].as_ptr() as *const libc::c_void, 1);
            }
        }
    }
    if WRITE_FD.load(Ordering::Relaxed) >= 0 {
        return;
    }
    let mut fds = [0i32; 2];
    if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
        return;
    }
    WRITE_FD.store(fds[1], Ordering::Relaxed);
    let read_fd = fds[0];
    std::thread::spawn(move || {
        let mut b = [0u8; 1];
        if unsafe { libc::read(read_fd, b.as_mut_ptr() as *mut libc::c_void, 1) } == 1 {
            bg_kill_all();
            unsafe { libc::_exit(0) };
        }
    });
    for sig in [libc::SIGTERM, libc::SIGHUP, libc::SIGINT] {
        unsafe {
            libc::signal(sig, on_signal as extern "C" fn(libc::c_int) as libc::sighandler_t);
        }
    }
}

/// A command that talks to a local port nothing is listening on is told so.
/// `curl -s localhost:8080 | grep …` prints nothing whether the page lacks the
/// word or the server never started, and a model whose server had died
/// without a word (no Python on the machine: issue #25) spent a turn
/// rewording the grep.
fn nothing_listening_note(command: &str) -> Option<String> {
    let re = regex::Regex::new(r"(?i)(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{2,5})\b").unwrap();
    let mut ports: Vec<u16> = Vec::new();
    for c in re.captures_iter(command) {
        if let Ok(port) = c[1].parse::<u16>() {
            if port > 0 && !ports.contains(&port) && ports.len() < 3 {
                ports.push(port);
            }
        }
    }
    let dead: Vec<String> = ports.into_iter().filter(|p| !port_is_listening(*p)).map(|p| p.to_string()).collect();
    if dead.is_empty() {
        return None;
    }
    let which = dead.join(", ");
    Some(trf!(
        "\n[Chaty] 本机端口 {which} 上没有服务在监听——服务器没有在运行(没启动成功,或已经退出;用 bg_output 看它的输出)。只是查看工作区里的页面不需要服务器:browser_navigate 直接打开文件路径。",
        "\n[Chaty] Nothing is listening on local port {which} — the server is not running (it did not start, or has exited; bg_output shows what it said). Just looking at a page in the workspace needs no server: browser_navigate takes its file path."
    ))
}

/// Whether anything accepts connections on a local TCP port, v4 or v6.
fn port_is_listening(port: u16) -> bool {
    use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream};
    let wait = Duration::from_millis(250);
    [SocketAddr::from((Ipv4Addr::LOCALHOST, port)), SocketAddr::from((Ipv6Addr::LOCALHOST, port))]
        .iter()
        .any(|addr| TcpStream::connect_timeout(addr, wait).is_ok())
}

/// A command that failed because its port is taken says who has it — a job of
/// this app (restart it with bg_kill) or some other process (likely a server
/// left over from before). Without it a model retried the same port, or read
/// "address already in use" as a bug in its own code.
fn port_conflict_note(text: &str, command: &str) -> Option<String> {
    let lower = text.to_lowercase();
    if !(lower.contains("address already in use") || lower.contains("eaddrinuse")) {
        return None;
    }
    port_candidates(text, command).into_iter().find_map(|port| port_taken_note(port, None))
}

/// A port nobody is on, after one that is taken: named, it is the next one
/// tried. Told only to use another, a 4B went from 8080 to 3000 to 5000 — which
/// a Mac keeps for AirPlay — and started a server four times over.
#[cfg(unix)]
fn free_port_after(port: u16) -> Option<u16> {
    use std::net::{Ipv4Addr, TcpListener};
    (1..=60u16).filter_map(|i| port.checked_add(i)).find(|p| {
        TcpListener::bind((Ipv4Addr::UNSPECIFIED, *p)).is_ok()
            && TcpListener::bind((Ipv4Addr::LOCALHOST, *p)).is_ok()
            && !port_is_listening(*p)
    })
}

/// The port a server's command asks for by name, where it does.
fn port_asked_for(command: &str) -> Option<u16> {
    regex::Regex::new(r"(?:\bhttp\.server\s+|--port[ =]|\bPORT=)(\d{2,5})\b")
        .unwrap()
        .captures(command)
        .and_then(|c| c[1].parse().ok())
}

/// Who holds a port, unless it is the process group `own`.
fn port_taken_note(port: u16, own: Option<u32>) -> Option<String> {
    #[cfg(unix)]
    {
        let (pid, name) = port_holder(port)?;
        let group = unsafe { libc::getpgid(pid) };
        if own.is_some_and(|o| o as i32 == group) {
            return None;
        }
        let job = BG_JOBS.lock().unwrap().as_ref().and_then(|jobs| {
            jobs.iter()
                .find(|(_, j)| j.code.is_none() && j.pid as i32 == group)
                .map(|(id, j)| (*id, j.command.clone(), j.root.clone()))
        });
        let here = workspace().ok();
        let other = free_port_after(port).map(|p| trf!("(如 {p},现在空着)", " ({p} is free)")).unwrap_or_default();
        Some(match job {
            // Another project's server, still up: what it serves is not this
            // one's page, and told it could be used a 4B tested that instead.
            Some((id, cmd, Some(root))) if here.as_ref().is_some_and(|h| *h != root) => {
                let root = root.display();
                trf!(
                    "\n\n[端口 {port} 已被占用] 占着它的是后台任务 #{id}({cmd}),它是在另一个文件夹({root})里启动的,那里打开的不是这个工作区的页面。换一个端口启动{other},不要用它。",
                    "\n\n[port {port} is taken] Background job #{id} ({cmd}) holds it. It was started in another folder ({root}), so what it serves is not this workspace's page. Start on another port{other}; do not use that one."
                )
            }
            Some((id, cmd, _)) => trf!(
                "\n\n[端口 {port} 已被占用] 占着它的是后台任务 #{id}({cmd})。如果那就是你要的服务器,它还在运行,直接用即可;要重启就先 bg_kill {id} 再启动。",
                "\n\n[port {port} is taken] Background job #{id} ({cmd}) holds it. If that is the server you want, it is still running — use it; to restart it, bg_kill {id} first."
            ),
            None => trf!(
                "\n\n[端口 {port} 已被占用] 占着它的是进程 {pid}({name}),不是这里的后台任务,可能是之前遗留的服务器。确认没用后可以 `kill {pid}` 再重试,或者换一个端口{other}。",
                "\n\n[port {port} is taken] Process {pid} ({name}) holds it — not one of this app's background jobs, likely a server left over from before. If it is not needed, `kill {pid}` and retry, or use another port{other}."
            ),
        })
    }
    #[cfg(not(unix))]
    {
        let _ = (port, own);
        None
    }
}

/// Ports a failed command may have wanted: those on the error lines
/// (`listen EADDRINUSE :::3000`), then numbers in the command itself (Python's
/// error names no port: `python3 -m http.server 8000`).
fn port_candidates(text: &str, command: &str) -> Vec<u16> {
    let mut out: Vec<u16> = Vec::new();
    let on_line = regex::Regex::new(r":(\d{2,5})\b").unwrap();
    for line in text.lines() {
        let l = line.to_lowercase();
        if l.contains("in use") || l.contains("eaddrinuse") {
            out.extend(on_line.captures_iter(line).filter_map(|c| c[1].parse::<u16>().ok()));
        }
    }
    let in_command = regex::Regex::new(r"(?:^|[\s=:])(\d{4,5})\b").unwrap();
    out.extend(in_command.captures_iter(command).filter_map(|c| c[1].parse::<u16>().ok()));
    let mut seen = std::collections::HashSet::new();
    out.retain(|p| *p > 0 && seen.insert(*p));
    out
}

/// The process listening on a TCP port, by lsof: (pid, command name).
#[cfg(unix)]
fn port_holder(port: u16) -> Option<(i32, String)> {
    let out = std::process::Command::new("lsof")
        .host_env()
        .args(["-nP", &format!("-iTCP:{port}"), "-sTCP:LISTEN", "-Fpc"])
        .output()
        .ok()?;
    let s = String::from_utf8_lossy(&out.stdout);
    let pid = s.lines().find_map(|l| l.strip_prefix('p')).and_then(|p| p.parse().ok())?;
    let name = s.lines().find_map(|l| l.strip_prefix('c')).unwrap_or("").to_string();
    Some((pid, name))
}

#[cfg(test)]
fn close_bg_history() {
    *BG_DB.lock().unwrap() = None;
}

/// Which Code session the agent is working for now. Jobs started from here on
/// belong to it, and the tasks panel and the agent loop see only its jobs.
#[tauri::command]
pub fn agent_set_session(id: String) {
    *SESSION.lock().unwrap() = id;
}

fn current_session() -> String {
    SESSION.lock().unwrap().clone()
}

/// The Code session browser commands run for (see `browser::BrowserSession::owner`).
pub(crate) fn current_session_id() -> String {
    current_session()
}

/// A new job's id: its row in the session's task history when there is one,
/// so an id names the same job across restarts; the counter otherwise.
fn bg_new_id(session: &str, command: &str, pid: u32) -> u64 {
    if let Some(conn) = BG_DB.lock().unwrap().as_ref() {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        if conn
            .execute(
                "INSERT INTO code_bg_tasks (session_id, command, started_at, pid) VALUES (?1, ?2, ?3, ?4)",
                rusqlite::params![session, command, now, pid as i64],
            )
            .is_ok()
        {
            let id = conn.last_insert_rowid();
            let _ = conn.execute(
                "DELETE FROM code_bg_tasks WHERE session_id = ?1 AND id NOT IN \
                 (SELECT id FROM code_bg_tasks WHERE session_id = ?1 ORDER BY id DESC LIMIT ?2)",
                rusqlite::params![session, BG_HISTORY_KEEP],
            );
            return id as u64;
        }
    }
    BG_NEXT_ID.fetch_add(1, Ordering::Relaxed)
}

/// Write what became of a job into its session's history.
fn bg_persist(id: u64, info: &BgInfo, log: &str) {
    if let Some(conn) = BG_DB.lock().unwrap().as_ref() {
        let mut start = log.len().saturating_sub(BG_HISTORY_OUTPUT);
        while !log.is_char_boundary(start) {
            start += 1;
        }
        let _ = conn.execute(
            "UPDATE code_bg_tasks SET elapsed_secs = ?2, code = ?3, killed = ?4, output = ?5 WHERE id = ?1",
            rusqlite::params![id as i64, info.elapsed_secs as i64, info.code, info.killed, &log[start..]],
        );
    }
}

/// A history row as the panel shows it (output left out).
fn bg_row_info(r: &rusqlite::Row) -> rusqlite::Result<BgInfo> {
    let code: Option<i32> = r.get(3)?;
    let killed: bool = r.get(4)?;
    Ok(BgInfo {
        id: r.get::<_, i64>(0)? as u64,
        command: r.get(1)?,
        running: false,
        code,
        // No exit recorded: it was still running when the app went away.
        killed: killed || code.is_none(),
        elapsed_secs: r.get::<_, Option<i64>>(2)?.unwrap_or(0).max(0) as u64,
        tail: String::new(),
        interactive: false,
        terminal: false,
        key_mode: false,
        listening: None,
    })
}

/// A session's task history, newest first.
fn bg_history_for(session: &str) -> Vec<BgInfo> {
    let guard = BG_DB.lock().unwrap();
    let Some(conn) = guard.as_ref() else {
        return Vec::new();
    };
    let Ok(mut stmt) = conn.prepare(
        "SELECT id, command, elapsed_secs, code, killed FROM code_bg_tasks \
         WHERE session_id = ?1 ORDER BY id DESC",
    ) else {
        return Vec::new();
    };
    stmt.query_map([session], bg_row_info)
        .map(|rows| rows.flatten().collect::<Vec<BgInfo>>())
        .unwrap_or_default()
}

/// One job from the history, with the output it left.
fn bg_history_log(id: u64) -> Option<BgInfo> {
    let guard = BG_DB.lock().unwrap();
    let conn = guard.as_ref()?;
    conn.query_row(
        "SELECT id, command, elapsed_secs, code, killed, output FROM code_bg_tasks WHERE id = ?1",
        [id as i64],
        |r| {
            let mut info = bg_row_info(r)?;
            info.tail = r.get(5)?;
            Ok(info)
        },
    )
    .ok()
}
const BG_MAX_JOBS: usize = 8;
const BG_TAIL_BYTES: usize = 8 * 1024;

fn bg_tail(buf: &Arc<Mutex<Vec<u8>>>) -> String {
    let b = buf.lock().unwrap();
    let start = b.len().saturating_sub(BG_TAIL_BYTES);
    String::from_utf8_lossy(&b[start..]).into_owned()
}

/// Reads a terminal, and answers it. A terminal is expected to say where its
/// cursor is when asked (`ESC[6n`) — Windows' pseudo console asks as it starts
/// and waits for the answer before the program it hosts writes anything at
/// all, so a reader that only reads leaves every Windows terminal job silent
/// and unending.
fn pty_stream(
    mut r: impl Read + Send + 'static,
    buf: Arc<Mutex<Vec<u8>>>,
    seen: Arc<AtomicU64>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
) {
    std::thread::spawn(move || {
        let mut chunk = [0u8; 4096];
        while let Ok(n) = r.read(&mut chunk) {
            if n == 0 {
                break;
            }
            let asked = crate::terminal::asks_for_cursor(&chunk[..n]);
            let screen = {
                let mut b = buf.lock().unwrap();
                b.extend_from_slice(&chunk[..n]);
                if b.len() > MAX_OUTPUT_BYTES {
                    let cut = b.len() - MAX_OUTPUT_BYTES;
                    b.drain(..cut);
                }
                asked.then(|| b.clone())
            };
            seen.fetch_add(n as u64, Ordering::Relaxed);
            if let Some(screen) = screen {
                let reply = crate::terminal::cursor_reply(&screen);
                let mut w = writer.lock().unwrap();
                let _ = w.write_all(&reply);
                let _ = w.flush();
            }
        }
    });
}

fn bg_stream(r: impl Read + Send + 'static, buf: Arc<Mutex<Vec<u8>>>, seen: Arc<AtomicU64>) {
    // Same streaming/cap mechanics as foreground bash; bg jobs don't need the
    // truncation flag (their tail view never claims completeness).
    let _ = shared_stream(r, buf, Arc::new(AtomicBool::new(false)), None, Some(seen));
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BgInfo {
    pub id: u64,
    pub command: String,
    pub running: bool,
    pub code: Option<i32>,
    /// Stopped on request rather than ended by itself.
    pub killed: bool,
    /// Running time: up to now while it runs, up to its end once it has ended.
    pub elapsed_secs: u64,
    pub tail: String,
    /// Running and able to take typed input (bg_input).
    pub interactive: bool,
    /// …in a terminal of its own: a program to talk to, not a server that
    /// could be typed at.
    pub terminal: bool,
    /// …and waiting for keys rather than a line (a menu, an editor).
    pub key_mode: bool,
    /// The port it is serving on, looked up when the agent asks for its
    /// output. A server that prints nothing (Python's, its banner held back)
    /// was otherwise "running, no output yet" for as long as it was asked.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub listening: Option<u16>,
}

/// Start a background command (same sandbox/PATH as `agent_bash`). Returns an
/// id immediately; the frontend loop polls `agent_bg_reap` and tells the model
/// when it finishes.
#[tauri::command]
pub fn agent_bash_bg(command: String, interactive: Option<bool>) -> Result<u64, String> {
    // Background jobs always run sandboxed with no stdin — an approved sudo
    // password could never reach them, so sudo would always fail with a
    // misleading "no password was provided". Refuse up front.
    if command_uses_sudo(&command) {
        return Err(tr(
            "bash_bg 不支持 sudo:后台任务在沙盒中运行且没有交互输入,密码无法送达。请用前台 bash 执行。",
            "sudo is not supported in background jobs (sandboxed, no interactive input — the password can't reach it). Run it with the foreground bash tool.",
        ));
    }
    let root = workspace()?;
    // A command to be typed into gets a terminal of its own.
    if interactive.unwrap_or(false) || crate::terminal::interactive_command(&command) {
        return start_pty_job(&root, &command);
    }
    let mut reg = BG_JOBS.lock().unwrap();
    let jobs = reg.get_or_insert_with(HashMap::new);
    bg_evict_finished(jobs);
    let running = jobs.values().filter(|j| j.code.is_none()).count();
    if running >= BG_MAX_JOBS {
        return Err(trf!(
            "后台命令过多（{running} 个在跑），请先用 bg_kill 结束一些",
            "too many background jobs ({running} running) — bg_kill some first"
        ));
    }

    // Background jobs (dev servers, builds) always run sandboxed — sudo isn't
    // meaningful for a long-running process and would need an interactive tty.
    let mut cmd = build_command(&root, &command, true);
    // Every job gets a keyboard (bg_input), as a foreground command does — but
    // not a test runner, which would turn into a watcher that never ends, nor
    // PowerShell, which waits for its input to close.
    let keyboard = !crate::terminal::test_command(&command) && !(cfg!(windows) && runs_powershell(&command));
    #[cfg(unix)]
    let mut tty: Option<std::fs::File> = None;
    #[cfg(unix)]
    let input_stdio = match keyboard.then(crate::terminal::stdin_tty) {
        Some(Ok((master, slave))) => {
            tty = Some(master);
            Stdio::from(slave)
        }
        _ => Stdio::null(),
    };
    #[cfg(not(unix))]
    let input_stdio = if keyboard { Stdio::piped() } else { Stdio::null() };
    cmd.current_dir(&root).stdin(input_stdio).stdout(Stdio::piped()).stderr(Stdio::piped());
    // Own process group so bg_kill can take down the whole tree (npm → node …).
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd.spawn().map_err(|e| trf!("启动命令失败: {e}", "spawn failed: {e}"))?;
    drop(cmd);
    let pid = child.id();
    let output: Arc<Mutex<Vec<u8>>> = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::new(AtomicU64::new(0));
    bg_stream(child.stdout.take().unwrap(), output.clone(), seen.clone());
    bg_stream(child.stderr.take().unwrap(), output.clone(), seen.clone());
    #[cfg(unix)]
    let input = tty.map(|master| {
        // The echo of what is typed, in the job's output with the rest.
        if let Ok(r) = master.try_clone() {
            bg_stream(r, output.clone(), seen.clone());
        }
        JobInput::Tty(master)
    });
    #[cfg(not(unix))]
    let input = child.stdin.take().map(JobInput::Pipe);

    let id = bg_new_id(&current_session(), &command, pid);
    let mut job = BgJob::new(command, Instant::now(), output, None, pid);
    job.seen = seen;
    job.input = input;
    jobs.insert(id, job);
    drop(reg);

    spawn_bg_monitor(id, child);
    Ok(id)
}

/// Monitor thread shared by bash_bg-born and converted jobs: record the exit
/// code in the registry when the process ends (agent_bg_reap reports it).
fn spawn_bg_monitor(id: u64, mut child: std::process::Child) {
    std::thread::spawn(move || {
        let status = child.wait();
        let code = status.map(|s| s.code().unwrap_or(-1)).unwrap_or(-1);
        bg_mark_ended(id, code);
    });
}

/// Record that a job ended, then — once its readers have drained the last of
/// the pipes — write what became of it into its session's history.
fn bg_mark_ended(id: u64, code: i32) {
    let input = BG_JOBS.lock().unwrap().as_mut().and_then(|jobs| {
        let job = jobs.get_mut(&id)?;
        job.code = Some(code);
        job.ended = Some(Instant::now());
        // A job that has ended takes no more input; its terminal can go.
        job.input.take()
    });
    drop(input);
    std::thread::sleep(Duration::from_millis(150));
    let snapshot = BG_JOBS
        .lock()
        .unwrap()
        .as_ref()
        .and_then(|jobs| jobs.get(&id).map(|j| (j.info(id, String::new()), j.log())));
    if let Some((info, log)) = snapshot {
        bg_persist(id, &info, &log);
    }
}

/// Move a still-running foreground bash child into the background registry
/// (dev-server signature seen). Hands the child back when the registry is
/// full so the caller can keep waiting with plain timeout semantics.
#[allow(clippy::too_many_arguments)]
fn convert_running_to_bg(
    child: std::process::Child,
    command: &str,
    started: Instant,
    out_buf: &Arc<Mutex<Vec<u8>>>,
    err_buf: &Arc<Mutex<Vec<u8>>>,
    // The command's keyboard, when it has one, goes with it.
    input: Option<JobInput>,
    screen: Option<(Arc<Mutex<Vec<u8>>>, bool)>,
    seen: Arc<AtomicU64>,
) -> Result<u64, (std::process::Child, Option<JobInput>)> {
    let mut reg = BG_JOBS.lock().unwrap();
    let jobs = reg.get_or_insert_with(HashMap::new);
    if jobs.values().filter(|j| j.code.is_none()).count() >= BG_MAX_JOBS {
        return Err((child, input));
    }
    let pid = child.id();
    let id = bg_new_id(&current_session(), command, pid);
    let mut job = BgJob::new(command.to_string(), started, out_buf.clone(), Some(err_buf.clone()), pid);
    job.input = input;
    job.screen = screen;
    job.seen = seen;
    jobs.insert(id, job);
    drop(reg);
    spawn_bg_monitor(id, child);
    Ok(id)
}

/// The newest `max` bytes of a live buffer.
fn buffer_tail(buf: &Arc<Mutex<Vec<u8>>>, max: usize) -> Vec<u8> {
    let b = buf.lock().unwrap();
    b[b.len().saturating_sub(max)..].to_vec()
}

/// Whether a command runs PowerShell, which reads its stdin to the end before
/// it exits when stdin is anything but empty.
fn runs_powershell(command: &str) -> bool {
    if shell_swallows_stdin() {
        return true; // every command goes through PowerShell
    }
    let c = command.to_ascii_lowercase();
    c.contains("powershell") || c.contains("pwsh")
}

/// Start `command` in a terminal of its own as a background job (sandboxed,
/// like every job). The terminal's output is the job's output; what it shows
/// is read as a screen.
fn start_pty_job(root: &Path, command: &str) -> Result<u64, String> {
    let std_cmd = build_command(root, command, true);
    let program = std_cmd.get_program().to_os_string();
    let args: Vec<std::ffi::OsString> = std_cmd.get_args().map(|a| a.to_os_string()).collect();
    let mut envs: Vec<(std::ffi::OsString, Option<std::ffi::OsString>)> = std_cmd
        .get_envs()
        .map(|(k, v)| (k.to_os_string(), v.map(|v| v.to_os_string())))
        .collect();
    // A pager is a screen of its own that waits for a key: output that has
    // reached the end of itself is printed and done.
    envs.push(("PAGER".into(), Some("cat".into())));
    envs.push(("GIT_PAGER".into(), Some("cat".into())));
    // REPL history lives in $HOME, where the sandbox denies writes — and says
    // so on the screen the model reads, every time.
    envs.push((
        "PYTHON_HISTORY".into(),
        Some(std::env::temp_dir().join("chaty-python-history").into_os_string()),
    ));
    envs.push(("NODE_REPL_HISTORY".into(), Some("".into())));
    {
        let mut reg = BG_JOBS.lock().unwrap();
        let jobs = reg.get_or_insert_with(HashMap::new);
        bg_evict_finished(jobs);
        let running = jobs.values().filter(|j| j.code.is_none()).count();
        if running >= BG_MAX_JOBS {
            return Err(trf!(
                "后台命令过多（{running} 个在跑），请先用 bg_kill 结束一些",
                "too many background jobs ({running} running) — bg_kill some first"
            ));
        }
    }
    let p = crate::terminal::spawn_pty(&program, &args, &envs, root)?;
    let output: Arc<Mutex<Vec<u8>>> = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::new(AtomicU64::new(0));
    let writer: Arc<Mutex<Box<dyn Write + Send>>> = Arc::new(Mutex::new(p.writer));
    pty_stream(p.reader, output.clone(), seen.clone(), writer.clone());
    let mut reg = BG_JOBS.lock().unwrap();
    let jobs = reg.get_or_insert_with(HashMap::new);
    let id = bg_new_id(&current_session(), command, p.pid);
    let mut job = BgJob::new(command.to_string(), Instant::now(), output.clone(), None, p.pid);
    job.input = Some(JobInput::Pty { writer, master: p.master });
    job.screen = Some((output, false));
    job.seen = seen;
    jobs.insert(id, job);
    drop(reg);
    let mut child = p.child;
    std::thread::spawn(move || {
        let code = child.wait().map(|st| st.exit_code() as i32).unwrap_or(-1);
        // Let the reader take the last of the output, then close the terminal:
        // on Windows the reader only sees the end once the pseudo console is gone.
        std::thread::sleep(Duration::from_millis(150));
        let input = BG_JOBS
            .lock()
            .unwrap()
            .as_mut()
            .and_then(|jobs| jobs.get_mut(&id))
            .and_then(|j| j.input.take());
        drop(input);
        bg_mark_ended(id, code);
    });
    Ok(id)
}

/// A program that only works typed into, run from a foreground `bash`: it
/// starts in a terminal of its own, as a background job from the first
/// moment. What comes back is its end, if it needed nothing after all, or the
/// screen it is waiting on.
fn run_in_terminal(root: &Path, command: &str, timeout: Duration) -> Result<BashResult, String> {
    let id = start_pty_job(root, command)?;
    let (output, seen) = {
        let reg = BG_JOBS.lock().unwrap();
        let job = reg.as_ref().and_then(|j| j.get(&id)).ok_or_else(|| tr("后台任务已不存在", "the background job is gone"))?;
        (job.output.clone(), job.seen.clone())
    };
    let started = Instant::now();
    let mut last_seen = 0u64;
    let mut quiet_since = Instant::now();
    loop {
        std::thread::sleep(Duration::from_millis(100));
        let (ended, raw) = {
            let reg = BG_JOBS.lock().unwrap();
            match reg.as_ref().and_then(|j| j.get(&id)) {
                Some(job) => (job.code, job.input.as_ref().is_some_and(JobInput::raw)),
                None => (Some(-1), false),
            }
        };
        if let Some(code) = ended {
            // Done without asking anything: an ordinary result, and no "job
            // finished" notice to follow it.
            if let Some(job) = BG_JOBS.lock().unwrap().as_mut().and_then(|j| j.get_mut(&id)) {
                job.reported = true;
            }
            return Ok(BashResult {
                stdout: crate::terminal::plain_log(&output.lock().unwrap()),
                stderr: String::new(),
                code,
                timed_out: false,
                bg_id: None,
                awaiting_input: false,
                prompt: None,
                key_mode: false,
                detached: false,
            });
        }
        let now_seen = seen.load(Ordering::Relaxed);
        if now_seen != last_seen {
            last_seen = now_seen;
            quiet_since = Instant::now();
        }
        let screen = || crate::terminal::render_screen(&output.lock().unwrap(), false);
        // A screen that keeps redrawing (top, watch) is never quiet; one in
        // key-by-key mode is waiting on the keyboard either way.
        let settled = quiet_since.elapsed() >= Duration::from_millis(1000)
            || (raw && started.elapsed() >= Duration::from_millis(2500));
        if started.elapsed() >= Duration::from_millis(800) && settled {
            let shown = screen();
            let asked = crate::terminal::prompt_line(&shown);
            if asked.is_some() || raw {
                return Ok(BashResult {
                    stdout: shown,
                    stderr: String::new(),
                    code: 0,
                    timed_out: false,
                    bg_id: Some(id),
                    awaiting_input: true,
                    // A REPL's `>>>` is a line prompt even in key-by-key mode.
                    key_mode: raw && asked.as_ref().is_none_or(|p| !p.ends_with('>')),
                    prompt: asked,
                    detached: false,
                });
            }
        }
        if started.elapsed() >= timeout {
            // Still busy at the time limit: left running in the background.
            return Ok(BashResult {
                stdout: screen(),
                stderr: String::new(),
                code: 0,
                timed_out: false,
                bg_id: Some(id),
                awaiting_input: true,
                prompt: None,
                key_mode: raw,
                detached: false,
            });
        }
    }
}

/// Snapshot of one background job (running or finished).
#[tauri::command]
pub fn agent_bg_output(id: u64) -> Result<BgInfo, String> {
    let reg = BG_JOBS.lock().unwrap();
    let job = reg
        .as_ref()
        .and_then(|j| j.get(&id))
        .ok_or_else(|| trf!("没有这个后台命令: #{id}", "no such background job: #{id}"))?;
    let mut info = job.info(id, job.tail());
    let command = job.command.clone();
    let pid = job.pid;
    drop(reg);
    if let Some(note) = port_conflict_note(&info.tail, &command) {
        info.tail.push_str(&note);
    }
    if info.running {
        // Node's inspector is not what anyone means to open.
        info.listening = listening_ports(pid).into_iter().find(|p| *p != 9229);
        // Somebody else has the port it is starting on: it is about to fail,
        // and what answers there is not it. A model went on to test the page
        // of a server left over from another folder.
        if info.listening.is_none() {
            if let Some(note) = port_asked_for(&command).and_then(|p| port_taken_note(p, Some(pid))) {
                if !info.tail.contains(&note) {
                    info.tail.push_str(&note);
                }
            }
        }
    }
    Ok(info)
}

/// Type into a running background job: `text` as written, then the named
/// `keys`; Enter after the text unless `enter` says otherwise (and not by
/// default when keys are given). Waits for the job to answer, then returns
/// what it shows.
#[tauri::command]
pub fn agent_bg_input(
    id: u64,
    text: Option<String>,
    keys: Option<Vec<String>>,
    enter: Option<bool>,
) -> Result<BgInfo, String> {
    let keys = keys.unwrap_or_default();
    let (seen, pid, interrupt) = {
        let mut reg = BG_JOBS.lock().unwrap();
        let job = reg
            .as_mut()
            .and_then(|j| j.get_mut(&id))
            .ok_or_else(|| trf!("没有这个后台命令: #{id}", "no such background job: #{id}"))?;
        if let Some(code) = job.code {
            // What it ended on says why: a command that got no answer quits.
            let tail = job.tail();
            return Err(trf!(
                "后台命令 #{id} 已经结束(exit {code}),不能再输入。它最后的输出:\n{tail}\n要交互就直接用 bash 运行原命令,它停下来等输入时会给出新的编号。",
                "background job #{id} has already ended (exit {code}) and takes no more input. Its last output:\n{tail}\nTo interact with it, run the command with bash; when it stops to ask you are given a new id."
            ));
        }
        let pid = job.pid;
        let Some(input) = job.input.as_mut() else {
            return Err(trf!(
                "后台命令 #{id} 不接受输入(测试命令等没有键盘)。要交互就直接用 bash 运行命令。",
                "background job #{id} does not take input (test runners and the like get no keyboard). To interact, run the command with bash."
            ));
        };
        let terminal = input.terminal();
        let own_terminal = matches!(input, JobInput::Pty { .. });
        let mut bytes: Vec<u8> = Vec::new();
        if let Some(t) = &text {
            // A line break inside the text is Enter, as the job reads it.
            let enter_bytes = crate::terminal::key_bytes("enter", terminal).unwrap_or_default();
            let lines: Vec<&str> = t.split('\n').collect();
            for (i, line) in lines.iter().enumerate() {
                bytes.extend_from_slice(line.strip_suffix('\r').unwrap_or(line).as_bytes());
                if i + 1 < lines.len() {
                    bytes.extend_from_slice(&enter_bytes);
                }
            }
        }
        let mut interrupt = false;
        for k in &keys {
            let Some(b) = crate::terminal::key_bytes(k, terminal) else {
                return Err(trf!(
                    "不认识的按键「{k}」。可用的按键:{}",
                    "unknown key \"{k}\". Known keys: {}",
                    crate::terminal::KEY_NAMES
                ));
            };
            // ^C becomes an interrupt only on a program's own terminal; a
            // stdin that is not one is signalled instead.
            if b == [3] && !own_terminal {
                interrupt = true;
                continue;
            }
            bytes.extend(b);
        }
        if enter.unwrap_or(keys.is_empty() && text.is_some()) {
            bytes.extend(crate::terminal::key_bytes("enter", terminal).unwrap_or_default());
        }
        if bytes.is_empty() && !interrupt {
            return Err(tr("没有要输入的内容:给出 text 或 keys", "nothing to type — give text or keys"));
        }
        #[cfg(not(unix))]
        if interrupt {
            return Err(trf!(
                "无法向后台命令 #{id} 发送 ctrl-c;要结束它请用 bg_kill",
                "ctrl-c cannot be sent to background job #{id}; use bg_kill to stop it"
            ));
        }
        if !bytes.is_empty() {
            input.send(&bytes).map_err(|e| trf!("输入失败: {e}", "input failed: {e}"))?;
        }
        (job.seen.clone(), pid, interrupt)
    };
    #[cfg(unix)]
    if interrupt {
        unsafe {
            libc::kill(-(pid as i32), libc::SIGINT);
        }
    }
    #[cfg(not(unix))]
    let _ = (pid, interrupt);
    // Wait for the answer: output that has settled for a moment, or nothing
    // for a while (a password is not echoed; a slow step takes its time).
    let t0 = Instant::now();
    let mut last = seen.load(Ordering::Relaxed);
    let mut changed_at: Option<Instant> = None;
    loop {
        std::thread::sleep(Duration::from_millis(50));
        let now = seen.load(Ordering::Relaxed);
        if now != last {
            last = now;
            changed_at = Some(Instant::now());
        }
        let ended = BG_JOBS
            .lock()
            .unwrap()
            .as_ref()
            .and_then(|j| j.get(&id))
            .is_none_or(|j| j.code.is_some());
        let settled = match changed_at {
            Some(at) => at.elapsed() >= Duration::from_millis(500),
            None => t0.elapsed() >= Duration::from_millis(1500),
        };
        if settled || ended || t0.elapsed() >= Duration::from_secs(5) {
            break;
        }
    }
    let info = agent_bg_output(id)?;
    // The answer ended it, and the model is reading that now: a "job finished"
    // notice on the next step would only repeat it (and a 4B then went to
    // bg_kill the job it had just watched end).
    if !info.running {
        if let Some(job) = BG_JOBS.lock().unwrap().as_mut().and_then(|j| j.get_mut(&id)) {
            job.reported = true;
        }
    }
    Ok(info)
}

/// Kill a background job (SIGKILL to its process group on unix).
#[tauri::command(async)]
pub fn agent_bg_kill(id: u64) -> Result<String, String> {
    let mut reg = BG_JOBS.lock().unwrap();
    let job = reg
        .as_mut()
        .and_then(|j| j.get_mut(&id))
        .ok_or_else(|| trf!("没有这个后台命令: #{id}", "no such background job: #{id}"))?;
    if job.code.is_none() {
        kill_tree(job.pid);
        job.killed = true;
        job.reported = true; // killed on request → no completion notice needed
        return Ok(trf!("已终止后台命令 #{id}", "killed background job #{id}"));
    }
    Ok(trf!("后台命令 #{id} 已经结束", "background job #{id} already finished"))
}

/// Kill a job's whole process group (unix) / tree (windows).
/// Kill a whole process tree by the leader's pid: the foreground timeout path
/// and bg_kill both need it, because killing only the direct child orphans
/// every grandchild it spawned.
fn kill_tree(pid: u32) {
    #[cfg(unix)]
    unsafe {
        libc::kill(-(pid as i32), libc::SIGKILL);
    }
    #[cfg(windows)]
    {
        let mut cmd = std::process::Command::new("taskkill");
        cmd.args(["/PID", &pid.to_string(), "/T", "/F"]);
        let _ = hide_console(&mut cmd).output();
    }
}

/// All currently RUNNING background jobs (for the UI's indicator).
#[tauri::command]
pub fn agent_bg_list() -> Vec<BgInfo> {
    let session = current_session();
    let reg = BG_JOBS.lock().unwrap();
    let Some(jobs) = reg.as_ref() else { return Vec::new() };
    let mut out: Vec<BgInfo> = jobs
        .iter()
        .filter(|(_, j)| j.code.is_none() && j.session == session)
        .map(|(id, j)| j.info(*id, String::new())) // the indicator doesn't need output
        .collect();
    out.sort_by_key(|j| j.id);
    out
}

/// Finished-but-unreported jobs → hand them to the agent loop exactly once.
#[tauri::command]
pub fn agent_bg_reap() -> Vec<BgInfo> {
    let session = current_session();
    let mut out = Vec::new();
    if let Some(jobs) = BG_JOBS.lock().unwrap().as_mut() {
        for (id, job) in jobs.iter_mut() {
            // Another session's job waits for that session's next turn.
            if job.session == session && job.code.is_some() && !job.reported {
                job.reported = true;
                out.push(job.info(*id, job.tail()));
            }
        }
        // A job cleared from the panel was only waiting for this.
        jobs.retain(|_, j| !(j.cleared && j.reported));
    }
    out
}

/// Every job of the current session the tasks panel shows — running first,
/// then finished, newest first within each — without output: the panel asks
/// for a job's log when it opens that job. Finished jobs come from the
/// session's history, so they are still there after the app restarts.
#[tauri::command]
pub fn agent_bg_all() -> Vec<BgInfo> {
    let session = current_session();
    let history = bg_history_for(&session);
    let reg = BG_JOBS.lock().unwrap();
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for row in history {
        seen.insert(row.id);
        match reg.as_ref().and_then(|jobs| jobs.get(&row.id)) {
            // Still in memory: the fresher account (a running job's time, one
            // that ended a moment ago and is not written down yet).
            Some(job) if !job.cleared => out.push(job.info(row.id, String::new())),
            Some(_) => {}
            None => out.push(row),
        }
    }
    // Jobs with no history row (no database: headless runs, tests).
    if let Some(jobs) = reg.as_ref() {
        for (id, job) in jobs {
            if job.session == session && !job.cleared && !seen.contains(id) {
                out.push(job.info(*id, String::new()));
            }
        }
    }
    out.sort_by_key(|j| (!j.running, std::cmp::Reverse(j.id)));
    out
}

/// One job with everything its output buffers still hold — or, for a job the
/// app no longer holds, the output its history kept — for the tasks panel
/// (`agent_bg_output` is the model's view: a short tail).
#[tauri::command(async)]
pub fn agent_bg_log(id: u64) -> Result<BgInfo, String> {
    let live = BG_JOBS
        .lock()
        .unwrap()
        .as_ref()
        .and_then(|j| j.get(&id))
        .map(|job| job.info(id, job.log()));
    live.or_else(|| bg_history_log(id))
        .ok_or_else(|| trf!("没有这个后台命令: #{id}", "no such background job: #{id}"))
}

/// Clear the current session's finished jobs from the tasks panel and its
/// history; returns how many. One the agent loop has not been told about yet
/// stays in memory, hidden, until it has been — the panel is the user's view
/// of the jobs, and tidying it must not swallow the completion notice the
/// model is waiting for.
#[tauri::command]
pub fn agent_bg_clear_finished() -> usize {
    let session = current_session();
    let mut running = std::collections::HashSet::new();
    let mut n = 0;
    if let Some(jobs) = BG_JOBS.lock().unwrap().as_mut() {
        jobs.retain(|id, j| {
            if j.session != session || j.cleared {
                return true;
            }
            if j.code.is_none() {
                running.insert(*id);
                return true;
            }
            n += 1;
            if j.reported {
                false
            } else {
                j.cleared = true;
                true
            }
        });
    }
    if let Some(conn) = BG_DB.lock().unwrap().as_ref() {
        let ids: Vec<i64> = match conn.prepare("SELECT id FROM code_bg_tasks WHERE session_id = ?1") {
            Ok(mut stmt) => stmt
                .query_map([&session], |r| r.get(0))
                .map(|rows| rows.flatten().collect())
                .unwrap_or_default(),
            Err(_) => Vec::new(),
        };
        let mut gone = 0;
        for id in ids.into_iter().filter(|id| !running.contains(&(*id as u64))) {
            gone += conn.execute("DELETE FROM code_bg_tasks WHERE id = ?1", [id]).unwrap_or(0);
        }
        return gone;
    }
    n
}

/// A Code session is being deleted: its jobs go with it — the running ones
/// stopped, its task history dropped.
pub fn bg_forget_session(session: &str) {
    if let Some(jobs) = BG_JOBS.lock().unwrap().as_mut() {
        jobs.retain(|_, j| {
            if j.session != session {
                return true;
            }
            if j.code.is_none() {
                kill_tree(j.pid);
            }
            false
        });
    }
    if let Some(conn) = BG_DB.lock().unwrap().as_ref() {
        let _ = conn.execute("DELETE FROM code_bg_tasks WHERE session_id = ?1", [session]);
    }
}

/// Kill every background job — the app is going away. What became of each is
/// written to its session's history first, so a dev server that was up when
/// the app quit reads as stopped the next time its session is opened.
pub fn bg_kill_all() {
    if let Some(jobs) = BG_JOBS.lock().unwrap().as_mut() {
        for (id, job) in jobs.iter_mut() {
            if job.code.is_none() {
                kill_tree(job.pid);
                job.killed = true;
                job.ended = Some(Instant::now());
            }
            bg_persist(*id, &job.info(*id, String::new()), &job.log());
        }
        jobs.clear();
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    /// Read line by line, a file gives the lines reading it whole gives, with
    /// the line ends, bad bytes and missing last newline of real files.
    #[test]
    fn a_file_read_as_it_goes_has_the_same_lines() {
        let dir = std::env::temp_dir().join(format!("chaty-lines-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let long = "界x".repeat(60_000);
        let cases: Vec<Vec<u8>> = vec![
            b"".to_vec(),
            b"\n".to_vec(),
            b"a\r\nb\n\nc".to_vec(),
            b"a\rb\r".to_vec(),
            b"end\r\n".to_vec(),
            b"bad \xe4\xb8\nhalf \xff\xfe\n\xe7".to_vec(),
            format!("{long}\n中文\n{long}").into_bytes(),
        ];
        for (i, bytes) in cases.iter().enumerate() {
            let path = dir.join(format!("{i}.txt"));
            std::fs::write(&path, bytes).unwrap();
            let mut got = Vec::new();
            assert!(each_text_line(&path, |n, l| {
                got.push((n, l.to_string()));
                true
            }));
            let whole = String::from_utf8_lossy(bytes).into_owned();
            let want: Vec<(usize, String)> = whole.lines().enumerate().map(|(n, l)| (n + 1, l.to_string())).collect();
            assert_eq!(got, want, "case {i}");
        }
        let bin = dir.join("bin");
        std::fs::write(&bin, b"PK\x03\x04\0\0 hello").unwrap();
        assert!(!each_text_line(&bin, |_, _| panic!("a binary file has no lines")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Counting tokens as they come splits words as listing them did.
    #[test]
    fn code_tokens_split_names_into_words() {
        assert_eq!(code_tokens("getUserName(a, user_id)"), ["get", "user", "name", "user", "id"]);
        assert_eq!(code_tokens("HTTPServer x2Y Ünïcode 会话保存"), ["httpserver", "x2y", "ünïcode", "会话保存"]);
    }

    /// Full-page tiling: normal pages stay ONE image (old behavior intact);
    /// tall pages split gaplessly, boundaries may shift toward flat rows
    /// (section gaps) but never below half a tile, and the set always covers
    /// every pixel with no ribbon at the end.
    #[test]
    fn screenshot_tiles_cover_everything_and_spare_normal_pages() {
        // Normal 2x viewport (2560x1800): single image.
        assert_eq!(tile_bounds_with(2560, 1800, None), vec![(0, 1800)]);
        // Slightly tall (≤1.35 tiles) still single.
        assert_eq!(tile_bounds_with(2560, 2400, None), vec![(0, 2400)]);
        // The owner's Hello-Kitty page: 2560x10780, fixed cuts.
        let tiles = tile_bounds_with(2560, 10780, None);
        assert!(tiles.len() >= 5, "tall page must segment: {tiles:?}");
        let tile_h = (2560f64 * 0.72) as u32;
        let mut y = 0;
        for (ty, th) in &tiles {
            assert_eq!(*ty, y, "gapless and ordered: {tiles:?}");
            assert!(*th >= tile_h / 2, "no ribbon tiles: {tiles:?}");
            y += th;
        }
        assert_eq!(y, 10780, "every pixel covered");
        // A content-aware picker shifts boundaries but coverage must hold —
        // even against an adversarial picker that always answers "later".
        let shove = |t: u32| t + tile_h / 5;
        let smart = tile_bounds_with(2560, 10780, Some(&shove));
        let mut y = 0;
        for (ty, th) in &smart {
            assert_eq!(*ty, y);
            assert!(*th >= tile_h / 2);
            y += th;
        }
        assert_eq!(y, 10780);
    }

    /// A timed-out command must take its whole tree down. Killing only the
    /// direct child leaves grandchildren (the `python -c` a model just ran)
    /// spinning forever — one such orphan burned a core for 80 minutes and
    /// slowed everything else on the machine tenfold.
    #[cfg(unix)]
    #[test]
    fn bash_timeout_kills_grandchildren_too() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-killtree-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        let marker = dir.join("alive.txt");
        let m = marker.to_string_lossy().to_string();
        // Grandchild: a detached shell that keeps touching a file. If it
        // survives the timeout it goes on updating the marker.
        let cmd = format!("sh -c 'while true; do touch {m}; sleep 0.2; done' & sleep 30");
        let res = run_bash(&dir, &cmd, Duration::from_secs(2), None, false, None).expect("run");
        assert!(res.timed_out, "command should have timed out");

        std::fs::remove_file(&marker).ok();
        std::thread::sleep(Duration::from_millis(900));
        assert!(
            !marker.exists(),
            "grandchild survived the timeout and is still writing"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    fn set_ws(dir: &Path) {
        *WORKSPACE.lock().unwrap() = Some(dir.canonicalize().unwrap());
    }

    /// The searches in a workspace whose own folder is named like the build
    /// folders they leave out; the @ menu's order; and which written files an
    /// `rm` took — hidden and build folders included.
    #[test]
    fn a_workspace_named_build_is_searched_like_any_other() {
        let _g = serial();
        let top = std::env::temp_dir().join(format!("chaty-named-{}", std::process::id()));
        let dir = top.join("build");
        for (p, text) in [
            ("src/app/deep/nested/view.ts", "export const needleWord = 1;\n"),
            ("src/app.ts", "import { needleWord } from './x';\n"),
            ("lib/my-app.ts", "\n"),
            ("dist/out.js", "needleWord\n"),
            (".github/workflows/ci.yml", "on: push\n"),
        ] {
            let f = dir.join(p);
            std::fs::create_dir_all(f.parent().unwrap()).unwrap();
            std::fs::write(f, text).unwrap();
        }
        set_ws(&dir);
        let found = agent_grep("needleWord".into(), None, None).unwrap();
        assert!(found.contains("src/app.ts:1:") && found.contains("view.ts:1:"), "{found}");
        assert!(!found.contains("dist/"), "{found}");
        assert!(agent_grep("needleWord".into(), Some("dist".into()), None).unwrap().contains("dist/out.js:1:"));
        assert!(agent_search_code("needle word".into(), None).unwrap().contains("src/app.ts"));
        assert_eq!(
            agent_list_files(Some("app".into()), Some(3)).unwrap(),
            ["src/app.ts", "lib/my-app.ts", "src/app/deep/nested/view.ts"]
        );
        let abs = dir.join("src/app.ts").to_string_lossy().into_owned();
        assert_eq!(
            agent_gone_files(vec![".github/workflows/ci.yml".into(), "dist/out.js".into(), abs, "src/gone.ts".into()]).unwrap(),
            ["src/gone.ts"]
        );
        let _ = std::fs::remove_dir_all(&top);
    }

    /// A foreground command that prints a dev-server banner and keeps running
    /// must be MOVED to the background registry (not killed, not waited out):
    /// the caller gets output-so-far + a job id, the process stays alive and
    /// reachable via bg_output/bg_kill.
    #[cfg(unix)]
    #[test]
    fn foreground_server_autoconverts_to_bg() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-autobg-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        let cmd = "echo 'Dev server ready — Local: http://localhost:9317/'; sleep 60";
        let t0 = Instant::now();
        let res = run_bash(
            &dir,
            cmd,
            Duration::from_secs(30),
            None,
            false,
            Some(Duration::from_secs(1)),
        )
        .expect("run");
        assert!(
            t0.elapsed() < Duration::from_secs(10),
            "conversion should return well before the timeout"
        );
        assert!(!res.timed_out);
        let id = res.bg_id.expect("server run should convert to a bg job");
        assert!(!res.detached, "a server the command became is not a leftover");
        assert!(res.stdout.contains("http://localhost:9317"), "output-so-far is returned");

        // The job is alive in the registry, with the SAME live output buffer.
        let info = agent_bg_output(id).expect("job exists");
        assert!(info.running, "server must still be running after conversion");
        assert!(info.tail.contains("http://localhost:9317"));

        // And bg_kill takes down the process tree, as for any bg job.
        agent_bg_kill(id).expect("kill");
        std::thread::sleep(Duration::from_millis(300));
        let info = agent_bg_output(id).expect("job still listed");
        assert!(!info.running, "killed job must not be running");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// Waits for a background job to end; its last tail.
    #[cfg(unix)]
    fn wait_job_end(id: u64, within: Duration) -> BgInfo {
        let deadline = Instant::now() + within;
        loop {
            let info = agent_bg_output(id).expect("job exists");
            if !info.running {
                return info;
            }
            assert!(Instant::now() < deadline, "job #{id} never ended; screen:\n{}", info.tail);
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    /// A command that stops on a question goes on in the background, and what
    /// is typed with bg_input reaches it — `read` prompts only when its input
    /// is a terminal, which it now is.
    #[cfg(unix)]
    #[test]
    fn a_command_that_asks_is_answered_in_the_background() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-ask-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        let t0 = Instant::now();
        let res = run_bash(
            &dir,
            "printf 'Delete build/? [y/N] '; read answer; echo got=$answer",
            Duration::from_secs(60),
            None,
            true,
            Some(Duration::from_secs(10)),
        )
        .expect("run");
        assert!(t0.elapsed() < Duration::from_secs(8), "a question is noticed long before the timeout");
        let id = res.bg_id.expect("moved to the background");
        assert!(res.awaiting_input);
        assert_eq!(res.prompt.as_deref(), Some("Delete build/? [y/N]"));
        assert!(agent_bg_output(id).unwrap().interactive);
        agent_bg_input(id, Some("y".into()), None, None).expect("typed");
        let end = wait_job_end(id, Duration::from_secs(5));
        assert_eq!(end.code, Some(0));
        assert!(end.tail.contains("got=y"), "{}", end.tail);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn a_python_prompt_waits_for_its_answer() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-pyask-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        let res = run_bash(
            &dir,
            "python3 -c \"n = input('Your name: '); print('hello', n)\"",
            Duration::from_secs(60),
            None,
            true,
            Some(Duration::from_secs(10)),
        )
        .expect("run");
        let id = res.bg_id.expect("moved to the background");
        assert_eq!(res.prompt.as_deref(), Some("Your name:"));
        let shown = agent_bg_input(id, Some("Ada".into()), None, None).expect("typed");
        let end = if shown.running { wait_job_end(id, Duration::from_secs(5)) } else { shown };
        assert!(end.tail.contains("hello Ada"), "{}", end.tail);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// Reading input nobody asked for still ends: after a quiet spell the
    /// command gets end-of-input, as it did when stdin was empty.
    #[cfg(unix)]
    #[test]
    fn a_command_reading_unasked_input_still_ends() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-eof-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        let t0 = Instant::now();
        let res = run_bash(&dir, "cat; echo after-cat", Duration::from_secs(60), None, true, Some(Duration::from_secs(10)))
            .expect("run");
        assert!(res.bg_id.is_none(), "nothing was asked: {res:?}", res = res.stdout);
        assert!(res.stdout.contains("after-cat"));
        assert!(t0.elapsed() < Duration::from_secs(12));
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A program reading keys one at a time asks nothing in words; the
    /// terminal it put into key mode says it is waiting.
    #[cfg(unix)]
    #[test]
    fn a_program_waiting_for_keys_is_recognised() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-keys-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        let script = "import sys, tty, termios\nold = termios.tcgetattr(0)\ntty.setraw(0)\nc = sys.stdin.read(3)\ntermios.tcsetattr(0, termios.TCSADRAIN, old)\nprint('key', repr(c))\n";
        std::fs::write(dir.join("keys.py"), script).unwrap();
        let res = run_bash(&dir, "python3 keys.py", Duration::from_secs(60), None, true, Some(Duration::from_secs(10)))
            .expect("run");
        let id = res.bg_id.expect("moved to the background");
        assert!(res.awaiting_input);
        assert!(res.key_mode, "a program reading keys is flagged, so the model is told to send keys");
        assert!(res.prompt.is_none(), "no line of it is a question");
        assert!(agent_bg_output(id).unwrap().key_mode);
        let shown = agent_bg_input(id, None, Some(vec!["down".into()]), None).expect("typed");
        let end = if shown.running { wait_job_end(id, Duration::from_secs(5)) } else { shown };
        assert!(end.tail.contains("key '\\x1b[B'"), "{}", end.tail);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A REPL starts in a terminal of its own, is typed into, and ends on ^D.
    #[cfg(unix)]
    #[test]
    fn a_repl_is_a_conversation() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-repl-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        let res = run_bash(&dir, "python3 -q", Duration::from_secs(60), None, true, Some(Duration::from_secs(10)))
            .expect("run");
        let id = res.bg_id.expect("a REPL runs in the background");
        assert!(res.awaiting_input);
        assert!(res.stdout.contains(">>>"), "{}", res.stdout);
        let shown = agent_bg_input(id, Some("print(6 * 7)".into()), None, None).expect("typed");
        assert!(shown.tail.contains("42"), "{}", shown.tail);
        agent_bg_input(id, None, Some(vec!["ctrl-d".into()]), None).expect("^D");
        let end = wait_job_end(id, Duration::from_secs(5));
        assert!(!end.running);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A plain background job has a keyboard too: `bash_bg npm init` waits for
    /// answers instead of ending on empty input.
    #[cfg(unix)]
    #[test]
    fn a_background_job_can_be_answered() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-bgask-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        let id = agent_bash_bg("printf 'Name: '; read n; echo hi-$n".into(), None).expect("start");
        std::thread::sleep(Duration::from_millis(500));
        let info = agent_bg_output(id).unwrap();
        assert!(info.running && info.interactive, "{info:?}", info = info.tail);
        let shown = agent_bg_input(id, Some("Ada".into()), None, None).expect("typed");
        let end = if shown.running { wait_job_end(id, Duration::from_secs(5)) } else { shown };
        assert!(end.tail.contains("hi-Ada"), "{}", end.tail);
        // Typing at a job that has ended says how it ended.
        let err = agent_bg_input(id, Some("again".into()), None, None).err().expect("an ended job takes no input");
        assert!(err.contains("hi-Ada"), "{err}");
        // A test runner gets no keyboard.
        let t = agent_bash_bg("npm test --if-present; true".into(), None).expect("start");
        assert!(!agent_bg_output(t).unwrap().interactive);
        agent_bg_kill(t).ok();
        std::fs::remove_dir_all(&dir).ok();
    }

    /// bash_bg with interactive: keys, and ^C as the interrupt it is.
    #[cfg(unix)]
    #[test]
    fn an_interactive_job_takes_an_interrupt() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-int-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        let id = agent_bash_bg(
            "trap 'echo caught; exit 3' INT; echo ready; while true; do sleep 1; done".into(),
            Some(true),
        )
        .expect("start");
        let deadline = Instant::now() + Duration::from_secs(5);
        while !agent_bg_output(id).unwrap().tail.contains("ready") {
            assert!(Instant::now() < deadline, "never started");
            std::thread::sleep(Duration::from_millis(50));
        }
        agent_bg_input(id, None, Some(vec!["ctrl-c".into()]), None).expect("^C");
        let end = wait_job_end(id, Duration::from_secs(5));
        assert!(end.tail.contains("caught"), "{}", end.tail);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// Commands that ask nothing are what they were: prompt results, no job.
    #[cfg(unix)]
    #[test]
    fn a_command_that_asks_nothing_is_unchanged() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-plain-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        let t0 = Instant::now();
        let res = run_bash(&dir, "echo hi; ls /no-such-dir", Duration::from_secs(60), None, true, Some(Duration::from_secs(10)))
            .expect("run");
        assert!(t0.elapsed() < Duration::from_secs(3));
        assert!(res.bg_id.is_none());
        assert_eq!(res.stdout, "hi\n");
        assert_ne!(res.code, 0);
        // A label printed before the work it names is not a question.
        let res = run_bash(&dir, "printf 'Building: '; sleep 2; echo built", Duration::from_secs(60), None, true, Some(Duration::from_secs(10)))
            .expect("run");
        assert!(res.bg_id.is_none(), "a label was taken for a question");
        assert!(res.stdout.contains("built"));
        // Asking for a password with no one to type it fails as before, rather
        // than hanging: the terminal is not a controlling terminal.
        let res = run_bash(&dir, "exec </dev/tty", Duration::from_secs(60), None, true, Some(Duration::from_secs(10)))
            .expect("run");
        assert!(res.bg_id.is_none());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A terminal answers the question every terminal is asked: a program that
    /// sends `ESC[6n` and waits for the reply gets one, and goes on. Windows'
    /// pseudo console asks it before the program it hosts runs at all — an
    /// unanswered question there left every terminal job silent forever — and
    /// the answering is the same code on both.
    #[cfg(unix)]
    #[test]
    fn a_terminal_answers_where_its_cursor_is() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-cpr-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        // Raw mode: nothing is echoed, so what comes back is the program's own
        // report of what it read.
        std::fs::write(
            dir.join("ask.py"),
            "import sys, tty, termios\n\
             fd = sys.stdin.fileno()\n\
             old = termios.tcgetattr(fd)\n\
             tty.setraw(fd)\n\
             sys.stdout.write('\\x1b[6n')\n\
             sys.stdout.flush()\n\
             buf = ''\n\
             while not buf.endswith('R'):\n\
             \x20   buf += sys.stdin.read(1)\n\
             termios.tcsetattr(fd, termios.TCSADRAIN, old)\n\
             print('answer=' + buf.replace('\\x1b', 'ESC'))\n",
        )
        .unwrap();
        let id = start_pty_job(&dir, "python3 -u ask.py").expect("a terminal");
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            let info = agent_bg_output(id).expect("job exists");
            if info.tail.contains("answer=") {
                assert!(info.tail.contains("ESC[1;1R"), "{}", info.tail);
                break;
            }
            assert!(Instant::now() < deadline, "no answer; screen:\n{}", info.tail);
            std::thread::sleep(Duration::from_millis(100));
        }
        agent_bg_kill(id).ok();
        std::fs::remove_dir_all(&dir).ok();
    }

    /// Windows: a prompt read from the open stdin pipe is answered in the
    /// background; a Python REPL runs in a pseudo console; commands that ask
    /// nothing — PowerShell among them — end as fast as they always did.
    #[cfg(windows)]
    fn wait_job_end_windows(id: u64, within: Duration) -> BgInfo {
        let deadline = Instant::now() + within;
        loop {
            let info = agent_bg_output(id).expect("job exists");
            if !info.running {
                return info;
            }
            assert!(
                Instant::now() < deadline,
                "job #{id} never ended (read: {}); screen:\n{}",
                raw_len(id),
                info.tail
            );
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    /// Waits for a job to show something. A Windows runner is slow to start a
    /// program, so the tests here wait for the words rather than for a clock.
    #[cfg(windows)]
    fn wait_tail_windows(id: u64, needle: &str, within: Duration) -> String {
        let deadline = Instant::now() + within;
        loop {
            let info = agent_bg_output(id).expect("job exists");
            if info.tail.contains(needle) {
                return info.tail;
            }
            assert!(
                Instant::now() < deadline,
                "job #{id} never showed {needle:?} (running={}, raw bytes={}); screen:\n{}",
                info.running,
                raw_len(id),
                info.tail
            );
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_a_prompt_is_answered_in_the_background() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-ask-win-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        // A script file, not `python -c "…"`: a whole program quoted through
        // cmd tests cmd's quoting, not ours.
        std::fs::write(dir.join("ask.py"), "a = input('Continue? [y/N] ')\nprint('got=' + a)\n").unwrap();
        let res = run_bash(&dir, "python ask.py", Duration::from_secs(60), None, true, Some(Duration::from_secs(10)))
            .expect("run");
        let id = res.bg_id.unwrap_or_else(|| panic!("moved to the background; got {} / {}", res.stdout, res.stderr));
        assert!(res.awaiting_input);
        agent_bg_input(id, Some("y".into()), None, None).expect("typed");
        let tail = wait_tail_windows(id, "got=y", Duration::from_secs(20));
        assert!(tail.contains("got=y"), "{tail}");
        wait_job_end_windows(id, Duration::from_secs(20));
        std::fs::remove_dir_all(&dir).ok();
    }

    /// Bytes read from a terminal, however they render: the raw length says
    /// whether the console is being read at all.
    #[cfg(windows)]
    fn raw_len(id: u64) -> usize {
        BG_JOBS
            .lock()
            .unwrap()
            .as_ref()
            .and_then(|j| j.get(&id))
            .map(|j| j.output.lock().unwrap().len())
            .unwrap_or(0)
    }

    /// The plumbing, before anything interactive: a command that prints and
    /// exits, run in a terminal of its own, reaches us. This is the test that
    /// caught the pseudo console waiting on its cursor question — for as long
    /// as that went unanswered, `echo` never printed and never ended.
    #[cfg(windows)]
    #[test]
    fn windows_a_terminal_is_read() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-pty-win-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        let id = start_pty_job(&dir, "echo from-the-console").expect("a terminal");
        let end = wait_job_end_windows(id, Duration::from_secs(30));
        assert!(
            end.tail.contains("from-the-console"),
            "nothing came back from the console (raw bytes: {}); tail:\n{}",
            raw_len(id),
            end.tail
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The pseudo console carries a conversation: a shell with nothing to run
    /// is started in one, what it prints is read back as a screen, and what is
    /// typed into it reaches it. `cmd` rather than a Python REPL — every
    /// Windows has one, and it greets you, so an empty screen here means the
    /// console is not being read rather than that a program stayed quiet
    /// (which is exactly what `python -q` did on the runner).
    #[cfg(windows)]
    #[test]
    fn windows_a_shell_runs_in_a_pseudo_console() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-repl-win-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        let res = run_bash(&dir, "cmd", Duration::from_secs(60), None, true, Some(Duration::from_secs(10)))
            .expect("run");
        let id = res
            .bg_id
            .unwrap_or_else(|| panic!("a shell runs in the background; got {} / {}", res.stdout, res.stderr));
        assert!(res.awaiting_input, "{}", res.stdout);
        wait_tail_windows(id, ">", Duration::from_secs(20));
        // Arithmetic, not an echo: a console echoes what is typed into it, so
        // "echo hi" would show "hi" whether or not the shell ever ran it.
        agent_bg_input(id, Some("set /a 6*7".into()), None, None).expect("typed");
        let tail = wait_tail_windows(id, "42", Duration::from_secs(20));
        assert!(tail.contains("42"), "{tail}");
        agent_bg_input(id, Some("exit".into()), None, None).expect("exit");
        let end = wait_job_end_windows(id, Duration::from_secs(20));
        assert!(!end.running);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[cfg(windows)]
    #[test]
    fn windows_commands_that_ask_nothing_are_unchanged() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-plain-win-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        // PowerShell takes seconds to start on a cold runner; what matters is
        // that neither command waits out a quiet spell before it ends.
        for (cmd, limit) in [("echo hi", 5), ("powershell -NoProfile -Command \"Write-Output hi\"", 20)] {
            let t0 = Instant::now();
            let res = run_bash(&dir, cmd, Duration::from_secs(60), None, true, Some(Duration::from_secs(10)))
                .expect("run");
            assert!(res.bg_id.is_none(), "{cmd}: {}", res.stdout);
            assert!(res.stdout.contains("hi"), "{cmd}: {}", res.stdout);
            assert!(t0.elapsed() < Duration::from_secs(limit), "{cmd} took {:?}", t0.elapsed());
        }
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A machine's shells are found, the default is the one commands ran in
    /// before any of this existed, and picking one changes what runs them.
    /// (issue #19: Windows ships cmd, and models write bash.)
    #[test]
    fn the_shell_is_the_users_to_choose() {
        let _g = serial();
        let shells = agent_shells();
        assert!(!shells.is_empty(), "no shell found at all");
        let default = shells.iter().find(|s| s.default).expect("one default");
        #[cfg(unix)]
        assert!(default.id == "bash" || default.id == "sh", "{default:?}");
        #[cfg(windows)]
        assert_eq!(default.id, "cmd", "{default:?}");
        assert!(shells.iter().all(|s| Path::new(&s.path).exists()), "{shells:?}");

        // Nothing chosen: the platform default, as before.
        agent_set_shell(None);
        assert!(chosen_shell().is_none());
        // A shell that is not installed is not a choice — a settings file from
        // another machine cannot leave commands unrunnable.
        agent_set_shell(Some("no-such-shell".into()));
        assert!(chosen_shell().is_none());
        // One that is: commands run in it from then on.
        let other = shells.iter().find(|s| !s.default).cloned();
        if let Some(other) = other {
            agent_set_shell(Some(other.id.clone()));
            assert_eq!(chosen_shell().map(|s| s.id), Some(other.id.clone()));
            #[cfg(unix)]
            {
                let (program, flags) = shell();
                assert_eq!(program, other.path);
                assert_eq!(flags.last().map(String::as_str), Some("-c"));
            }
        }
        agent_set_shell(None);
    }

    /// The choice is not bookkeeping: the command really runs in that shell.
    /// zsh sets $ZSH_VERSION and bash does not, so the shell says its own name.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_chosen_shell_is_the_one_that_runs_the_command() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-shellpick-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        let run = |cmd: &str| {
            run_bash(&dir, cmd, Duration::from_secs(20), None, true, None)
                .expect("run")
                .stdout
                .trim()
                .to_string()
        };
        agent_set_shell(None);
        assert_eq!(run("echo ${ZSH_VERSION:-not-zsh}"), "not-zsh", "the default is not zsh");
        if agent_shells().iter().any(|s| s.id == "zsh") {
            agent_set_shell(Some("zsh".into()));
            assert_ne!(run("echo ${ZSH_VERSION:-not-zsh}"), "not-zsh", "zsh was chosen and did not run it");
        }
        agent_set_shell(None);
        assert_eq!(run("echo ${ZSH_VERSION:-not-zsh}"), "not-zsh", "the default came back");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// Each shell is told to run a command the way that shell expects.
    #[test]
    fn a_shell_is_told_to_run_a_command_its_own_way() {
        assert_eq!(shell_flags("cmd"), vec!["/C"]);
        assert_eq!(shell_flags("powershell"), vec!["-NoLogo", "-NoProfile", "-Command"]);
        assert_eq!(shell_flags("pwsh"), vec!["-NoLogo", "-NoProfile", "-Command"]);
        // xpg_echo is what keeps `echo "a\nb"` two lines, as /bin/sh printed it.
        assert_eq!(shell_flags("git-bash"), vec!["-O", "xpg_echo", "-c"]);
        assert_eq!(shell_flags("bash"), vec!["-O", "xpg_echo", "-c"]);
        assert_eq!(shell_flags("zsh"), vec!["-c"]);
        assert_eq!(shell_flags("fish"), vec!["-c"]);
    }

    /// The tool is called bash and runs bash: what a model writes for bash
    /// means what it says, and `echo` still expands escapes as /bin/sh did.
    /// A BASH_ENV from the user's environment runs nothing first.
    #[cfg(unix)]
    #[test]
    fn commands_run_in_bash() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-bash-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        let run = |c: &str| run_bash(&dir, c, Duration::from_secs(30), None, true, Some(Duration::from_secs(10))).expect("run");
        let r = run("echo -e 'a\\nb'");
        assert_eq!(r.stdout, "a\nb\n", "echo -e prints two lines");
        assert_eq!(run("echo 'c\\nd'").stdout, "c\nd\n", "echo still expands escapes as /bin/sh did");
        assert_eq!(run("echo -n x").stdout, "x");
        assert_eq!(run("arr=(p q); echo ${arr[1]}; [[ 1 == 1 ]] && echo {1..3}").stdout, "q\n1 2 3\n");
        // A startup file named in the environment is not read.
        let rc = dir.join("startup.sh");
        std::fs::write(&rc, "echo from-startup-file\n").unwrap();
        std::env::set_var("BASH_ENV", &rc);
        let r = run("echo plain");
        std::env::remove_var("BASH_ENV");
        assert_eq!(r.stdout, "plain\n");
        // Unsandboxed (an approved sudo) runs the same shell.
        let r = run_bash(&dir, "echo -e 'x\\ny'", Duration::from_secs(30), None, false, None).expect("run");
        assert_eq!(r.stdout, "x\ny\n");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The zombie-server bug: `server &` detaches from the exiting shell and
    /// used to survive the session untracked, squatting its port. Survivors
    /// must be ADOPTED as a background job — visible, killable, reaped on
    /// workspace switch like everything else.
    #[cfg(unix)]
    #[test]
    fn detached_server_is_adopted_not_orphaned() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-adopt-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        let t0 = Instant::now();
        let res = run_bash(
            &dir,
            "python3 -m http.server 29613 >/dev/null 2>&1 & echo started",
            Duration::from_secs(30),
            None,
            false,
            Some(Duration::from_secs(10)),
        )
        .expect("run");
        assert!(t0.elapsed() < Duration::from_secs(8), "shell exits immediately");
        assert_eq!(res.code, 0);
        assert!(res.stdout.contains("started"));
        let id = res.bg_id.expect("detached survivor must be adopted as a bg job");
        // The command finished; what runs on is what it left behind.
        assert!(res.detached, "an adopted survivor is said to be one");
        let info = agent_bg_output(id).expect("job exists");
        assert!(info.running, "adopted server should be alive");
        assert!(info.command.starts_with("[detached]"), "{}", info.command);
        // It prints nothing, and where it is served is known all the same.
        let up = (0..20).find_map(|i| {
            std::thread::sleep(Duration::from_millis(if i == 0 { 0 } else { 200 }));
            agent_bg_output(id).ok().and_then(|j| j.listening)
        });
        assert_eq!(up, Some(29613));
        // The reaper path frees the port — no zombie survives the session.
        agent_bg_kill(id).expect("kill");
        std::thread::sleep(Duration::from_millis(400));
        let still = std::process::Command::new("lsof")
            .args(["-t", "-iTCP:29613", "-sTCP:LISTEN"])
            .output()
            .map(|o| !o.stdout.is_empty())
            .unwrap_or(false);
        assert!(!still, "port 29613 must be free after bg_kill");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The port wanted is another project's server's: said as it starts, and
    /// that its page is not this one's.
    #[cfg(unix)]
    #[test]
    fn a_port_held_from_another_folder_is_not_offered() {
        let _g = serial();
        let base = std::env::temp_dir().join(format!("chaty-two-{}", std::process::id()));
        let (a, b) = (base.join("a"), base.join("b"));
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        let serve = "python3 -m http.server 29617";
        set_ws(&a);
        let first = agent_bash_bg(serve.into(), None).expect("start");
        let up = (0..40).any(|_| {
            std::thread::sleep(Duration::from_millis(200));
            agent_bg_output(first).is_ok_and(|j| j.listening == Some(29617))
        });
        assert!(up, "the first server never came up");
        // In its own folder it is the server to use…
        let same = agent_bg_output(agent_bash_bg(serve.into(), None).expect("start")).expect("job").tail;
        assert!(same.contains(&format!("#{first}")) && !same.contains(&*a.to_string_lossy()), "{same}");
        // …and from another it is not.
        set_ws(&b);
        let other = agent_bg_output(agent_bash_bg(serve.into(), None).expect("start")).expect("job").tail;
        assert!(other.contains(&format!("#{first}")) && other.contains("two-"), "{other}");
        assert!(other.contains("do not use that one") || other.contains("不要用它"), "{other}");
        bg_kill_all();
        std::fs::remove_dir_all(&base).ok();
    }

    /// The live-app catch: `python3 -m http.server` block-buffers its banner
    /// under a pipe — NOTHING arrives in the output buffers — yet it must
    /// still convert, via the listening-socket probe.
    #[cfg(unix)]
    #[test]
    fn banner_silent_server_converts_via_socket_probe() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-silentbg-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        let t0 = Instant::now();
        let res = run_bash(
            &dir,
            "python3 -m http.server 29411",
            Duration::from_secs(60),
            None,
            false,
            Some(Duration::from_secs(1)),
        )
        .expect("run");
        assert!(
            t0.elapsed() < Duration::from_secs(20),
            "socket probe should convert well before the timeout"
        );
        let id = res.bg_id.expect("buffered server must still convert to bg");
        let info = agent_bg_output(id).expect("job exists");
        assert!(info.running, "server must be alive after conversion");
        agent_bg_kill(id).expect("kill");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// Commands WITHOUT a server banner keep exact old semantics: normal runs
    /// return normally, hangs still hit the timeout kill.
    #[cfg(unix)]
    #[test]
    fn non_server_commands_keep_foreground_semantics() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-nofg-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        // Normal command: completes, no conversion.
        let res = run_bash(
            &dir,
            "sleep 2; echo done",
            Duration::from_secs(30),
            None,
            false,
            Some(Duration::from_secs(1)),
        )
        .expect("run");
        assert_eq!(res.bg_id, None);
        assert!(res.stdout.contains("done"));
        assert_eq!(res.code, 0);
        // Hang without a banner: timeout kill, no conversion.
        let res = run_bash(
            &dir,
            "sleep 30",
            Duration::from_secs(2),
            None,
            false,
            Some(Duration::from_secs(1)),
        )
        .expect("run");
        assert!(res.timed_out);
        assert_eq!(res.bg_id, None);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// Overflowing output keeps the TAIL (where the error is) and says so.
    #[cfg(unix)]
    #[test]
    fn bash_output_overflow_keeps_tail() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-tailcap-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        let cmd = "i=0; while [ $i -lt 4000 ]; do echo \"padding_line_$i xxxxxxxxxxxxxxxxxxxx\"; i=$((i+1)); done; echo THE_REAL_ERROR_AT_THE_END";
        let res = run_bash(&dir, cmd, Duration::from_secs(30), None, false, None).expect("run");
        assert!(
            res.stdout.contains("THE_REAL_ERROR_AT_THE_END"),
            "tail must survive the cap"
        );
        assert!(
            res.stdout.contains("输出已截断") || res.stdout.contains("output truncated"),
            "truncation must be labeled"
        );
        assert!(!res.stdout.contains("padding_line_0 "), "head is what gets dropped");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn hashline_anchor_basics() {
        // Whitespace-normalized: indentation and internal runs don't matter.
        assert_eq!(line_hash("  return x  "), line_hash("return    x"));
        assert_ne!(line_hash("return x"), line_hash("returnx"));
        let a = anchor_of(22, "return x");
        assert!(a.starts_with("22:") && a.len() == 22.to_string().len() + 4);
        let p = parse_anchor(&a).unwrap();
        assert_eq!(p.line1, 22);
        assert!(parse_anchor("0:abc").is_none());
        assert!(parse_anchor("x:abc").is_none());
        assert!(parse_anchor("5:ab1").is_none());
        // Uppercase hashes are tolerated (normalized down).
        assert!(parse_anchor("5:ABC").is_some());
        // A whole pasted read_file line is tolerated — content after the
        // arrow (or whitespace) is redundant, not wrong.
        let p = parse_anchor("142:qzh→            user.save()").unwrap();
        assert_eq!((p.line1, p.hash.as_str()), (142, "qzh"));
        let p = parse_anchor("7:abc  some trailing text").unwrap();
        assert_eq!(p.line1, 7);
    }

    #[test]
    fn hashline_resolve_shift_and_ambiguity() {
        let lines = vec!["alpha", "beta", "gamma", "beta", "delta"];
        // Exact hit.
        let h = encode_line_hash(line_hash("gamma"));
        let (idx, shifted) = resolve_anchor(&ParsedAnchor { line1: 3, hash: h }, &lines).unwrap();
        assert_eq!((idx, shifted), (2, false));
        // Shifted but unique.
        let h = encode_line_hash(line_hash("delta"));
        let (idx, shifted) = resolve_anchor(&ParsedAnchor { line1: 3, hash: h }, &lines).unwrap();
        assert_eq!((idx, shifted), (4, true));
        // Ambiguous: two "beta" lines within radius.
        let h = encode_line_hash(line_hash("beta"));
        let err = resolve_anchor(&ParsedAnchor { line1: 3, hash: h }, &lines).unwrap_err();
        assert!(err.contains("歧义") || err.contains("ambiguous"), "{err}");
    }

    #[test]
    fn hashline_edit_lines_end_to_end() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-agent-hl-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        let f = dir.join("a.txt");
        std::fs::write(&f, "one\ntwo\nthree\nfour\n").unwrap();
        let a2 = anchor_of(2, "two");
        let a3 = anchor_of(3, "three");
        // replace range [2..3] + insert at EOF, applied bottom-up in one batch.
        let edits = serde_json::json!([
            { "op": "replace", "anchor": a2, "end_anchor": a3, "content": "TWO\nTHREE" },
            { "op": "insert_after", "anchor": "EOF", "content": "five" },
        ]);
        let out = agent_edit_lines("a.txt".into(), edits).unwrap();
        assert!(out.contains("2 个操作") || out.contains("2 op(s)"), "{out}");
        assert!(out.contains('→'), "fresh anchors expected: {out}");
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "one\nTWO\nTHREE\nfour\nfive\n");
        // Stale anchor after the file changed → clear error.
        let stale = serde_json::json!([{ "op": "replace", "anchor": a2, "content": "x" }]);
        let err = agent_edit_lines("a.txt".into(), stale).unwrap_err();
        assert!(err.contains("不匹配") || err.contains("does not match"), "{err}");
        // Content carrying pasted anchor prefixes is rejected.
        let a1 = anchor_of(1, "one");
        let paste = serde_json::json!([{ "op": "replace", "anchor": a1, "content": "5:abc→one" }]);
        let err = agent_edit_lines("a.txt".into(), paste).unwrap_err();
        assert!(err.contains("锚点前缀") || err.contains("anchor prefix"), "{err}");
        // Overlapping ranges are rejected.
        let a1 = anchor_of(1, "one");
        let a4 = anchor_of(4, "four");
        let overlap = serde_json::json!([
            { "op": "replace", "anchor": a1, "end_anchor": a4, "content": "x" },
            { "op": "replace", "anchor": a4, "content": "y" },
        ]);
        let err = agent_edit_lines("a.txt".into(), overlap).unwrap_err();
        assert!(err.contains("重叠") || err.contains("overlap"), "{err}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_syntax_error_is_told_with_its_line() {
        let dir = std::env::temp_dir().join(format!("chaty-syntaxline-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // Each as its checker prints it, for a machine without one.
        let f = dir.join("x.js");
        std::fs::write(&f, "let a = 1;\nlet b = 2;\nlet a = 3;\n").unwrap();
        let full = f.to_string_lossy();
        let node = checker_says(&f, &format!(
            "{full}:3\nlet a = 3;\n    ^\n\nSyntaxError: Identifier 'a' has already been declared\n    at wrapSafe (node:internal/modules/cjs/loader:1866:18)\n    at checkSyntax (node:internal/main/check_syntax:76:3)\n\nNode.js v26.7.0\n"
        ));
        assert_eq!(node, "x.js:3\nlet a = 3;\n    ^\nSyntaxError: Identifier 'a' has already been declared");
        assert!(error_context(&f, &node).contains("    3  let a = 3;"), "{}", error_context(&f, &node));
        let py = dir.join("w.py");
        std::fs::write(&py, "x = 1\ndef f(:\n  pass\n").unwrap();
        let full = py.to_string_lossy();
        let said = checker_says(&py, &format!(
            "Traceback (most recent call last):\n  File \"<string>\", line 1, in <module>\n    import sys; compile(open(sys.argv[1], 'rb').read(), sys.argv[1], 'exec')\n                ~~~~~~~^^^\n  File \"{full}\", line 2\n    def f(:\n          ^\nSyntaxError: invalid syntax\n"
        ));
        assert_eq!(said, "  File \"w.py\", line 2\n    def f(:\n          ^\nSyntaxError: invalid syntax");
        assert!(error_context(&py, &said).contains("    2  def f(:"));
        let sw = dir.join("v.swift");
        std::fs::write(&sw, "func f() {\n let a = \n}\n}\n").unwrap();
        let full = sw.to_string_lossy();
        let said = checker_says(&sw, &format!(
            "{full}:2:9: error: expected initial value after '='\n1 | func f() {{\n2 |  let a = \n  |         `- error: expected initial value after '='\n\n{full}:4:1: error: extraneous '}}' at top level\n"
        ));
        assert_eq!(said, "v.swift:2:9: error: expected initial value after '='\nv.swift:4:1: error: extraneous '}' at top level");
        assert!(error_context(&sw, &said).contains("    2   let a = "));
        // With where the name was declared first.
        assert!(error_context(&f, &node).contains("let a = 1;\n") && error_context(&f, &node).contains('1'));
        let said = declared_before("import fs from 'fs';\nconst { x, y } = q;\nlet yy = 1;\nlet y = 2;\n", "Identifier 'y' has already been declared", 4);
        assert!(said.contains("const { x, y } = q;") && said.contains('2'), "{said}");
        assert_eq!(declared_before("let yy = 1;\nlet y = 2;\n", "Identifier 'y' has already been declared", 2), "");
        // And for real, where Node is.
        if let Some(Err(e)) = syntax_check(&f) {
            assert!(e.starts_with("x.js:3\nlet a = 3;"), "{e}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn diagnostics_typo_and_error_context() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-agent-diag-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        // A typo'd name compiles fine — the soft scan must flag it.
        let out = agent_write_file(
            "t.py".into(),
            "def f(x):\n    cothm = x + 1\n    return cotm\n".into(),
        )
        .unwrap();
        assert!(out.contains("cotm") && (out.contains("可能未定义") || out.contains("possibly undefined")), "{out}");
        // A clean file stays note-free.
        let ok = agent_write_file("ok.py".into(), "def f(x):\n    y = x\n    return y\n".into()).unwrap();
        assert!(!ok.contains("可能未定义") && !ok.contains("possibly undefined"), "{ok}");
        // A syntax break carries the offending region with line numbers.
        let broken = agent_write_file("b.py".into(), "def f(:\n    pass\n".into()).unwrap();
        assert!(broken.contains("语法检查失败") || broken.contains("Syntax check failed"), "{broken}");
        assert!(broken.contains("出错位置") || broken.contains("At the error site"), "{broken}");
        assert!(broken.contains("def f(:"), "{broken}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn hashline_read_prefixes_when_enabled() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-agent-hlr-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        std::fs::write(dir.join("b.txt"), "hello\nworld\n").unwrap();
        agent_set_edit_anchors(true);
        let out = agent_read_file("b.txt".into(), None, None, None, None).unwrap();
        agent_set_edit_anchors(false);
        assert!(out.lines().next().unwrap().starts_with("1:"), "{out}");
        assert!(out.contains("→hello"), "{out}");
        let plain = agent_read_file("b.txt".into(), None, None, None, None).unwrap();
        assert!(plain.starts_with("hello"), "{plain}");
    }

    /// Tests share the global WORKSPACE, so they must not run concurrently.
    static TEST_LOCK: Mutex<()> = Mutex::new(());
    fn serial() -> std::sync::MutexGuard<'static, ()> {
        TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Model-visible strings render in ONE language, driven by the session
    /// switch. Default stays Zh (every other test asserts Chinese output);
    /// this test flips to En, checks a write round-trip, and flips back.
    #[test]
    fn tool_output_language_switch() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-agent-lang-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        set_lang("en");
        let msg = agent_write_file("hello.txt".into(), "hi".into()).unwrap();
        assert!(msg.starts_with("wrote "), "en output expected, got: {msg}");
        assert!(!msg.contains("已写入"));
        let err = agent_edit_file("hello.txt".into(), "nope".into(), "x".into(), None).unwrap_err();
        assert!(err.contains("old_string not found"), "en error expected, got: {err}");
        set_lang("zh");
        let msg = agent_write_file("hello2.txt".into(), "hi".into()).unwrap();
        assert!(msg.starts_with("已写入"), "zh output expected after switch back, got: {msg}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Windows consoles emit the ANSI codepage (GBK on Chinese systems) — the
    /// old lossy-UTF-8 decode turned every non-ASCII byte into mojibake.
    /// Reported jobs were kept for the life of the app, so a long session
    /// carried every command it had ever backgrounded — each still holding its
    /// output buffer. Running jobs and unreported results must survive.
    #[test]
    fn finished_background_jobs_stop_accumulating() {
        use std::sync::Arc;
        let job = |code: Option<i32>, reported: bool| BgJob {
            code,
            reported,
            ..BgJob::new(
                "sleep 0".into(),
                std::time::Instant::now(),
                Arc::new(Mutex::new(Vec::new())),
                None,
                0,
            )
        };
        let mut jobs: HashMap<u64, BgJob> = HashMap::new();
        for id in 0..200u64 {
            jobs.insert(id, job(Some(0), true));
        }
        jobs.insert(900, job(None, false)); // still running
        jobs.insert(901, job(Some(1), false)); // finished, not yet collected

        super::bg_evict_finished(&mut jobs);

        assert_eq!(jobs.len(), super::BG_KEEP_FINISHED + 2);
        assert!(jobs.contains_key(&900), "a running job must never be dropped");
        assert!(jobs.contains_key(&901), "an uncollected result must never be dropped");
        assert!(jobs.contains_key(&199), "the newest finished job is kept");
        assert!(!jobs.contains_key(&0), "the oldest finished job is dropped");
    }

    #[test]
    fn console_output_decodes_the_ansi_codepage() {
        // Plain UTF-8 passes through unchanged on every platform.
        assert_eq!(decode_console_bytes("hello 世界".as_bytes()), "hello 世界");
        #[cfg(windows)]
        {
            // "File not found" as this machine's console writes it. A
            // Chinese-locale cmd.exe writes GBK, a Western one windows-1252,
            // a Russian one 866 — the fixture is whichever sample this
            // machine's code page can spell (CI's runners are Western).
            let enc = console_encoding();
            let samples = ["找不到文件 test", "Fichier introuvable — café", "Файл не найден"];
            let (text, bytes) = samples
                .iter()
                .find_map(|t| {
                    let (b, _, unmappable) = enc.encode(t);
                    (!unmappable && std::str::from_utf8(&b).is_err()).then(|| (*t, b.into_owned()))
                })
                .expect("no sample this code page can spell");
            assert_eq!(decode_console_bytes(&bytes), text, "decoded as {}", enc.name());
        }
    }

    /// The post-edit syntax gate must never flag a VALID .py file as broken —
    /// on Windows this guards the python-vs-python3 selection (the Microsoft
    /// Store stub named python3 exits non-zero with a store hint). Passes as
    /// Ok on machines with a real Python, and as "no checker" without one;
    /// an Err on valid code is the bug.
    #[test]
    fn syntax_gate_accepts_valid_python() {
        let tmp = std::env::temp_dir().join(format!("chaty-agent-pyok-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let f = tmp.join("ok.py");
        std::fs::write(&f, "def add(a, b):\n    return a + b\n").unwrap();
        match syntax_check(&f) {
            Some(Err(e)) => panic!("valid python flagged as broken: {e}"),
            _ => {} // Ok(()) with a Python installed, None without — both fine
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn search_files_matches_names_and_contents() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-sf-{}", std::process::id()));
        std::fs::create_dir_all(tmp.join("src")).unwrap();
        set_ws(&tmp);
        std::fs::write(tmp.join("src/auth_service.ts"), "export function login() {}\n").unwrap();
        std::fs::write(tmp.join("src/util.ts"), "// handles AUTH token refresh\nconst x = 1;\n").unwrap();
        std::fs::write(tmp.join("readme.md"), "no match here\n").unwrap();

        // Case-insensitive, matches BOTH the filename and the content line.
        let out = agent_search_files("auth".into(), None, None).unwrap();
        assert!(out.contains("src/auth_service.ts"), "name hit missing: {out}");
        assert!(out.contains("src/util.ts:1:"), "content hit missing: {out}");
        assert!(out.contains("AUTH token"), "content line missing: {out}");
        assert!(!out.contains("readme.md"), "non-match leaked: {out}");

        // names_only skips the content scan.
        let names = agent_search_files("auth".into(), Some(".".into()), Some(true)).unwrap();
        assert!(names.contains("src/auth_service.ts"));
        assert!(!names.contains("src/util.ts:1:"), "names_only should not scan content: {names}");

        // No match → clear message.
        assert!(agent_search_files("zzznope".into(), None, None).unwrap().contains("无匹配"));
        // Empty query → error.
        assert!(agent_search_files("  ".into(), None, None).is_err());

        std::fs::remove_dir_all(&tmp).ok();
    }

    /// What the user is shown before allowing a change is what allowing it
    /// makes, and showing it writes nothing: no file, folder or checkpoint.
    #[test]
    fn a_change_is_worked_out_without_being_made() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-workout-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        set_ws(&tmp);
        let file = tmp.join("f.txt");
        std::fs::write(&file, "alpha\n\tbeta\ngamma\n").unwrap();
        let cp = agent_checkpoint_begin();

        type Change = Box<dyn Fn() -> Result<String, String>>;
        let changes: Vec<Change> = vec![
            Box::new(|| agent_edit_file("f.txt".into(), "alpha".into(), "one".into(), None)),
            // Retyped with other blanks: placed all the same.
            Box::new(|| agent_edit_file("f.txt".into(), "one\n    beta".into(), "one\n    two".into(), None)),
            Box::new(|| agent_multi_edit("f.txt".into(), vec![EditOp { old_string: "gamma".into(), new_string: "three".into(), replace_all: false }])),
            Box::new(|| agent_edit_lines("f.txt".into(), serde_json::json!([{ "op": "insert_after", "anchor": "EOF", "content": "four" }]))),
            Box::new(|| agent_write_file("f.txt".into(), "whole".into())),
        ];
        for change in &changes {
            let was = std::fs::read_to_string(&file).unwrap();
            let (path, after) = worked_out(change).unwrap();
            assert_eq!(path.file_name(), file.file_name());
            assert_ne!(after, was);
            assert_eq!(std::fs::read_to_string(&file).unwrap(), was);
            change().unwrap();
            assert_eq!(std::fs::read_to_string(&file).unwrap(), after);
        }
        assert!(worked_out(|| agent_write_file("new/dir/g.txt".into(), "x".into())).is_some());
        assert!(!tmp.join("new").exists());
        assert!(worked_out(|| agent_edit_file("f.txt".into(), "nowhere".into(), "x".into(), None)).is_none());
        let changed = agent_checkpoint_changes(cp);
        assert_eq!(changed.len(), 1, "only what was written is in the checkpoint");
        std::fs::remove_dir_all(&tmp).ok();
    }

    #[test]
    fn multi_edit_is_atomic() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-me-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        set_ws(&tmp);
        std::fs::write(tmp.join("f.txt"), "alpha\nbeta\ngamma\n").unwrap();

        // Second edit misses → nothing at all changes.
        let err = agent_multi_edit(
            "f.txt".into(),
            vec![
                EditOp { old_string: "alpha".into(), new_string: "ALPHA".into(), replace_all: false },
                EditOp { old_string: "nope".into(), new_string: "x".into(), replace_all: false },
            ],
        )
        .unwrap_err();
        assert!(err.contains("2/2"), "err should name the failing edit: {err}");
        assert_eq!(std::fs::read_to_string(tmp.join("f.txt")).unwrap(), "alpha\nbeta\ngamma\n");

        // All match → all applied, in order, later edits see earlier results.
        let ok = agent_multi_edit(
            "f.txt".into(),
            vec![
                EditOp { old_string: "alpha".into(), new_string: "one".into(), replace_all: false },
                EditOp { old_string: "one\nbeta".into(), new_string: "one\nTWO".into(), replace_all: false },
            ],
        )
        .unwrap();
        assert!(ok.contains("2"), "{ok}");
        assert_eq!(std::fs::read_to_string(tmp.join("f.txt")).unwrap(), "one\nTWO\ngamma\n");
    }

    #[test]
    fn an_edit_that_changes_nothing_does_not_stop_the_others() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-same-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        set_ws(&tmp);
        std::fs::write(tmp.join("f.txt"), "one\ntwo\nthree\n").unwrap();
        let op = |a: &str, b: &str| EditOp { old_string: a.into(), new_string: b.into(), replace_all: false };
        let ok = agent_multi_edit("f.txt".into(), vec![op("one", "1"), op("two", "two"), op("three", "3")]).unwrap();
        assert!(ok.contains('2'), "{ok}");
        assert_eq!(std::fs::read_to_string(tmp.join("f.txt")).unwrap(), "1\ntwo\n3\n");
        // All of them alike: nothing is written, and it is no failure to match.
        let err = agent_multi_edit("f.txt".into(), vec![op("two", "two")]).unwrap_err();
        assert!(err.contains("一字不差") || err.contains("word for word"), "{err}");
        std::fs::remove_dir_all(&tmp).ok();
    }

    #[test]
    fn a_page_that_stops_half_way_is_said_to() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-half-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        set_ws(&tmp);
        let whole = "<!DOCTYPE html>\n<html>\n<body>\n<p>hi</p>\n</body>\n</html>\n";
        let half = "<!DOCTYPE html>\n<html>\n<head>\n<style>\nheader {\n";
        let said = |r: String| r.contains("没有写完") || r.contains("not finished");
        assert!(!said(agent_write_file("index.html".into(), whole.into()).unwrap()));
        let r = agent_write_file("index.html".into(), half.into()).unwrap();
        assert!(said(r.clone()) && r.contains("header {") && r.contains('6'), "{r}");
        // A page that did without its end stays as it is, and so do its parts.
        assert!(!said(agent_write_file("index.html".into(), half.into()).unwrap()));
        assert!(!said(agent_write_file("part.html".into(), "<p>hi</p>".into()).unwrap()));
        std::fs::remove_dir_all(&tmp).ok();
    }

    /// A rename planned the way small models plan one (Pepe 32B, verbatim
    /// shape): every `qty` first, then a line still written the old way.
    #[test]
    fn a_later_edit_written_against_the_old_text_is_rebased() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-rebase-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        set_ws(&tmp);
        let body = "export function lineTotal(line: Line): number {\n  return line.qty * line.unit;\n}\n";
        std::fs::write(tmp.join("cart.ts"), body).unwrap();
        let edits = || {
            vec![
                EditOp { old_string: "qty".into(), new_string: "quantity".into(), replace_all: true },
                EditOp {
                    old_string: "line.qty * line.unit".into(),
                    new_string: "line.qty * line.price".into(),
                    replace_all: false,
                },
            ]
        };
        // The streaming check does not stop it either.
        let mut first = edits();
        let second = first.pop().unwrap();
        assert!(agent_edit_check("cart.ts".into(), first, second.old_string.clone(), true).is_ok());
        agent_multi_edit("cart.ts".into(), edits()).unwrap();
        assert_eq!(
            std::fs::read_to_string(tmp.join("cart.ts")).unwrap(),
            "export function lineTotal(line: Line): number {\n  return line.quantity * line.price;\n}\n"
        );
        std::fs::remove_dir_all(&tmp).ok();
    }

    #[test]
    fn a_new_file_named_through_an_alias_of_the_workspace_is_inside_it() {
        let _g = serial();
        let real = std::env::temp_dir().join(format!("chaty-agent-alias-{}", std::process::id()));
        let alias = std::env::temp_dir().join(format!("chaty-agent-alias-link-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&real);
        let _ = std::fs::remove_file(&alias);
        std::fs::create_dir_all(&real).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&real, &alias).unwrap();
        #[cfg(not(unix))]
        return;
        set_ws(&real);
        // A file in a folder that does not exist yet, by its absolute path
        // through the alias: inside the workspace, and written there.
        let target = alias.join("tests").join("test_main.py");
        agent_write_file(target.to_string_lossy().into(), "ok\n".into()).unwrap();
        assert_eq!(std::fs::read_to_string(real.join("tests/test_main.py")).unwrap(), "ok\n");
        // Reading one that is not there is "not found", not "outside".
        let err = agent_read_file(alias.join("nope/x.py").to_string_lossy().into(), None, None, None, None).unwrap_err();
        assert!(!err.contains("NEED_DIR_GRANT"), "{err}");
        let _ = std::fs::remove_file(&alias);
        std::fs::remove_dir_all(&real).ok();
    }

    #[test]
    fn the_same_target_named_twice_is_not_rebased_onto_the_first_edit() {
        // Assistant Pepe 32B, verbatim in shape: the second item repeats the
        // first's old_string and its new_string key came out as " new_string",
        // so it arrived empty. Rebased, it deleted the line the first had fixed.
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-dup-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        set_ws(&tmp);
        let body = "export interface Line {\n  qty: number;\n}\n";
        std::fs::write(tmp.join("cart.ts"), body).unwrap();
        let op = |o: &str, n: &str| EditOp { old_string: o.into(), new_string: n.into(), replace_all: false };
        let garbled = vec![op("  qty: number", "  quantity: number"), op("  qty: number", "")];
        assert!(agent_multi_edit("cart.ts".into(), garbled).is_err());
        assert_eq!(std::fs::read_to_string(tmp.join("cart.ts")).unwrap(), body);
        // Written twice the same, it is done once.
        let twice = vec![op("  qty: number", "  quantity: number"), op("  qty: number", "  quantity: number")];
        agent_multi_edit("cart.ts".into(), twice).unwrap();
        assert_eq!(std::fs::read_to_string(tmp.join("cart.ts")).unwrap(), "export interface Line {\n  quantity: number;\n}\n");
        std::fs::remove_dir_all(&tmp).ok();
    }

    #[test]
    fn edit_miss_suggests_closest_line() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-cs-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        set_ws(&tmp);
        std::fs::write(
            tmp.join("g.py"),
            "def add(a, b):\n    return a + b\n\ndef total(items, tax_rate):\n    return sum(items) * (1 + tax_rate)\n",
        )
        .unwrap();
        // Model misremembered the signature — the error should point at the
        // real line so the next attempt can copy it verbatim.
        let err = agent_edit_file(
            "g.py".into(),
            "def total(items, tax):".into(),
            "def total(items, tax, discount):".into(),
            None,
        )
        .unwrap_err();
        assert!(err.contains("def total(items, tax_rate):"), "hint missing: {err}");
        assert!(err.contains("4  "), "line number missing: {err}");
    }

    #[test]
    fn edit_success_echoes_context() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-ec-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        set_ws(&tmp);
        std::fs::write(tmp.join("h.txt"), "l1\nl2\nl3\nl4\nl5\nl6\nl7\n").unwrap();
        let ok = agent_edit_file("h.txt".into(), "l4".into(), "L4-new".into(), None).unwrap();
        assert!(ok.contains("L4-new"), "{ok}");
        assert!(ok.contains("l2") && ok.contains("l7"), "context window wrong: {ok}");
    }

    #[test]
    fn outline_finds_definitions() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-ol-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        set_ws(&tmp);
        std::fs::write(
            tmp.join("mix.ts"),
            "import x from 'y';\n\nexport function parse(s: string) {}\nconst helper = (a: number) => a * 2;\nclass Lexer {\n  private pos = 0;\n  advance() {}\n}\nexport const RE = /x/;\n",
        )
        .unwrap();
        let o = agent_outline("mix.ts".into()).unwrap();
        assert!(o.contains("export function parse"), "{o}");
        assert!(o.contains("const helper"), "{o}");
        assert!(o.contains("class Lexer"), "{o}");
        assert!(!o.contains("import x"), "imports are not symbols: {o}");
        assert!(!o.contains("export const RE"), "non-function const is not a symbol: {o}");
        // rust-ish
        std::fs::write(tmp.join("m.rs"), "use std::fmt;\n\npub(crate) async fn run() {}\nstruct Cfg;\nimpl Cfg {\n    fn new() -> Self { Cfg }\n}\n").unwrap();
        let o = agent_outline("m.rs".into()).unwrap();
        assert!(o.contains("pub(crate) async fn run"), "{o}");
        assert!(o.contains("struct Cfg"), "{o}");
        assert!(o.contains("fn new"), "{o}");
    }

    #[test]
    fn resolve_confines_paths() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        set_ws(&tmp);

        // inside is fine
        assert!(resolve("a/b.txt").is_ok());
        // parent traversal escapes
        assert!(resolve("../evil.txt").is_err());
        assert!(resolve("a/../../evil.txt").is_err());
        // absolute outside escapes
        assert!(resolve("/etc/passwd").is_err());
        // empty / blank paths are rejected with a clear error (a missing "path"
        // arg used to resolve to the workspace root itself → EISDIR on write)
        assert!(resolve("").is_err());
        assert!(resolve("  ").is_err());
        // writing to a directory is rejected with a clear error
        assert!(agent_write_file(".".into(), "x".into()).is_err());

        std::fs::remove_dir_all(&tmp).ok();
    }

    /// glob joined its pattern onto the root and handed the result straight to
    /// the matcher: an absolute pattern replaces the root, and `../` walks out
    /// of it, so file names outside the workspace came back without the
    /// directory ever being granted.
    #[test]
    fn glob_stays_inside_the_workspace_until_a_grant_says_otherwise() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-glob-ws-{}", std::process::id()));
        let outside = std::env::temp_dir().join(format!("chaty-glob-out-{}", std::process::id()));
        std::fs::create_dir_all(tmp.join("src")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(tmp.join("src/app.ts"), "inside").unwrap();
        std::fs::write(outside.join("secret.txt"), "outside").unwrap();
        set_ws(&tmp);
        agent_clear_grants();

        // Inside: unchanged.
        assert_eq!(agent_glob("src/*.ts".into()).unwrap(), vec!["src/app.ts".to_string()]);

        // Absolute pattern pointing out of the workspace: asks, lists nothing.
        let pat = format!("{}/*.txt", outside.to_string_lossy());
        let err = agent_glob(pat.clone()).unwrap_err();
        assert!(err.starts_with(NEED_DIR_GRANT), "marker missing: {err}");

        // Granting the directory makes the same pattern work.
        agent_grant_dir(outside.to_string_lossy().to_string()).expect("grant");
        let hits = agent_glob(pat).expect("granted glob");
        assert_eq!(hits.len(), 1, "granted dir should list: {hits:?}");
        assert!(hits[0].ends_with("secret.txt"));

        agent_clear_grants();
        std::fs::remove_dir_all(&tmp).ok();
        std::fs::remove_dir_all(&outside).ok();
    }

    #[test]
    fn out_of_workspace_access_asks_then_grants_then_revokes() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-grant-ws-{}", std::process::id()));
        let outside = std::env::temp_dir().join(format!("chaty-grant-out-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        std::fs::create_dir_all(outside.join("sub")).unwrap();
        std::fs::write(outside.join("sub/data.txt"), "outside-content").unwrap();
        set_ws(&tmp);
        agent_clear_grants();

        // 1. Out-of-workspace access returns the ASK marker (not a flat error),
        //    carrying the directory to grant.
        let target = outside.join("sub/data.txt");
        let err = resolve(&target.to_string_lossy()).unwrap_err();
        assert!(err.starts_with(NEED_DIR_GRANT), "marker missing: {err}");
        let dir_in_err = err.split('\t').nth(1).unwrap();
        assert!(
            PathBuf::from(dir_in_err).ends_with("sub"),
            "suggested dir should be the file's parent: {dir_in_err}"
        );

        // 2. Granting the dir makes the same path resolve (and stay confined
        //    to the grant).
        let granted = agent_grant_dir(outside.to_string_lossy().to_string()).expect("grant");
        assert!(agent_list_grants().contains(&granted));
        let ok = resolve(&target.to_string_lossy()).expect("resolves after grant");
        assert!(ok.ends_with("sub/data.txt"));
        // a real read through the tool works too
        assert!(std::fs::read_to_string(&ok).unwrap().contains("outside-content"));
        // …but a path outside BOTH workspace and grant still asks
        assert!(resolve("/etc/hosts").unwrap_err().starts_with(NEED_DIR_GRANT));

        // 3. One-click revoke → back to asking.
        agent_revoke_dir(granted.clone());
        assert!(agent_list_grants().is_empty());
        assert!(resolve(&target.to_string_lossy()).unwrap_err().starts_with(NEED_DIR_GRANT));

        // 4. Grants are cleared when the workspace changes.
        let _ = agent_grant_dir(outside.to_string_lossy().to_string());
        assert!(!agent_list_grants().is_empty());
        let other = std::env::temp_dir().join(format!("chaty-grant-ws2-{}", std::process::id()));
        std::fs::create_dir_all(&other).unwrap();
        let _ = agent_set_workspace(other.to_string_lossy().to_string());
        assert!(agent_list_grants().is_empty(), "workspace switch must clear grants");

        // 5. Granting a non-directory is rejected.
        assert!(agent_grant_dir(outside.join("sub/data.txt").to_string_lossy().to_string()).is_err());

        agent_clear_grants();
        std::fs::remove_dir_all(&tmp).ok();
        std::fs::remove_dir_all(&outside).ok();
        std::fs::remove_dir_all(&other).ok();
    }

    #[test]
    fn write_read_edit_roundtrip() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-rw-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        set_ws(&tmp);

        agent_write_file("sub/hi.txt".into(), "hello world\nsecond".into()).unwrap();
        let read = agent_read_file("sub/hi.txt".into(), None, None, None, None).unwrap();
        assert!(read.contains("hello world"));

        // unique edit
        agent_edit_file("sub/hi.txt".into(), "hello".into(), "hi".into(), None).unwrap();
        assert!(agent_read_file("sub/hi.txt".into(), None, None, None, None).unwrap().starts_with("hi world"));

        // non-existent old_string errors
        assert!(agent_edit_file("sub/hi.txt".into(), "nope".into(), "x".into(), None).is_err());

        std::fs::remove_dir_all(&tmp).ok();
    }

    #[test]
    fn read_file_pages_with_actionable_footer() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-page-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        set_ws(&tmp);

        let body: String = (1..=1000).map(|i| format!("line {i}\n")).collect();
        std::fs::write(tmp.join("big.txt"), &body).unwrap();

        // The headline behavior: a 1000-line source file is ONE read — no paging.
        let full = agent_read_file("big.txt".into(), None, None, None, None).unwrap();
        assert!(full.contains("line 1000"));
        assert!(!full.contains("offset="));

        // Only when the char budget genuinely can't hold the file does it page,
        // and the footer must carry a FOLLOWABLE offset.
        let page1 = agent_read_file("big.txt".into(), None, None, Some(4000), None).unwrap();
        assert!(page1.contains("offset="));
        let tail = page1.rsplit("offset=").next().unwrap();
        let next: usize =
            tail.chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse().unwrap();
        let page2 = agent_read_file("big.txt".into(), Some(next), None, Some(60_000), None).unwrap();
        assert!(page2.starts_with(&format!("line {next}")));
        assert!(page2.contains("line 1000"));
        assert!(!page2.contains("offset="));

        // Small file: no footer at all.
        std::fs::write(tmp.join("small.txt"), "hello\nworld\n").unwrap();
        let small = agent_read_file("small.txt".into(), None, None, None, None).unwrap();
        assert!(!small.contains("offset="));

        // A full-file diff snapshot (max_chars = 400_000) reads a large file
        // WHOLE with no footer — so the diff isn't polluted by pagination text
        // and its line counts are correct. ~100 KB / 2500 lines.
        let big: String = (1..=2500).map(|i| format!("content line number {i}\n")).collect();
        std::fs::write(tmp.join("huge.txt"), &big).unwrap();
        let full_snapshot = agent_read_file("huge.txt".into(), None, None, Some(400_000), None).unwrap();
        assert!(full_snapshot.contains("content line number 1\n"));
        assert!(full_snapshot.contains("content line number 2500"));
        assert!(!full_snapshot.contains("offset="), "full-read snapshot must not paginate");

        std::fs::remove_dir_all(&tmp).ok();
    }

    /// Past 400 KB a file used to just end: its bytes were cut before its
    /// lines were counted, so the tail could not be paged to and the total
    /// the footer quoted was the cut's.
    #[test]
    fn read_file_reaches_the_whole_of_a_large_file() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-large-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        set_ws(&tmp);
        let body: String = (1..=20_000).map(|i| format!("row {i:05} of a file well past the old cut\n")).collect();
        assert!(body.len() > MAX_READ_BYTES * 2, "the fixture must be well past the old cut");
        std::fs::write(tmp.join("large.txt"), &body).unwrap();

        let first = agent_read_file("large.txt".into(), None, None, None, None).unwrap();
        let footer = first.lines().last().unwrap();
        assert!(footer.contains("20000"), "the footer counts the whole file: {footer}");
        let tail = agent_read_file("large.txt".into(), Some(19_990), None, None, None).unwrap();
        assert!(tail.starts_with("row 19990 "), "{tail}");
        assert!(tail.contains("row 20000 "), "{tail}");
        assert!(!tail.contains("offset="), "{tail}");
        let beyond = agent_read_file("large.txt".into(), Some(20_001), None, None, None).unwrap();
        assert!(beyond.contains("20000"), "{beyond}");

        // A diff snapshot keeps its cap, and carries no page footer.
        let raw = agent_read_file_raw("large.txt".into()).unwrap();
        assert_eq!(raw.len(), MAX_READ_BYTES);
        assert!(body.starts_with(&raw));
        std::fs::remove_dir_all(&tmp).ok();
    }

    /// An old_string retyped with other indentation or trailing spaces still
    /// lands, in the file's indentation — once, and only where it is unique.
    #[test]
    fn a_retyped_old_string_is_matched_loosely_but_only_uniquely() {
        use crate::edit_match::{locate, Miss};
        let text = "def a():\n    x = 1\n    if x:\n        return 2  \n\ndef b():\n    return 3\n";
        // Two spaces where the file has four, and no trailing spaces.
        let r = locate(text, "  if x:\n      return 2", "  if x:\n      return 20").unwrap();
        assert_eq!(r.text, "def a():\n    x = 1\n    if x:\n        return 20\n\ndef b():\n    return 3\n");
        assert_eq!(r.start_line, 2);
        // Ambiguous: two places match once whitespace is ignored.
        let twice = "a\n  b\nc\n    b\n";
        assert!(matches!(locate(twice, "b", "B"), Err(Miss::Ambiguous(_))));
        // Nothing like it.
        assert!(locate(text, "return 99", "x").is_err());
        // A CRLF file stays CRLF.
        let crlf = "one\r\n  two\r\nthree\r\n";
        assert_eq!(locate(crlf, "two", "2").unwrap().text, "one\r\n  2\r\nthree\r\n");
    }

    /// A model writing text-as-written arguments right after a JSON-valued
    /// one kept the JSON escapes: `\"\"\"Price…\"\"\"\n    base = 2.5`.
    #[test]
    fn an_old_string_with_json_escapes_still_lands() {
        use crate::edit_match::{locate, unescape_json_like};
        let text = "def price_for_kiwis(qty):\n    \"\"\"Price for kiwis.\"\"\"\n    base = 2.5\n    return base * qty\n";
        let old = r#"def price_for_kiwis(qty):\n    \"\"\"Price for kiwis.\"\"\"\n    base = 2.5"#;
        let new = r#"def price_for_kiwis(qty, discount=0):\n    \"\"\"Price for kiwis.\"\"\"\n    base = 2.5"#;
        let r = locate(text, old, new).unwrap();
        assert_eq!(r.text, "def price_for_kiwis(qty, discount=0):\n    \"\"\"Price for kiwis.\"\"\"\n    base = 2.5\n    return base * qty\n");
        // Nothing to undo: not this tier's business.
        assert!(unescape_json_like("plain text").is_none());
        // A literal backslash-n that is really in the code never reaches here —
        // it matches verbatim first — and an escape it cannot read is kept.
        assert_eq!(unescape_json_like(r#"a\nb\qc"#).unwrap(), "a\nb\\qc");
    }

    #[test]
    fn edit_file_and_multi_edit_take_a_loose_match() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-agent-loose-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        std::fs::write(dir.join("m.py"), "def f(q):\n    if q >= 10:\n        return 1\n    return 0\n").unwrap();
        let out = agent_edit_file("m.py".into(), "if q >= 10:\n    return 1".into(), "if q >= 12:\n    return 1".into(), None).unwrap();
        assert!(out.contains("indentation") || out.contains("缩进"), "{out}");
        assert_eq!(std::fs::read_to_string(dir.join("m.py")).unwrap(), "def f(q):\n    if q >= 12:\n        return 1\n    return 0\n");
        let edits = vec![EditOp { old_string: "return 0".into(), new_string: "return -1".into(), replace_all: false }];
        agent_multi_edit("m.py".into(), edits).unwrap();
        assert!(std::fs::read_to_string(dir.join("m.py")).unwrap().ends_with("    return -1\n"));
        std::fs::remove_dir_all(&dir).ok();
    }

    /// An empty old_string is reported as missing, not as identical to an
    /// empty new_string — told that, a model gave up on the tool. And
    /// replace_all does not stop a unique loose match.
    #[test]
    fn an_empty_old_string_is_missing_and_replace_all_still_matches_loosely() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-agent-empty-old-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        std::fs::write(dir.join("p.js"), "function bump(s) {\n    const n = 1;\n    return n;\n}\n").unwrap();
        let err = agent_edit_file("p.js".into(), String::new(), String::new(), None).unwrap_err();
        assert!(err.contains("old_string") && !err.contains("相同") && !err.contains("identical"), "{err}");
        let edits = vec![EditOp {
            old_string: "      const n = 1;\n      return n;".into(),
            new_string: "      const n = 2;\n      return n + 1;".into(),
            replace_all: true,
        }];
        agent_multi_edit("p.js".into(), edits).unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.join("p.js")).unwrap(),
            "function bump(s) {\n    const n = 2;\n    return n + 1;\n}\n"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A binary file is named as one instead of read out as mojibake full of
    /// NUL bytes (a `.DS_Store` read that way broke the session it was in).
    #[test]
    fn read_file_names_a_binary_file() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-agent-binary-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        let mut bytes = b"\x00\x00\x00\x01Bud1\x00\x00\x18".to_vec();
        bytes.extend(std::iter::repeat_n(0u8, 6000));
        std::fs::write(dir.join(".DS_Store"), &bytes).unwrap();
        let out = agent_read_file(".DS_Store".into(), None, None, None, None).unwrap();
        assert!(!out.contains('\0'), "no NUL reaches the model");
        assert!(out.contains(&bytes.len().to_string()) && out.contains("xxd"), "{out}");
        // Text is still text.
        std::fs::write(dir.join("a.txt"), "plain\ntext\n").unwrap();
        assert_eq!(agent_read_file("a.txt".into(), None, None, None, None).unwrap(), "plain\ntext");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// An empty file says so: an empty result read as a read that had failed,
    /// and was tried again and again.
    #[test]
    fn read_file_says_an_empty_file_is_empty() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-agent-empty-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        std::fs::write(dir.join("__init__.py"), "").unwrap();
        let out = agent_read_file("__init__.py".into(), None, None, None, None).unwrap();
        assert!(out.contains('0') && !out.trim().is_empty(), "{out}");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A line past the per-line cut used to stop mid-token with nothing to say
    /// so; and in hashline mode its anchor was the cut's, which no edit could
    /// match against the line on disk.
    #[test]
    fn read_file_marks_a_cut_line_and_anchors_it_whole() {
        let _g = serial();
        let dir = std::env::temp_dir().join(format!("chaty-agent-longline-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        set_ws(&dir);
        let long = format!("{}TAIL", "x".repeat(5000));
        let text = format!("short\n{long}\nend\n");
        std::fs::write(dir.join("min.js"), &text).unwrap();

        let out = agent_read_file("min.js".into(), None, None, None, None).unwrap();
        let cut = out.lines().nth(1).unwrap();
        assert!(!cut.contains("TAIL"), "the line is cut");
        assert!(cut.contains("5004") && cut.contains("4000"), "and says so: {}", &cut[4000..]);
        assert_eq!(out.lines().nth(2), Some("end"));

        agent_set_edit_anchors(true);
        let anchored = agent_read_file("min.js".into(), None, None, None, None);
        let raw = agent_read_file_raw("min.js".into());
        agent_set_edit_anchors(false);
        let anchored = anchored.unwrap();
        let cut = anchored.lines().nth(1).unwrap();
        assert!(cut.starts_with(&format!("{}→", anchor_of(2, &long))), "{}", &cut[..40]);
        assert_eq!(raw.unwrap(), text, "the snapshot has no anchors and nothing cut");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// An empty workspace is said to be empty, not shown as a heading with
    /// nothing under it.
    #[test]
    fn an_empty_workspace_says_so() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-empty-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(tmp.join(".git")).unwrap();
        set_ws(&tmp);
        let out = agent_understand_repo().unwrap();
        assert!(out.contains("工作区是空的"), "{out}");
        assert!(!out.contains("top 2 levels"), "{out}");
        std::fs::write(tmp.join("index.html"), "<p>hi</p>").unwrap();
        let out = agent_understand_repo().unwrap();
        assert!(out.contains("index.html") && !out.contains("工作区是空的"), "{out}");
        std::fs::remove_dir_all(&tmp).ok();
    }

    /// Written, then Continue (a new message, a new checkpoint), then
    /// validate_change with no files: what it validates is what was written,
    /// not "nothing was changed".
    #[test]
    fn validate_after_continue_still_sees_the_write() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-vcc-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        set_ws(&tmp);
        cp_clear();
        agent_checkpoint_begin();
        agent_write_file("page.html".into(), "<!DOCTYPE html>\n<p>hi</p>\n".into()).unwrap();
        agent_checkpoint_begin();
        let rt = tokio::runtime::Runtime::new().unwrap();
        let out = rt.block_on(agent_validate_change(None)).expect("validate");
        assert!(!out.contains("没有记录到文件改动"), "{out}");
        assert!(out.contains("page.html"), "{out}");
        // A page is checked by opening it, not by hunting for tests.
        assert!(out.contains("browser_navigate") && out.contains("file://"), "{out}");
        cp_clear();
        let out = rt.block_on(agent_validate_change(None)).expect("validate empty");
        assert!(out.contains("没有记录到文件改动"), "{out}");
        std::fs::remove_dir_all(&tmp).ok();
    }

    #[test]
    fn checkpoint_rewind_restores_files() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-cp-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        set_ws(&tmp);
        cp_clear();

        std::fs::write(tmp.join("a.txt"), "v1").unwrap();

        // Turn 1: edit a.txt + create b.txt.
        let cp1 = agent_checkpoint_begin();
        agent_write_file("a.txt".into(), "v2".into()).unwrap();
        agent_write_file("b.txt".into(), "new".into()).unwrap();
        // Turn 2: edit a.txt again via edit_file.
        let _cp2 = agent_checkpoint_begin();
        agent_edit_file("a.txt".into(), "v2".into(), "v3".into(), None).unwrap();
        assert_eq!(std::fs::read_to_string(tmp.join("a.txt")).unwrap(), "v3");

        // Rewind to before turn 1: a.txt back to v1, b.txt gone.
        agent_checkpoint_revert_to(cp1).unwrap();
        assert_eq!(std::fs::read_to_string(tmp.join("a.txt")).unwrap(), "v1");
        assert!(!tmp.join("b.txt").exists());

        cp_clear();
        std::fs::remove_dir_all(&tmp).ok();
    }

    #[test]
    fn search_code_ranks_and_splits_camel_case() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-search-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        set_ws(&tmp);

        std::fs::write(
            tmp.join("auth.ts"),
            "export function getUserName(token: string) {\n  // validate the login session\n  return decode(token).name;\n}\n",
        )
        .unwrap();
        std::fs::write(
            tmp.join("db.ts"),
            "export function createPool() {\n  // database connection pool\n  return new Pool();\n}\n",
        )
        .unwrap();

        // Multi-term + camelCase splitting: "user name login" should hit auth.ts.
        let out = agent_search_code("user name login".into(), Some(5)).unwrap();
        assert!(out.contains("1. auth.ts"), "auth.ts must rank first:\n{out}");
        assert!(out.contains("getUserName"), "snippet/definitions missing:\n{out}");
        // Off-topic query prefers the other file.
        let out2 = agent_search_code("database pool".into(), Some(5)).unwrap();
        assert!(out2.contains("1. db.ts"), "db.ts must rank first:\n{out2}");

        std::fs::remove_dir_all(&tmp).ok();
    }

    /// A job the last run of the app never saw end is killed at startup when its
    /// process group still runs its command; a group running something else is
    /// left alone. Both rows close either way.
    #[cfg(unix)]
    #[test]
    fn a_job_left_running_by_the_last_run_is_reaped_at_startup() {
        use std::os::unix::process::CommandExt;
        let mut leftover = std::process::Command::new("/bin/sh").args(["-c", "sleep 300"]).process_group(0).spawn().unwrap();
        let mut other = std::process::Command::new("/bin/sh").args(["-c", "sleep 301"]).process_group(0).spawn().unwrap();
        std::thread::sleep(Duration::from_millis(300));
        let db = std::env::temp_dir().join(format!("chaty-reap-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&db);
        let conn = rusqlite::Connection::open(&db).unwrap();
        conn.execute_batch(BG_SCHEMA).unwrap();
        let _ = conn.execute("ALTER TABLE code_bg_tasks ADD COLUMN pid INTEGER", []);
        let add = |cmd: &str, pid: u32| {
            conn.execute(
                "INSERT INTO code_bg_tasks (session_id, command, started_at, pid) VALUES ('s', ?1, 0, ?2)",
                rusqlite::params![cmd, pid as i64],
            )
            .unwrap();
        };
        add("sleep 300", leftover.id());
        add("python3 -m http.server 8000", other.id());
        reap_leftover_jobs(&conn);
        std::thread::sleep(Duration::from_millis(300));
        assert!(leftover.try_wait().unwrap().is_some(), "the leftover job's group is killed");
        assert!(other.try_wait().unwrap().is_none(), "a group running something else is left alone");
        let closed: i64 = conn.query_row("SELECT COUNT(*) FROM code_bg_tasks WHERE killed = 1", [], |r| r.get(0)).unwrap();
        assert_eq!(closed, 2);
        let _ = other.kill();
        let _ = other.wait();
        let _ = std::fs::remove_file(&db);
    }

    /// "address already in use" comes back naming who holds the port.
    #[cfg(unix)]
    #[test]
    fn a_taken_port_names_its_holder() {
        if std::process::Command::new("lsof").arg("-v").output().is_err() {
            eprintln!("SKIP: no lsof");
            return;
        }
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let text = format!("Error: listen EADDRINUSE: address already in use :::{port}");
        let note = port_conflict_note(&text, "node server.js").expect("a note for a taken port");
        // Known before the server that wants it has said so, and not of the
        // group that has it.
        assert_eq!(port_asked_for(&format!("cd x && python3 -m http.server {port} &")), Some(port));
        assert_eq!(port_asked_for("PORT=3001 npm start"), Some(3001));
        assert_eq!(port_asked_for("curl http://localhost:3000"), None);
        assert_eq!(port_taken_note(port, None).as_deref(), Some(note.as_str()));
        assert!(port_taken_note(port, Some(unsafe { libc::getpgid(0) } as u32)).is_none());
        assert!(note.contains(&port.to_string()) && note.contains(&std::process::id().to_string()), "{note}");
        assert!(port_conflict_note("Server running on :3000", "node server.js").is_none());
        // One that is free is named, for the next try.
        let free = free_port_after(port).expect("a free port");
        assert!(free > port && !port_is_listening(free) && note.contains(&free.to_string()), "{note}");
        drop(listener);
    }

    #[test]
    fn a_job_command_and_the_ports_it_wanted_are_read_back() {
        assert_eq!(command_key("[detached] python3 -m http.server 18762 > /dev/null 2>&1 &"), "python3 -m");
        assert_eq!(command_key("npm run dev"), "npm run");
        assert_eq!(port_candidates("OSError: [Errno 48] Address already in use", "python3 -m http.server 8000"), vec![8000]);
        // A local port nothing listens on is said to be dead; one that is
        // served, and a command naming no local port, say nothing.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let curl = format!("curl -s http://localhost:{port}/index.html | grep title");
        assert!(nothing_listening_note(&curl).is_none());
        drop(listener);
        // A port just let go can be taken at once by a test running beside
        // this one (CI runs them in parallel): try fresh ones until one is
        // found free, and that one must be named.
        let dead = std::iter::once(port)
            .chain((0..20).filter_map(|_| {
                let l = std::net::TcpListener::bind("127.0.0.1:0").ok()?;
                l.local_addr().ok().map(|a| a.port())
            }))
            .find_map(|p| {
                nothing_listening_note(&format!("curl -s http://localhost:{p}/index.html | grep title"))
                    .map(|note| (p, note))
            });
        let (p, note) = dead.expect("a dead port is named");
        assert!(note.contains(&p.to_string()), "{note}");
        assert!(nothing_listening_note("curl -s https://example.com:8443/ && ls").is_none());
        assert_eq!(
            port_candidates("Error: listen EADDRINUSE: address already in use :::3000", "npm run dev"),
            vec![3000]
        );
    }

    #[test]
    fn bg_job_roundtrip() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-bg-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        set_ws(&tmp);

        // The agent shell PATH must include the common tool dirs the GUI app
        // doesn't inherit (this was why npm/node "didn't exist").
        #[cfg(unix)]
        assert!(augmented_path().contains("/usr/bin"));

        let id = agent_bash_bg("echo started; sleep 0.2; echo done-marker".into(), None).unwrap();
        // Running immediately after spawn.
        let info = agent_bg_output(id).unwrap();
        assert!(info.running || info.code == Some(0));

        // Wait for it to finish, then reap exactly once.
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let reaped = agent_bg_reap();
            if let Some(job) = reaped.iter().find(|j| j.id == id) {
                assert_eq!(job.code, Some(0));
                assert!(job.tail.contains("done-marker"));
                break;
            }
            assert!(Instant::now() < deadline, "bg job never finished");
            std::thread::sleep(Duration::from_millis(50));
        }
        // Second reap must not report it again.
        assert!(agent_bg_reap().iter().all(|j| j.id != id));

        // Kill path: a long sleeper dies on request and never gets reported.
        let id2 = agent_bash_bg("sleep 30".into(), None).unwrap();
        agent_bg_kill(id2).unwrap();
        std::thread::sleep(Duration::from_millis(200));
        assert!(agent_bg_reap().iter().all(|j| j.id != id2));

        bg_kill_all();
        std::fs::remove_dir_all(&tmp).ok();
    }

    #[test]
    fn the_tasks_panel_lists_logs_stops_and_clears_jobs() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-bgpanel-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        set_ws(&tmp);
        // A clean registry: the server tests stop their jobs but leave them listed.
        bg_kill_all();

        let done = agent_bash_bg("echo first-line; echo second-line".into(), None).unwrap();
        let sleeper = agent_bash_bg("sleep 30".into(), None).unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while agent_bg_all().iter().any(|j| j.id == done && j.running) {
            assert!(Instant::now() < deadline, "bg job never finished");
            std::thread::sleep(Duration::from_millis(50));
        }
        // A finished job stays listed, after the running ones.
        let all = agent_bg_all();
        assert_eq!(all.first().map(|j| j.id), Some(sleeper));
        let finished = all.iter().find(|j| j.id == done).unwrap().clone();
        assert_eq!(finished.code, Some(0));
        // Its whole output, not just the model's tail.
        let log = agent_bg_log(done).unwrap().tail;
        assert!(log.contains("first-line") && log.contains("second-line"));
        // Its running time stopped when it did.
        std::thread::sleep(Duration::from_millis(1100));
        let later = agent_bg_all().into_iter().find(|j| j.id == done).unwrap();
        assert_eq!(later.elapsed_secs, finished.elapsed_secs);

        // Stopped on request reads as stopped, not as failed.
        agent_bg_kill(sleeper).unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while agent_bg_all().iter().any(|j| j.id == sleeper && j.running) {
            assert!(Instant::now() < deadline, "killed job never ended");
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(agent_bg_all().iter().find(|j| j.id == sleeper).unwrap().killed);

        // Clearing empties the panel of finished jobs — and the one the agent
        // loop has not been told about yet is still reported to it.
        assert_eq!(agent_bg_clear_finished(), 2);
        assert!(agent_bg_all().iter().all(|j| j.id != done && j.id != sleeper));
        assert!(agent_bg_reap().iter().any(|j| j.id == done));

        bg_kill_all();
        std::fs::remove_dir_all(&tmp).ok();
    }

    #[test]
    fn a_turns_changes_are_listed_and_undone_one_file_at_a_time() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-changes-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let tmp = tmp.canonicalize().unwrap();
        std::fs::write(tmp.join("edited.txt"), "a\nb\n").unwrap();
        std::fs::write(tmp.join("same.txt"), "x\n").unwrap();
        set_ws(&tmp);

        let cp = agent_checkpoint_begin();
        // What the agent's write tools do: journal the first touch, then write.
        cp_record(&tmp.join("edited.txt"));
        std::fs::write(tmp.join("edited.txt"), "a\nB\nc\n").unwrap();
        cp_record(&tmp.join("new.txt"));
        std::fs::write(tmp.join("new.txt"), "fresh\n").unwrap();
        cp_record(&tmp.join("same.txt"));
        std::fs::write(tmp.join("same.txt"), "y\n").unwrap();
        std::fs::write(tmp.join("same.txt"), "x\n").unwrap(); // and taken back

        // Net changes only, in the order the turn touched them.
        let changes = agent_checkpoint_changes(cp);
        let rels: Vec<&str> = changes.iter().map(|c| c.rel.as_str()).collect();
        assert_eq!(rels, vec!["edited.txt", "new.txt"]);
        assert_eq!(changes[0].before.as_deref(), Some("a\nb\n"));
        assert_eq!(changes[0].after.as_deref(), Some("a\nB\nc\n"));
        assert!(changes[1].created && changes[1].before.is_none());

        // Undoing one file leaves the other as the turn made it.
        agent_checkpoint_revert_file(cp, changes[0].path.clone()).unwrap();
        assert_eq!(std::fs::read_to_string(tmp.join("edited.txt")).unwrap(), "a\nb\n");
        assert_eq!(std::fs::read_to_string(tmp.join("new.txt")).unwrap(), "fresh\n");
        // Undoing a file the turn created removes it.
        agent_checkpoint_revert_file(cp, changes[1].path.clone()).unwrap();
        assert!(!tmp.join("new.txt").exists());

        // Once the checkpoint is gone, the card's own copy puts a file back —
        // but never anywhere outside the workspace.
        cp_clear();
        assert!(agent_checkpoint_revert_file(cp, changes[0].path.clone()).is_err());
        std::fs::write(tmp.join("edited.txt"), "later\n").unwrap();
        agent_restore_file("edited.txt".into(), Some("a\nb\n".into())).unwrap();
        assert_eq!(std::fs::read_to_string(tmp.join("edited.txt")).unwrap(), "a\nb\n");
        assert!(agent_restore_file("../escape.txt".into(), Some("x".into())).is_err());

        std::fs::remove_dir_all(&tmp).ok();
    }

    #[test]
    fn background_tasks_belong_to_their_session_and_outlive_the_app() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-bgsess-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        set_ws(&tmp);
        // A clean registry, before the history opens: nothing of other tests in it.
        bg_kill_all();
        init_bg_history(&tmp.join("history.db"));
        let wait_done = |id: u64| {
            let deadline = Instant::now() + Duration::from_secs(5);
            while agent_bg_all().iter().any(|j| j.id == id && j.running) {
                assert!(Instant::now() < deadline, "bg job never finished");
                std::thread::sleep(Duration::from_millis(50));
            }
        };

        agent_set_session("A".into());
        let a_done = agent_bash_bg("echo from-a".into(), None).unwrap();
        let a_server = agent_bash_bg("sleep 30".into(), None).unwrap();
        wait_done(a_done);

        // Session B sees none of A's jobs, and its agent loop is not told
        // about A's.
        agent_set_session("B".into());
        assert!(agent_bg_all().is_empty());
        let b_done = agent_bash_bg("echo from-b".into(), None).unwrap();
        wait_done(b_done);
        let reaped = agent_bg_reap();
        assert!(reaped.iter().any(|j| j.id == b_done));
        assert!(reaped.iter().all(|j| j.id != a_done));

        // The app quits: the server is stopped, and every job is written down.
        bg_kill_all();
        agent_set_session("A".into());
        let all = agent_bg_all();
        let done = all.iter().find(|j| j.id == a_done).expect("finished job kept");
        assert!(!done.running && done.code == Some(0) && !done.killed);
        let server = all.iter().find(|j| j.id == a_server).expect("stopped job kept");
        assert!(!server.running && server.killed);
        assert!(agent_bg_log(a_done).unwrap().tail.contains("from-a"));

        // Clearing A's finished jobs leaves B's alone; deleting B takes its history.
        agent_bg_clear_finished();
        assert!(agent_bg_all().is_empty());
        agent_set_session("B".into());
        assert_eq!(agent_bg_all().len(), 1);
        bg_forget_session("B");
        assert!(agent_bg_all().is_empty());

        close_bg_history();
        agent_set_session(String::new());
        bg_kill_all();
        std::fs::remove_dir_all(&tmp).ok();
    }

    #[test]
    fn detects_sudo_and_rewrites_for_stdin() {
        assert!(command_uses_sudo("sudo apt-get install x"));
        assert!(command_uses_sudo("echo hi && sudo rm -rf /tmp/x"));
        assert!(command_uses_sudo("(sudo -k)"));
        assert!(command_uses_sudo("sudo"));
        // Not sudo: substrings / unrelated tokens.
        assert!(!command_uses_sudo("ls /etc/sudoers"));
        assert!(!command_uses_sudo("pseudo run"));
        assert!(!command_uses_sudo("cat sudo.txt"));
        assert!(!command_uses_sudo("echo sudoku"));
        // Rewrite adds -S once, and only when needed.
        assert_eq!(ensure_sudo_stdin("sudo apt-get install x"), "sudo -S apt-get install x");
        assert_eq!(ensure_sudo_stdin("sudo -S already"), "sudo -S already");
        assert_eq!(ensure_sudo_stdin("ls -la"), "ls -la");
    }

    /// validate_change on a real mini pytest project: the related test file is
    /// discovered by content, the failing assertion is summarized, and the
    /// fixed version passes. The unrelated test file must NOT be selected.
    #[test]
    fn validate_change_runs_related_pytest() {
        let _g = serial();
        if std::process::Command::new("python3")
            .args(["-m", "pytest", "--version"])
            .output()
            .map(|o| !o.status.success())
            .unwrap_or(true)
        {
            eprintln!("SKIP: pytest not available");
            return;
        }
        let tmp = std::env::temp_dir().join(format!("chaty-agent-vc-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        set_ws(&tmp);
        std::fs::write(tmp.join("calc.py"), "def add(a, b):\n    return a - b\n").unwrap();
        std::fs::write(
            tmp.join("test_calc.py"),
            "from calc import add\n\ndef test_add():\n    assert add(2, 3) == 5\n",
        )
        .unwrap();
        std::fs::write(
            tmp.join("test_other.py"),
            "def test_unrelated():\n    assert True\n",
        )
        .unwrap();

        let rt = tokio::runtime::Runtime::new().unwrap();
        let out = rt
            .block_on(agent_validate_change(Some(vec!["calc.py".into()])))
            .expect("validate");
        eprintln!("{out}");
        assert!(out.contains("test_calc.py"), "related test not selected:\n{out}");
        assert!(!out.contains("test_other.py"), "unrelated test selected:\n{out}");
        assert!(out.contains("✗ 失败"), "failure not reported:\n{out}");

        std::fs::write(tmp.join("calc.py"), "def add(a, b):\n    return a + b\n").unwrap();
        let out = rt
            .block_on(agent_validate_change(Some(vec!["calc.py".into()])))
            .expect("validate 2");
        assert!(out.contains("✓ 通过"), "fixed code must pass:\n{out}");

        // No tracked changes and no files → instructive message.
        cp_clear();
        let out = rt.block_on(agent_validate_change(None)).expect("validate 3");
        assert!(out.contains("没有记录到文件改动"), "empty-state message missing: {out}");
        std::fs::remove_dir_all(&tmp).ok();
    }

    /// The post-edit syntax gate must catch a brace-broken Swift file the
    /// moment it is written (wave 3: an extraneous `}` shipped because no
    /// gate covered .swift), while @main declaration files and top-level
    /// main.swift both stay clean.
    #[test]
    fn syntax_gate_covers_swift() {
        if std::process::Command::new("swiftc").arg("--version").output().map(|o| !o.status.success()).unwrap_or(true) {
            eprintln!("SKIP: swiftc not available");
            return;
        }
        let tmp = std::env::temp_dir().join(format!("chaty-agent-sgs-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let broken = tmp.join("View.swift");
        std::fs::write(&broken, "struct V {\n}\n}\n").unwrap();
        assert!(matches!(syntax_check(&broken), Some(Err(_))), "extra brace must fail");
        let entry = tmp.join("App.swift");
        std::fs::write(&entry, "import SwiftUI\n@main struct A: App { var body: some Scene { WindowGroup { Text(\"x\") } } }\n").unwrap();
        assert!(matches!(syntax_check(&entry), Some(Ok(()))), "@main entry must pass");
        let script = tmp.join("main.swift");
        std::fs::write(&script, "print(\"hi\")\n").unwrap();
        assert!(matches!(syntax_check(&script), Some(Ok(()))), "top-level main.swift must pass");
        std::fs::remove_dir_all(&tmp).ok();
    }

    /// validate_change on a Swift workspace: a TYPE error (which `swiftc
    /// -parse` would wave through — the exact CalendarApp-audit failure) must
    /// be caught by the whole-set typecheck, and the fixed version must pass.
    /// Files under *Tests dirs are skipped (bare swiftc can't import XCTest).
    #[test]
    fn validate_change_typechecks_swift() {
        let _g = serial();
        if std::process::Command::new("swiftc")
            .arg("--version")
            .output()
            .map(|o| !o.status.success())
            .unwrap_or(true)
        {
            eprintln!("SKIP: swiftc not available");
            return;
        }
        let tmp = std::env::temp_dir().join(format!("chaty-agent-vcs-{}", std::process::id()));
        std::fs::create_dir_all(tmp.join("AppTests")).unwrap();
        set_ws(&tmp);
        // Parses fine, fails typecheck — the class of error -parse can't see.
        std::fs::write(tmp.join("main.swift"), "let x: Int = \"no\"\n").unwrap();
        // Must be skipped: would fail with "no such module 'XCTest'".
        std::fs::write(tmp.join("AppTests").join("t.swift"), "import XCTest\n").unwrap();

        let rt = tokio::runtime::Runtime::new().unwrap();
        let out = rt
            .block_on(agent_validate_change(Some(vec!["main.swift".into()])))
            .expect("validate swift");
        eprintln!("{out}");
        assert!(out.contains("swiftc -typecheck"), "typecheck not run:\n{out}");
        assert!(out.contains("✗ 失败"), "type error not reported:\n{out}");
        assert!(out.contains("error:"), "compiler error line not surfaced:\n{out}");
        assert!(!out.contains("XCTest"), "Tests dir must be skipped:\n{out}");

        std::fs::write(tmp.join("main.swift"), "let x: Int = 1\nprint(x)\n").unwrap();
        let out = rt
            .block_on(agent_validate_change(Some(vec!["main.swift".into()])))
            .expect("validate swift 2");
        assert!(out.contains("✓ 通过"), "fixed code must pass:\n{out}");

        // Macro-using code (SwiftData @Model) must not false-red: the
        // compiler's plugin server self-sandboxes and dies inside the
        // seatbelt unless -disable-sandbox is passed (round-12 phantom
        // "external macro implementation could not be found"). Probe the
        // toolchain outside the agent path first — old Xcodes without
        // SwiftData skip the assertion instead of failing it.
        let sd_src = "import SwiftData\n@Model final class Item { var n: Int = 0\n  init() {} }\n";
        let probe_file = tmp.join("sd_probe_outside.swift");
        std::fs::write(&probe_file, sd_src).unwrap();
        let toolchain_ok = std::process::Command::new("swiftc")
            .args(["-typecheck", probe_file.to_str().unwrap()])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        std::fs::remove_file(&probe_file).ok();
        if toolchain_ok {
            std::fs::write(tmp.join("Store.swift"), sd_src).unwrap();
            let out = rt
                .block_on(agent_validate_change(Some(vec![
                    "main.swift".into(),
                    "Store.swift".into(),
                ])))
                .expect("validate swift macros");
            assert!(
                !out.contains("could not be found") && !out.contains("malformed response"),
                "macro plugin false-red is back:\n{out}"
            );
            assert!(out.contains("✓ 通过"), "macro code must pass in-sandbox:\n{out}");
            std::fs::remove_file(tmp.join("Store.swift")).ok();
        } else {
            eprintln!("SKIP: toolchain lacks SwiftData — macro assertion skipped");
        }

        // Package manifest must be excluded from the bare-swiftc set (it
        // imports PackageDescription, a SwiftPM-only module), and an EMPTY
        // journal must fall back to whole-workspace Swift validation instead
        // of bouncing the model (CalendarApp repro round 2).
        std::fs::write(tmp.join("Package.swift"), "import PackageDescription\n").unwrap();
        cp_clear();
        let out = rt.block_on(agent_validate_change(None)).expect("validate swift 3");
        assert!(out.contains("全部 Swift 源"), "empty-journal fallback missing:\n{out}");
        assert!(out.contains("✓ 通过"), "fallback must pass on clean sources:\n{out}");
        assert!(
            !out.contains("PackageDescription"),
            "Package.swift must be excluded from bare typecheck:\n{out}"
        );
        std::fs::remove_dir_all(&tmp).ok();
    }

    /// validate_change on a TS project WITHOUT tests: `tsc --noEmit` is the
    /// compile truth (vitest transpiles without typechecking). Uses the
    /// repo's own node_modules for tsc via symlink — skipped when absent.
    /// Unix-only: the symlink setup has no Windows equivalent worth the cfg
    /// dance, and the branch under test is platform-independent.
    #[cfg(unix)]
    #[test]
    fn validate_change_typechecks_ts() {
        let _g = serial();
        let repo_nm = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("node_modules");
        if !repo_nm.join(".bin").join("tsc").exists() {
            eprintln!("SKIP: repo node_modules/.bin/tsc not found");
            return;
        }
        let tmp = std::env::temp_dir().join(format!("chaty-agent-vct-{}", std::process::id()));
        std::fs::remove_dir_all(&tmp).ok();
        std::fs::create_dir_all(&tmp).unwrap();
        std::os::unix::fs::symlink(&repo_nm, tmp.join("node_modules")).unwrap();
        set_ws(&tmp);
        std::fs::write(
            tmp.join("tsconfig.json"),
            r#"{"compilerOptions":{"strict":true,"noEmit":true,"target":"ES2020","lib":["ES2020"],"types":[]},"include":["*.ts"]}"#,
        )
        .unwrap();
        std::fs::write(tmp.join("app.ts"), "const n: number = \"not a number\";\n").unwrap();

        let rt = tokio::runtime::Runtime::new().unwrap();
        let out = rt
            .block_on(agent_validate_change(Some(vec!["app.ts".into()])))
            .expect("validate ts");
        eprintln!("{out}");
        assert!(out.contains("tsc"), "tsc branch not taken:\n{out}");
        assert!(out.contains("✗ 失败"), "type error not caught:\n{out}");

        std::fs::write(tmp.join("app.ts"), "const n: number = 1;\nexport const m = n + 1;\n").unwrap();
        let out = rt
            .block_on(agent_validate_change(Some(vec!["app.ts".into()])))
            .expect("validate ts 2");
        assert!(out.contains("✓ 通过"), "fixed ts must pass:\n{out}");
        std::fs::remove_dir_all(&tmp).ok();
    }

    /// Raw `swift build` / `swiftc` in agent bash must get the nested-sandbox
    /// defusal automatically — models don't know the flag, conclude "the
    /// sandbox forbids Swift", and defect to another stack.
    #[cfg(target_os = "macos")]
    #[test]
    fn swift_commands_get_sandbox_defusal() {
        assert_eq!(
            defuse_nested_sandbox("swift build -c release 2>&1 | tail -5"),
            "swift build --disable-sandbox -c release 2>&1 | tail -5"
        );
        assert_eq!(
            defuse_nested_sandbox("cd App && swift test && swift run"),
            "cd App && swift test --disable-sandbox && swift run --disable-sandbox"
        );
        assert_eq!(
            defuse_nested_sandbox("swiftc -typecheck a.swift b.swift"),
            "swiftc -disable-sandbox -typecheck a.swift b.swift"
        );
        assert_eq!(
            defuse_nested_sandbox("swift package init --type executable"),
            "swift package --disable-sandbox init --type executable"
        );
        // Untouched: no swift, version probes, explicit flags.
        assert_eq!(defuse_nested_sandbox("npm run build"), "npm run build");
        assert_eq!(defuse_nested_sandbox("swift --version"), "swift --version");
        let explicit = "swift build --disable-sandbox";
        assert_eq!(defuse_nested_sandbox(explicit), explicit);
        // xcodebuild gets both knobs — unless the command sets its own.
        assert_eq!(
            defuse_nested_sandbox("xcodebuild -project X.xcodeproj build"),
            "xcodebuild ENABLE_USER_SCRIPT_SANDBOXING=NO OTHER_SWIFT_FLAGS=-disable-sandbox -project X.xcodeproj build"
        );
        let own = "xcodebuild build OTHER_SWIFT_FLAGS=-Dfoo";
        assert_eq!(defuse_nested_sandbox(own), own);
    }

    /// The seatbelt must whitelist the whole dev-toolchain class — every
    /// mainstream language keeps registries/caches under $HOME, and a denied
    /// write there reads as "the sandbox forbids this language" to a model
    /// (live probes: cargo new-crate fetch and `gem install --user-install`
    /// both died before this).
    #[cfg(target_os = "macos")]
    #[test]
    fn seatbelt_whitelists_toolchain_homes() {
        let profile = seatbelt_profile(Path::new("/tmp/ws"));
        for needle in [
            "/.cargo\"", "/.rustup\"", "/go\"", "/.gradle\"", "/.m2\"",
            "/.gem\"", "/.pub-cache\"", "/.cache\"",
            "Library/Caches/go-build", "Library/Caches/pip",
            "Library/Caches/ms-playwright", "Library/pnpm",
        ] {
            assert!(profile.contains(needle), "missing {needle} in profile:\n{profile}");
        }
        // The hard edge stays: no blanket HOME, no Documents, no ssh.
        assert!(!profile.contains("/Documents"));
        assert!(!profile.contains("/.ssh"));
    }

    /// Agent shells must point npm/electron caches at writable temp dirs —
    /// the default locations are outside the seatbelt write allowlist, so
    /// installs would EPERM (CalendarApp repro round 4).
    #[test]
    fn agent_shell_redirects_package_caches() {
        let cmd = build_command(Path::new("/tmp"), "true", true);
        let envs: Vec<(String, String)> = cmd
            .get_envs()
            .filter_map(|(k, v)| {
                Some((k.to_string_lossy().into_owned(), v?.to_string_lossy().into_owned()))
            })
            .collect();
        for var in ["npm_config_cache", "ELECTRON_CACHE"] {
            assert!(
                envs.iter().any(|(k, v)| k == var && v.contains("chaty-")),
                "{var} not redirected: {envs:?}"
            );
        }
    }

    /// understand_repo must assemble README lede, manifest line, tree,
    /// language census and entry candidates from a synthesized repo.
    #[test]
    fn understand_repo_builds_digest() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-ur-{}", std::process::id()));
        std::fs::create_dir_all(tmp.join("src")).unwrap();
        set_ws(&tmp);
        std::fs::write(tmp.join("README.md"), "# Demo\n\nA tiny demo service.\n").unwrap();
        std::fs::write(
            tmp.join("package.json"),
            r#"{"name":"demo","scripts":{"dev":"vite","test":"vitest run"}}"#,
        )
        .unwrap();
        std::fs::write(tmp.join("src/index.ts"), "export const x = 1;\n").unwrap();
        std::fs::write(tmp.join("src/util.ts"), "export const y = 2;\n").unwrap();
        std::fs::write(tmp.join("src/main.py"), "print('hi')\n").unwrap();

        let out = agent_understand_repo().expect("digest");
        eprintln!("{out}");
        assert!(out.contains("A tiny demo service"), "README lede missing:\n{out}");
        assert!(out.contains("name=demo"), "manifest missing:\n{out}");
        assert!(out.contains("dev, test") || out.contains("test, dev"), "scripts missing:\n{out}");
        assert!(out.contains("src/ (3)"), "tree missing:\n{out}");
        assert!(out.contains(".ts×2"), "census missing:\n{out}");
        assert!(out.contains("src/index.ts"), "entry candidate missing:\n{out}");
        std::fs::remove_dir_all(&tmp).ok();
    }

    /// Real-vitest probe (fixture project prepared outside the test):
    ///   CHATY_TEST_VC_JS=<fixture dir with package.json+vitest installed> \
    ///   cargo test --lib validate_change_js_probe -- --ignored --nocapture
    /// The fixture's src/math.js is broken (add = a - b); the related
    /// src/math.test.js must be selected (other.test.js not), fail, then pass
    /// after the fix.
    #[test]
    #[ignore]
    fn validate_change_js_probe() {
        let _g = serial();
        let dir = std::env::var("CHATY_TEST_VC_JS").expect("set CHATY_TEST_VC_JS=<fixture dir>");
        set_ws(std::path::Path::new(&dir));
        // Reset the fixture to its broken state.
        std::fs::write(
            std::path::Path::new(&dir).join("src/math.js"),
            "export function add(a, b) { return a - b; }\n",
        )
        .unwrap();

        let rt = tokio::runtime::Runtime::new().unwrap();
        let out = rt
            .block_on(agent_validate_change(Some(vec!["src/math.js".into()])))
            .expect("validate js");
        eprintln!("{out}");
        assert!(out.contains("vitest"), "vitest runner not picked: {out}");
        assert!(out.contains("math.test.js"), "related test not selected: {out}");
        assert!(!out.contains("other.test.js"), "unrelated test selected: {out}");
        assert!(out.contains("✗ 失败"), "failure not reported: {out}");

        std::fs::write(
            std::path::Path::new(&dir).join("src/math.js"),
            "export function add(a, b) { return a + b; }\n",
        )
        .unwrap();
        let out = rt
            .block_on(agent_validate_change(Some(vec!["src/math.js".into()])))
            .expect("validate js 2");
        assert!(out.contains("✓ 通过"), "fixed code must pass: {out}");
    }

    /// The syntax gate: breaking a previously-parsable file must produce the
    /// loud note; fixing it back must stay silent; a fresh broken file gets
    /// the generic warning; uncheckable types are untouched.
    #[test]
    fn edits_run_the_syntax_gate() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-syn-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        set_ws(&tmp);

        std::fs::write(tmp.join("cfg.json"), b"{\"a\": 1}\n").unwrap();
        // Break it: the note must say the edit broke a clean file.
        let msg = agent_edit_file("cfg.json".into(), "1}".into(), "1,}".into(), None).unwrap();
        assert!(msg.contains("语法检查失败"), "broken JSON must warn: {msg}");
        assert!(msg.contains("改坏了"), "should call out breaking a clean file: {msg}");
        // Fix it back: silent.
        let msg = agent_edit_file("cfg.json".into(), "1,}".into(), "1}".into(), None).unwrap();
        assert!(!msg.contains("语法检查失败"), "clean edit must be silent: {msg}");

        // Fresh broken python via write_file → generic warning (python3 present
        // on dev machines; skip the assert if not).
        if std::process::Command::new("python3").arg("--version").output().is_ok() {
            let msg = agent_write_file("t.py".into(), "def broken(:\n    pass\n".into()).unwrap();
            assert!(msg.contains("语法检查失败"), "broken py must warn: {msg}");
            assert!(!msg.contains("改坏了"), "fresh file isn't 'broken by this edit': {msg}");
            let msg = agent_write_file("t.py".into(), "def ok():\n    pass\n".into()).unwrap();
            assert!(!msg.contains("语法检查失败"), "valid py must be silent: {msg}");
            assert!(!tmp.join("__pycache__").exists(), "checker must not drop __pycache__");
        }

        // Uncheckable type: no note ever.
        let msg = agent_write_file("notes.txt".into(), "anything at all ((".into()).unwrap();
        assert!(!msg.contains("语法检查"), "txt must not be checked: {msg}");
        cp_clear();
        std::fs::remove_dir_all(&tmp).ok();
    }

    /// read_file's symbol mode: brace-matched block for {}-languages,
    /// indentation suite for Python, callers across the workspace, and a
    /// helpful definition list when the symbol doesn't exist.
    #[test]
    fn read_file_symbol_context() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-sym-{}", std::process::id()));
        std::fs::create_dir_all(tmp.join("src")).unwrap();
        set_ws(&tmp);
        std::fs::write(
            tmp.join("src/auth.ts"),
            "export function refreshToken(s: Session) {\n  if (expired(s)) {\n    return issue(s.user);\n  }\n  return s.token;\n}\n\nexport function other() {\n  return 1;\n}\n",
        )
        .unwrap();
        std::fs::write(
            tmp.join("src/mw.ts"),
            "import { refreshToken } from './auth';\nconst t = refreshToken(sess);\n",
        )
        .unwrap();
        std::fs::write(
            tmp.join("src/calc.py"),
            "def add(a, b):\n    total = a + b\n    return total\n\ndef unrelated():\n    pass\n",
        )
        .unwrap();

        // Brace language: exact block, not the whole file; callers listed.
        let out = agent_read_file("src/auth.ts".into(), None, None, None, Some("refreshToken".into()))
            .expect("symbol read");
        eprintln!("{out}");
        assert!(out.contains("L1-L6"), "block extent wrong:\n{out}");
        assert!(!out.contains("function other"), "block leaked past its braces:\n{out}");
        assert!(out.contains("mw.ts:2"), "caller missing:\n{out}");
        assert!(out.contains("调用者"), "callers section missing:\n{out}");

        // Python: indentation-scoped suite.
        let out = agent_read_file("src/calc.py".into(), None, None, None, Some("add".into()))
            .expect("py symbol read");
        assert!(out.contains("L1-L3"), "python suite extent wrong:\n{out}");
        assert!(!out.contains("unrelated"), "python suite leaked:\n{out}");

        // Unknown symbol → error listing the definitions the file has.
        let err = agent_read_file("src/auth.ts".into(), None, None, None, Some("nonexistent".into()))
            .unwrap_err();
        assert!(err.contains("refreshToken"), "recovery list missing: {err}");
        std::fs::remove_dir_all(&tmp).ok();
    }

    /// Fused code search: the file whose NAME matches and which holds the
    /// matching definitions must outrank files with only incidental token
    /// overlap; the digest must surface definition lines and the exact-phrase
    /// tag; a junk query reports no matches.
    #[test]
    fn search_code_ranks_by_fusion() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-scr-{}", std::process::id()));
        std::fs::create_dir_all(tmp.join("src")).unwrap();
        set_ws(&tmp);
        std::fs::write(
            tmp.join("src/auth.ts"),
            "export function refreshToken(session: Session) {\n  // renew the auth token before expiry\n  return issueToken(session.user);\n}\nexport function validateSession(token: string) {\n  return verify(token);\n}\n",
        )
        .unwrap();
        std::fs::write(
            tmp.join("src/middleware.ts"),
            "import { validateSession } from './auth';\nexport function guard(req: Request) {\n  // checks the session token on every request\n  return validateSession(req.token);\n}\n",
        )
        .unwrap();
        std::fs::write(
            tmp.join("src/render.ts"),
            "export function draw(canvas: Canvas) {\n  // paints pixels, nothing to do with sessions\n}\n",
        )
        .unwrap();

        let out = agent_search_code("auth token refresh".into(), None).expect("search");
        eprintln!("{out}");
        let auth_pos = out.find("src/auth.ts").expect("auth.ts in results");
        let mid_pos = out.find("src/middleware.ts").unwrap_or(usize::MAX);
        assert!(auth_pos < mid_pos, "auth.ts must rank above middleware.ts:\n{out}");
        assert!(out.contains("文件名匹配"), "filename signal missing:\n{out}");
        assert!(out.contains("refreshToken"), "definition line missing:\n{out}");
        assert!(out.contains("定义 L"), "definition lines section missing:\n{out}");

        // Exact-phrase boost: the literal phrase lives only in middleware.ts.
        let out = agent_search_code("checks the session token".into(), None).expect("search");
        let mid = out.find("src/middleware.ts").expect("middleware in results");
        let auth = out.find("src/auth.ts").unwrap_or(usize::MAX);
        assert!(mid < auth, "exact phrase must put middleware.ts first:\n{out}");
        assert!(out.contains("精确短语"), "exact-phrase tag missing:\n{out}");

        let none = agent_search_code("zebra quantum lighthouse".into(), None).expect("search");
        assert!(none.contains("没有匹配"), "junk query must report no matches: {none}");
        std::fs::remove_dir_all(&tmp).ok();
    }

    /// `cargo test a b` is an argument error, not two filters: the Rust leg of
    /// the verification ran nothing and reported failure whenever a turn
    /// touched two source files. The filters belong after `--`.
    #[test]
    fn rust_verification_passes_its_filters_to_the_test_harness() {
        use super::cargo_test_cmd;
        let two = vec!["browser".to_string(), "agent".to_string()];
        assert_eq!(cargo_test_cmd(&two), "cargo test -- browser agent");
        // Repeats collapse, and at most three.
        let many = vec![
            "a".to_string(),
            "a".to_string(),
            "b".to_string(),
            "c".to_string(),
            "d".to_string(),
        ];
        assert_eq!(cargo_test_cmd(&many), "cargo test -- a b c");
        // Nothing to filter by: run the suite rather than a dangling `--`.
        assert_eq!(cargo_test_cmd(&[]), "cargo test");
    }

    /// read_doc_core must extract document text (docx synthesized in-test —
    /// a zip with word/document.xml) and reject unsupported extensions.
    #[test]
    fn read_doc_extracts_docx_text() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-doc-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        set_ws(&tmp);

        let docx = tmp.join("spec.docx");
        {
            use std::io::Write as _;
            let f = std::fs::File::create(&docx).unwrap();
            let mut z = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            z.start_file("word/document.xml", opts).unwrap();
            z.write_all(
                br#"<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>agent reads documents now</w:t></w:r></w:p></w:body></w:document>"#,
            )
            .unwrap();
            z.finish().unwrap();
        }

        let rt = tokio::runtime::Runtime::new().unwrap();
        let out = rt.block_on(read_doc_core(docx, None, None)).expect("docx extract");
        assert!(out.contains("agent reads documents now"), "text missing: {out}");
        assert!(out.contains(".docx 文档已提取"), "header missing: {out}");

        // Unsupported extension → clear steer back to read_file.
        std::fs::write(tmp.join("notes.rtf"), b"x").unwrap();
        let err = rt.block_on(read_doc_core(tmp.join("notes.rtf"), None, None)).unwrap_err();
        assert!(err.contains("read_file"), "steer missing: {err}");
        std::fs::remove_dir_all(&tmp).ok();
    }

    /// What the system says of a file is said in the interface's language, and
    /// without its number.
    #[test]
    fn a_file_error_is_in_the_interface_s_language() {
        let _g = TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = std::env::temp_dir().join(format!("chaty-iosaid-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("b.bin"), [0xffu8, 0xfe, 0x00, 0x81]).unwrap();
        let gone = || io_said(std::fs::read(dir.join("gone")).unwrap_err());
        let folder = || io_said(std::fs::read(&dir).unwrap_err());
        let bytes = || io_said(std::fs::read_to_string(dir.join("b.bin")).unwrap_err());
        set_lang("zh");
        assert_eq!(gone(), "没有这个文件或文件夹");
        if cfg!(unix) {
            assert_eq!(folder(), "这是一个文件夹");
        }
        assert_eq!(bytes(), "不是文本文件");
        set_lang("en");
        assert_eq!(gone(), "no such file or folder");
        set_lang("zh");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A long document is read on from where the last part ended.
    #[test]
    fn a_long_document_is_read_in_parts() {
        let text = (1..=100).map(|i| format!("line {i}")).collect::<Vec<_>>().join("\n");
        let (a, first, last, lines) = doc_page(&text, None, 200);
        assert!((first, lines) == (1, 100) && last > 10 && last < 40, "{last}");
        assert!(a.starts_with("line 1\n") && a.ends_with(&format!("line {last}")) && a.chars().count() <= 200);
        let (b, next, _, _) = doc_page(&text, Some(last + 1), 200);
        assert!(next == last + 1 && b.starts_with(&format!("line {next}\n")));
        assert_eq!(doc_page(&text, Some(98), 200).0, "line 98\nline 99\nline 100");
        // Past the end, one endless line, and nothing at all.
        assert_eq!(doc_page(&text, Some(900), 200).0, "line 100");
        assert_eq!(doc_page(&"x".repeat(500), None, 200), ("x".repeat(200), 1, 1, 1));
        assert_eq!(doc_page("", None, 200), (String::new(), 1, 1, 1));
    }

    /// Real-PDF e2e (fixtures generated outside the test):
    ///   CHATY_TEST_PDF=<text+image.pdf> CHATY_TEST_PDF_SCAN=<image-only.pdf> \
    ///   cargo test --lib read_doc_pdf_e2e -- --ignored --nocapture
    /// The scanned fixture exercises the automatic-OCR fallback (needs the
    /// app's ocr-models dir, downloaded on first OCR use).
    #[test]
    #[ignore]
    fn read_doc_pdf_e2e() {
        let _g = serial();
        let pdf = std::env::var("CHATY_TEST_PDF").expect("set CHATY_TEST_PDF");
        let tmp = std::env::temp_dir().join(format!("chaty-agent-pdf-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        std::fs::copy(&pdf, tmp.join("doc.pdf")).unwrap();
        set_ws(&tmp);

        let rt = tokio::runtime::Runtime::new().unwrap();
        let out = rt.block_on(read_doc_core(tmp.join("doc.pdf"), None, None)).expect("pdf extract");
        eprintln!("--- text+image pdf ---\n{}", out.chars().take(900).collect::<String>());
        // NOTE: Chrome's PDF text uses ligatures (ﬁ) — assert ligature-free words.
        assert!(out.contains("text layer and an embedded chart"), "pdf text layer missing: {out}");
        assert!(out.contains("内嵌图片"), "embedded image list missing: {out}");
        // The listed image paths must be viewable without a dir grant.
        let img = out.lines().find(|l| l.contains("chaty-doc-")).expect("image path");
        let resolved = agent_resolve_image(img.trim().to_string()).expect("cache whitelist");
        assert!(std::path::Path::new(&resolved).is_file());

        if let Ok(scan) = std::env::var("CHATY_TEST_PDF_SCAN") {
            std::fs::copy(&scan, tmp.join("scan.pdf")).unwrap();
            let models =
                dirs_home().join("Library/Application Support/com.chaty.desktop/ocr-models");
            let out =
                rt.block_on(read_doc_core(tmp.join("scan.pdf"), Some(models), None)).expect("scan pdf");
            eprintln!("--- scanned pdf ---\n{}", out.chars().take(900).collect::<String>());
            assert!(out.contains("OCR"), "scanned pdf should carry OCR output: {out}");
            assert!(
                out.to_uppercase().contains("SCANNED FIXTURE TOKEN"),
                "OCR should read the page text: {out}"
            );
        }
        std::fs::remove_dir_all(&tmp).ok();
    }

    fn dirs_home() -> PathBuf {
        PathBuf::from(std::env::var("HOME").unwrap_or_default())
    }

    /// The piped password must reach REAL `sudo -S` (the `cat` test above only
    /// proves generic stdin plumbing). A deliberately wrong password makes
    /// sudo answer "Sorry, try again" — proof the bytes arrived — without
    /// needing the user's real credentials. If sudo instead reports only
    /// "no password was provided", the bytes never made it.
    #[test]
    #[ignore] // exercises the real sudo binary — run manually
    fn sudo_stdin_reaches_real_sudo() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-realsudo-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        set_ws(&tmp);
        let cmd = ensure_sudo_stdin("sudo -k whoami");
        assert!(cmd.starts_with("sudo -S "), "rewrite: {cmd}");
        let out =
            run_bash(&tmp, &cmd, Duration::from_secs(10), Some("definitely-wrong\n".into()), false, None)
                .unwrap();
        let all = format!("{}\n{}", out.stdout, out.stderr);
        assert!(
            all.contains("Sorry, try again") || all.contains("incorrect password"),
            "password bytes must reach sudo — got: {all}"
        );
        std::fs::remove_dir_all(&tmp).ok();
    }

    #[test]
    fn sudo_password_piped_via_stdin_unsandboxed() {
        let _g = serial();
        let tmp = std::env::temp_dir().join(format!("chaty-agent-sudo-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        set_ws(&tmp);
        // No real sudo: echo stdin back to prove the password is delivered on
        // STDIN (never in argv). Windows runs through `cmd /C`, which has no
        // `cat` — `findstr /r /c:.` is the built-in stdin-echo equivalent.
        // command_uses_sudo(false) so this stays sandboxed — fine, we're only
        // checking the stdin plumbing via run_bash directly.
        #[cfg(windows)]
        let (echo1, echo2) = ("findstr /r /c:.", "findstr /r /c:.");
        #[cfg(not(windows))]
        let (echo1, echo2) = ("cat", "cat -");
        let out = run_bash(&tmp, echo1, Duration::from_secs(5), Some("s3cret\n".into()), true, None).unwrap();
        assert_eq!(out.stdout.trim(), "s3cret", "stdin must reach the child process");

        // Proof the password is NOT in the command string / argv: a sandboxed
        // run of a sudo-shaped echo would only echo what's in argv.
        let echoed = run_bash(&tmp, echo2, Duration::from_secs(5), Some("hunter2\n".into()), true, None).unwrap();
        assert_eq!(echoed.stdout.trim(), "hunter2");

        std::fs::remove_dir_all(&tmp).ok();
    }
}

