//! The front: what the editor starts and talks to, one JSON-RPC message a
//! line on stdin and stdout.
//!
//! It answers what is about the agent itself — what it can do, which sessions
//! there are — and passes everything about one session on to that session's
//! own process (session.rs), started when the session is made or opened.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::store::Db;

/// JSON-RPC and ACP error codes.
const INVALID_PARAMS: i64 = -32602;
const METHOD_NOT_FOUND: i64 = -32601;
const INTERNAL: i64 = -32603;
const AUTH_REQUIRED: i64 = -32000;
const NOT_FOUND: i64 = -32002;

/// The sessions listed at once.
const PAGE: usize = 50;

struct Worker {
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Child>,
}

impl Worker {
    fn send(&self, v: &Value) -> bool {
        let mut line = v.to_string();
        line.push('\n');
        let mut stdin = self.stdin.lock().unwrap_or_else(|p| p.into_inner());
        stdin.as_mut().is_some_and(|s| s.write_all(line.as_bytes()).and_then(|_| s.flush()).is_ok())
    }

    /// Its stdin closed, a session's process saves, ends what it started and
    /// leaves; one that does not is ended.
    fn finish(&self, within: Duration) {
        drop(self.stdin.lock().unwrap_or_else(|p| p.into_inner()).take());
        let deadline = Instant::now() + within;
        let mut child = self.child.lock().unwrap_or_else(|p| p.into_inner());
        while Instant::now() < deadline {
            if !matches!(child.try_wait(), Ok(None)) {
                return;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

#[derive(Default)]
struct State {
    /// What the editor said it can do, for each session's process to know.
    client: Value,
    /// The name it goes by.
    app: String,
    workers: HashMap<String, Arc<Worker>>,
    /// The editor's requests a session has yet to answer: whose they are.
    asked: Vec<(String, Value)>,
    /// A session's requests to the editor, under the numbers they were sent
    /// on with: two sessions may use the same one.
    asking: HashMap<u64, (String, Value)>,
    next: u64,
}

struct Front {
    state: Mutex<State>,
    db: Db,
    out: Mutex<std::io::Stdout>,
}

type Answer = Result<Value, (i64, String)>;

impl Front {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn say(&self, v: &Value) {
        let mut line = v.to_string();
        line.push('\n');
        let mut out = self.out.lock().unwrap_or_else(|p| p.into_inner());
        let _ = out.write_all(line.as_bytes()).and_then(|_| out.flush());
    }

    fn answer(&self, id: &Value, r: Answer) {
        self.say(&match r {
            Ok(v) => json!({ "jsonrpc": "2.0", "id": id, "result": v }),
            Err((code, message)) => json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } }),
        });
    }

    /// One message from the editor.
    fn hear(self: &Arc<Self>, msg: Value) {
        let id = msg.get("id").cloned();
        let Some(method) = msg.get("method").and_then(Value::as_str).map(str::to_string) else {
            // The answer to something a session asked.
            let asked = id.as_ref().and_then(Value::as_u64).and_then(|n| self.lock().asking.remove(&n));
            if let Some((session, theirs)) = asked {
                let mut back = msg;
                back["id"] = theirs;
                if let Some(w) = self.worker(&session) {
                    w.send(&back);
                }
            }
            return;
        };
        let params = msg.get("params").cloned().unwrap_or(Value::Null);
        let of = params["sessionId"].as_str().unwrap_or("").to_string();
        let done = match method.as_str() {
            "initialize" => {
                let mut s = self.lock();
                s.client = params["clientCapabilities"].clone();
                s.app = params["clientInfo"]["name"].as_str().unwrap_or("").to_string();
                drop(s);
                Some(Ok(about(&params["clientCapabilities"])))
            }
            "authenticate" => Some(if super::setup::ready() { Ok(json!({})) } else { Err((AUTH_REQUIRED, super::setup::needed())) }),
            "session/list" => Some(self.list(&params)),
            "session/delete" => Some(self.delete(&of)),
            "session/close" => Some(self.close(&of)),
            // Said here, not at the first message: an editor that hears it
            // offers the setup where it lists the agent.
            "session/new" if !super::setup::ready() => Some(Err((AUTH_REQUIRED, super::setup::needed()))),
            "session/new" => {
                let new = new_id();
                self.start(&new).and_then(|w| self.pass(&new, &w, id.as_ref(), msg)).err().map(Err)
            }
            "session/load" | "session/resume" => {
                let known = crate::store::load_code_session(&self.db, &of).ok().flatten().is_some();
                if known || self.worker(&of).is_some() {
                    self.start(&of).and_then(|w| self.pass(&of, &w, id.as_ref(), msg)).err().map(Err)
                } else {
                    Some(Err(no_session(&of)))
                }
            }
            m if m.starts_with("session/") => match self.worker(&of) {
                Some(w) => self.pass(&of, &w, id.as_ref(), msg).err().map(Err),
                None => Some(Err(no_session(&of))),
            },
            // One a newer protocol has; a notification needs no answer.
            _ => Some(Err((METHOD_NOT_FOUND, format!("Method not found: {method}")))),
        };
        if let (Some(id), Some(r)) = (id, done) {
            self.answer(&id, r);
        }
    }

    fn worker(&self, session: &str) -> Option<Arc<Worker>> {
        self.lock().workers.get(session).cloned()
    }

    /// Hand a message on to a session's process, which answers it.
    fn pass(&self, session: &str, w: &Worker, id: Option<&Value>, msg: Value) -> Result<(), (i64, String)> {
        if let Some(id) = id {
            self.lock().asked.push((session.to_string(), id.clone()));
        }
        if w.send(&msg) {
            return Ok(());
        }
        if let Some(id) = id {
            self.lock().asked.retain(|(s, i)| !(s == session && i == id));
        }
        Err(gone())
    }

    /// The process of `session`, started when there is none.
    fn start(self: &Arc<Self>, session: &str) -> Result<Arc<Worker>, (i64, String)> {
        if let Some(w) = self.worker(session) {
            return Ok(w);
        }
        let fail = |e: std::io::Error| (INTERNAL, e.to_string());
        let mut cmd = Command::new(std::env::current_exe().map_err(fail)?);
        cmd.arg("acp-session").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit());
        let mut child = crate::agent::hide_console(&mut cmd).spawn().map_err(fail)?;
        let stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let w = Arc::new(Worker { stdin: Mutex::new(stdin), child: Mutex::new(child) });
        let (client, app) = {
            let mut s = self.lock();
            s.workers.insert(session.to_string(), w.clone());
            (s.client.clone(), s.app.clone())
        };
        w.send(&json!({ "chaty": "start", "sessionId": session, "clientCapabilities": client, "client": app }));
        let (front, session, mine) = (self.clone(), session.to_string(), w.clone());
        std::thread::spawn(move || {
            for line in stdout.into_iter().flat_map(|o| BufReader::new(o).lines()) {
                let Ok(line) = line else { break };
                if let Ok(v) = serde_json::from_str::<Value>(&line) {
                    front.relay(&session, v);
                }
            }
            front.ended(&session, &mine);
        });
        Ok(w)
    }

