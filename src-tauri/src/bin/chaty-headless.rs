//! chaty-headless — stdio JSON-lines server exposing the REAL Coder tool layer
//! (agent.rs) plus the inference engines, so ChatyCoder-Bench can drive the
//! production agent loop (src/lib/agentLoop.ts) outside the Tauri app.
//!
//! Protocol (one JSON object per line, both directions):
//!   → {"id":1,"cmd":"load_model","args":{"path":"…","nCtx":16384}}
//!   ← {"id":1,"type":"result","result":{…ModelInfo…}}
//!   → {"id":2,"cmd":"generate","args":{"request":{…GenRequest…}}}
//!   ← {"id":2,"type":"event","event":{"type":"token","text":"…"}}   (× many)
//!   ← {"id":2,"type":"result","result":null}
//!   ← {"id":N,"type":"error","message":"…"}   (command failed — the message
//!      is the same string a Tauri command rejection would carry, so markers
//!      like NEED_DIR_GRANT survive verbatim)
//!
//! Arg keys accept both snake_case and camelCase (the runner's mockIPC bridge
//! forwards exactly what ipc.ts sends, which is camelCase).

use std::io::{BufRead, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use serde_json::{json, Value};

use chaty_lib::agent as ag;
use chaty_lib::inference::{llama_sidecar::LlamaSidecar, mlx::MlxEngine, mock::MockBackend};
use chaty_lib::inference::{GenRequest, InferenceBackend, ModelInfo};
use chaty_lib::toolserver::{arg, b_arg, call, req_s, res, u_arg};

type Engine = Arc<dyn InferenceBackend>;

static ENGINE: OnceLock<Mutex<Option<Engine>>> = OnceLock::new();
static CANCEL: OnceLock<Mutex<Arc<AtomicBool>>> = OnceLock::new();

fn engine_slot() -> &'static Mutex<Option<Engine>> {
    ENGINE.get_or_init(|| Mutex::new(None))
}

fn cancel_slot() -> &'static Mutex<Arc<AtomicBool>> {
    CANCEL.get_or_init(|| Mutex::new(Arc::new(AtomicBool::new(false))))
}

/// Line-atomic stdout emit (stdout to a pipe is block-buffered — flush).
fn emit(v: Value) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{}", v);
    let _ = out.flush();
}

fn reply(id: u64, r: Result<Value, String>) {
    match r {
        Ok(result) => emit(json!({"id": id, "type": "result", "result": result})),
        Err(message) => emit(json!({"id": id, "type": "error", "message": message})),
    }
}

fn load_engine(path: &str, n_ctx: Option<u32>, speculative: bool) -> Result<ModelInfo, String> {
    // As the app does: the model in place goes first, what it keeps saved —
    // the same model loaded again reads it back.
    let old = engine_slot().lock().unwrap().take();
    if let Some(old) = old {
        old.unload_saving();
    }
    let (engine, info): (Engine, ModelInfo) = if path == "mock" {
        let e = MockBackend::new("mock");
        let info = chaty_lib::inference::mock::mock_info(n_ctx);
        (Arc::new(e), info)
    } else if Path::new(path).join("config.json").is_file() {
        let (e, info) = MlxEngine::load(path, n_ctx, None, speculative, |_| {}).map_err(|e| e.to_string())?;
        (Arc::new(e), info)
    } else {
        // The app's own path: llama.cpp in its sidecar (`cargo build --bin chaty-llama`).
        let (e, info) = LlamaSidecar::load(path, None, n_ctx, None, speculative, |_| {}).map_err(|e| format!("{e:#}"))?;
        (Arc::new(e), info)
    };
    engine_slot().lock().unwrap().replace(engine);
    Ok(info)
}

