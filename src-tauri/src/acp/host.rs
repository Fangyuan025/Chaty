//! The engine host: the one process that has a model in memory for every
//! editor thread.
//!
//! An editor starts an agent process per thread, and more of them for titles
//! and for checking what the agent can do. Each with a model of its own would
//! have several in memory at once, which a machine that runs one model well
//! does not survive. So the first of them that needs a model starts this
//! process, the others connect to it, and it holds one model: turns that ask
//! for the same one take turns a generation at a time, and one that asks for
//! another waits until those are done.
//!
//! It listens on the loopback address, at a port and with a token written to a
//! file only this user can read, and speaks one JSON object per line:
//!
//!   → {"id":1,"op":"hello","token":"…","lang":"en"}
//!   → {"id":2,"op":"acquire","spec":{"path":"…"}}     hold the model for a turn
//!   ← {"id":2,"event":{"type":"loading","frac":0.4}}
//!   ← {"id":2,"ok":{…ModelInfo…}}
//!   → {"id":3,"op":"generate","request":{…}}
//!   ← {"id":3,"event":{…StreamEvent…}}                (many)
//!   ← {"id":3,"ok":null}
//!   → {"id":4,"op":"cancel","target":3}
//!   → {"id":5,"op":"release"}
//!
//! A connection that ends lets go of the model and stops what it asked for.

use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::net::{Ipv4Addr, Shutdown, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::inference::{llama_sidecar::LlamaSidecar, mlx, mock, GenRequest, InferenceBackend, ModelInfo};

/// What the file is named for: a host that speaks another version of this is
/// another host.
pub const PROTOCOL: u32 = 1;
/// A model nothing has used for this long is let go of, its caches saved.
const KEEP_LOADED: Duration = Duration::from_secs(10 * 60);
/// The host ends this long after the last connection.
const LINGER: Duration = Duration::from_secs(60);
/// A reply held back by another's for this long is said to wait.
const WAIT_TOLD: Duration = Duration::from_secs(2);

type Engine = Arc<dyn InferenceBackend>;

/// Which model, loaded how. Two turns share a model only when all of it is
/// the same.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Spec {
    pub path: String,
    /// 0 or absent: the automatic context.
    pub n_ctx: Option<u32>,
    pub gpu_layers: Option<i32>,
    pub speculative: bool,
}

/// Where the host says how to reach it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Address {
    pub port: u16,
    pub token: String,
    pub pid: u32,
}

pub fn address_file(dir: &Path) -> PathBuf {
    dir.join(format!("engine-host-v{PROTOCOL}.json"))
}

fn lock_file(dir: &Path) -> PathBuf {
    dir.join(format!("engine-host-v{PROTOCOL}.lock"))
}

/// Whether a host holds the lock.
pub(super) fn running(dir: &Path) -> bool {
    std::fs::OpenOptions::new().read(true).write(true).open(lock_file(dir)).is_ok_and(|f| f.try_lock().is_err())
}

pub fn read_address(dir: &Path) -> Option<Address> {
    serde_json::from_slice(&std::fs::read(address_file(dir)).ok()?).ok()
}

/// Loads a model: told whether it was given up on, and how far it is.
type Load = dyn Fn(&Spec, &AtomicBool, &(dyn Fn(f32) + Send + Sync)) -> Result<(Engine, ModelInfo), String> + Send + Sync;

struct Loaded {
    spec: Spec,
    engine: Engine,
    info: ModelInfo,
}

#[derive(Default)]
struct State {
    loaded: Option<Loaded>,
    /// A model is being let go of or loaded: nobody else may start on it.
    busy: bool,
    /// Connections whose turn has the loaded model.
    holders: HashSet<u64>,
    /// Turns waiting for one, first come first served.
    waiting: VecDeque<(u64, Spec)>,
    /// When the loaded model was last asked for something.
    used: Option<Instant>,
}

pub struct Host {
    state: Mutex<State>,
    changed: Condvar,
    /// One generation at a time, in the order they were asked for.
    turn: Turnstile,
    load: Box<Load>,
}

