//! MLX engine — Apple-Silicon inference for folder-layout MLX models
//! (`models/<Name>/{config.json, *.safetensors, tokenizer…}`), the format
//! published by mlx-community on Hugging Face.
//!
//! The heavy lifting happens in a **sidecar process** (`chaty-mlx`, Swift,
//! built on mlx-swift-lm) driven over stdio JSON-lines. Process isolation is
//! deliberate: ejecting an MLX model kills the sidecar, so its memory comes
//! back unconditionally — no wired-memory balloons, no teardown races.
//!
//! Stop sequences are enforced here (boundary-safe holdback on the streamed
//! text, mirroring the llama.cpp engine); the sidecar is told to `cancel`
//! the moment a stop matches.

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Context, Result};
use async_trait::async_trait;
use serde_json::{json, Value};
use tauri::ipc::Channel;

use super::{GenRequest, GenStats, InferenceBackend, ModelInfo, StreamEvent};

/// A folder is an MLX model iff it has a `config.json` and at least one
/// `.safetensors` shard. (GGUF folders never contain either.)
pub fn is_mlx_dir(path: &Path) -> bool {
    if !path.is_dir() || !path.join("config.json").is_file() {
        return false;
    }
    std::fs::read_dir(path).is_ok_and(|rd| {
        rd.flatten().any(|e| {
            e.path().extension().is_some_and(|x| x.eq_ignore_ascii_case("safetensors"))
        })
    })
}

const WRAP_PREFIX: &str = "language_model.";

/// Strip a uniform VLM-style `language_model.` wrapper off every weight key
/// of a TEXT-ONLY checkpoint (converter artifact; the LFM2.5 quants shipped
/// this way and the text factory dies with keyNotFound on the first key).
///
/// Safetensors layout is `u64 header-len | header JSON | data`; renames only
/// SHRINK the JSON, so the rewritten header is padded with trailing spaces
/// back to its exact original length and written in place — the data section
/// never moves, so a multi-gigabyte model costs a kilobyte-sized write.
/// Applies ONLY when EVERY tensor key wears the prefix — a real VLM always
/// carries vision_tower / multi_modal_projector siblings, so the uniform
/// condition fails naturally and its wrapper stays. (The config's own
/// vision_config is NOT consulted: the LFM2.5 quants keep a VL config shell
/// on a text-only weight tree, which is exactly the case to heal.)
pub(crate) fn heal_wrapped_weight_prefix(dir: &Path) -> Result<()> {
    let shards: Vec<PathBuf> = std::fs::read_dir(dir)?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("safetensors")))
        .collect();
    if shards.is_empty() {
        return Ok(());
    }
    // Pass 1: every tensor key in every shard must wear the wrapper.
    let mut headers = Vec::new();
    for shard in &shards {
        let (len, json) = read_st_header(shard)?;
        let obj = json.as_object().context(trf!("safetensors 文件头不是对象", "the safetensors header is not an object"))?;
        for k in obj.keys() {
            if k != "__metadata__" && !k.starts_with(WRAP_PREFIX) {
                return Ok(()); // mixed or already-clean tree — not ours to touch
            }
        }
        if !obj.keys().any(|k| k != "__metadata__") {
            return Ok(());
        }
        headers.push((shard.clone(), len, json));
    }
    // Pass 2: rewrite headers in place, padded to the original length.
    for (shard, orig_len, json) in headers {
        let mut renamed = serde_json::Map::new();
        for (k, v) in json.as_object().unwrap() {
            let nk = if k == "__metadata__" {
                k.clone()
            } else {
                k.strip_prefix(WRAP_PREFIX).unwrap_or(k).to_string()
            };
            renamed.insert(nk, v.clone());
        }
        let mut out = serde_json::to_string(&Value::Object(renamed))?;
        if out.len() > orig_len {
            bail!(trf!("改名后的文件头变长了,拒绝移动张量数据", "the renamed header grew — refusing to shift tensor data"));
        }
        out.push_str(&" ".repeat(orig_len - out.len()));
        use std::io::{Seek, SeekFrom, Write as _};
        let mut f = std::fs::OpenOptions::new().write(true).open(&shard)?;
        f.seek(SeekFrom::Start(8))?;
        f.write_all(out.as_bytes())?;
        f.sync_all()?;
    }
    // The index (when present) maps the same key names.
    let index = dir.join("model.safetensors.index.json");
    if index.is_file() {
        let mut idx: Value = serde_json::from_str(&std::fs::read_to_string(&index)?)?;
        if let Some(map) = idx.get_mut("weight_map").and_then(|m| m.as_object_mut()) {
            let renamed: serde_json::Map<String, Value> = map
                .iter()
                .map(|(k, v)| {
                    (k.strip_prefix(WRAP_PREFIX).unwrap_or(k).to_string(), v.clone())
                })
                .collect();
            *map = renamed;
        }
        std::fs::write(&index, serde_json::to_string(&idx)?)?;
    }
    eprintln!("[mlx] healed weight keys: stripped `{WRAP_PREFIX}` wrapper in {dir:?}");
    Ok(())
}

/// LFM2.5 configs express the FFN width as standard `intermediate_size`,
/// but the engine's LFM2 reader only understands `block_ff_dim` and falls
/// back to a wrong default without it — weights then fail shape validation
/// (w2.scales expected [2048,32], actual [2048,168]). Mirror the value in.
pub(crate) fn heal_lfm2_ff_dim(dir: &Path) -> Result<()> {
    let cfg_path = dir.join("config.json");
    let mut cfg: Value = serde_json::from_str(&std::fs::read_to_string(&cfg_path)?)?;
    let obj = match cfg.as_object_mut() {
        Some(o) => o,
        None => return Ok(()),
    };
    if obj.get("model_type").and_then(|v| v.as_str()) != Some("lfm2") {
        return Ok(());
    }
    if obj.contains_key("block_ff_dim") {
        return Ok(());
    }
    let Some(inter) = obj.get("intermediate_size").and_then(|v| v.as_u64()) else {
        return Ok(());
    };
    obj.insert("block_ff_dim".into(), json!(inter));
    std::fs::write(&cfg_path, serde_json::to_string_pretty(&cfg)?)?;
    eprintln!("[mlx] healed lfm2 config: block_ff_dim = {inter} (from intermediate_size)");
    Ok(())
}

/// Read a safetensors header: (header byte length, parsed JSON).
pub(crate) fn read_st_header(path: &Path) -> Result<(usize, Value)> {
    use std::io::Read as _;
    let mut f = std::fs::File::open(path)?;
    let mut lenb = [0u8; 8];
    f.read_exact(&mut lenb)?;
    let len = u64::from_le_bytes(lenb) as usize;
    if len == 0 || len > 256 * 1024 * 1024 {
        bail!(trf!("safetensors 文件头长度异常:{len}", "implausible safetensors header length {len}"));
    }
    let mut buf = vec![0u8; len];
    f.read_exact(&mut buf)?;
    let json: Value = serde_json::from_slice(&buf).context(trf!("无法解析 safetensors 文件头", "could not parse the safetensors header"))?;
    Ok((len, json))
}

/// Whether a safetensors file is all there: the last of its tensors ends
/// within it.
fn st_is_whole(path: &Path) -> bool {
    let Ok((header, json)) = read_st_header(path) else { return false };
    let end = json
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(_, t)| t.get("data_offsets")?.get(1)?.as_u64())
        .max()
        .unwrap_or(0);
    std::fs::metadata(path).is_ok_and(|m| (8 + header as u64).saturating_add(end) <= m.len())
}

fn json_is_whole(path: &Path) -> bool {
    std::fs::read(path).is_ok_and(|b| serde_json::from_slice::<serde::de::IgnoredAny>(&b).is_ok())
}

/// The files an MLX model's folder lacks: its config or its tokenizer, a shard
/// of its weights, or any that was cut short. Empty for one that can be loaded.
pub fn lacking(dir: &Path) -> Vec<String> {
    let mut weights: Vec<String> = std::fs::read_dir(dir)
        .map(|rd| {
            rd.flatten()
                .filter_map(|e| e.file_name().into_string().ok())
                .filter(|n| n.to_lowercase().ends_with(".safetensors") && !n.starts_with('.'))
                .collect()
        })
        .unwrap_or_default();
    // The index names every shard. The engine reads what is in the folder,
    // not the index, and one left over from before a conversion names none of
    // it: then it says nothing.
    let named: std::collections::BTreeSet<String> = std::fs::read(dir.join("model.safetensors.index.json"))
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .and_then(|v| Some(v.get("weight_map")?.as_object()?.values().filter_map(|f| f.as_str().map(str::to_string)).collect()))
        .unwrap_or_default();
    if named.iter().any(|n| weights.contains(n)) {
        weights.extend(named);
    }
    // Without one, the shards count themselves: model-00001-of-00003.
    let counted: Vec<String> = weights
        .iter()
        .filter_map(|n| {
            let stem = n.strip_suffix(".safetensors")?;
            let (rest, of) = stem.rsplit_once("-of-")?;
            let (head, i) = rest.rsplit_once('-')?;
            let digits = |s: &str| s.len() == 5 && s.bytes().all(|b| b.is_ascii_digit());
            let all: u32 = (digits(i) && digits(of)).then(|| of.parse().ok())??;
            (all <= 999).then(|| (1..=all).map(|k| format!("{head}-{k:05}-of-{of}.safetensors")).collect::<Vec<_>>())
        })
        .flatten()
        .collect();
    weights.extend(counted);
    weights.sort();
    weights.dedup();
    let mut out = super::whole::lacking(vec![dir.join("config.json"), dir.join("tokenizer.json")], json_is_whole);
    out.extend(super::whole::lacking(weights.into_iter().map(|n| dir.join(n)).collect(), st_is_whole));
    out
}

/// The folder's config.json declares a vision tower (natively-multimodal
/// architectures like the Qwen3.5 family) — vision works once loaded.
pub fn mlx_dir_has_vision(path: &Path) -> bool {
    std::fs::read_to_string(path.join("config.json"))
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .is_some_and(|v| v.get("vision_config").is_some())
}

/// Sum of the safetensors shards, in MiB — the honest weight footprint.
pub fn mlx_dir_size_mb(path: &Path) -> u64 {
    std::fs::read_dir(path)
        .map(|rd| {
            rd.flatten()
                .filter(|e| {
                    e.path()
                        .extension()
                        .is_some_and(|x| x.eq_ignore_ascii_case("safetensors"))
                })
                .filter_map(|e| e.metadata().ok())
                .map(|m| m.len())
                .sum::<u64>()
        })
        .unwrap_or(0)
        / (1024 * 1024)
}