async fn dispatch(cmd: &str, args: Value, id: u64) {
    let r: Result<Value, String> = match cmd {
        "load_model" => {
            let path = req_s(&args, "path");
            let n_ctx = u_arg(&args, "n_ctx").map(|v| v as u32);
            // Mirrors the Tauri command: absent means the setting's default,
            // which is off.
            let speculative = b_arg(&args, "speculative").unwrap_or(false);
            match path {
                Ok(p) => res(load_engine(&p, n_ctx, speculative)),
                Err(e) => Err(e),
            }
        }
        // As the app's: the engine goes, and with `save` what it keeps goes to
        // CHATY_KEEP_DIR first.
        "eject_model" => {
            let save = b_arg(&args, "save").unwrap_or(false);
            let old = engine_slot().lock().unwrap().take();
            if let Some(old) = old {
                let _ = tokio::task::spawn_blocking(move || if save { old.unload_saving() } else { old.unload() }).await;
            }
            Ok(json!(null))
        }
        // As Settings → Model → Cache: whether the loaded engine keeps on
        // disk; off, what it has there goes.
        "keep_disk" => match b_arg(&args, "on") {
            Some(on) => {
                chaty_lib::inference::kvkeep::set_disk_on(on);
                if let Some(e) = engine_slot().lock().unwrap().clone() {
                    e.set_keep_disk(on);
                }
                Ok(json!(null))
            }
            None => Err("missing arg: on".into()),
        },
        // The same request, the reply not wanted (see commands::prime_opening).
        "generate" | "prime_opening" => {
            let engine = engine_slot().lock().unwrap().clone();
            let Some(engine) = engine else {
                reply(id, Err("no model loaded".into()));
                return;
            };
            let req: GenRequest = match arg(&args, "request")
                .cloned()
                .ok_or_else(|| "missing arg: request".to_string())
                .and_then(|v| serde_json::from_value(v).map_err(|e| e.to_string()))
            {
                Ok(r) => r,
                Err(e) => {
                    reply(id, Err(e));
                    return;
                }
            };
            let cancel = Arc::new(AtomicBool::new(false));
            *cancel_slot().lock().unwrap() = cancel.clone();
            chaty_lib::inference::THINK_SKIP.store(false, Ordering::SeqCst);
            let sink = tauri::ipc::Channel::new(move |body: tauri::ipc::InvokeResponseBody| {
                if let tauri::ipc::InvokeResponseBody::Json(s) = body {
                    if let Ok(ev) = serde_json::from_str::<Value>(&s) {
                        emit(json!({"id": id, "type": "event", "event": ev}));
                    }
                }
                Ok(())
            });
            match engine.generate(req, sink, cancel).await {
                Ok(()) => Ok(Value::Null),
                Err(e) => Err(e.to_string()),
            }
        }
        "cancel_generation" => {
            cancel_slot().lock().unwrap().store(true, Ordering::SeqCst);
            Ok(Value::Null)
        }
        "skip_thinking" => {
            chaty_lib::inference::THINK_SKIP.store(true, Ordering::SeqCst);
            Ok(Value::Null)
        }

        _ => call(cmd, &args).await,
    };
    reply(id, r);
}

fn main() {
    // An editor's agent, its sessions and their engine host (acp) are this
    // program too.
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Some(code) = chaty_lib::acp::main(&args) {
        std::process::exit(code);
    }
    #[cfg(unix)]
    ag::install_termination_cleanup();
    // Reap headless Chromes left by SIGKILLed bench runs before this one
    // launches its own (a live sibling's browser is skipped by pid check).
    chaty_lib::browser::sweep_orphan_browsers();
    // Bench hook: point the automation browser at a real profile so a harness
    // can drive a signed-in site the way the app does. The app sets this from
    // its own data dir; headless otherwise runs on a throwaway profile.
    // Where the engines save what they keep (the app uses its cache folder).
    if let Ok(dir) = std::env::var("CHATY_KEEP_DIR") {
        chaty_lib::inference::kvkeep::set_store_dir(Some(std::path::PathBuf::from(dir)));
    }
    if let Ok(dir) = std::env::var("CHATY_BROWSER_PROFILE") {
        chaty_lib::browser::set_profile_dir(std::path::PathBuf::from(dir));
    }
    // Bench A/B hook: flip hashline anchors on from the environment so the
    // whole session (read_file prefixes + edit_lines) runs in anchor mode.
    if std::env::var("CHATY_EDIT_ANCHORS").map(|v| v == "1").unwrap_or(false) {
        ag::agent_set_edit_anchors(true);
    }
    let stdin = std::io::stdin();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let Ok(msg) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let id = msg.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
        let cmd = msg
            .get("cmd")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let args = msg.get("args").cloned().unwrap_or_else(|| json!({}));
        // Every command runs on the async runtime so cancel_generation can be
        // handled while a generate is streaming.
        tauri::async_runtime::spawn(async move {
            dispatch(&cmd, args, id).await;
        });
    }
    // stdin closed — the run is over. Rust never drops a `static`, so without
    // this the model's Metal buffers are still alive when llama.cpp's own
    // static destructors run, and its residency-set collection aborts the
    // process on an assertion instead of exiting.
    if let Some(engine) = engine_slot().lock().unwrap().take() {
        engine.unload();
    }
}