/// Why a turn did not get its model.
#[derive(Debug, PartialEq)]
pub enum Refused {
    Cancelled,
    Failed(String),
}

impl Host {
    pub fn new(load: Box<Load>) -> Self {
        Self { state: Mutex::default(), changed: Condvar::new(), turn: Turnstile::default(), load }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Hold `spec`'s model for `conn`'s turn, loading it when it is not the
    /// one in memory. Waits for the turns that hold another, and for those
    /// that asked first. `told` hears about the wait and the load.
    pub fn acquire(
        &self,
        conn: u64,
        spec: &Spec,
        cancel: &AtomicBool,
        told: &(dyn Fn(Value) + Send + Sync),
    ) -> Result<ModelInfo, Refused> {
        let mut s = self.lock();
        s.waiting.push_back((conn, spec.clone()));
        let mut said = false;
        loop {
            if cancel.load(Ordering::SeqCst) {
                s.waiting.retain(|(c, _)| *c != conn);
                self.changed.notify_all();
                return Err(Refused::Cancelled);
            }
            let mine = s.waiting.iter().position(|(c, _)| *c == conn).unwrap_or(0);
            let same = s.loaded.as_ref().is_some_and(|l| l.spec == *spec);
            // A turn that wants the model in memory goes past others that do,
            // but not past one waiting for a different model: that one would
            // never come to its turn.
            let clear = s.waiting.iter().take(mine).all(|(_, w)| w == spec);
            if !s.busy && same && clear {
                s.waiting.remove(mine);
                s.holders.insert(conn);
                s.used = Some(Instant::now());
                self.changed.notify_all();
                return Ok(s.loaded.as_ref().map(|l| l.info.clone()).unwrap_or_default());
            }
            if !s.busy && !same && mine == 0 && s.holders.iter().all(|c| *c == conn) {
                s.busy = true;
                s.holders.clear();
                let old = s.loaded.take();
                drop(s);
                if let Some(old) = old {
                    old.engine.unload_saving();
                }
                told(json!({ "type": "loading", "frac": 0.0 }));
                let done = (self.load)(spec, cancel, &|frac| told(json!({ "type": "loading", "frac": frac })));
                s = self.lock();
                s.busy = false;
                s.waiting.retain(|(c, _)| *c != conn);
                let out = match done {
                    Ok((engine, info)) => {
                        s.loaded = Some(Loaded { spec: spec.clone(), engine, info: info.clone() });
                        s.used = Some(Instant::now());
                        // Given up on as it finished: the model stays for the
                        // next turn, this one does not hold it.
                        if cancel.load(Ordering::SeqCst) {
                            Err(Refused::Cancelled)
                        } else {
                            s.holders.insert(conn);
                            Ok(info)
                        }
                    }
                    Err(_) if cancel.load(Ordering::SeqCst) => Err(Refused::Cancelled),
                    Err(e) => Err(Refused::Failed(e)),
                };
                self.changed.notify_all();
                return out;
            }
            if !said {
                said = true;
                let now = s.loaded.as_ref().map(|l| l.info.name.clone());
                told(json!({ "type": "waiting", "model": now }));
            }
            s = self.changed.wait_timeout(s, Duration::from_millis(100)).unwrap_or_else(|p| p.into_inner()).0;
        }
    }

    /// `conn`'s turn is over, or its connection is.
    pub fn release(&self, conn: u64) {
        let mut s = self.lock();
        s.waiting.retain(|(c, _)| *c != conn);
        if s.holders.remove(&conn) {
            s.used = Some(Instant::now());
        }
        self.changed.notify_all();
    }

    /// The engine `conn`'s turn holds.
    fn engine(&self, conn: u64) -> Option<Engine> {
        let mut s = self.lock();
        if !s.holders.contains(&conn) {
            return None;
        }
        s.used = Some(Instant::now());
        s.loaded.as_ref().map(|l| l.engine.clone())
    }

    /// Let go of a model nothing has used for `idle`, its caches saved.
    fn let_go(&self, idle: Duration) {
        let mut s = self.lock();
        let free = !s.busy && s.holders.is_empty() && s.waiting.is_empty();
        if !free || s.used.is_some_and(|at| at.elapsed() < idle) {
            return;
        }
        let Some(old) = s.loaded.take() else { return };
        s.busy = true;
        drop(s);
        old.engine.unload_saving();
        self.lock().busy = false;
        self.changed.notify_all();
    }

    /// The host ends: its model goes, in use or not, what it has read saved.
    /// What is kept on disk goes, and from now on is written there or not, as
    /// the window's switch has it.
    fn clear_kept(&self) {
        use crate::inference::kvkeep;
        let own = self.lock().loaded.as_ref().map(|l| (l.engine.clone(), l.info.keep_dir.clone().map(PathBuf::from)));
        if let Some((engine, _)) = &own {
            engine.set_keep_disk(kvkeep::disk_on());
        }
        if let Some(root) = kvkeep::store_root() {
            kvkeep::clear_except(&root, own.and_then(|(_, dir)| dir).as_deref());
        }
    }

    fn end(&self) {
        let old = {
            let mut s = self.lock();
            s.busy = true;
            s.loaded.take()
        };
        if let Some(old) = old {
            old.engine.unload_saving();
        }
    }
}

/// Set when the host was asked to end: at a logout, a shutdown, by `kill`.
static ENDING: AtomicBool = AtomicBool::new(false);

#[cfg(unix)]
fn end_on_signals() {
    extern "C" fn ending(_: libc::c_int) {
        ENDING.store(true, Ordering::SeqCst);
    }
    for sig in [libc::SIGTERM, libc::SIGINT] {
        unsafe { libc::signal(sig, ending as *const () as libc::sighandler_t) };
    }
}

#[cfg(not(unix))]
fn end_on_signals() {}

/// Lets one through at a time, in the order they came.
#[derive(Default)]
struct Turnstile {
    line: Mutex<(u64, VecDeque<u64>)>,
    moved: Condvar,
}

struct Through<'a>(&'a Turnstile, u64);

