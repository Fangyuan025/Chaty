//! A session's line to the engine host (host.rs), which it starts when there
//! is none.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::host::read_address;

/// How long a host may take to come up: a first start on a cold disk.
const START_TIMEOUT: Duration = Duration::from_secs(20);

/// What a request brings back: events while it goes on, then its answer.
pub enum Reply {
    Event(Value),
    Done(Result<Value, String>),
}

struct Line {
    out: Mutex<TcpStream>,
    waiting: Mutex<HashMap<u64, Sender<Reply>>>,
}

impl Line {
    fn send(&self, v: Value) -> bool {
        let mut line = v.to_string();
        line.push('\n');
        self.out.lock().unwrap_or_else(|p| p.into_inner()).write_all(line.as_bytes()).is_ok()
    }

    fn waiting(&self) -> std::sync::MutexGuard<'_, HashMap<u64, Sender<Reply>>> {
        self.waiting.lock().unwrap_or_else(|p| p.into_inner())
    }
}

pub struct Client {
    dir: PathBuf,
    lang: Mutex<String>,
    line: Mutex<Option<Arc<Line>>>,
    next: Mutex<u64>,
}

/// The host went away in the middle of something.
pub fn lost() -> String {
    trf!("模型引擎中途退出了", "the model engine stopped in the middle of this")
}

impl Client {
    pub fn new(dir: PathBuf, lang: &str) -> Self {
        Self { dir, lang: Mutex::new(lang.into()), line: Mutex::new(None), next: Mutex::new(1) }
    }

    fn id(&self) -> u64 {
        let mut n = self.next.lock().unwrap_or_else(|p| p.into_inner());
        *n += 1;
        *n
    }

