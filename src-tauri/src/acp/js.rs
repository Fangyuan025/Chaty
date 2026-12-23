//! The agent loop, run without a web view.
//!
//! What Chaty's window runs — the loop, its prompts, the tool calls' formats —
//! is TypeScript. Built into one script (src/acp, scripts/build-acp.mjs), it
//! runs here in QuickJS, so an editor's session behaves as Code mode does and
//! there is no second loop to keep in step.
//!
//! The script asks for things by name (`call`), as the window asks Tauri, and
//! hears back on this thread, one message at a time.

use std::collections::VecDeque;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::Arc;
use std::time::{Duration, Instant};

use rquickjs::{CatchResultExt, Context, Ctx, Function, Object, Runtime};
use serde_json::Value;

include!(concat!(env!("OUT_DIR"), "/acp_agent.rs"));

/// The script's stack: the loop's parsers recurse, and QuickJS keeps its own
/// count of it.
const JS_STACK: usize = 8 << 20;
pub const THREAD_STACK: usize = 16 << 20;

pub enum Msg {
    /// A line for the script: a JSON-RPC message, or a word of the front's.
    Line(String),
    /// Something `call` asked for goes on, or is done.
    Event(u64, Value),
    Done(u64, Result<Value, String>),
    /// Nothing more will be said: wind down.
    Closed,
}

/// What the script reaches outside itself through.
pub trait Outside: Send + Sync + 'static {
    /// Do `cmd`, answering with `Msg::Done` and, on the way, `Msg::Event`.
    fn call(self: Arc<Self>, id: u64, cmd: String, args: Value, tx: Sender<Msg>);
    /// A line of the script's, for whoever this process talks to.
    fn say(&self, line: String);
}

/// Run the script until it says it is done, or for `grace` after `Closed`.
/// `mode` tells it what it is run for.
pub fn run(outside: Arc<impl Outside>, mode: &str, tx: Sender<Msg>, rx: Receiver<Msg>, grace: Duration) -> Result<(), String> {
    if AGENT.is_empty() {
        return Err("this build has no agent in it (npm run build:acp)".into());
    }
    let rt = Runtime::new().map_err(|e| e.to_string())?;
    rt.set_max_stack_size(JS_STACK);
    let ctx = Context::full(&rt).map_err(|e| e.to_string())?;
    let started = Instant::now();
    let left = Arc::new(std::sync::atomic::AtomicBool::new(false));
    ctx.with(|ctx| -> Result<(), String> {
        let host = Object::new(ctx.clone()).map_err(|e| e.to_string())?;
        let set = |r: rquickjs::Result<()>| r.map_err(|e| e.to_string());
        let (o, t) = (outside.clone(), tx.clone());
        set(host.set(
            "call",
            Function::new(ctx.clone(), move |id: f64, cmd: String, args: String| {
                let args = serde_json::from_str(&args).unwrap_or(Value::Null);
                o.clone().call(id as u64, cmd, args, t.clone());
            }),
        ))?;
        let o = outside.clone();
        set(host.set("say", Function::new(ctx.clone(), move |line: String| o.say(line))))?;
        set(host.set("log", Function::new(ctx.clone(), |line: String| eprintln!("{line}"))))?;
        set(host.set("now", Function::new(ctx.clone(), move || started.elapsed().as_secs_f64() * 1000.0)))?;
        let l = left.clone();
        set(host.set("exit", Function::new(ctx.clone(), move || l.store(true, std::sync::atomic::Ordering::SeqCst))))?;
        set(host.set("mode", mode))?;
        set(host.set("os", if cfg!(windows) { "windows" } else if cfg!(target_os = "macos") { "macos" } else { "linux" }))?;
        set(ctx.globals().set("__host", host))?;
        ctx.eval::<(), _>(AGENT).catch(&ctx).map_err(|e| e.to_string())
    })?;

    let mut queue: VecDeque<Msg> = VecDeque::new();
    let mut deadline: Option<Instant> = None;
    loop {
        drain(&ctx);
        if left.load(std::sync::atomic::Ordering::SeqCst) || deadline.is_some_and(|d| Instant::now() >= d) {
            return Ok(());
        }
        if queue.is_empty() {
            let wait = ctx.with(|ctx| next_timer(&ctx)).map_or(Duration::from_millis(500), |ms| Duration::from_secs_f64((ms / 1000.0).clamp(0.0, 0.5)));
            match rx.recv_timeout(wait) {
                Ok(m) => queue.push_back(m),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return Ok(()),
            }
        }
        while let Ok(m) = rx.try_recv() {
            queue.push_back(m);
        }
        if let Some(m) = queue.pop_front() {
            let m = merged(m, &mut queue);
            if matches!(m, Msg::Closed) {
                deadline = Some(Instant::now() + grace);
            }
            ctx.with(|ctx| deliver(&ctx, m));
        }
        ctx.with(|ctx| call_script(&ctx, "timers", ()));
    }
}