impl Turnstile {
    /// `held` is told, once, of a wait that goes on: another thread's reply
    /// can take minutes.
    fn enter(&self, cancel: &AtomicBool, held: impl FnOnce()) -> Option<Through<'_>> {
        let (since, mut held) = (Instant::now(), Some(held));
        let mut line = self.line.lock().unwrap_or_else(|p| p.into_inner());
        line.0 += 1;
        let me = line.0;
        line.1.push_back(me);
        let pass = Through(self, me);
        while line.1.front() != Some(&me) {
            if cancel.load(Ordering::SeqCst) {
                drop(line);
                return None;
            }
            if since.elapsed() >= WAIT_TOLD {
                if let Some(held) = held.take() {
                    held();
                }
            }
            line = self.moved.wait_timeout(line, Duration::from_millis(50)).unwrap_or_else(|p| p.into_inner()).0;
        }
        Some(pass)
    }
}

impl Drop for Through<'_> {
    fn drop(&mut self) {
        let mut line = self.0.line.lock().unwrap_or_else(|p| p.into_inner());
        line.1.retain(|n| *n != self.1);
        self.0.moved.notify_all();
    }
}

/// One client.
struct Conn {
    id: u64,
    out: Mutex<TcpStream>,
    /// What it asked for that is still going, by request.
    going: Mutex<HashMap<u64, Arc<AtomicBool>>>,
}

impl Conn {
    fn send(&self, v: &Value) {
        let mut line = v.to_string();
        line.push('\n');
        let mut out = self.out.lock().unwrap_or_else(|p| p.into_inner());
        let _ = out.write_all(line.as_bytes());
    }

    fn event(&self, id: u64, event: Value) {
        self.send(&json!({ "id": id, "event": event }));
    }