    /// The line to the host, opened — and the host started — when there is
    /// none.
    fn line(&self) -> Result<Arc<Line>, String> {
        let mut slot = self.line.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(line) = slot.as_ref() {
            return Ok(line.clone());
        }
        let deadline = Instant::now() + START_TIMEOUT;
        let mut started: Option<Instant> = None;
        loop {
            if let Some(line) = self.connect() {
                *slot = Some(line.clone());
                return Ok(line);
            }
            // One that ends as this one starts holds the lock a moment
            // longer, and a second start finds it free.
            if started.is_none_or(|at| at.elapsed() > Duration::from_secs(4)) {
                started = Some(Instant::now());
                start_host(&self.dir).map_err(|e| trf!("无法启动模型引擎进程:{e}", "could not start the engine process: {e}"))?;
            }
            if Instant::now() >= deadline {
                return Err(trf!("模型引擎进程没有响应", "the engine process did not answer"));
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    fn connect(&self) -> Option<Arc<Line>> {
        let at = read_address(&self.dir)?;
        let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, at.port));
        let stream = TcpStream::connect_timeout(&addr, Duration::from_secs(2)).ok()?;
        let _ = stream.set_nodelay(true);
        let mut reader = BufReader::new(stream.try_clone().ok()?);
        let line = Arc::new(Line { out: Mutex::new(stream), waiting: Mutex::default() });
        let lang = self.lang.lock().unwrap_or_else(|p| p.into_inner()).clone();
        line.send(json!({ "id": 1, "op": "hello", "token": at.token, "lang": lang }));
        let mut first = String::new();
        reader.read_line(&mut first).ok()?;
        serde_json::from_str::<Value>(&first).ok()?.get("ok")?;
        let to = line.clone();
        std::thread::spawn(move || {
            for text in reader.lines() {
                let Ok(text) = text else { break };
                let Ok(mut msg) = serde_json::from_str::<Value>(&text) else { continue };
                let id = msg["id"].as_u64().unwrap_or(0);
                let mut waiting = to.waiting();
                if !msg["event"].is_null() {
                    if let Some(tx) = waiting.get(&id) {
                        let _ = tx.send(Reply::Event(msg["event"].take()));
                    }
                } else if let Some(tx) = waiting.remove(&id) {
                    let _ = tx.send(Reply::Done(match msg.get("err").and_then(Value::as_str) {
                        Some(e) => Err(e.to_string()),
                        None => Ok(msg["ok"].take()),
                    }));
                }
            }
            for (_, tx) in to.waiting().drain() {
                let _ = tx.send(Reply::Done(Err(lost())));
            }
            // Closed for good: the next request opens another.
            let _ = to.out.lock().unwrap_or_else(|p| p.into_inner()).shutdown(std::net::Shutdown::Both);
        });
        Some(line)
    }

    /// Ask for something: its id, to cancel it by, and what it brings.
    pub fn ask(&self, op: &str, mut with: Value) -> Result<(u64, std::sync::mpsc::Receiver<Reply>), String> {
        for _ in 0..2 {
            let line = self.line()?;
            let id = self.id();
            let (tx, rx) = channel();
            line.waiting().insert(id, tx);
            with["id"] = json!(id);
            with["op"] = json!(op);
            if line.send(with.clone()) {
                return Ok((id, rx));
            }
            // The host left since the last request: open the line again.
            line.waiting().remove(&id);
            *self.line.lock().unwrap_or_else(|p| p.into_inner()) = None;
        }
        Err(lost())
    }

    /// Tell the host something nobody waits on; a line that is not open has
    /// nothing to be told.
    pub fn tell(&self, op: &str, mut with: Value) {
        let line = self.line.lock().unwrap_or_else(|p| p.into_inner()).clone();
        if let Some(line) = line {
            with["id"] = json!(self.id());
            with["op"] = json!(op);
            line.send(with);
        }
    }

    /// Forget a line that ended, so that the next request opens another.
    pub fn drop_line(&self) {
        *self.line.lock().unwrap_or_else(|p| p.into_inner()) = None;
    }
}

/// Start the host so that it outlives this process, which the editor ends
/// with the thread it serves, and whatever that has started: T3 Code runs
/// `taskkill /T` on Windows. So a process in between starts it and is gone,
/// and nothing leads from here to the host.
fn start_host(dir: &Path) -> std::io::Result<()> {
    let exe = std::env::current_exe()?;
    let log = std::fs::File::create(dir.join("engine-host.log"))?;
    #[cfg(target_os = "linux")]
    if start_under_systemd(&exe) {
        return Ok(());
    }
    let build = || -> std::io::Result<Command> {
        let mut cmd = Command::new(&exe);
        cmd.args(["engine-host", "--detach"]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(log.try_clone()?);
        // Its folder must not be one the user wants to move or delete.
        cmd.current_dir(dir);
        Ok(cmd)
    };
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt as _;
        let mut cmd = build()?;
        unsafe {
            cmd.pre_exec(|| {
                libc::setsid();
                Ok(())
            });
        }
        reap(cmd.spawn()?);
        Ok(())
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        const NEW_GROUP: u32 = 0x0000_0200;
        const NO_WINDOW: u32 = 0x0800_0000;
        const BREAKAWAY: u32 = 0x0100_0000;
        // Out of the editor's job object, where the job allows it: ended with
        // the thread, the host would take the other threads' model along.
        let mut cmd = build()?;
        let child = match cmd.creation_flags(NEW_GROUP | NO_WINDOW | BREAKAWAY).spawn() {
            Ok(c) => c,
            Err(_) => build()?.creation_flags(NEW_GROUP | NO_WINDOW).spawn()?,
        };
        reap(child);
        Ok(())
    }
}

/// `chaty-headless engine-host --detach`: start the host and leave it.
pub fn hand_over() -> std::io::Result<()> {
    let mut cmd = Command::new(std::env::current_exe()?);
    cmd.arg("engine-host").stdin(Stdio::null()).stdout(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd.spawn().map(drop)
}

/// Take the exit status of what was started, so that none is left a zombie.
fn reap(mut child: std::process::Child) {
    std::thread::spawn(move || {
        let _ = child.wait();
    });
}

/// An editor may run its agents in a systemd scope of their own and end
/// everything in it with the thread. A service of the user's manager is in
/// no such scope.
#[cfg(target_os = "linux")]
fn start_under_systemd(exe: &Path) -> bool {
    let scoped = std::fs::read_to_string("/proc/self/cgroup").is_ok_and(|c| c.contains("/user@") && c.trim_end().ends_with(".scope"));
    if !scoped {
        return false;
    }
    let mut cmd = Command::new("systemd-run");
    cmd.args(["--user", "--quiet", "--collect", "--service-type=exec"]);
    for (k, v) in std::env::vars_os() {
        let Some(name) = k.to_str() else { continue };
        let wanted = ["HOME", "PATH", "LANG", "LD_LIBRARY_PATH"].contains(&name)
            || ["CHATY_", "XDG_", "GGML_", "VK_"].iter().any(|p| name.starts_with(p));
        if wanted {
            let mut arg = std::ffi::OsString::from(format!("--setenv={name}="));
            arg.push(v);
            cmd.arg(arg);
        }
    }
    cmd.arg(exe).arg("engine-host");
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    cmd.status().is_ok_and(|s| s.success())
}