    /// One message from a session's process, for the editor.
    fn relay(&self, session: &str, mut v: Value) {
        if v.get("method").is_some() {
            if let Some(theirs) = v.get("id").cloned() {
                let mut s = self.lock();
                s.next += 1;
                let n = s.next;
                s.asking.insert(n, (session.to_string(), theirs));
                v["id"] = json!(n);
            }
        } else if let Some(id) = v.get("id") {
            self.lock().asked.retain(|(s, i)| !(s == session && i == id));
        }
        self.say(&v);
    }

    /// A session's process is gone: what it had yet to answer is answered.
    fn ended(&self, session: &str, w: &Arc<Worker>) {
        let left: Vec<Value> = {
            let mut s = self.lock();
            if s.workers.get(session).is_some_and(|now| Arc::ptr_eq(now, w)) {
                s.workers.remove(session);
            }
            s.asking.retain(|_, (of, _)| of != session);
            let left = s.asked.iter().filter(|(of, _)| of == session).map(|(_, id)| id.clone()).collect();
            s.asked.retain(|(of, _)| of != session);
            left
        };
        for id in left {
            self.answer(&id, Err(gone()));
        }
        w.finish(Duration::ZERO);
    }

    fn close(&self, session: &str) -> Answer {
        let w = self.lock().workers.remove(session);
        if let Some(w) = w {
            w.finish(Duration::from_secs(5));
        }
        Ok(json!({}))
    }

    fn delete(&self, session: &str) -> Answer {
        self.close(session)?;
        let pictures = crate::store::drop_code_session(&self.db, session).map_err(|e| (INTERNAL, e))?;
        crate::pictures::forget(super::home().join("acp.db"), pictures);
        let _ = std::fs::remove_dir_all(super::session::files_dir(session));
        // What the engine keeps of it goes too, when there is one running;
        // on disk it is dropped with the model's oldest otherwise.
        let client = super::client::Client::new(super::home(), "en");
        if super::host::read_address(&super::home()).is_some() {
            if let Ok((_, rx)) = client.ask("forget", json!({ "tags": [session] })) {
                let _ = rx.recv_timeout(Duration::from_secs(2));
            }
        }
        Ok(json!({}))
    }

    fn list(&self, params: &Value) -> Answer {
        let from = match params["cursor"].as_str() {
            Some(c) => c.parse::<usize>().map_err(|_| (INVALID_PARAMS, "Invalid cursor".to_string()))?,
            None => 0,
        };
        let cwd = params["cwd"].as_str().map(same_folder);
        let all = crate::store::list_code_sessions(&self.db).map_err(|e| (INTERNAL, e))?;
        let mut all = all.into_iter().filter(|s| cwd.as_ref().is_none_or(|c| s.workspace.as_deref().map(same_folder).as_ref() == Some(c)));
        let page: Vec<Value> = all
            .by_ref()
            .skip(from)
            .take(PAGE)
            .map(|s| {
                let at = chrono::DateTime::from_timestamp_millis(s.updated_at).map(|t| t.to_rfc3339());
                json!({ "sessionId": s.id, "cwd": s.workspace.unwrap_or_default(), "title": s.title, "updatedAt": at })
            })
            .collect();
        let mut out = json!({ "sessions": page });
        if all.next().is_some() {
            out["nextCursor"] = json!((from + PAGE).to_string());
        }
        Ok(out)
    }