    fn answer(&self, id: u64, r: Result<Value, String>) {
        self.send(&match r {
            Ok(v) => json!({ "id": id, "ok": v }),
            Err(e) => json!({ "id": id, "err": e }),
        });
    }

    fn start(&self, id: u64) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        self.going.lock().unwrap_or_else(|p| p.into_inner()).insert(id, flag.clone());
        flag
    }

    fn end(&self, id: u64) {
        self.going.lock().unwrap_or_else(|p| p.into_inner()).remove(&id);
    }

    fn cancel(&self, only: Option<u64>) {
        for (id, flag) in self.going.lock().unwrap_or_else(|p| p.into_inner()).iter() {
            if only.is_none_or(|n| n == *id) {
                flag.store(true, Ordering::SeqCst);
            }
        }
    }
}

/// The answer to a turn that was given up on while it waited or loaded.
pub const CANCELLED: &str = "ACQUIRE_CANCELLED";

fn serve(host: Arc<Host>, stream: TcpStream, id: u64, token: &str) {
    let Ok(out) = stream.try_clone() else { return };
    let _ = stream.set_nodelay(true);
    let conn = Arc::new(Conn { id, out: Mutex::new(out), going: Mutex::default() });
    let mut greeted = false;
    for line in BufReader::new(&stream).lines() {
        let Ok(line) = line else { break };
        let Ok(msg) = serde_json::from_str::<Value>(&line) else { break };
        let req = msg["id"].as_u64().unwrap_or(0);
        let op = msg["op"].as_str().unwrap_or("");
        if !greeted {
            // Anything on this machine can reach the port; only this user can
            // read the token.
            if op != "hello" || msg["token"].as_str() != Some(token) {
                break;
            }
            greeted = true;
            if let Some(lang) = msg["lang"].as_str() {
                crate::agent::set_lang(lang);
            }
            conn.answer(req, Ok(json!({ "pid": std::process::id() })));
            continue;
        }
        match op {
            "acquire" => {
                let spec: Spec = match serde_json::from_value(msg["spec"].clone()) {
                    Ok(s) => s,
                    Err(e) => {
                        conn.answer(req, Err(e.to_string()));
                        continue;
                    }
                };
                let (host, conn, flag) = (host.clone(), conn.clone(), conn.start(req));
                std::thread::spawn(move || {
                    let r = host.acquire(conn.id, &spec, &flag, &|ev| conn.event(req, ev));
                    conn.end(req);
                    conn.answer(
                        req,
                        match r {
                            Ok(info) => serde_json::to_value(info).map_err(|e| e.to_string()),
                            Err(Refused::Cancelled) => Err(CANCELLED.into()),
                            Err(Refused::Failed(e)) => Err(e),
                        },
                    );
                });
            }
            "generate" => {
                let (host, conn, flag) = (host.clone(), conn.clone(), conn.start(req));
                let request = msg["request"].clone();
                std::thread::spawn(move || {
                    let r = generate(&host, &conn, req, request, flag);
                    conn.end(req);
                    conn.answer(req, r.map(|_| Value::Null));
                });
            }
            "cancel" => {
                conn.cancel(msg["target"].as_u64());
                conn.answer(req, Ok(Value::Null));
            }
            "release" => {
                host.release(conn.id);
                conn.answer(req, Ok(Value::Null));
            }
            "forget" => {
                let tags: Vec<String> = serde_json::from_value(msg["tags"].clone()).unwrap_or_default();
                forget(&host, &tags);
                conn.answer(req, Ok(Value::Null));
            }
            _ => conn.answer(req, Err(format!("unknown op: {op}"))),
        }
    }
    conn.cancel(None);
    host.release(conn.id);
    let _ = stream.shutdown(Shutdown::Both);
}