/// The words of one reply that came while the script was busy, as one event:
/// it reads the reply as far as it has come, however many pieces that is.
fn merged(m: Msg, queue: &mut VecDeque<Msg>) -> Msg {
    let Msg::Event(id, mut ev) = m else { return m };
    if ev["type"] != "token" {
        return Msg::Event(id, ev);
    }
    let mut text = ev["text"].as_str().unwrap_or("").to_string();
    while let Some(Msg::Event(next, more)) = queue.front() {
        if *next != id || more["type"] != "token" {
            break;
        }
        text.push_str(more["text"].as_str().unwrap_or(""));
        queue.pop_front();
    }
    ev["text"] = Value::String(text);
    Msg::Event(id, ev)
}

fn deliver(ctx: &Ctx<'_>, m: Msg) {
    match m {
        Msg::Line(line) => call_script(ctx, "line", (line,)),
        Msg::Event(id, ev) => call_script(ctx, "event", (id as f64, ev.to_string())),
        Msg::Done(id, Ok(v)) => call_script(ctx, "done", (id as f64, true, v.to_string())),
        Msg::Done(id, Err(e)) => call_script(ctx, "done", (id as f64, false, e)),
        Msg::Closed => call_script(ctx, "closed", ()),
    }
}

/// Call one of the functions the script left for this (`globalThis.__agent`).
fn call_script<'js, A: rquickjs::function::IntoArgs<'js>>(ctx: &Ctx<'js>, name: &str, args: A) {
    let r = ctx
        .globals()
        .get::<_, Object>("__agent")
        .and_then(|a| a.get::<_, Function>(name))
        .and_then(|f| f.call::<A, ()>(args));
    if let Err(e) = r.catch(ctx) {
        eprintln!("[agent] {name}: {e}");
    }
}

fn next_timer(ctx: &Ctx<'_>) -> Option<f64> {
    let next: Function = ctx.globals().get::<_, Object>("__agent").ok()?.get("nextTimer").ok()?;
    let ms: f64 = next.call(()).ok()?;
    (ms >= 0.0).then_some(ms)
}

/// Run what the script's promises have waiting.
fn drain(ctx: &Context) {
    // One that throws stops the run there; those behind it go on.
    while let Err(e) = ctx.with(|ctx| ctx.drain_jobs().map_err(|e| format!("{e:?}"))) {
        eprintln!("[agent] {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn words_that_piled_up_are_read_as_one() {
        let token = |id, t: &str| Msg::Event(id, json!({ "type": "token", "text": t }));
        let mut q: VecDeque<Msg> = [token(1, "b"), token(1, "c"), token(2, "x"), token(1, "d")].into();
        let Msg::Event(1, ev) = merged(token(1, "a"), &mut q) else { panic!() };
        assert_eq!(ev["text"], "abc");
        assert_eq!(q.len(), 2, "another reply's words, and what follows them, stay");
        let mut q: VecDeque<Msg> = [token(1, "b")].into();
        let Msg::Event(1, ev) = merged(Msg::Event(1, json!({ "type": "prefill" })), &mut q) else { panic!() };
        assert_eq!((ev["type"].as_str(), q.len()), (Some("prefill"), 1));
    }
}