/// The chat template a model folder ships: `chat_template.jinja`, else the
/// `chat_template` of `tokenizer_config.json` — a string, or a list of named
/// templates, taken together since any of them may carry the tool format.
pub fn mlx_chat_template(dir: &Path) -> Option<String> {
    if let Ok(t) = std::fs::read_to_string(dir.join("chat_template.jinja")) {
        return Some(t);
    }
    let cfg: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("tokenizer_config.json")).ok()?).ok()?;
    match cfg.get("chat_template")? {
        Value::String(s) => Some(s.clone()),
        Value::Array(list) => Some(
            list.iter()
                .filter_map(|t| t.get("template").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n"),
        ),
        _ => None,
    }
}

/// Locate the `chaty-mlx` sidecar binary. Checked in order: explicit env
/// override (tests), next to the app executable (bundled / `tauri dev`), the
/// staged build output, and the raw xcodebuild products dir (local dev).
pub fn find_sidecar() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("CHATY_MLX_SIDECAR") {
        let p = PathBuf::from(p);
        if p.is_file() {
            return Some(p);
        }
    }
    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("chaty-mlx"));
            candidates.push(dir.join("chaty-mlx-aarch64-apple-darwin"));
        }
    }
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    candidates.push(manifest.join("binaries/chaty-mlx-aarch64-apple-darwin"));
    candidates
        .push(manifest.join("mlx-sidecar/.build/xcode/Build/Products/Release/chaty-mlx"));
    let existing: Vec<PathBuf> = candidates.into_iter().filter(|p| p.is_file()).collect();
    // The sidecar loads Metal kernels from `mlx-swift_Cmlx.bundle` NEXT TO
    // itself, so a copy without that bundle dies at startup with "failed to
    // load the default metallib" — which surfaces upstream as the unhelpful
    // "sidecar exited unexpectedly". `tauri build` stages a bare binary into
    // target/release/, and that copy sits next to the exe, so it would win the
    // search for anything run from there (dev builds, benches) while the
    // complete copy in binaries/ sat unused. Prefer a candidate whose bundle
    // is present; fall back to plain existence so an unknown-but-working
    // layout (the .app bundle, a future packaging) still resolves.
    existing
        .iter()
        .find(|p| p.with_file_name("mlx-swift_Cmlx.bundle").exists())
        .or_else(|| existing.first())
        .cloned()
}

// ---------------------------------------------------------------------------
// Boundary-safe stop-sequence holdback
// ---------------------------------------------------------------------------

/// Streams text through while holding back any suffix that could still grow
/// into a stop sequence. `feed` returns text safe to emit plus whether a stop
/// fully matched (matched text and everything after it is discarded).
struct StopWatch {
    stops: Vec<String>,
    pending: String,
}

impl StopWatch {
    fn new(stops: &[String]) -> Self {
        Self {
            stops: stops.iter().filter(|s| !s.is_empty()).cloned().collect(),
            pending: String::new(),
        }
    }

    fn feed(&mut self, chunk: &str) -> (String, bool) {
        if self.stops.is_empty() {
            return (chunk.to_string(), false);
        }
        self.pending.push_str(chunk);
        // Full match → emit everything before the earliest one and stop.
        let hit = self
            .stops
            .iter()
            .filter_map(|s| self.pending.find(s.as_str()))
            .min();
        if let Some(i) = hit {
            let out = self.pending[..i].to_string();
            self.pending.clear();
            return (out, true);
        }
        // Otherwise hold back the longest tail that is a prefix of any stop.
        let keep = self
            .stops
            .iter()
            .map(|s| Self::partial_holdback(&self.pending, s))
            .max()
            .unwrap_or(0);
        let mut cut = self.pending.len() - keep;
        while cut > 0 && !self.pending.is_char_boundary(cut) {
            cut -= 1;
        }
        let out = self.pending[..cut].to_string();
        self.pending.drain(..cut);
        (out, false)
    }

    /// Longest suffix of `pending` that equals a proper prefix of `stop`.
    fn partial_holdback(pending: &str, stop: &str) -> usize {
        let mut best = 0;
        for (i, _) in stop.char_indices().skip(1) {
            if i <= pending.len() && pending.ends_with(&stop[..i]) {
                best = best.max(i);
            }
        }
        best
    }

    /// Natural end of generation: nothing pending can complete a stop
    /// anymore, so release it.
    fn flush(&mut self) -> String {
        std::mem::take(&mut self.pending)
    }
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

enum Job {
    Generate {
        req: GenRequest,
        sink: Channel<StreamEvent>,
        cancel: Arc<AtomicBool>,
        done: tokio::sync::oneshot::Sender<Result<()>>,
    },
    Collect {
        req: GenRequest,
        cancel: Arc<AtomicBool>,
        done: tokio::sync::oneshot::Sender<Result<String>>,
    },
}

pub struct MlxEngine {
    jobs: Sender<Job>,
    child: Arc<Mutex<Option<Child>>>,
    stdin: Arc<Mutex<Option<ChildStdin>>>,
    /// This model's folder in the store, as the sidecar is told it.
    keep: Option<KeepSpec>,
    least: Option<String>,
}

/// What names a model's folder in the store of what is kept (kvkeep.rs).
struct KeepSpec {
    root: std::path::PathBuf,
    key: String,
    engine: String,
    model: String,
}

impl KeepSpec {
    fn store(&self) -> super::kvkeep::Store {
        super::kvkeep::Store::new(self.root.clone(), self.key.clone(), "mlx", self.engine.clone(), self.model.clone())
    }

    /// The sidecar's `keepDir`… fields: the folder, and the room it has.
    fn fields(&self, cmd: &mut serde_json::Value) {
        let st = self.store();
        cmd["keepDir"] = json!(st.dir());
        cmd["keepKey"] = json!(self.key);
        cmd["keepEngine"] = json!(self.engine);
        cmd["keepModel"] = json!(self.model);
        cmd["keepRoom"] = json!(st.room(0));
    }
}

const READY_TIMEOUT: Duration = Duration::from_secs(30);
/// A quit that saves what is kept first: some gigabytes written at most.
const SAVE_TIMEOUT: Duration = Duration::from_secs(20);
const LOAD_TIMEOUT: Duration = Duration::from_secs(30 * 60);
/// Max silence mid-generation before we declare the sidecar wedged. Prefill
/// progress lines count as activity, so only a genuine stall trips this.
const IDLE_TIMEOUT: Duration = Duration::from_secs(10 * 60);

impl MlxEngine {
    /// Load `dir` (an MLX model folder) with the auto-located sidecar.
    /// `speculative` is the user's setting for decoding with the checkpoint's
    /// own multi-token-prediction head. The returned `ModelInfo` reports
    /// whether the checkpoint HAS one separately from whether it is running,
    /// so the UI can offer the switch on exactly the models it does something
    /// for. `n_ctx_known`: with the automatic context, the one this model
    /// settled on here last time (see `autoctx`), which the sidecar takes as
    /// it is instead of measuring the model again.
    pub fn load(
        dir: &str,
        n_ctx: Option<u32>,
        n_ctx_known: Option<super::autoctx::CtxFit>,
        speculative: bool,
        progress: impl Fn(f32),
    ) -> Result<(Self, ModelInfo)> {
        crate::runtimes::start_with(
            crate::runtimes::Engine::Mlx,
            find_sidecar(),
            || anyhow!(trf!("未找到 MLX 引擎组件 chaty-mlx,请重新安装应用", "the MLX engine (chaty-mlx) is missing; please reinstall")),
            |sidecar| Self::load_with_sidecar(sidecar, dir, n_ctx, n_ctx_known, speculative, &progress),
        )
    }

    pub fn load_with_sidecar(
        sidecar: &Path,
        dir: &str,
        n_ctx: Option<u32>,
        n_ctx_known: Option<super::autoctx::CtxFit>,
        speculative: bool,
        progress: impl Fn(f32),
    ) -> Result<(Self, ModelInfo)> {
        let dir_path = PathBuf::from(dir);
        if !is_mlx_dir(&dir_path) {
            bail!(trf!(
                "不是有效的 MLX 模型文件夹（需要 config.json 与 .safetensors）",
                "Not an MLX model folder: config.json and .safetensors are required"
            ));
        }
        // Some community quants of TEXT models keep a VLM-style
        // `language_model.` wrapper on every weight key (the LFM2.5 case) —
        // the text factory then dies with keyNotFound(model.embed_tokens…).
        // Strip the wrapper in place before the sidecar looks; errors here
        // must never block a load that might work anyway.
        if let Err(e) = heal_wrapped_weight_prefix(&dir_path) {
            eprintln!("[mlx] weight-prefix heal skipped: {e}");
        }
        if let Err(e) = heal_lfm2_ff_dim(&dir_path) {
            eprintln!("[mlx] lfm2 config heal skipped: {e}");
        }

        let mut child = Command::new(sidecar)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .with_context(|| trf!("无法启动 MLX 引擎 {sidecar:?}", "failed to start the MLX engine {sidecar:?}"))?;
        if !super::register_sidecar(&mut child) {
            return Err(super::cancelled_error());
        }
        let mut stdin_pipe = child.stdin.take().context(trf!("MLX 引擎的输入管道不可用", "the MLX engine's input pipe is unavailable"))?;
        let stdout = child.stdout.take().context(trf!("MLX 引擎的输出管道不可用", "the MLX engine's output pipe is unavailable"))?;

        // Dedicated reader thread; everything downstream consumes parsed
        // lines through this channel and treats disconnect as sidecar death.
        let (line_tx, line_rx) = mpsc::channel::<String>();
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(|l| l.ok()) {
                if line_tx.send(line).is_err() {
                    break;
                }
            }
        });

        let recv_event = |timeout: Duration| -> Result<Value> {
            let deadline = Instant::now() + timeout;
            loop {
                let remain = deadline
                    .checked_duration_since(Instant::now())
                    .ok_or_else(|| anyhow!(trf!("MLX 引擎响应超时", "the MLX engine did not answer in time")))?;
                match line_rx.recv_timeout(remain) {
                    Ok(line) => {
                        if let Ok(v) = serde_json::from_str::<Value>(&line) {
                            if v.get("event").is_some() {
                                return Ok(v);
                            }
                        }
                    }
                    Err(RecvTimeoutError::Timeout) => {
                        bail!(trf!("MLX 引擎响应超时", "the MLX engine did not answer in time"))
                    }
                    Err(RecvTimeoutError::Disconnected) => return Err(SidecarExited.into()),
                }
            }
        };