fn generate(host: &Host, conn: &Arc<Conn>, req: u64, request: Value, cancel: Arc<AtomicBool>) -> Result<(), String> {
    let request: GenRequest = serde_json::from_value(request).map_err(|e| e.to_string())?;
    let engine = host.engine(conn.id).ok_or_else(|| trf!("没有加载模型", "no model is loaded"))?;
    let held = || conn.event(req, json!({ "type": "held" }));
    let Some(_mine) = host.turn.enter(&cancel, held) else { return Ok(()) };
    let to = conn.clone();
    let sink = tauri::ipc::Channel::new(move |body: tauri::ipc::InvokeResponseBody| {
        if let tauri::ipc::InvokeResponseBody::Json(s) = body {
            if let Ok(ev) = serde_json::from_str::<Value>(&s) {
                to.event(req, ev);
            }
        }
        Ok(())
    });
    tauri::async_runtime::block_on(engine.generate(request, sink, cancel)).map_err(|e| e.to_string())
}

/// These conversations are gone: so is what is kept of them, in the loaded
/// engine and on disk.
fn forget(host: &Host, tags: &[String]) {
    let (engine, dir) = {
        let s = host.lock();
        match &s.loaded {
            Some(l) => (Some(l.engine.clone()), l.info.keep_dir.clone().map(PathBuf::from)),
            None => (None, None),
        }
    };
    if let Some(engine) = engine {
        engine.forget_kept(tags);
    }
    if let Some(root) = crate::inference::kvkeep::store_root() {
        crate::inference::kvkeep::forget_on_disk_except(&root, tags, dir.as_deref());
    }
}

/// Load a chat model the way the app does.
fn load_chat(spec: &Spec, cancel: &AtomicBool, told: &(dyn Fn(f32) + Send + Sync)) -> Result<(Engine, ModelInfo), String> {
    if spec.path == "mock" {
        let info = mock::mock_info(spec.n_ctx);
        return Ok((Arc::new(mock::MockBackend::new("mock")), info));
    }
    let path = Path::new(&spec.path);
    if !path.exists() {
        return Err(trf!("模型文件不在了:{}", "the model is no longer there: {}", spec.path));
    }
    room_for(path)?;
    let is_mlx = mlx::is_mlx_dir(path);
    if !is_mlx && crate::inference::gguf_layout::needs_rewrite(path) {
        crate::inference::gguf_layout::rewrite(path, told)
            .map_err(|e| trf!("无法改写模型文件:{e:#}", "could not rewrite the model file: {e:#}"))?;
    }
    let auto = !matches!(spec.n_ctx, Some(n) if n > 0);
    let key = auto
        .then(|| {
            let (engine, gpu) = if is_mlx { ("mlx", None) } else { ("llama", spec.gpu_layers) };
            crate::inference::autoctx::Key::new(&spec.path, engine, gpu, spec.speculative)
        })
        .flatten();
    let known = key.as_ref().and_then(crate::inference::autoctx::recall);
    let far = Arc::new(Mutex::new(0f32));
    let done = Arc::new(AtomicBool::new(false));
    // The engines take a callback they may keep; this one's caller does not
    // outlive the load, so how far it is goes through a cell.
    let loaded = std::thread::scope(|scope| {
        let (far2, done2) = (far.clone(), done.clone());
        scope.spawn(move || {
            let mut last = 0.0;
            crate::inference::LOAD_CANCELLED.store(false, Ordering::SeqCst);
            while !done2.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(100));
                let now = *far2.lock().unwrap();
                if now > last {
                    last = now;
                    told(now);
                }
                if cancel.load(Ordering::SeqCst) && !crate::inference::load_cancelled() {
                    crate::inference::LOAD_CANCELLED.store(true, Ordering::SeqCst);
                    crate::inference::kill_sidecars_except(&[]);
                }
            }
        });
        *crate::inference::LOAD_BEFORE.lock().unwrap() = Some(Vec::new());
        let at = far.clone();
        let report = move |f: f32| {
            let mut far = at.lock().unwrap();
            if f > *far {
                *far = f.min(0.99);
            }
        };
        let r: Result<(Engine, ModelInfo), String> = if is_mlx {
            mlx::MlxEngine::load(&spec.path, spec.n_ctx, known, spec.speculative, report)
                .map(|(e, i)| (Arc::new(e) as Engine, i))
                .map_err(|e| format!("{e:#}"))
        } else {
            LlamaSidecar::load(&spec.path, spec.gpu_layers, spec.n_ctx, known.map(|f| f.n_ctx), spec.speculative, report)
                .map(|(e, i)| (Arc::new(e) as Engine, i))
                .map_err(|e| format!("{e:#}"))
        };
        done.store(true, Ordering::SeqCst);
        *crate::inference::LOAD_BEFORE.lock().unwrap() = None;
        r
    });
    if cancel.load(Ordering::SeqCst) && loaded.is_err() {
        crate::inference::llama::clear_load_marker();
        return Err(CANCELLED.into());
    }
    let (engine, mut info) = loaded.inspect_err(|e| {
        crate::errlog::append_error("model-load", &format!("path: {}\n{e}", spec.path));
    })?;
    if let Some(key) = key {
        crate::inference::autoctx::settle(&key, info.ctx_fit, info.n_ctx_train);
    }
    info.backend = engine.name().to_string();
    super::models::remember(&info);
    Ok((engine, info))
}

