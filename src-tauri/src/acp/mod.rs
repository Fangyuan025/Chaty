//! Chaty's coding agent for an editor, over the Agent Client Protocol
//! (https://agentclientprotocol.com): `chaty-headless acp`.
//!
//! Three kinds of process, all this one program:
//!
//! - the front (`router`), which the editor starts and talks to over stdio;
//! - a session (`session`) for each of its threads, running the same agent
//!   loop as Chaty's window (src/lib/agentLoop.ts) with the same tools — in a
//!   process of its own, for the tools' state (the workspace, the folders
//!   allowed, the commands in the background) is a process's;
//! - the engine host (`host`), one for all of them, which has the model.

use std::io::Write;
use std::path::{Path, PathBuf};

mod client;
mod host;
mod js;
mod models;
mod router;
mod session;
pub(crate) mod settings;
mod setup;

pub(crate) use models::remember;

/// Where the editors' sessions and the engine host keep theirs.
fn home() -> PathBuf {
    let dir = std::env::var_os("CHATY_ACP_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| crate::errlog::chaty_data_dir().join("acp"));
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// Where the engine host keeps the threads' caches: beside the window's.
fn store() -> PathBuf {
    std::env::var_os("CHATY_ACP_HOME").map(PathBuf::from).unwrap_or_else(crate::errlog::chaty_cache_dir).join(crate::inference::kvkeep::ACP_STORE)
}

/// Settings → Model → Cache in the window was cleared or turned off: so is
/// what the threads kept. A running host hears of it by the switch's file and
/// deletes it itself (host.rs, `run`); it is waited for a little, so that
/// what Settings shows after is so.
pub(crate) fn clear_kept() {
    use crate::inference::kvkeep;
    let root = store();
    if !host::running(&home()) {
        return kvkeep::clear_except(&root, None);
    }
    for _ in 0..20 {
        if kvkeep::usage(&root) == 0 {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

/// The editors' sessions. Opened by one process at a time: T3 Code starts two
/// agents at once when it looks at one, and on a machine new to it both made
/// the database — SQLite does not wait where a file is turned to its
/// write-ahead log, so one of them ended with "database is locked".
fn database() -> rusqlite::Result<crate::store::Db> {
    let gate = std::fs::File::create(home().join("acp.db.opening")).ok();
    let _held = gate.as_ref().map(|g| g.lock());
    // The threads' pictures are kept beside them.
    crate::pictures::set_dir(home().join("pictures"));
    crate::store::init_db(&home().join("acp.db"))
}

/// Write a file only this user can read, whole or not at all.
fn write_private(path: &Path, text: &[u8]) -> std::io::Result<()> {
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    let mut open = std::fs::OpenOptions::new();
    open.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        open.mode(0o600);
    }
    open.open(&tmp)?.write_all(text)?;
    std::fs::rename(&tmp, path)
}

/// Run the part `args` name; `None` when they name none of these.
pub fn main(args: &[String]) -> Option<i32> {
    let part = args.first()?.as_str();
    if !["acp", "acp-session", "engine-host"].contains(&part) {
        return None;
    }
    crate::errlog::install_panic_hook();
    crate::agent::load_saved_lang();
    #[cfg(target_os = "linux")]
    crate::gpu::configure_linux_vulkan_device();
    #[cfg(target_os = "macos")]
    if std::env::var_os("CHATY_METAL_RESIDENCY").is_none() {
        std::env::set_var("GGML_METAL_NO_RESIDENCY", "1");
    }
    Some(match part {
        "engine-host" if args.iter().any(|a| a == "--detach") => match client::hand_over() {
            Ok(()) => 0,
            Err(e) => {
                eprintln!("engine host: {e}");
                1
            }
        },
        "engine-host" => match host::run(&home()) {
            Ok(()) => 0,
            Err(e) => {
                eprintln!("engine host: {e}");
                1
            }
        },
        "acp-session" => session::run(),
        _ if args.iter().any(|a| a == "--setup") => setup::run(),
        _ => router::run(),
    })
}