    /// The editor is gone: every session ends as it should.
    fn finish(&self) {
        let workers: Vec<_> = self.lock().workers.drain().map(|(_, w)| w).collect();
        std::thread::scope(|scope| {
            for w in &workers {
                scope.spawn(|| w.finish(Duration::from_secs(4)));
            }
        });
    }
}

/// A path as two spellings of one folder compare equal.
fn same_folder(p: &str) -> std::path::PathBuf {
    std::fs::canonicalize(p).unwrap_or_else(|_| p.into())
}

fn gone() -> (i64, String) {
    (INTERNAL, trf!("这个会话的进程意外退出了,重新打开会话可以接着用", "This session's process ended unexpectedly. Open the session again to go on with it."))
}

fn no_session(id: &str) -> (i64, String) {
    (NOT_FOUND, format!("Session not found: {id}"))
}

fn new_id() -> String {
    use ring::rand::SecureRandom;
    let mut b = [0u8; 16];
    let _ = ring::rand::SystemRandom::new().fill(&mut b);
    let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("chaty-{hex}")
}

/// What Chaty says it can do.
fn about(client: &Value) -> Value {
    let mut methods = Vec::new();
    // Only a client that says it can open a terminal is offered the setup in
    // one; the other way is Chaty's own window.
    if client["auth"]["terminal"] == json!(true) || client["_meta"]["terminal-auth"] == json!(true) {
        methods.push(json!({
            "type": "terminal",
            "id": "chaty-setup",
            "name": tr("选择或下载一个模型", "Choose or download a model"),
            "description": tr("Chaty 用你电脑上的模型工作,不需要账号", "Chaty runs models on your own computer. No account is needed."),
            "args": ["--setup"],
            "env": {},
        }));
    }
    methods.push(json!({
        "id": "chaty-app",
        "name": tr("使用 Chaty 里已有的模型", "Use the models in Chaty"),
        "description": tr("在 Chaty 的模型商店里下载一个对话模型,然后回到这里", "Download a chat model in Chaty's model store, then come back here."),
    }));
    json!({
        "protocolVersion": 1,
        "agentInfo": { "name": "chaty", "title": "Chaty", "version": env!("CARGO_PKG_VERSION") },
        "agentCapabilities": {
            "loadSession": true,
            "promptCapabilities": { "image": true, "audio": false, "embeddedContext": true },
            "mcpCapabilities": { "http": true, "sse": false },
            "sessionCapabilities": {
                "list": {}, "delete": {}, "resume": {}, "close": {}, "additionalDirectories": {},
            },
        },
        "authMethods": methods,
    })
}

use crate::agent::tr;

pub fn run() -> i32 {
    let db = match super::database() {
        Ok(db) => db,
        Err(e) => {
            eprintln!("chaty acp: {e}");
            return 1;
        }
    };
    let front = Arc::new(Front { state: Mutex::default(), db, out: Mutex::new(std::io::stdout()) });
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        match serde_json::from_str::<Value>(&line) {
            Ok(msg) => front.hear(msg),
            Err(_) => front.say(&json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "Parse error" } })),
        }
    }
    front.finish();
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_terminal_setup_is_offered_only_where_one_can_be_opened() {
        let kinds = |caps: Value| {
            about(&caps)["authMethods"].as_array().unwrap().iter().map(|m| m["id"].as_str().unwrap().to_string()).collect::<Vec<_>>()
        };
        assert_eq!(kinds(json!({ "auth": { "terminal": true } })), ["chaty-setup", "chaty-app"]);
        assert_eq!(kinds(json!({})), ["chaty-app"]);
    }

    #[test]
    fn sessions_are_listed_by_folder_and_page() {
        let dir = std::env::temp_dir().join(format!("chaty-acp-list-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("a")).unwrap();
        let db = crate::store::init_db(&dir.join("acp.db")).unwrap();
        let a = dir.join("a").to_string_lossy().into_owned();
        for n in 0..PAGE + 3 {
            crate::store::save_code_session(&db, &format!("s{n}"), "t", Some(&a), "[]").unwrap();
        }
        crate::store::save_code_session(&db, "other", "t", Some("/elsewhere"), "[]").unwrap();
        let front = Front { state: Mutex::default(), db, out: Mutex::new(std::io::stdout()) };
        let first = front.list(&json!({ "cwd": a })).unwrap();
        assert_eq!(first["sessions"].as_array().unwrap().len(), PAGE);
        let rest = front.list(&json!({ "cwd": a, "cursor": first["nextCursor"] })).unwrap();
        assert_eq!(rest["sessions"].as_array().unwrap().len(), 3);
        assert!(rest.get("nextCursor").is_none());
        assert!(front.list(&json!({ "cursor": "x" })).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