/// Refuse a load that would not fit beside a model Chaty's own window has in
/// memory: two at once can take the whole machine down.
fn room_for(path: &Path) -> Result<(), String> {
    let Some(need) = crate::commands::model_disk_mb(path) else { return Ok(()) };
    let Some(other) = other_engine() else { return Ok(()) };
    let mut sys = sysinfo::System::new();
    sys.refresh_memory();
    let free = crate::gpu::reclaimable_memory().unwrap_or_else(|| sys.available_memory()) / (1024 * 1024);
    if need < free {
        return Ok(());
    }
    let gb = |mb: u64| format!("{:.1}", mb as f64 / 1024.0);
    Err(trf!(
        "内存不够再加载一个模型:它需要约 {} GB,现在只有 {} GB 可用,而 Chaty 窗口里还开着一个模型({other})。请先在 Chaty 里弹出它,再试一次。",
        "Not enough memory for a second model: it needs about {} GB and {} GB is free, while the Chaty window has a model loaded ({other}). Eject it in Chaty, then try again.",
        gb(need),
        gb(free)
    ))
}

/// A chat engine running that is not this process's.
fn other_engine() -> Option<String> {
    let mut sys = sysinfo::System::new();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    let me = sysinfo::Pid::from_u32(std::process::id());
    sys.processes().values().find_map(|p| {
        let name = p.name().to_string_lossy().to_lowercase();
        let engine = name.starts_with("chaty-llama") || name.starts_with("chaty-mlx");
        (engine && p.parent() != Some(me) && p.memory() > 512 * 1024 * 1024).then(|| name.trim_end_matches(".exe").to_string())
    })
}

