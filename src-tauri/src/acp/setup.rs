//! `chaty-headless acp --setup`: choose or download a model in a terminal.
//! What it offers and says is the script's (src/acp/setup.ts).

use std::io::{BufRead, Write};
use std::sync::mpsc::{channel, Sender};
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;

use super::js::{self, Msg, Outside};
use crate::toolserver::{arg, ok, req_s, res};

/// A chat model is there to work with.
pub fn ready() -> bool {
    crate::commands::list_models_in(super::settings::read().roots()).iter().any(|m| m.kind == "chat" && m.missing.is_empty())
}

/// What to do when there is none.
pub fn needed() -> String {
    trf!(
        "还没有对话模型。在 Chaty 的模型商店里下载一个,或运行这个 agent 的设置来下载推荐的模型。",
        "No chat model is installed yet. Download one in Chaty's model store, or run this agent's setup to get a recommended one."
    )
}

struct Terminal;

impl Outside for Terminal {
    fn call(self: Arc<Self>, id: u64, cmd: String, args: Value, tx: Sender<Msg>) {
        tauri::async_runtime::spawn(async move {
            let r = command(&cmd, &args, id, &tx).await;
            let _ = tx.send(Msg::Done(id, r));
        });
    }

    fn say(&self, text: String) {
        let mut out = std::io::stdout().lock();
        let _ = out.write_all(text.as_bytes());
        let _ = out.flush();
    }
}

async fn command(cmd: &str, args: &Value, id: u64, tx: &Sender<Msg>) -> Result<Value, String> {
    let text = |k: &str| arg(args, k).and_then(Value::as_str).map(str::to_string);
    match cmd {
        "acp_settings" => res(Ok::<_, String>(super::settings::read())),
        "acp_models" => ok(super::models::installed(super::settings::read().roots())),
        "get_hardware_info" => ok(crate::gpu::hardware()),
        "hf_model_detail" => res(crate::download::hf_model_detail(req_s(args, "repo")?, req_s(args, "format")?, text("endpoint")).await),
        "download_model" => {
            let models = crate::commands::models_download_dir_standalone()?;
            let (url, file) = (req_s(args, "url")?, req_s(args, "filename")?);
            res(crate::download::download_model_into(&models, &url, &file, text("subdir").as_deref(), &told(id, tx)).await)
        }
        "download_mlx_repo" => {
            let models = crate::commands::models_download_dir_standalone()?;
            res(crate::download::download_mlx_repo_into(&models, req_s(args, "repo")?, text("endpoint"), told(id, tx)).await)
        }
        // The window's Dock icon.
        _ => Ok(Value::Null),
    }
}

/// A download's progress, for the script.
fn told(id: u64, tx: &Sender<Msg>) -> tauri::ipc::Channel<crate::download::DownloadProgress> {
    let tx = tx.clone();
    tauri::ipc::Channel::new(move |body: tauri::ipc::InvokeResponseBody| {
        if let tauri::ipc::InvokeResponseBody::Json(s) = body {
            if let Ok(ev) = serde_json::from_str(&s) {
                let _ = tx.send(Msg::Event(id, ev));
            }
        }
        Ok(())
    })
}

/// Ctrl-C, or the terminal closed: a download under way takes what it has
/// fetched away before the program ends.
async fn interrupted() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let (Ok(mut hup), Ok(mut term)) = (signal(SignalKind::hangup()), signal(SignalKind::terminate())) else {
            let _ = tokio::signal::ctrl_c().await;
            return;
        };
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = hup.recv() => {}
            _ = term.recv() => {}
        }
    }
    #[cfg(not(unix))]
    let _ = tokio::signal::ctrl_c().await;
}

pub fn run() -> i32 {
    tauri::async_runtime::spawn(async {
        interrupted().await;
        crate::download::cancel_all();
        tokio::time::sleep(Duration::from_millis(800)).await;
        std::process::exit(130);
    });
    let (tx, rx) = channel();
    let to = tx.clone();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            if to.send(Msg::Line(Value::String(line).to_string())).is_err() {
                return;
            }
        }
        let _ = to.send(Msg::Closed);
    });
    let done = std::thread::Builder::new()
        .stack_size(js::THREAD_STACK)
        .spawn(move || js::run(Arc::new(Terminal), "setup", tx, rx, Duration::from_secs(1)))
        .map(|t| t.join());
    if let Ok(Ok(Err(e))) = done {
        eprintln!("chaty setup: {e}");
        return 1;
    }
    if ready() {
        0
    } else {
        println!("\n{}", needed());
        1
    }
}
