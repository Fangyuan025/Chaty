//! One session of an editor's: the agent loop and its tools, in a process of
//! their own.

use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use base64::Engine as _;
use serde_json::{json, Value};

use super::client::{lost, Client, Reply};
use super::host::Spec;
use super::js::{self, Msg, Outside};
use crate::store::{self, Db};
use crate::toolserver::{arg, req_s, res, u_arg};

/// How long a session may take to save and stop what it was doing.
const WIND_DOWN: Duration = Duration::from_secs(2);

/// Where a session keeps the pictures it was given.
pub fn files_dir(session: &str) -> PathBuf {
    let safe: String = session.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    super::home().join("files").join(if safe.is_empty() { "none".into() } else { safe })
}

struct Here {
    engine: Client,
    db: Db,
    /// The engine's requests that are going on, by what the script calls
    /// them: what a cancel ends.
    going: Mutex<HashMap<u64, u64>>,
}

impl Here {
    fn going(&self) -> MutexGuard<'_, HashMap<u64, u64>> {
        self.going.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Ask the engine host, telling the script of each step on the way.
    fn engine(&self, id: u64, op: &str, with: Value, tx: &Sender<Msg>) -> Result<Value, String> {
        let (n, rx) = self.engine.ask(op, with)?;
        self.going().insert(id, n);
        let r = loop {
            match rx.recv() {
                Ok(Reply::Event(ev)) => {
                    let _ = tx.send(Msg::Event(id, ev));
                }
                Ok(Reply::Done(r)) => break r,
                Err(_) => break Err(lost()),
            }
        };
        self.going().remove(&id);
        if r.as_ref().is_err_and(|e| *e == lost()) {
            self.engine.drop_line();
        }
        r
    }

    fn known(&self, cmd: &str, args: &Value) -> Option<Result<Value, String>> {
        Some(match cmd {
            "cancel_generation" => {
                for n in self.going().values() {
                    self.engine.tell("cancel", json!({ "target": n }));
                }
                Ok(Value::Null)
            }
            "acp_release" => {
                self.engine.tell("release", json!({}));
                Ok(Value::Null)
            }
            "acp_stop_commands" => {
                crate::agent::stop_commands();
                Ok(Value::Null)
            }
            "acp_models" => res(serde_json::to_value(super::models::installed(super::settings::read().roots())).map_err(|e| e.to_string())),
            "acp_settings" => res(Ok::<_, String>(super::settings::read())),
            "acp_memory_mb" => {
                let mut sys = sysinfo::System::new();
                sys.refresh_memory();
                Ok(json!(sys.total_memory() / (1024 * 1024)))
            }
            "acp_home_dir" => Ok(json!(std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(|h| h.to_string_lossy().into_owned()))),
            "acp_save_file" => save_file(args),
            "acp_work_out" => Ok(work_out(args)),
            "acp_session_save" => req_s(args, "id").and_then(|id| {
                let text = |k: &str| args[k].as_str().unwrap_or("").to_string();
                store::save_code_session(&self.db, &id, &text("title"), args["workspace"].as_str(), &text("data"))?;
                store::set_code_session_extra(&self.db, &id, &text("extra"))?;
                Ok(Value::Null)
            }),
            "acp_session_load" => req_s(args, "id").and_then(|id| {
                let Some(data) = store::load_code_session(&self.db, &id)? else { return Ok(Value::Null) };
                let meta = store::list_code_sessions(&self.db)?.into_iter().find(|s| s.id == id);
                let extra = store::code_session_extra(&self.db, &id)?;
                Ok(json!({ "data": data, "extra": extra, "title": meta.as_ref().map(|m| m.title.clone()), "workspace": meta.and_then(|m| m.workspace) }))
            }),
            "code_session_list" => res(store::list_code_sessions(&self.db)),
            "code_session_read" => req_s(args, "session_id").and_then(|id| {
                res(store::read_code_session(&self.db, &id, u_arg(args, "turn").map(|n| n as usize), u_arg(args, "text_cap").map(|n| n as usize)))
            }),
            "code_session_search" => {
                let query = arg(args, "query").and_then(Value::as_str).unwrap_or("").to_string();
                let of = arg(args, "session_id").and_then(Value::as_str).map(str::to_string);
                res(store::search_code_sessions(&self.db, &query, of.as_deref(), u_arg(args, "limit").map(|n| n as u32)))
            }
            "code_step_text_get" => match (req_s(args, "session_id"), req_s(args, "step_id")) {
                (Ok(s), Ok(step)) => res(store::code_step_text(&self.db, &s, &step)),
                (Err(e), _) | (_, Err(e)) => Err(e),
            },
            "code_step_text_put" => match (req_s(args, "session_id"), req_s(args, "step_id"), req_s(args, "text")) {
                (Ok(s), Ok(step), Ok(text)) => res(store::put_code_step_text(&self.db, &s, &step, &text)),
                (Err(e), ..) | (_, Err(e), _) | (.., Err(e)) => Err(e),
            },
            // The window's alone: its Dock icon, and the knowledge base it
            // has open.
            "keep_awake" => Ok(Value::Null),
            "rag_search" => Ok(json!([])),
            _ => return None,
        })
    }
}