fn random_token() -> String {
    use ring::rand::SecureRandom;
    let mut b = [0u8; 32];
    let _ = ring::rand::SystemRandom::new().fill(&mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// `chaty-headless engine-host`: run until nobody has used it for a while.
/// Another already running: end at once, that one is the host.
pub fn run(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let lock = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(lock_file(dir))?;
    if lock.try_lock().is_err() {
        return Ok(());
    }
    crate::inference::kvkeep::set_store_dir(Some(super::store()));
    let mut switched = crate::commands::keep_disk_changed();
    crate::commands::load_keep_disk();
    let _ = crate::inference::llama::apply_gpu_crash_guard();
    let host = Arc::new(Host::new(Box::new(load_chat)));
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    let token = random_token();
    let address = Address { port: listener.local_addr()?.port(), token: token.clone(), pid: std::process::id() };
    super::write_private(&address_file(dir), &serde_json::to_vec(&address)?)?;

    let open = Arc::new(AtomicU64::new(0));
    let (host2, open2) = (host.clone(), open.clone());
    std::thread::spawn(move || {
        for (n, stream) in listener.incoming().flatten().enumerate() {
            let (host, open, token) = (host2.clone(), open2.clone(), token.clone());
            open.fetch_add(1, Ordering::SeqCst);
            std::thread::spawn(move || {
                serve(host, stream, n as u64 + 1, &token);
                open.fetch_sub(1, Ordering::SeqCst);
            });
        }
    });

    end_on_signals();
    let mut alone = Instant::now();
    loop {
        std::thread::sleep(Duration::from_millis(200));
        if ENDING.load(Ordering::SeqCst) {
            break;
        }
        if open.load(Ordering::SeqCst) > 0 {
            alone = Instant::now();
        }
        host.let_go(KEEP_LOADED);
        let now = crate::commands::keep_disk_changed();
        if now != switched {
            switched = now;
            crate::commands::load_keep_disk();
            host.clear_kept();
        }
        if alone.elapsed() >= LINGER {
            break;
        }
    }
    // Not reachable from here on: a client that finds no file starts another
    // host, which gets the lock once this one has saved and gone.
    let _ = std::fs::remove_file(address_file(dir));
    host.end();
    drop(lock);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::channel;

    fn host() -> (Arc<Host>, Arc<Mutex<Vec<String>>>) {
        let loads: Arc<Mutex<Vec<String>>> = Arc::default();
        let log = loads.clone();
        let h = Host::new(Box::new(move |spec, _, _| {
            log.lock().unwrap().push(spec.path.clone());
            if spec.path == "broken" {
                return Err("will not load".into());
            }
            let info = ModelInfo { name: spec.path.clone(), ..Default::default() };
            Ok((Arc::new(mock::MockBackend::new("mock")) as Engine, info))
        }));
        (Arc::new(h), loads)
    }

    fn spec(path: &str) -> Spec {
        Spec { path: path.into(), ..Default::default() }
    }

    fn quiet(_: Value) {}

    #[test]
    fn what_is_kept_goes_when_the_window_clears_it() {
        use crate::inference::kvkeep;
        let base = std::env::temp_dir().join(format!("chaty-acp-clear-{}", std::process::id()));
        let root = base.join(kvkeep::ACP_STORE);
        std::fs::create_dir_all(root.join("model")).unwrap();
        std::fs::write(root.join("model/a.kv"), b"kept").unwrap();
        kvkeep::set_store_dir(Some(root.clone()));
        let (h, _) = host();
        h.clear_kept();
        kvkeep::set_store_dir(None);
        assert_eq!(kvkeep::usage(&root), 0);
        assert!(!running(&base), "no lock, no host");
        let lock = std::fs::File::create(lock_file(&base)).unwrap();
        lock.try_lock().unwrap();
        assert!(running(&base));
        drop(lock);
        assert!(!running(&base));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn turns_on_one_model_share_it_and_another_model_waits() {
        let (h, loads) = host();
        let go = AtomicBool::new(false);
        h.acquire(1, &spec("a"), &go, &quiet).unwrap();
        h.acquire(2, &spec("a"), &go, &quiet).unwrap();
        assert_eq!(*loads.lock().unwrap(), ["a"], "loaded once for both");
        let (tx, rx) = channel();
        let h2 = h.clone();
        let t = std::thread::spawn(move || {
            let go = AtomicBool::new(false);
            let told = tx.clone();
            let r = h2.acquire(3, &spec("b"), &go, &move |ev| {
                let _ = told.send(ev["type"].as_str().unwrap_or("").to_string());
            });
            let _ = tx.send("done".into());
            r.map(|i| i.name)
        });
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), "waiting");
        h.release(1);
        std::thread::sleep(Duration::from_millis(250));
        assert_eq!(*loads.lock().unwrap(), ["a"], "one turn still has it");
        // A turn that asks for the loaded model now is behind the one that
        // waits for another.
        let h3 = h.clone();
        let late = std::thread::spawn(move || h3.acquire(4, &spec("a"), &AtomicBool::new(false), &quiet).map(|i| i.name));
        std::thread::sleep(Duration::from_millis(250));
        h.release(2);
        assert_eq!(t.join().unwrap().unwrap(), "b");
        assert_eq!(*loads.lock().unwrap(), ["a", "b"]);
        h.release(3);
        assert_eq!(late.join().unwrap().unwrap(), "a");
        assert_eq!(*loads.lock().unwrap(), ["a", "b", "a"]);
    }

    #[test]
    fn a_wait_given_up_on_leaves_the_line() {
        let (h, loads) = host();
        h.acquire(1, &spec("a"), &AtomicBool::new(false), &quiet).unwrap();
        let go = Arc::new(AtomicBool::new(false));
        let (h2, go2) = (h.clone(), go.clone());
        let t = std::thread::spawn(move || h2.acquire(2, &spec("b"), &go2, &quiet).map(|_| ()));
        std::thread::sleep(Duration::from_millis(150));
        go.store(true, Ordering::SeqCst);
        assert_eq!(t.join().unwrap(), Err(Refused::Cancelled));
        // The model stays with the turn that has it, and is free to others.
        h.acquire(3, &spec("a"), &AtomicBool::new(false), &quiet).unwrap();
        assert_eq!(*loads.lock().unwrap(), ["a"]);
    }

    #[test]
    fn a_model_that_will_not_load_does_not_hold_up_the_next() {
        let (h, loads) = host();
        let go = AtomicBool::new(false);
        assert_eq!(h.acquire(1, &spec("broken"), &go, &quiet).map(|_| ()), Err(Refused::Failed("will not load".into())));
        h.acquire(1, &spec("a"), &go, &quiet).unwrap();
        assert_eq!(*loads.lock().unwrap(), ["broken", "a"]);
        // The turn that has one may ask for another itself.
        h.acquire(1, &spec("b"), &go, &quiet).unwrap();
        assert!(h.engine(1).is_some() && h.engine(2).is_none());
        h.release(1);
        h.let_go(Duration::from_secs(60));
        assert!(h.lock().loaded.is_some(), "used just now");
        h.let_go(Duration::ZERO);
        assert!(h.lock().loaded.is_none());
    }

    #[test]
    fn generations_go_one_at_a_time_in_order() {
        let t = Arc::new(Turnstile::default());
        let go = AtomicBool::new(false);
        let first = t.enter(&go, || {}).unwrap();
        let order: Arc<Mutex<Vec<u32>>> = Arc::default();
        let mut waiting = Vec::new();
        for n in 1..=3u32 {
            let (t, order) = (t.clone(), order.clone());
            waiting.push(std::thread::spawn(move || {
                // The second is given up on while it waits.
                let quit = AtomicBool::new(n == 2);
                if t.enter(&quit, || {}).is_some() {
                    order.lock().unwrap().push(n);
                }
            }));
            std::thread::sleep(Duration::from_millis(80));
        }
        assert!(order.lock().unwrap().is_empty());
        drop(first);
        for w in waiting {
            w.join().unwrap();
        }
        assert_eq!(*order.lock().unwrap(), [1, 3]);
    }

    #[test]
    fn only_a_client_with_the_token_is_answered() {
        let (h, _) = host();
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for (n, s) in listener.incoming().flatten().enumerate() {
                let h = h.clone();
                std::thread::spawn(move || serve(h, s, n as u64, "secret"));
            }
        });
        let say = |lines: &[Value]| {
            let mut s = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
            for l in lines {
                let _ = s.write_all(format!("{l}\n").as_bytes());
            }
            let mut first = String::new();
            let _ = BufReader::new(&s).read_line(&mut first);
            first
        };
        assert_eq!(say(&[json!({ "id": 1, "op": "acquire", "spec": { "path": "a" } })]), "");
        assert_eq!(say(&[json!({ "id": 1, "op": "hello", "token": "guess" })]), "");
        assert!(say(&[json!({ "id": 1, "op": "hello", "token": "secret" })]).contains("\"ok\""));
    }
}