        // Handshake, then load.
        let ev = recv_event(READY_TIMEOUT)?;
        if ev["event"] != "ready" {
            bail!(trf!("MLX 引擎握手失败(首个事件:{ev})", "the MLX engine handshake failed (first event: {ev})"));
        }
        // This model's folder in the store of what is kept, and the room it
        // has there: the sidecar reads back what its last load saved, and
        // writes there what memory has no room for (kvkeep.rs, KeepStore.swift).
        let mut load = json!({ "cmd": "load", "path": dir, "nCtx": n_ctx, "ctxKnown": n_ctx_known, "speculative": speculative });
        let keep = super::kvkeep::store_root().map(|root| KeepSpec {
            root,
            key: format!("mlx|{dir}|{}|mtp={speculative}", super::kvkeep::dir_stamp(&dir_path)),
            engine: super::kvkeep::engine_id("mlx", sidecar),
            model: dir.to_string(),
        });
        if let Some(k) = keep.as_ref().filter(|_| super::kvkeep::disk_on()) {
            k.fields(&mut load);
        }
        let keep_dir = keep.as_ref().map(|k| k.store().dir().to_string_lossy().into_owned());
        writeln!(stdin_pipe, "{load}")?;
        stdin_pipe.flush()?;

        let loaded = {
            // A sidecar from before LoadMeter reports nothing while it loads;
            // for one of those, its RSS over the shard bytes is the guess
            // (same heuristic as the GGUF path, one process over).
            let expected = mlx_dir_size_mb(&dir_path).saturating_mul(1024 * 1024).max(1);
            let pid = sysinfo::Pid::from_u32(child.id());
            let mut sys = sysinfo::System::new();
            let deadline = Instant::now() + LOAD_TIMEOUT;
            // A sidecar that says how far it has got is believed over the
            // guess (see LoadMeter in the sidecar); an older one is not asked.
            let mut told = false;
            loop {
                let remain = deadline
                    .checked_duration_since(Instant::now())
                    .ok_or_else(|| anyhow!(trf!("MLX 模型加载超时", "the MLX model took too long to load")))?;
                let ev = recv_event(remain.min(Duration::from_millis(250)).max(Duration::from_millis(50)))
                    .or_else(|e| {
                        // Distinguish "still loading" ticks from real death.
                        if e.is::<SidecarExited>() {
                            Err(e)
                        } else {
                            Ok(json!({ "event": "tick" }))
                        }
                    })?;
                match ev["event"].as_str() {
                    Some("loadProgress") => {
                        told = true;
                        progress(ev["frac"].as_f64().unwrap_or(0.0) as f32);
                    }
                    Some("loaded") => break ev["info"].clone(),
                    Some("error") => {
                        let msg = explain_mlx_refusal(ev["message"].as_str().unwrap_or("unknown"));
                        let dead = child.id();
                        let _ = child.kill();
                        let _ = child.wait();
                        // Reaped here, so the number must go with it: left in
                        // the table, a pid the system later hands to someone
                        // else would be killed on the way out.
                        super::SIDECAR_PIDS.lock().unwrap().retain(|p| *p != dead);
                        bail!("{msg}");
                    }
                    _ if told => {}
                    _ => {
                        sys.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
                        if let Some(p) = sys.process(pid) {
                            progress((p.memory() as f32 / expected as f32).min(0.99));
                        }
                    }
                }
            }
        };

        let name = dir_path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "MLX model".into());
        let n_layer = loaded["nLayer"].as_u64().map(|v| v as u32);
        let effort_levels: Vec<String> = loaded["effortLevels"]
            .as_array()
            .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
            .unwrap_or_default();
        // Merged and defaulted as the GGUF side does, from the folder's own
        // template; a ladder the template does not render is left as reported.
        let template = mlx_chat_template(&dir_path);
        let (effort_levels, effort_default) = match template.as_deref() {
            Some(t) => super::jinja::effort_ladder(t, effort_levels),
            None => (effort_levels, None),
        };
        // The sidecar goes by the architecture as well, which Qwen3's
        // -Instruct releases share with its hybrids.
        let supports_thinking = loaded["supportsThinking"].as_bool().unwrap_or(false)
            && template.as_deref().is_none_or(|t| {
                let arch = loaded["arch"].as_str().unwrap_or_default().to_lowercase();
                super::llama::says_it_thinks(&super::llama::without_jinja_comments(t).to_lowercase(), &arch, &name.to_lowercase())
            });
        let info = ModelInfo {
            name: name.clone(),
            path: dir.to_string(),
            keep_dir,
            backend: "mlx".into(),
            loaded: true,
            arch: loaded["arch"].as_str().map(str::to_string),
            size_mb: loaded["sizeMb"].as_u64().or_else(|| Some(mlx_dir_size_mb(&dir_path))),
            params_b: loaded["paramsB"].as_f64(),
            n_ctx_train: loaded["nCtxTrain"].as_u64().map(|v| v as u32),
            n_ctx: loaded["nCtx"].as_u64().map(|v| v as u32),
            ctx_fit: serde_json::from_value(loaded["ctxFit"].clone()).ok(),
            n_layer,
            speculative: loaded["speculative"].as_bool().unwrap_or(false),
            speculative_on: loaded["speculativeOn"].as_bool().unwrap_or(false),
            // Unified memory: MLX always runs the whole model on the GPU.
            gpu_layers: n_layer.map(|v| v as i32).unwrap_or(-1),
            gpu_name: crate::gpu::detect_gpu().map(|g| g.name),
            model_name: Some(name),
            quant: loaded["quant"].as_str().map(str::to_string),
            n_embd: loaded["nEmbd"].as_u64().map(|v| v as u32),
            has_chat_template: loaded["hasChatTemplate"].as_bool().unwrap_or(false),
            supports_thinking,
            // MLX thinking control always goes through `GenParams.think`
            // (template kwarg or empty-<think> prefill in the sidecar) —
            // never the `/no_think` prompt-suffix switch.
            think_switch: false,
            // Read from the folder's template as the GGUF side reads its own.
            think_only: supports_thinking && template.as_deref().is_some_and(super::jinja::thinks_regardless),
            // The sidecar reports the ladder its chat template accepts.
            effort_levels,
            effort_default,
            tool_role: loaded["toolRole"].as_bool().unwrap_or(false),
            reasoning_field: loaded["reasoningField"].as_bool().unwrap_or(false),
            // Read from the folder's own template, like the GGUF side reads
            // its metadata — no round trip through the sidecar needed.
            tool_format: template.as_deref().and_then(super::native_tool_format).map(str::to_string),
            supports_tools: loaded["supportsTools"].as_bool().unwrap_or(false),
            multimodal: loaded["multimodal"].as_bool().unwrap_or(false),
            // MLX VLMs carry their vision tower in the same weights — loaded
            // model ⇒ vision works; there is no separate mmproj to miss.
            // (A folder missing its processor config loads text-only: the
            // sidecar reports multimodal=false plus a warning.)
            vision_ready: loaded["multimodal"].as_bool().unwrap_or(false),
            multi_image: loaded["multiImage"].as_bool().unwrap_or(true),
            mmproj: None,
            warning: loaded["warning"].as_str().map(str::to_string),
            kind: "chat".into(),
            image: None,
            music: None,
        };

        let child = Arc::new(Mutex::new(Some(child)));
        let stdin = Arc::new(Mutex::new(Some(stdin_pipe)));
        let (jobs_tx, jobs_rx) = mpsc::channel::<Job>();
        {
            let stdin = stdin.clone();
            let vision_cap = vision_cap_for(
                info.size_mb.unwrap_or(0),
                crate::gpu::detect_gpu().map(|g| g.vram_mb),
            );
            std::thread::spawn(move || actor(jobs_rx, line_rx, stdin, vision_cap));
        }
        Ok((Self { jobs: jobs_tx, child, stdin, keep, least: super::least_thought(&info) }, info))
    }

    /// Ask the sidecar to save what it keeps and go, and wait for it to — a
    /// few seconds at most for what it writes (see `SAVE_TIMEOUT`).
    fn quit_saving(&self) {
        let _ = send_cmd(&self.stdin, &json!({ "cmd": "quit", "save": true }));
        drop(self.stdin.lock().map(|mut s| s.take()));
        let deadline = Instant::now() + SAVE_TIMEOUT;
        while Instant::now() < deadline {
            let gone = match self.child.lock() {
                Ok(mut guard) => match guard.as_mut() {
                    Some(c) => !matches!(c.try_wait(), Ok(None)),
                    None => true,
                },
                Err(_) => true,
            };
            if gone {
                return;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn kill(&self) {
        // Closing stdin first lets a healthy sidecar exit on its own; the
        // kill after is for a wedged one. wait() is what guarantees the
        // memory is actually gone before we return.
        drop(self.stdin.lock().map(|mut s| s.take()));
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut c) = guard.take() {
                let pid = c.id();
                let _ = c.kill();
                let _ = c.wait();
                super::SIDECAR_PIDS.lock().unwrap().retain(|p| *p != pid);
            }
        }
    }
}

/// The engine's pipe closed — told apart from a quiet moment by its type, not
/// by its words, which are in the user's language.
#[derive(Debug)]
struct SidecarExited;

impl std::fmt::Display for SidecarExited {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&trf!("MLX 引擎意外退出", "the MLX engine exited unexpectedly"))
    }
}

impl std::error::Error for SidecarExited {}

/// The sidecar's refusal in words a person can act on. An architecture the
/// MLX engine does not implement used to surface as the Swift error's own
/// text — `unsupportedModelType("…")` — with nothing about what to do.
fn explain_mlx_refusal(raw: &str) -> String {
    if let Some(rest) = raw.split("unsupportedModelType(\"").nth(1) {
        let arch = rest.split('"').next().unwrap_or(rest);
        return trf!(
            "MLX 引擎还不支持模型架构 \"{arch}\"。这个模型的 GGUF 版本通常可以用 llama.cpp 引擎加载。",
            "the MLX engine does not implement the model architecture \"{arch}\" yet. A GGUF build of the same model can usually be loaded with the llama.cpp engine."
        );
    }
    if let Some(rest) = raw.split("configurationMissing(\"").nth(1) {
        let file = rest.split('"').next().unwrap_or(rest);
        if file == "tokenizer.json" {
            return trf!(
                "这个 MLX 模型没有 tokenizer.json(只带了 SentencePiece 的 tokenizer.model),MLX 引擎读不了这种分词器。这个模型的 GGUF 版本可以用 llama.cpp 引擎加载。",
                "this MLX model ships no tokenizer.json (only SentencePiece's tokenizer.model), which the MLX engine cannot read. A GGUF build of the same model can be loaded with the llama.cpp engine."
            );
        }
        return trf!(
            "这个 MLX 模型缺少文件 {file},可能没下载完整或转换不完整。",
            "this MLX model is missing {file} — the download or the conversion is incomplete."
        );
    }
    trf!("MLX 引擎报告:{raw}", "the MLX engine says: {raw}")
}