impl Outside for Here {
    fn call(self: Arc<Self>, id: u64, cmd: String, args: Value, tx: Sender<Msg>) {
        match cmd.as_str() {
            "generate" => {
                std::thread::spawn(move || {
                    let r = self.engine(id, "generate", json!({ "request": args["request"] }), &tx);
                    let _ = tx.send(Msg::Done(id, r));
                });
            }
            "acp_acquire" => {
                std::thread::spawn(move || {
                    let spec: Spec = serde_json::from_value(args["spec"].clone()).unwrap_or_default();
                    let r = serde_json::to_value(&spec).map_err(|e| e.to_string()).and_then(|spec| self.engine(id, "acquire", json!({ "spec": spec }), &tx));
                    let _ = tx.send(Msg::Done(id, r));
                });
            }
            _ => {
                tauri::async_runtime::spawn(async move {
                    // What reads the disk or the database must not hold up
                    // the runtime's few threads.
                    let (here, name, with) = (self.clone(), cmd.clone(), args.clone());
                    let known = tauri::async_runtime::spawn_blocking(move || here.known(&name, &with)).await.unwrap_or(None);
                    let r = match known {
                        Some(r) => r,
                        None => crate::toolserver::call(&cmd, &args).await,
                    };
                    let _ = tx.send(Msg::Done(id, r));
                });
            }
        }
    }

    fn say(&self, line: String) {
        let mut out = std::io::stdout().lock();
        let _ = writeln!(out, "{line}");
        let _ = out.flush();
    }
}

/// What a change to a file would make of it: the file before and after, or
/// nothing where the change cannot be made as it is.
fn work_out(args: &Value) -> Value {
    let (cmd, args) = (args["cmd"].as_str().unwrap_or(""), &args["args"]);
    if !matches!(cmd, "agent_write_file" | "agent_edit_file" | "agent_multi_edit" | "agent_edit_lines") {
        return Value::Null;
    }
    let made = crate::agent::worked_out(|| tauri::async_runtime::block_on(crate::toolserver::call(cmd, args)));
    let Some((path, after)) = made else { return Value::Null };
    let before = std::fs::read(&path).ok().map(|b| String::from_utf8_lossy(&b).into_owned());
    // An editor lays both out side by side; past this it is told less.
    if after.len() + before.as_ref().map_or(0, String::len) > 1 << 20 {
        return Value::Null;
    }
    json!({ "before": before, "after": after })
}

/// Keep a picture a prompt came with, where the engines and the tools can
/// read it. Named for what is in it: sent twice, it is one file.
fn save_file(args: &Value) -> Result<Value, String> {
    use sha2::Digest as _;
    let bytes = base64::engine::general_purpose::STANDARD.decode(req_s(args, "data")?.trim()).map_err(|e| e.to_string())?;
    let ext: String = args["ext"].as_str().unwrap_or("bin").chars().filter(char::is_ascii_alphanumeric).take(8).collect();
    let dir = files_dir(&req_s(args, "session")?);
    std::fs::create_dir_all(&dir).map_err(crate::agent::io_said)?;
    let hash: String = sha2::Sha256::digest(&bytes).iter().take(8).map(|b| format!("{b:02x}")).collect();
    let path = dir.join(format!("{hash}.{ext}"));
    std::fs::write(&path, &bytes).map_err(crate::agent::io_said)?;
    Ok(json!(path.to_string_lossy()))
}

pub fn run() -> i32 {
    #[cfg(unix)]
    crate::agent::install_termination_cleanup();
    let db = match super::database() {
        Ok(db) => db,
        Err(e) => {
            eprintln!("chaty acp session: {e}");
            return 1;
        }
    };
    std::thread::spawn(|| crate::pictures::tidy(&super::home().join("acp.db")));
    let lang = if crate::agent::lang_is_en() { "en" } else { "zh" };
    let here = Arc::new(Here { engine: Client::new(super::home(), lang), db, going: Mutex::default() });
    let (tx, rx) = channel();
    let to = tx.clone();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            if to.send(Msg::Line(line)).is_err() {
                return;
            }
        }
        let _ = to.send(Msg::Closed);
    });
    let done = std::thread::Builder::new()
        .stack_size(js::THREAD_STACK)
        .spawn(move || js::run(here, "session", tx, rx, WIND_DOWN))
        .map(|t| t.join());
    crate::agent::stop_commands();
    crate::agent::bg_kill_all();
    crate::browser::shutdown();
    match done {
        Ok(Ok(Ok(()))) => 0,
        Ok(Ok(Err(e))) => {
            eprintln!("chaty acp session: {e}");
            1
        }
        _ => 1,
    }
}