impl Drop for MlxEngine {
    fn drop(&mut self) {
        self.kill();
    }
}

#[async_trait]
impl InferenceBackend for MlxEngine {
    fn name(&self) -> &str {
        "mlx"
    }

    fn unload(&self) {
        self.kill();
    }

    fn unload_saving(&self) {
        self.quit_saving();
        self.kill();
    }

    fn forget_kept(&self, tags: &[String]) {
        let _ = send_cmd(&self.stdin, &json!({ "cmd": "forget", "tags": tags }));
    }

    fn set_keep_disk(&self, on: bool) {
        // Without the folder's fields the sidecar keeps nothing on disk.
        let mut cmd = json!({ "cmd": "keepDisk" });
        if let Some(k) = self.keep.as_ref().filter(|_| on) {
            k.fields(&mut cmd);
        }
        let _ = send_cmd(&self.stdin, &cmd);
    }

    async fn generate(
        &self,
        req: GenRequest,
        sink: Channel<StreamEvent>,
        cancel: Arc<AtomicBool>,
    ) -> Result<()> {
        let req = super::at_least_thought(req, &self.least);
        let (done, rx) = tokio::sync::oneshot::channel();
        self.jobs
            .send(Job::Generate { req, sink, cancel, done })
            .map_err(|_| anyhow!(trf!("MLX 引擎已停止", "the MLX engine has stopped")))?;
        rx.await.map_err(|_| anyhow!(trf!("MLX 引擎已停止", "the MLX engine has stopped")))?
    }

    async fn generate_collect(&self, req: GenRequest, cancel: Arc<AtomicBool>) -> Result<String> {
        let req = super::at_least_thought(req, &self.least);
        let (done, rx) = tokio::sync::oneshot::channel();
        self.jobs
            .send(Job::Collect { req, cancel, done })
            .map_err(|_| anyhow!(trf!("MLX 引擎已停止", "the MLX engine has stopped")))?;
        rx.await.map_err(|_| anyhow!(trf!("MLX 引擎已停止", "the MLX engine has stopped")))?
    }
}

// ---------------------------------------------------------------------------
// Actor: owns the sidecar conversation, one job at a time
// ---------------------------------------------------------------------------

/// Vision pixel budget by RUNTIME HEADROOM — the Metal working-set ceiling
/// minus the resident weights — not by model size alone (owner call: a 35 GB
/// model on a 128 GB Studio has tens of GB spare and deserves the full
/// budget; the same model on a 48 GB box leaves ~5 GB, where the 1 MP encode
/// transient was the last straw — 2026-08-01 crash). Under 8 GB of headroom
/// the budget halves to 0.5 MP: layout, colors and structure survive fine,
/// and pixel-reading body text was never the right tool (browser_read
/// exists). Ceiling unknown ⇒ conservative weight heuristic.
fn vision_cap_for(size_mb: u64, metal_ceiling_mb: Option<u64>) -> u64 {
    const TIGHT_HEADROOM_MB: u64 = 8_000;
    let tight = match metal_ceiling_mb {
        Some(ceiling) => ceiling.saturating_sub(size_mb) < TIGHT_HEADROOM_MB,
        None => size_mb >= 24_000,
    };
    if tight { 500_000 } else { 1_000_000 }
}

fn actor(
    jobs: Receiver<Job>,
    lines: Receiver<String>,
    stdin: Arc<Mutex<Option<ChildStdin>>>,
    vision_cap: u64,
) {
    for job in jobs {
        match job {
            Job::Generate { req, sink, cancel, done } => {
                let sink2 = sink.clone();
                let res = run_generation(&req, &lines, &stdin, &cancel, vision_cap, |ev| {
                    let _ = sink2.send(ev);
                });
                let _ = match res {
                    Ok(_) => done.send(Ok(())),
                    Err(e) => {
                        let _ = sink.send(StreamEvent::Error { message: format!("{e:#}") });
                        done.send(Err(e))
                    }
                };
            }
            Job::Collect { req, cancel, done } => {
                let text = Arc::new(Mutex::new(String::new()));
                let text2 = text.clone();
                let res = run_generation(&req, &lines, &stdin, &cancel, vision_cap, move |ev| {
                    if let StreamEvent::Token { text } = ev {
                        if let Ok(mut t) = text2.lock() {
                            t.push_str(&text);
                        }
                    }
                });
                let _ = done.send(res.map(|_| {
                    text.lock().map(|t| t.clone()).unwrap_or_default()
                }));
            }
        }
    }
}

fn send_cmd(stdin: &Arc<Mutex<Option<ChildStdin>>>, cmd: &Value) -> Result<()> {
    let mut guard = stdin
        .lock()
        .map_err(|_| anyhow!(trf!("MLX 引擎的输入管道已损坏", "the MLX engine's input pipe is broken")))?;
    let pipe = guard
        .as_mut()
        .ok_or_else(|| anyhow!(trf!("MLX 引擎已卸载", "the MLX engine was unloaded")))?;
    writeln!(pipe, "{cmd}")?;
    pipe.flush()?;
    Ok(())
}

fn run_generation(
    req: &GenRequest,
    lines: &Receiver<String>,
    stdin: &Arc<Mutex<Option<ChildStdin>>>,
    cancel: &Arc<AtomicBool>,
    vision_cap: u64,
    mut emit: impl FnMut(StreamEvent),
) -> Result<()> {
    emit(StreamEvent::Started);

    let messages: Vec<Value> = req
        .messages
        .iter()
        .map(|m| {
            json!({
                "role": match m.role {
                    super::Role::System => "system",
                    super::Role::User => "user",
                    super::Role::Assistant => "assistant",
                    super::Role::Tool => "tool",
                },
                "content": m.content,
                "reasoningContent": m.reasoning_content,
                // Vision cap, TIGHTER than the GGUF engine's 2 MP: raw 2x
                // full-page screenshots (15+ MP) either blow past Metal
                // limits inside the sidecar's mlx_eval (fatalError →
                // "sidecar exited unexpectedly") or explode into more image
                // tokens than the context holds — and on a 48 GB box with a
                // 35 GB model resident, even the 2 MP encode's transient
                // activations are headroom the machine doesn't have (the
                // owner reproduced sidecar deaths reading its own
                // screenshots). 1 MP ≈ a thousand image tokens: screenshots
                // stay perfectly legible, the ViT transient halves twice.
                // Downscaled JPEGs are cached and keyed by
                // source path+size+mtime, so the sidecar's image KV cache
                // still hits across turns.
                "images": m.images.iter()
                    .map(|p| super::llama::downscale_for_vision_capped(p, vision_cap))
                    .collect::<Vec<_>>(),
            })
        })
        .collect();
    let p = &req.params;
    send_cmd(
        stdin,
        &json!({
            "cmd": "generate",
            "messages": messages,
            "params": {
                "temperature": p.temperature,
                "topP": p.top_p,
                "topK": p.top_k,
                "minP": p.min_p,
                "repeatPenalty": p.repeat_penalty,
                "maxTokens": p.max_tokens,
                "seed": p.seed,
                "think": p.think,
                "effort": p.effort,
                "scratch": p.scratch,
                "keepTag": p.keep_tag,
                "opening": p.opening,
                "prime": p.prime,
            },
        }),
    )?;

    let mut watch = StopWatch::new(&p.stop);
    let mut stop_hit = false;
    let mut cancel_sent = false;
    let mut last_activity = Instant::now();
    // The reply as the sidecar has streamed it, for a Skip to read where its
    // thought stands.
    let mut seen = String::new();
    super::THINK_SKIP.store(false, Ordering::SeqCst);
    // The think ceiling: the sidecar numbers its tokens (`n`); one from
    // before it did is counted by its token events, a token or two behind.
    let mut budget_spent = p.think_budget == 0;
    let mut pieces: u64 = 0;
    // A thought going round is closed the same way, once it is seen to.
    let mut looper = super::ThoughtLoop::new();
    let mut looped = false;
    // The think floor: told to the sidecar once the reply's thought shows,
    // with what closes it (the sidecar holds that token back until then).
    let mut floor_told = p.think_floor == 0;

    loop {
        // The user hitting stop and a stop-sequence match funnel into the
        // same sidecar cancel; the sidecar answers with a final done event.
        if (cancel.load(Ordering::Relaxed) || stop_hit) && !cancel_sent {
            let _ = send_cmd(stdin, &json!({ "cmd": "cancel" }));
            cancel_sent = true;
        }
        // Skip: the sidecar is handed the close in the reply's own markup and
        // gives the model those tokens at its next step. The ceiling reached
        // asks for the same, once.
        let due = !budget_spent && pieces >= u64::from(p.think_budget);
        let going_round = std::mem::take(&mut looped);
        if !cancel_sent && (due || going_round || super::THINK_SKIP.swap(false, Ordering::SeqCst)) {
            budget_spent |= due;
            if going_round {
                eprintln!("[mlx] thought going round at {pieces} tokens; closing it");
            }
            if let Some(close) = super::think_closer(&seen) {
                let _ = send_cmd(stdin, &json!({ "cmd": "skip_think", "text": close }));
            }
        }
        let line = match lines.recv_timeout(Duration::from_millis(100)) {
            Ok(l) => l,
            Err(RecvTimeoutError::Timeout) => {
                if last_activity.elapsed() > IDLE_TIMEOUT {
                    bail!(trf!("MLX 生成超时无响应", "MLX generation stalled"));
                }
                continue;
            }
            Err(RecvTimeoutError::Disconnected) => {
                bail!(trf!("MLX 引擎意外退出", "the MLX engine exited unexpectedly"))
            }
        };
        last_activity = Instant::now();
        let Ok(ev) = serde_json::from_str::<Value>(&line) else { continue };
        match ev["event"].as_str() {
            Some("prefill") => {
                let processed = ev["processed"].as_u64().unwrap_or(0) as u32;
                let total = ev["total"].as_u64().unwrap_or(0) as u32;
                emit(StreamEvent::Prefill { processed, total });
            }
            Some("token") => {
                if stop_hit {
                    continue; // draining until the sidecar acks the cancel
                }
                let piece = ev["text"].as_str().unwrap_or("");
                seen.push_str(piece);
                pieces = ev["n"].as_u64().unwrap_or(pieces + 1);
                looped |= looper.due("", &seen);
                if !floor_told {
                    if let Some(close) = super::think_closer(&seen) {
                        floor_told = true;
                        let _ = send_cmd(
                            stdin,
                            &json!({ "cmd": "think_floor", "text": close, "until": p.think_floor }),
                        );
                    } else if pieces >= 8 {
                        // A thought begins the reply or not at all.
                        floor_told = true;
                    }
                }
                let (out, hit) = watch.feed(piece);
                if !out.is_empty() {
                    emit(StreamEvent::Token { text: out });
                }
                if hit {
                    stop_hit = true;
                }
            }
            Some("done") => {
                if !stop_hit {
                    let tail = watch.flush();
                    if !tail.is_empty() {
                        emit(StreamEvent::Token { text: tail });
                    }
                }
                let reason = if stop_hit {
                    "stop".to_string()
                } else {
                    ev["stopReason"].as_str().unwrap_or("eos").to_string()
                };
                emit(StreamEvent::Done {
                    stats: GenStats {
                        prompt_tokens: ev["promptTokens"].as_u64().unwrap_or(0) as u32,
                        completion_tokens: ev["completionTokens"].as_u64().unwrap_or(0) as u32,
                        tokens_per_second: ev["tokensPerSecond"].as_f64().unwrap_or(0.0) as f32,
                        stop_reason: reason,
                        reused: ev["reused"].as_u64().unwrap_or(0) as u32,
                    },
                });
                return Ok(());
            }
            Some("error") => {
                bail!("{}", explain_mlx_refusal(ev["message"].as_str().unwrap_or("unknown error")));
            }
            _ => {}
        }
    }
}

// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    /// A folder short of a shard, a tokenizer, or the end of its weights says
    /// which; an index left from before a conversion does not count against it.
    #[test]
    fn a_folder_lacks_the_files_that_are_not_there_or_were_cut_short() {
        let dir = std::env::temp_dir().join(format!("chaty-mlx-whole-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let header = br#"{"__metadata__":{"format":"mlx"},"b":{"dtype":"F32","shape":[4],"data_offsets":[16,32]},"a":{"dtype":"F32","shape":[4],"data_offsets":[0,16]}}"#;
        let mut st = (header.len() as u64).to_le_bytes().to_vec();
        st.extend_from_slice(header);
        st.resize(st.len() + 32, 0);
        let put = |n: &str, b: &[u8]| std::fs::write(dir.join(n), b).unwrap();
        put("config.json", b"{}");
        put("model.safetensors", &st);
        assert_eq!(super::lacking(&dir), ["tokenizer.json"]);
        put("tokenizer.json", br#"{"model":{"#);
        assert_eq!(super::lacking(&dir), ["tokenizer.json"], "cut short");
        put("tokenizer.json", br#"{"model":{}}"#);
        assert!(super::lacking(&dir).is_empty());
        put("model.safetensors.index.json", br#"{"weight_map":{"a":"model-00001-of-00002.safetensors","b":"model-00002-of-00002.safetensors"}}"#);
        assert!(super::lacking(&dir).is_empty(), "an index of files this folder never had");
        put("model.safetensors", &st[..st.len() - 1]);
        assert_eq!(super::lacking(&dir), ["model.safetensors"]);
        std::fs::remove_file(dir.join("model.safetensors")).unwrap();
        put("model-00001-of-00002.safetensors", &st);
        assert_eq!(super::lacking(&dir), ["model-00002-of-00002.safetensors"], "by the index");
        std::fs::remove_file(dir.join("model.safetensors.index.json")).unwrap();
        assert_eq!(super::lacking(&dir), ["model-00002-of-00002.safetensors"], "by the shards' own count");
        put("model-00002-of-00002.safetensors", &st);
        assert!(super::lacking(&dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// An architecture the MLX engine lacks is named, with somewhere to go —
    /// not passed on as the Swift error's own spelling.
    #[test]
    fn an_unsupported_architecture_says_what_to_do() {
        let msg = super::explain_mlx_refusal("Error: unsupportedModelType(\"glm4_moe_lite\")");
        assert!(msg.contains("glm4_moe_lite"), "{msg}");
        assert!(msg.contains("GGUF"), "{msg}");
        assert!(!msg.contains("unsupportedModelType"), "{msg}");
        // A converter that shipped only SentencePiece's model.
        let tok = super::explain_mlx_refusal("configurationMissing(\"tokenizer.json\")");
        assert!(tok.contains("tokenizer.json") && tok.contains("GGUF"), "{tok}");
        let other = super::explain_mlx_refusal("configurationMissing(\"config.json\")");
        assert!(other.contains("config.json"), "{other}");
        // Anything else keeps the engine's words, after a lead in the
        // user's language.
        let raw = super::explain_mlx_refusal("out of memory");
        assert!(raw.ends_with("out of memory") && raw.len() > "out of memory".len(), "{raw}");
    }


    /// Build a minimal valid safetensors file: `u64 len | header JSON | data`.
    fn write_st(path: &std::path::Path, keys: &[&str], data: &[u8]) -> usize {
        let mut header = serde_json::Map::new();
        let mut off = 0usize;
        for k in keys {
            let end = off + data.len() / keys.len();
            header.insert(
                k.to_string(),
                serde_json::json!({"dtype": "U8", "shape": [data.len() / keys.len()], "data_offsets": [off, end]}),
            );
            off = end;
        }
        let json = serde_json::to_string(&serde_json::Value::Object(header)).unwrap();
        let mut bytes = (json.len() as u64).to_le_bytes().to_vec();
        bytes.extend_from_slice(json.as_bytes());
        bytes.extend_from_slice(data);
        std::fs::write(path, &bytes).unwrap();
        bytes.len()
    }

    /// The wrapper heal strips a uniform `language_model.` prefix in place —
    /// same file size, data bytes untouched — and leaves VLM configs and
    /// mixed trees alone.
    #[test]
    fn wrapped_weight_prefix_heals_in_place() {
        let dir = std::env::temp_dir().join(format!("chaty-sthea-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("config.json"), r#"{"model_type":"lfm2"}"#).unwrap();
        let shard = dir.join("model.safetensors");
        let data = b"ABCDEFGH".to_vec();
        let total = write_st(
            &shard,
            &["language_model.model.embed_tokens.weight", "language_model.model.norm.weight"],
            &data,
        );
        std::fs::write(
            dir.join("model.safetensors.index.json"),
            r#"{"weight_map":{"language_model.model.embed_tokens.weight":"model.safetensors","language_model.model.norm.weight":"model.safetensors"}}"#,
        )
        .unwrap();

        super::heal_wrapped_weight_prefix(&dir).unwrap();

        let bytes = std::fs::read(&shard).unwrap();
        assert_eq!(bytes.len(), total, "file size must not change");
        assert_eq!(&bytes[bytes.len() - 8..], data.as_slice(), "tensor data must not move");
        let (_, json) = super::read_st_header(&shard).unwrap();
        let keys: Vec<&str> = json.as_object().unwrap().keys().map(|s| s.as_str()).collect();
        assert!(keys.contains(&"model.embed_tokens.weight"), "{keys:?}");
        assert!(keys.contains(&"model.norm.weight"));
        assert!(!keys.iter().any(|k| k.starts_with("language_model.")));
        let idx = std::fs::read_to_string(dir.join("model.safetensors.index.json")).unwrap();
        assert!(idx.contains(r#""model.embed_tokens.weight""#));
        assert!(!idx.contains("language_model."));

        // Idempotent: a second heal is a no-op (keys no longer wear the prefix).
        super::heal_wrapped_weight_prefix(&dir).unwrap();
        assert_eq!(std::fs::read(&shard).unwrap().len(), total);

        // A VL config SHELL on a text-only weight tree still heals — the
        // LFM2.5 quats ship exactly this (vision_config present, zero
        // vision_tower weights).
        let vdir = dir.join("vlshell");
        std::fs::create_dir_all(&vdir).unwrap();
        std::fs::write(vdir.join("config.json"), r#"{"model_type":"x","vision_config":{}}"#).unwrap();
        let vshard = vdir.join("model.safetensors");
        write_st(&vshard, &["language_model.model.a"], b"12345678");
        super::heal_wrapped_weight_prefix(&vdir).unwrap();
        let (_, vjson) = super::read_st_header(&vshard).unwrap();
        assert!(vjson.as_object().unwrap().contains_key("model.a"), "VL shell over text tree heals");

        // A mixed tree (vision_tower sibling) stays untouched even without
        // a vision_config — the uniform-wrapper condition fails.
        let mdir = dir.join("mixed");
        std::fs::create_dir_all(&mdir).unwrap();
        std::fs::write(mdir.join("config.json"), r#"{"model_type":"x"}"#).unwrap();
        let mshard = mdir.join("model.safetensors");
        write_st(&mshard, &["language_model.model.a", "vision_tower.b"], b"12345678");
        let before = std::fs::read(&mshard).unwrap();
        super::heal_wrapped_weight_prefix(&mdir).unwrap();
        assert_eq!(std::fs::read(&mshard).unwrap(), before, "mixed tree must stay untouched");

        // LFM2.5 config heal: block_ff_dim mirrored from intermediate_size,
        // only for lfm2, only when absent.
        let ldir = dir.join("lfm");
        std::fs::create_dir_all(&ldir).unwrap();
        std::fs::write(
            ldir.join("config.json"),
            r#"{"model_type":"lfm2","intermediate_size":10752}"#,
        )
        .unwrap();
        super::heal_lfm2_ff_dim(&ldir).unwrap();
        let cfg = std::fs::read_to_string(ldir.join("config.json")).unwrap();
        assert!(cfg.contains(r#""block_ff_dim": 10752"#), "{cfg}");
        // Idempotent + other archs untouched.
        super::heal_lfm2_ff_dim(&ldir).unwrap();
        std::fs::write(ldir.join("config.json"), r#"{"model_type":"qwen3","intermediate_size":5}"#)
            .unwrap();
        super::heal_lfm2_ff_dim(&ldir).unwrap();
        assert!(!std::fs::read_to_string(ldir.join("config.json")).unwrap().contains("block_ff_dim"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The vision pixel budget follows HEADROOM (Metal ceiling − weights):
    /// tight boxes halve to 0.5 MP regardless of model size, roomy boxes keep
    /// the full megapixel — a big model on a big machine is not punished.
    #[test]
    fn vision_cap_follows_runtime_headroom() {
        // The 2026-08-01 crash config: 35.5 GB weights, 40.2 GB ceiling.
        assert_eq!(super::vision_cap_for(35_500, Some(40_200)), 500_000);
        // Same model on a 128 GB Studio (~100 GB ceiling): full budget.
        assert_eq!(super::vision_cap_for(35_500, Some(100_000)), 1_000_000);
        // Mid model on a small box: tight even though the model is "small".
        assert_eq!(super::vision_cap_for(12_000, Some(17_000)), 500_000);
        // Comfortable headroom exactly at / above the line.
        assert_eq!(super::vision_cap_for(17_000, Some(40_200)), 1_000_000);
        // Ceiling unknown → conservative weight fallback.
        assert_eq!(super::vision_cap_for(35_500, None), 500_000);
        assert_eq!(super::vision_cap_for(17_000, None), 1_000_000);
    }

    /// A sidecar copy without its Metal resource bundle dies at startup with
    /// an unhelpful "sidecar exited unexpectedly"; the search must prefer a
    /// complete copy over a bare one that merely sits closer to the exe.
    #[test]
    fn sidecar_search_prefers_the_copy_with_its_resource_bundle() {
        let tmp = std::env::temp_dir().join(format!("chaty-sidecar-{}", std::process::id()));
        let bare = tmp.join("staged");
        let full = tmp.join("shipped");
        std::fs::create_dir_all(&bare).unwrap();
        std::fs::create_dir_all(&full).unwrap();
        std::fs::write(bare.join("chaty-mlx"), b"x").unwrap();
        std::fs::write(full.join("chaty-mlx"), b"x").unwrap();
        std::fs::create_dir_all(full.join("mlx-swift_Cmlx.bundle")).unwrap();

        let candidates = vec![bare.join("chaty-mlx"), full.join("chaty-mlx")];
        let existing: Vec<std::path::PathBuf> =
            candidates.into_iter().filter(|p| p.is_file()).collect();
        let picked = existing
            .iter()
            .find(|p| p.with_file_name("mlx-swift_Cmlx.bundle").exists())
            .or_else(|| existing.first())
            .cloned()
            .unwrap();
        assert_eq!(picked, full.join("chaty-mlx"), "must skip the bundle-less copy");

        // With no complete copy anywhere, fall back rather than find nothing.
        let only_bare = [bare.join("chaty-mlx")];
        let picked2 = only_bare
            .iter()
            .find(|p| p.with_file_name("mlx-swift_Cmlx.bundle").exists())
            .or_else(|| only_bare.first())
            .cloned()
            .unwrap();
        assert_eq!(picked2, bare.join("chaty-mlx"));
        std::fs::remove_dir_all(&tmp).ok();
    }

    use super::*;
    use crate::inference::{ChatMessage, GenParams, Role};

    #[test]
    fn stopwatch_holds_back_and_trims() {
        let mut w = StopWatch::new(&["STOP".to_string()]);
        // "ST" could still become STOP → held back.
        let (out, hit) = w.feed("Hello ST");
        assert_eq!(out, "Hello ");
        assert!(!hit);
        // "STAR" breaks the partial match → releases everything safe.
        let (out, hit) = w.feed("AR");
        assert_eq!(out, "STAR");
        assert!(!hit);
        // Full match across chunks → trims the stop and everything after.
        let (out, hit) = w.feed(" go ST");
        assert_eq!(out, " go ");
        assert!(!hit);
        let (out, hit) = w.feed("OP tail");
        assert_eq!(out, "");
        assert!(hit);
    }

    #[test]
    fn stopwatch_flush_releases_partial() {
        let mut w = StopWatch::new(&["<END>".to_string()]);
        let (out, hit) = w.feed("done <EN");
        assert_eq!(out, "done ");
        assert!(!hit);
        assert_eq!(w.flush(), "<EN");
    }

    #[test]
    fn stopwatch_multibyte_safe() {
        let mut w = StopWatch::new(&["стоп".to_string()]);
        let (out, hit) = w.feed("привет ст");
        assert!(!hit);
        assert!(out.ends_with("привет ") || out == "привет ");
        let (out2, hit2) = w.feed("оп next");
        assert_eq!(out2, "");
        assert!(hit2);
    }

    #[test]
    fn detects_mlx_dirs() {
        let tmp = std::env::temp_dir().join(format!("chaty-mlx-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        assert!(!is_mlx_dir(&tmp));
        std::fs::write(tmp.join("config.json"), "{}").unwrap();
        assert!(!is_mlx_dir(&tmp));
        std::fs::write(tmp.join("model.safetensors"), [0u8; 8]).unwrap();
        assert!(is_mlx_dir(&tmp));
        assert_eq!(mlx_dir_size_mb(&tmp), 0); // 8 bytes rounds to 0 MiB
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// Full plumbing test against a scripted fake sidecar: handshake, load
    /// info mapping, token streaming, stop-sequence trimming.
    #[cfg(unix)]
    #[test]
    fn mock_sidecar_end_to_end() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = std::env::temp_dir().join(format!("chaty-mlx-mock-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        // A fake model folder…
        let model = tmp.join("TinyModel");
        std::fs::create_dir_all(&model).unwrap();
        std::fs::write(model.join("config.json"), "{}").unwrap();
        std::fs::write(model.join("model.safetensors"), [0u8; 16]).unwrap();

        // …and a fake sidecar that speaks the protocol.
        let script = tmp.join("mock-sidecar.sh");
        std::fs::write(
            &script,
            r#"#!/bin/bash
echo '{"event":"ready"}'
while IFS= read -r line; do
  case "$line" in
    *'"load"'*)
      echo '{"event":"loadProgress","frac":0.5}'
      echo '{"event":"loaded","info":{"arch":"qwen3","nLayer":2,"nEmbd":64,"nCtxTrain":4096,"nCtx":2048,"quant":"4-bit","sizeMb":123,"paramsB":0.6,"hasChatTemplate":true,"supportsThinking":true,"thinkArg":true,"multimodal":false}}'
      ;;
    *'"generate"'*)
      echo '{"event":"prefill","processed":512,"total":1000}'
      echo '{"event":"token","text":"Hello wo"}'
      echo '{"event":"token","text":"rld ST"}'
      echo '{"event":"token","text":"OP hidden tail"}'
      echo '{"event":"done","promptTokens":1000,"completionTokens":5,"tokensPerSecond":42.0,"stopReason":"eos"}'
      ;;
    *'"cancel"'*) : ;;
    *'"quit"'*) exit 0 ;;
  esac
done
"#,
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let progress = Arc::new(Mutex::new(Vec::<f32>::new()));
        let p2 = progress.clone();
        let (engine, info) = MlxEngine::load_with_sidecar(
            &script,
            model.to_str().unwrap(),
            Some(2048),
            None,
            true,
            move |f| p2.lock().unwrap().push(f),
        )
        .expect("mock load");

        assert_eq!(info.backend, "mlx");
        assert_eq!(info.arch.as_deref(), Some("qwen3"));
        assert_eq!(info.n_ctx, Some(2048));
        assert_eq!(info.quant.as_deref(), Some("4-bit"));
        assert!(info.supports_thinking);
        assert!(!info.think_switch);
        assert_eq!(info.gpu_layers, 2);
        assert!(!progress.lock().unwrap().is_empty());

        // Stop sequence "STOP" must trim mid-stream, boundary-safely.
        let req = GenRequest {
            messages: vec![ChatMessage {
                role: Role::User,
                content: "hi".into(),
                images: vec![],
                reasoning_content: None,
}],
            params: GenParams { stop: vec!["STOP".into()], ..Default::default() },
        };
        let cancel = Arc::new(AtomicBool::new(false));
        let text = tokio::runtime::Runtime::new()
            .unwrap()
            .block_on(engine.generate_collect(req, cancel))
            .expect("collect");
        assert_eq!(text, "Hello world ");

        engine.unload(); // kills the mock; must not hang
        let _ = std::fs::remove_dir_all(&tmp);
    }
}

/// Real-model e2e — needs the compiled sidecar (Xcode build) and a local MLX
/// model folder:
///   CHATY_TEST_MLX=/path/to/models/Qwen3-4B-4bit \
///     cargo test --lib mlx_e2e -- --ignored --nocapture
#[cfg(test)]
mod mlx_e2e {
    use super::*;
    use crate::inference::{ChatMessage, GenParams, GenRequest, Role};

    fn model_dir() -> String {
        std::env::var("CHATY_TEST_MLX").expect("set CHATY_TEST_MLX=<mlx model dir>")
    }

    fn req(prompt: &str, params: GenParams) -> GenRequest {
        GenRequest {
            messages: vec![ChatMessage { role: Role::User, content: prompt.into(), images: vec![], reasoning_content: None }],
            params,
        }
    }

    fn rt() -> tokio::runtime::Runtime {
        tokio::runtime::Runtime::new().unwrap()
    }

    #[test]
    #[ignore]
    fn mlx_e2e_generate_stop_think_cancel_unload() {
        let dir = model_dir();
        let t0 = std::time::Instant::now();
        let (engine, info) =
            MlxEngine::load(&dir, Some(8192), None, true, |f| eprintln!("load {:.0}%", f * 100.0))
                .expect("load MLX model");
        eprintln!("loaded {} in {:?}: {info:?}", info.name, t0.elapsed());
        assert_eq!(info.backend, "mlx");
        assert!(info.loaded);
        assert!(info.n_ctx.unwrap_or(0) > 0);

        // 1. Plain generation answers a trivial question. (Kept to recall
        // knowledge, not arithmetic — tiny quants flub "2+2" with thinking
        // off, identically to the mlx-lm reference implementation.)
        let cancel = Arc::new(AtomicBool::new(false));
        let text = rt()
            .block_on(engine.generate_collect(
                req("Name the capital of France. Answer with one word.", GenParams {
                    max_tokens: 64,
                    think: Some(false),
                    ..Default::default()
                }),
                cancel.clone(),
            ))
            .expect("generate");
        eprintln!("answer: {text:?}");
        assert!(text.to_lowercase().contains("paris"), "expected 'Paris' in: {text}");
        assert!(!text.contains("<think>"), "think=false must suppress reasoning: {text}");

        // 2. Stop sequences trim mid-stream (engine-side holdback).
        let text = rt()
            .block_on(engine.generate_collect(
                req("Count from 1 to 20 as words, comma-separated: one, two, three,", GenParams {
                    max_tokens: 200,
                    stop: vec!["seven".into()],
                    think: Some(false),
                    ..Default::default()
                }),
                Arc::new(AtomicBool::new(false)),
            ))
            .expect("generate with stop");
        eprintln!("stopped: {text}");
        assert!(!text.contains("seven"), "stop sequence must trim: {text}");

        // 3. Second request on the same engine: KV template-prefix reuse must
        // not corrupt the context (coherent, clean output — knowledge-level
        // asserts are unreliable on 0.6B-class quants and belong to a 4B run).
        let text = rt()
            .block_on(engine.generate_collect(
                req("Name the capital of Japan. Answer with one word.", GenParams {
                    max_tokens: 64,
                    think: Some(false),
                    ..Default::default()
                }),
                Arc::new(AtomicBool::new(false)),
            ))
            .expect("turn 2");
        eprintln!("turn2: {text:?}");
        assert!(!text.trim().is_empty(), "turn 2 produced no text");
        assert!(!text.contains("<think>"), "think=false must hold on turn 2: {text}");

        // 4. Cancellation: flag pre-set → returns quickly with no panic.
        let cancelled = Arc::new(AtomicBool::new(true));
        let t1 = std::time::Instant::now();
        let _ = rt().block_on(engine.generate_collect(
            req("Write a 2000-word essay about oceans.", GenParams::default()),
            cancelled,
        ));
        assert!(t1.elapsed() < Duration::from_secs(30), "cancel must cut generation short");

        // 5. Unload kills the sidecar; further work must fail, not hang.
        engine.unload();
        let after = rt().block_on(engine.generate_collect(
            req("hello", GenParams::default()),
            Arc::new(AtomicBool::new(false)),
        ));
        assert!(after.is_err(), "generate after unload must error");
    }

    /// Streaming path: Started → (Prefill…) → Token… → Done with stats.
    /// Cross-conversation isolation: after generating in conversation A, a
    /// brand-new conversation B must never see A's content. Regression test
    /// for the MambaCache.offset bug — hybrid models reported offset 0, the
    /// engine concluded "nothing to trim", and B's prompt was appended on top
    /// of A's KV (the model visibly recalled A's prompt and derailed).
    #[test]
    #[ignore]
    fn mlx_e2e_no_cross_conversation_bleed() {
        let dir = model_dir();
        let (engine, info) = MlxEngine::load(&dir, Some(8192), None, true, |_| {}).expect("load");
        let hybrid = info.arch.as_deref().unwrap_or("").starts_with("qwen3_5");
        let rt = rt();

        let run = |content: &str| -> (String, u64) {
            let events = Arc::new(Mutex::new(Vec::<String>::new()));
            let ev2 = events.clone();
            let sink = Channel::new(move |body: tauri::ipc::InvokeResponseBody| {
                if let tauri::ipc::InvokeResponseBody::Json(s) = body {
                    ev2.lock().unwrap().push(s);
                }
                Ok(())
            });
            let req = GenRequest {
                messages: vec![ChatMessage {
                    role: Role::User,
                    content: content.into(),
                    images: vec![],
                    reasoning_content: None,
}],
                params: GenParams { max_tokens: 96, think: Some(false), temperature: 0.0, ..Default::default() },
            };
            rt.block_on(engine.generate(req, sink, Arc::new(AtomicBool::new(false))))
                .expect("generate");
            let evs = events.lock().unwrap();
            let mut text = String::new();
            let mut reused = 0;
            for e in evs.iter() {
                let v: serde_json::Value = serde_json::from_str(e).unwrap();
                match v["type"].as_str() {
                    Some("token") => text.push_str(v["text"].as_str().unwrap_or("")),
                    Some("done") => reused = v["stats"]["reused"].as_u64().unwrap_or(0),
                    _ => {}
                }
            }
            (text, reused)
        };

        // Conversation A: plant a distinctive canary.
        let (a, _) = run("The secret codeword is BANANA. Acknowledge with OK and nothing else.");
        eprintln!("conv A answer: {a:?}");

        // Conversation B: totally unrelated. Any trace of A = contamination.
        let (b, reused_b) =
            run("Name the capital of France. Answer with one word only.");
        eprintln!("conv B answer: {b:?}, reused: {reused_b} (hybrid={hybrid})");
        let lb = b.to_lowercase();
        assert!(lb.contains("paris"), "expected 'Paris' in: {b}");
        assert!(
            !lb.contains("banana") && !lb.contains("codeword") && !lb.contains("secret"),
            "conversation A leaked into B: {b}"
        );
        if hybrid {
            // Non-trimmable caches can never resume — anything else means the
            // old conversation's KV was reused (the contamination bug).
            assert_eq!(reused_b, 0, "hybrid model must re-prefill from scratch");
        }
        engine.unload();
    }

    #[test]
    #[ignore]
    fn mlx_e2e_stream_events() {
        let dir = model_dir();
        let (engine, _info) = MlxEngine::load(&dir, Some(8192), None, true, |_| {}).expect("load");
        let events = Arc::new(Mutex::new(Vec::<String>::new()));
        let ev2 = events.clone();
        let sink = Channel::new(move |body: tauri::ipc::InvokeResponseBody| {
            if let tauri::ipc::InvokeResponseBody::Json(s) = body {
                ev2.lock().unwrap().push(s);
            }
            Ok(())
        });
        // A long prompt forces chunked prefill → Prefill events.
        let filler = "The quick brown fox jumps over the lazy dog. ".repeat(120);
        let req = GenRequest {
            messages: vec![ChatMessage {
                role: Role::User,
                content: format!("{filler}\nSummarize the above in one short sentence."),
                images: vec![],
                reasoning_content: None,
}],
            params: GenParams { max_tokens: 64, think: Some(false), temperature: 0.0, ..Default::default() },
        };
        rt().block_on(engine.generate(req, sink, Arc::new(AtomicBool::new(false))))
            .expect("stream");
        let evs = events.lock().unwrap();
        let joined = evs.join("\n");
        eprintln!("--- events ---\n{joined}");
        assert!(joined.contains("\"started\""), "missing Started");
        assert!(joined.contains("\"prefill\""), "missing Prefill progress for a long prompt");
        assert!(joined.contains("\"token\""), "missing Token");
        assert!(joined.contains("\"done\""), "missing Done");
        assert!(joined.contains("tokensPerSecond"), "missing stats");
        engine.unload();
    }
}

/// MLX vision e2e — needs the compiled sidecar and a natively-multimodal MLX
/// model folder (e.g. mlx-community/Qwen3.5-2B-4bit):
///   CHATY_TEST_MLX_VLM=/path/to/models/Qwen3.5-2B-4bit \
///     cargo test --lib mlx_vlm_e2e -- --ignored --nocapture --test-threads=1
/// (serial: two parallel sidecars contend for Metal and answers get flaky)
#[cfg(test)]
mod mlx_vlm_e2e {
    use super::*;
    use crate::inference::{ChatMessage, GenParams, GenRequest, Role};

    #[test]
    #[ignore]
    fn mlx_vlm_e2e_sees_colors_then_chats() {
        let dir = std::env::var("CHATY_TEST_MLX_VLM").expect("set CHATY_TEST_MLX_VLM=<mlx vlm dir>");
        let (engine, info) = MlxEngine::load(&dir, Some(8192), None, true, |_| {}).expect("load VLM");
        assert!(info.multimodal, "config has a vision tower");
        assert!(info.vision_ready, "MLX VLM must report vision_ready");

        // A solid red square — unambiguous even for a 2B quant.
        let img = image::RgbImage::from_pixel(96, 96, image::Rgb([220, 20, 20]));
        let img_path = std::env::temp_dir().join("chaty-mlx-vlm-red.png");
        img.save(&img_path).expect("write test image");

        let rt = tokio::runtime::Runtime::new().unwrap();
        let req = GenRequest {
            messages: vec![ChatMessage {
                role: Role::User,
                content: "What is the dominant color of this image? Answer with one word."
                    .into(),
                images: vec![img_path.to_string_lossy().to_string()],
                reasoning_content: None,
}],
            params: GenParams { max_tokens: 160, think: Some(false), temperature: 0.0, ..Default::default() },
        };
        let text = rt
            .block_on(engine.generate_collect(req, Arc::new(AtomicBool::new(false))))
            .expect("vision generate");
        eprintln!("vision answer: {text:?}");
        assert!(text.to_lowercase().contains("red"), "expected 'red' in: {text}");

        // A text-only follow-up must still work (image turn resets the KV
        // cache; the next turn re-prefils clean).
        let req = GenRequest {
            messages: vec![ChatMessage {
                role: Role::User,
                content: "Name the capital of France. One word.".into(),
                images: vec![],
                reasoning_content: None,
}],
            params: GenParams { max_tokens: 64, think: Some(false), temperature: 0.0, ..Default::default() },
        };
        let text = rt
            .block_on(engine.generate_collect(req, Arc::new(AtomicBool::new(false))))
            .expect("text follow-up");
        eprintln!("follow-up: {text:?}");
        assert!(text.to_lowercase().contains("paris"), "expected 'Paris' in: {text}");
        engine.unload();
    }

    /// Community quants sometimes ship a VLM checkpoint without its processor
    /// configs (no preprocessor_config.json / processor_config.json) — the
    /// sidecar heals the folder by synthesizing one from config.json's
    /// vision_config instead of refusing to load. Prove it on a symlink clone
    /// of the test model with those files stripped.
    // MLX runs through the Apple-Silicon sidecar; unix-only (symlink) so the
    // Windows `cargo test` build doesn't trip over it.
    #[cfg(unix)]
    #[test]
    #[ignore]
    fn mlx_vlm_e2e_heals_missing_processor_configs() {
        let dir = std::env::var("CHATY_TEST_MLX_VLM").expect("set CHATY_TEST_MLX_VLM=<mlx vlm dir>");
        let clone = std::env::temp_dir().join("chaty-mlx-heal-e2e");
        let _ = std::fs::remove_dir_all(&clone);
        std::fs::create_dir_all(&clone).expect("mkdir clone");
        for entry in std::fs::read_dir(&dir).expect("read model dir").flatten() {
            let name = entry.file_name();
            let n = name.to_string_lossy().to_string();
            if n.contains("preprocessor_config") || n == "processor_config.json" {
                continue; // the files the broken quants forgot to ship
            }
            std::os::unix::fs::symlink(entry.path(), clone.join(&name)).expect("symlink");
        }

        let (engine, info) =
            MlxEngine::load(clone.to_str().unwrap(), Some(8192), None, true, |_| {}).expect("healed load");
        assert!(info.vision_ready, "healed VLM must still be vision-ready");
        assert!(
            clone.join("preprocessor_config.json").is_file(),
            "sidecar must synthesize preprocessor_config.json"
        );

        // The synthesized processor must actually work end to end.
        let img = image::RgbImage::from_pixel(96, 96, image::Rgb([220, 20, 20]));
        let img_path = std::env::temp_dir().join("chaty-mlx-heal-red.png");
        img.save(&img_path).expect("write test image");
        let rt = tokio::runtime::Runtime::new().unwrap();
        let req = GenRequest {
            messages: vec![ChatMessage {
                role: Role::User,
                content: "What is the dominant color of this image? Answer with one word.".into(),
                images: vec![img_path.to_string_lossy().to_string()],
                reasoning_content: None,
}],
            params: GenParams { max_tokens: 160, think: Some(false), temperature: 0.0, ..Default::default() },
        };
        let text = rt
            .block_on(engine.generate_collect(req, Arc::new(AtomicBool::new(false))))
            .expect("vision generate on healed clone");
        eprintln!("healed-clone vision answer: {text:?}");
        assert!(text.to_lowercase().contains("red"), "expected 'red' in: {text}");
        engine.unload();
        let _ = std::fs::remove_dir_all(&clone);
    }

    /// A 2x full-page browser screenshot easily reaches 15+ megapixels. Fed
    /// raw, the vision tower blows past Metal's limits inside mlx_eval and
    /// mlx-swift's error handler fatalError()s the whole sidecar ("MLX 引擎
    /// 意外退出"). The engine must downscale oversized images to the shared
    /// vision cap before they cross the stdio boundary — same as GGUF.
    #[test]
    #[ignore]
    fn mlx_vlm_e2e_oversized_screenshot_survives() {
        let dir = std::env::var("CHATY_TEST_MLX_VLM").expect("set CHATY_TEST_MLX_VLM=<mlx vlm dir>");
        let (engine, _info) = MlxEngine::load(&dir, Some(8192), None, true, |_| {}).expect("load VLM");

        // Tall red "page" at 2x-screenshot proportions: 2200x7000 = 15.4 MP.
        let img = image::RgbImage::from_pixel(2200, 7000, image::Rgb([220, 20, 20]));
        let img_path = std::env::temp_dir().join("chaty-mlx-vlm-huge-red.png");
        img.save(&img_path).expect("write huge test image");

        let rt = tokio::runtime::Runtime::new().unwrap();
        let req = GenRequest {
            messages: vec![ChatMessage {
                role: Role::User,
                content: "What is the dominant color of this image? Answer with one word."
                    .into(),
                images: vec![img_path.to_string_lossy().to_string()],
                reasoning_content: None,
}],
            params: GenParams { max_tokens: 160, think: Some(false), temperature: 0.0, ..Default::default() },
        };
        let text = rt
            .block_on(engine.generate_collect(req, Arc::new(AtomicBool::new(false))))
            .expect("oversized image must not kill the sidecar");
        eprintln!("huge-image answer: {text:?}");
        assert!(text.to_lowercase().contains("red"), "expected 'red' in: {text}");

        // The sidecar must still be alive and conversational afterwards.
        let req = GenRequest {
            messages: vec![ChatMessage {
                role: Role::User,
                content: "Name the capital of France. One word.".into(),
                images: vec![],
                reasoning_content: None,
}],
            params: GenParams { max_tokens: 64, think: Some(false), temperature: 0.0, ..Default::default() },
        };
        let text = rt
            .block_on(engine.generate_collect(req, Arc::new(AtomicBool::new(false))))
            .expect("text follow-up after huge image");
        assert!(text.to_lowercase().contains("paris"), "expected 'Paris' in: {text}");
        engine.unload();
    }

    /// Image-turn prefill progress + the GGUF media-cache analogue: a text
    /// follow-up in the same conversation must not re-encode the image on a
    /// dense VLM — its trimmable cache resumes past the media prefix, so the
    /// first prefill event starts beyond zero — while a hybrid one (qwen3_5 /
    /// qwen3_6, whose Mamba state can't rewind) re-prefills from zero, still
    /// with progress events. Both variants must answer correctly.
    #[test]
    #[ignore]
    fn mlx_vlm_e2e_prefill_progress_and_reuse() {
        let dir = std::env::var("CHATY_TEST_MLX_VLM").expect("set CHATY_TEST_MLX_VLM=<mlx vlm dir>");
        let (engine, info) = MlxEngine::load(&dir, Some(8192), None, true, |_| {}).expect("load VLM");
        assert!(info.vision_ready, "MLX VLM must report vision_ready");
        let arch = info.arch.clone().unwrap_or_default();

        let img = image::RgbImage::from_pixel(96, 96, image::Rgb([220, 20, 20]));
        let img_path = std::env::temp_dir().join("chaty-mlx-vlm-red-reuse.png");
        img.save(&img_path).expect("write test image");

        let rt = tokio::runtime::Runtime::new().unwrap();
        let run = |messages: Vec<ChatMessage>| -> (String, Vec<(u64, u64)>) {
            let events = Arc::new(Mutex::new(Vec::<String>::new()));
            let ev2 = events.clone();
            let sink = Channel::new(move |body: tauri::ipc::InvokeResponseBody| {
                if let tauri::ipc::InvokeResponseBody::Json(s) = body {
                    ev2.lock().unwrap().push(s);
                }
                Ok(())
            });
            let req = GenRequest {
                messages,
                params: GenParams { max_tokens: 160, think: Some(false), temperature: 0.0, ..Default::default() },
            };
            rt.block_on(engine.generate(req, sink, Arc::new(AtomicBool::new(false))))
                .expect("generate");
            let evs = events.lock().unwrap();
            let mut text = String::new();
            let mut prefills = Vec::new();
            for e in evs.iter() {
                let v: serde_json::Value = serde_json::from_str(e).unwrap();
                match v["type"].as_str() {
                    Some("prefill") => prefills.push((
                        v["processed"].as_u64().unwrap_or(0),
                        v["total"].as_u64().unwrap_or(0),
                    )),
                    Some("token") => text.push_str(v["text"].as_str().unwrap_or("")),
                    _ => {}
                }
            }
            (text, prefills)
        };

        // Turn 1: the vision turn itself must show prefill progress (the
        // Code-mode ring) — media turns always emit, starting at zero.
        let img_msg = ChatMessage {
            role: Role::User,
            content: "What is the dominant color of this image? Answer with one word.".into(),
            images: vec![img_path.to_string_lossy().to_string()],
            reasoning_content: None,
};
        let (answer1, prefills1) = run(vec![img_msg.clone()]);
        eprintln!("turn1 answer: {answer1:?}, prefills: {prefills1:?}");
        assert!(answer1.to_lowercase().contains("red"), "expected 'red' in: {answer1}");
        assert!(!prefills1.is_empty(), "vision turn must emit prefill progress");
        assert_eq!(prefills1[0].0, 0, "fresh vision turn starts at zero");

        // Turn 2: same conversation grows by the reply and a long text
        // follow-up (the Code-mode tool-loop shape).
        let filler = "Notes: the quick brown fox jumps over the lazy dog. ".repeat(60);
        let (answer2, prefills2) = run(vec![
            img_msg,
            ChatMessage { role: Role::Assistant, content: answer1.clone(), images: vec![], reasoning_content: None },
            ChatMessage {
                role: Role::User,
                content: format!("{filler}\nNow name the capital of France. One word."),
                images: vec![],
                reasoning_content: None,
},
        ]);
        eprintln!("turn2 answer: {answer2:?}, prefills: {prefills2:?}");
        assert!(answer2.to_lowercase().contains("paris"), "expected 'Paris' in: {answer2}");
        assert!(!prefills2.is_empty(), "long follow-up must emit prefill progress");
        // This follow-up only ADDS to what turn 1 left cached, and growing a
        // recurrent state forward is the one thing it can do — what a hybrid
        // cannot do is rewind to a midpoint. So every arch must resume here,
        // hybrid included; this used to assert the opposite for Qwen3.5/3.6,
        // which described a loop that rewrote the turn it had just generated
        // rather than anything the architecture imposes.
        assert!(
            prefills2[0].0 > 0,
            "an appended turn must resume past the cached image prefix ({arch}), got {:?}",
            prefills2
        );
        engine.unload();
    }
}

/// Memory hygiene across repeated load/eject cycles — the sidecar must die
/// on every unload and the PARENT process must not accumulate memory (the
/// weights live in the child, so parent growth means a plumbing leak).
///   CHATY_TEST_MLX=<model dir> cargo test --lib mlx_e2e_memory_cycles -- --ignored --nocapture
#[cfg(test)]
mod mlx_mem_e2e {
    use super::*;
    use crate::inference::{ChatMessage, GenParams, GenRequest, Role};

    fn sidecar_pid(engine: &MlxEngine) -> Option<u32> {
        engine.child.lock().ok()?.as_ref().map(|c| c.id())
    }

    fn pid_alive(pid: u32) -> bool {
        std::process::Command::new("ps")
            .args(["-p", &pid.to_string(), "-o", "pid="])
            .output()
            .is_ok_and(|o| !o.stdout.is_empty())
    }

    #[test]
    #[ignore]
    fn mlx_e2e_memory_cycles() {
        let dir = std::env::var("CHATY_TEST_MLX").expect("set CHATY_TEST_MLX=<mlx model dir>");
        let me = sysinfo::Pid::from_u32(std::process::id());
        let mut sys = sysinfo::System::new();
        let probe = |sys: &mut sysinfo::System| -> u64 {
            sys.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[me]), true);
            sys.process(me).map(|p| p.memory()).unwrap_or(0)
        };
        let rt = tokio::runtime::Runtime::new().unwrap();
        let base = probe(&mut sys);

        for cycle in 0..5 {
            let (engine, _info) = MlxEngine::load(&dir, Some(4096), None, true, |_| {}).expect("load");
            let pid = sidecar_pid(&engine).expect("sidecar pid");
            assert!(pid_alive(pid), "cycle {cycle}: sidecar not running after load");

            let req = GenRequest {
                messages: vec![ChatMessage {
                    role: Role::User,
                    content: "Say OK.".into(),
                    images: vec![],
                    reasoning_content: None,
}],
                params: GenParams { max_tokens: 8, think: Some(false), temperature: 0.0, ..Default::default() },
            };
            let text = rt
                .block_on(engine.generate_collect(req, Arc::new(AtomicBool::new(false))))
                .expect("generate");
            assert!(!text.trim().is_empty(), "cycle {cycle}: empty generation");

            engine.unload();
            assert!(!pid_alive(pid), "cycle {cycle}: sidecar survived unload — memory NOT released");
        }

        let growth_mb = probe(&mut sys).saturating_sub(base) / (1024 * 1024);
        eprintln!("parent RSS growth after 5 load/eject cycles: {growth_mb} MiB");
        assert!(growth_mb < 200, "parent process leaked {growth_mb} MiB across cycles");
    }
}
