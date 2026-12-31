//! Real local inference engine backed by llama.cpp (via `llama-cpp-2`).
//!
//! Loads a GGUF file directly — tokenizer and chat template come from the
//! file's metadata, so a single `.gguf` is all the user needs.
//!
//! Each loaded model owns a dedicated worker thread holding a **persistent**
//! `LlamaContext`. Across turns the KV cache is reused by longest-common-prefix
//! matching: only the newly added tokens are decoded, so a long conversation no
//! longer re-processes its whole history every turn. This is also the substrate
//! for KV snapshot / branching.

use std::num::NonZeroU32;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

use anyhow::{bail, Context, Result};
use async_trait::async_trait;
use llama_cpp_2::context::params::{LlamaContextParams, LlamaContextType};
use llama_cpp_2::context::LlamaContext;
use llama_cpp_2::llama_backend::LlamaBackend;
use llama_cpp_2::llama_batch::LlamaBatch;
use llama_cpp_2::speculative::{MtpSpeculative, MtpSpeculativeParams};
use llama_cpp_2::model::params::LlamaModelParams;
use llama_cpp_2::model::{LlamaChatMessage, LlamaChatTemplate, LlamaModel};
use llama_cpp_2::mtmd::{
    mtmd_default_marker, MtmdBitmap, MtmdContext, MtmdContextParams, MtmdInputText,
};
use llama_cpp_2::sampling::LlamaSampler;
use llama_cpp_2::token::LlamaToken;
use llama_cpp_2::LlamaStateSeqFlags;
use tauri::ipc::Channel;

use super::kvkeep;
use super::{ChatMessage, GenParams, GenRequest, GenStats, InferenceBackend, ModelInfo, Role, StreamEvent};

// ── GPU crash guard (issue #5) ──────────────────────────────────────────────
// A broken Vulkan driver aborts the whole process DURING model load — no
// Result to catch, the window just vanishes. The guard turns that one-shot
// death into a persistent CPU fallback: an `inflight` marker is written just
// before the load and removed when load() returns (Ok or Err — a clean error
// is not a crash); if the marker is still there afterwards, the load killed
// the process, so fewer layers are offered until one survives. With none left
// the GPU is not used at all (GGML_VK_VISIBLE_DEVICES="" → the Vulkan backend
// registers zero devices), the UI says so, and it is tried again once the
// driver or the app is another.

const GPU_INFLIGHT: &str = "llama-load.inflight";
/// Pre-2.1.3 marker: its mere existence meant "GPU off, forever". Taken for a
/// cap of an older version, and never written again.
const GPU_BLOCKED: &str = "llama-gpu-blocked";
/// How many layers the engine may offload after a load killed the process, and
/// on a second line what that was learned on (see `cap_ground`).
const GPU_CAP: &str = "llama-gpu-cap";

use crate::errlog::chaty_data_dir;

/// Pure state machine over a base dir (testable): promote a stale inflight
/// marker to the persistent block, and report whether GPU must stay off.
/// PURE means no logging — the first version appended to the REAL error log
/// from in here, so every `cargo test` run stamped a false "gpu crashed"
/// entry into the dev machine's user log (the errlog-pollution sin, third
/// occurrence). The production caller logs; the state machine doesn't.
// The production caller is inside `#[cfg(windows)]`; everywhere else this is
// exercised only by its own test, which is the point of keeping it pure.
#[cfg_attr(not(windows), allow(dead_code))]
fn gpu_guard_check(base: &Path, ground: impl Fn() -> String) -> Option<i32> {
    let inflight = base.join(GPU_INFLIGHT);
    let cap_file = base.join(GPU_CAP);
    let legacy = base.join(GPU_BLOCKED);
    // A cap learned with another driver or version says nothing of this one.
    // With no layers left to offer, no load was ever on the GPU to clear it:
    // it was the CPU from then on, the driver updated or not, where the
    // message said that an update brings the GPU back.
    let mut cap = match std::fs::read_to_string(&cap_file) {
        Ok(t) if t.lines().nth(1) == Some(ground().as_str()) => cap_in(&t),
        Ok(_) => {
            let _ = std::fs::remove_file(&cap_file);
            None
        }
        Err(_) => None,
    };
    let _ = std::fs::remove_file(&legacy);
    if inflight.exists() {
        // The marker survived, so the process died inside a load. It carries
        // what that load was attempting; try half as much rather than giving
        // up on the GPU entirely. A 26B model asked to put every layer on a
        // 12 GB card takes the driver down with it — that is a reason to offer
        // fewer layers, not to spend the rest of the install on the CPU.
        let attempted: i32 = std::fs::read_to_string(&inflight)
            .ok()
            .and_then(|t| t.trim().parse().ok())
            .unwrap_or(0);
        let next = backoff_layers(attempted.max(0));
        cap = Some(cap.map_or(next, |c: i32| c.min(next)));
        let _ = std::fs::write(&cap_file, format!("{next}\n{}", ground()));
        let _ = std::fs::remove_file(&inflight);
    }
    cap
}

/// The number a cap file holds.
#[cfg_attr(not(windows), allow(dead_code))]
fn cap_in(text: &str) -> Option<i32> {
    text.lines().next().and_then(|l| l.trim().parse().ok())
}

/// What a crash was learned on: the app's version and the drivers'.
#[cfg(windows)]
fn cap_ground() -> String {
    format!("{} {}", env!("CARGO_PKG_VERSION"), crate::gpu::driver_versions()).trim().to_string()
}

/// Forget the cap — the machine is not the one that crashed any more. Called
/// when a load succeeds with the GPU.
fn clear_gpu_cap() {
    let base = chaty_data_dir();
    let _ = std::fs::remove_file(base.join(GPU_CAP));
    let _ = std::fs::remove_file(base.join(GPU_BLOCKED));
}

/// String metadata to override at load, as `(key, value)`. For now only what
/// `CHATY_KV_OVERRIDE="key=value;key=value"` asks for — a way to test what a
/// file would do with one field corrected, without rewriting the file.
fn metadata_repairs(_path: &Path) -> Vec<(String, String)> {
    std::env::var("CHATY_KV_OVERRIDE")
        .ok()
        .map(|spec| {
            spec.split(';')
                .filter_map(|kv| kv.split_once('='))
                .map(|(k, v)| (k.trim().to_string(), v.trim().to_string()))
                .collect()
        })
        .unwrap_or_default()
}

/// A string override as llama.cpp takes it: at most 127 bytes and a NUL.
fn str_override(value: &str) -> Option<llama_cpp_2::model::params::kv_overrides::ParamOverrideValue> {
    let bytes = value.as_bytes();
    if bytes.len() >= 128 || bytes.contains(&0) {
        return None;
    }
    let mut buf = [0 as std::os::raw::c_char; 128];
    for (i, b) in bytes.iter().enumerate() {
        buf[i] = *b as std::os::raw::c_char;
    }
    Some(llama_cpp_2::model::params::kv_overrides::ParamOverrideValue::Str(buf))
}

/// Known bad-conversion tells. MiniCPM 1–4 carry µP scalers that llama.cpp
/// only applies under their own architecture, so a file exported as plain
/// "llama" is broken whatever it is called.
///
/// MiniCPM5 used to be flagged wholesale — its official GGUF answered in
/// fragments here and the engine version took the blame. The real cause was
/// the rendering: its template writes its own BOS, llama.cpp's built-in
/// renderer dropped it, and the file declares no automatic one (issue #20).
/// With the template rendered as written, the official 1B and a community 2B
/// both answer properly, so the family is no longer suspect — MiniCPM5 is
/// plain llama by design.
fn conversion_suspect(name: &str, arch: &str, _tokenizer_pre: &str) -> bool {
    let n = name.to_lowercase();
    n.contains("minicpm") && !n.contains("minicpm5") && arch == "llama"
}

/// Call once at process start, BEFORE any llama backend init. Returns true
/// when GPU offload was blocked because a previous load crashed the process.
/// Windows-only in effect: the crash class is the Vulkan driver, macOS runs
/// Metal (which ignores the env), and an active guard off-Windows can only
/// produce FALSE "gpu crashed" warnings — a cargo-test on the dev Mac once
/// raced the real app into exactly that.
pub fn apply_gpu_crash_guard() -> Option<i32> {
    #[cfg(windows)]
    {
        let base = chaty_data_dir();
        let crashed = base.join(GPU_INFLIGHT).exists();
        let cap = gpu_guard_check(&base, cap_ground);
        if crashed {
            crate::errlog::append_error(
                "gpu-crash-guard",
                &match cap {
                    Some(0) => "previous model load crashed the process (likely GPU driver abort, issue #5 class); running CPU-only until the graphics driver or the app is updated".to_string(),
                    Some(n) => format!("previous model load crashed the process (likely GPU driver abort, issue #5 class); retrying with at most {n} GPU layers"),
                    None => "previous model load crashed the process".to_string(),
                },
            );
        }
        if cap == Some(0) {
            // Vulkan backend: zero visible devices = never touches the
            // driver's allocation/pipeline paths again.
            std::env::set_var("GGML_VK_VISIBLE_DEVICES", "");
        }
        return cap;
    }
    #[cfg(not(windows))]
    {
        // Hygiene only: a stale inflight marker (crashed dev build, killed
        // test run) is removed without becoming a cap.
        let _ = std::fs::remove_file(chaty_data_dir().join(GPU_INFLIGHT));
        None
    }
}

/// Whether the guard is currently blocking GPU offload (for the load reply).
/// The current cap, if a previous load crashed. `Some(0)` is CPU-only.
pub fn gpu_layer_cap() -> Option<i32> {
    #[cfg(windows)]
    {
        let base = chaty_data_dir();
        return std::fs::read_to_string(base.join(GPU_CAP)).ok().and_then(|t| cap_in(&t));
    }
    #[cfg(not(windows))]
    None
}

/// A load the user cancelled ended its engine inside the load, which left the
/// marker behind as a crash would: taken away, so the next load is not capped.
pub(crate) fn clear_load_marker() {
    let _ = std::fs::remove_file(chaty_data_dir().join(GPU_INFLIGHT));
}

/// Removes the marker when load() returns — normally OR with an error. Only
/// a process death leaves it behind, which is exactly the signal we want.
/// Armed on Windows only (see apply_gpu_crash_guard).
pub(crate) struct LoadGuard(Option<std::path::PathBuf>);
impl LoadGuard {
    /// `layers` is what this load is about to attempt. If the process dies, the
    /// marker survives carrying that number, and the next start offers half —
    /// which is the useful thing to know, and what "GPU off forever" threw away.
    fn arm_at(base: &Path, layers: i32) -> Self {
        let p = base.join(GPU_INFLIGHT);
        let _ = std::fs::write(&p, layers.to_string());
        Self(Some(p))
    }
    pub(crate) fn arm(layers: i32) -> Self {
        if cfg!(windows) {
            Self::arm_at(&chaty_data_dir(), layers)
        } else {
            Self(None)
        }
    }
}
impl Drop for LoadGuard {
    fn drop(&mut self) {
        if let Some(p) = &self.0 {
            let _ = std::fs::remove_file(p);
        }
    }
}

/// Process-wide llama.cpp backend. It may only be initialized once.
static LLAMA_BACKEND: OnceLock<LlamaBackend> = OnceLock::new();
static INIT_LOCK: Mutex<()> = Mutex::new(());

fn llama_backend() -> Result<&'static LlamaBackend> {
    if let Some(b) = LLAMA_BACKEND.get() {
        return Ok(b);
    }
    let _guard = INIT_LOCK.lock().unwrap();
    if let Some(b) = LLAMA_BACKEND.get() {
        return Ok(b);
    }
    let backend = LlamaBackend::init().context(trf!("无法初始化 llama.cpp 引擎", "failed to initialize the llama.cpp backend"))?;
    // Not voided any more: warnings and errors are kept so a refused model
    // can be explained in llama.cpp's own words (see llama_log).
    super::llama_log::install();
    let _ = LLAMA_BACKEND.set(backend);
    Ok(LLAMA_BACKEND.get().unwrap())
}

/// Crate-public accessor so other engines (the RAG embedder) share the same
/// process-wide llama.cpp backend.
pub fn llama_backend_pub() -> Result<&'static LlamaBackend> {
    llama_backend()
}

/// Quickly read a model's transformer-layer count via a vocab-only load (no
/// weights), used to size the GPU offload before the real load.
///
/// NOTE: `n_layer()` returns 0 in vocab-only mode (the architecture isn't
/// built), so we read `<arch>.block_count` from the GGUF metadata, which *is*
/// available.
pub(crate) fn probe_n_layer(backend: &LlamaBackend, path: &str) -> Option<u32> {
    let params = LlamaModelParams::default().with_vocab_only(true);
    let model = LlamaModel::load_from_file(backend, path, &params).ok()?;
    let arch = model.meta_val_str("general.architecture").ok()?;
    let declared = model
        .meta_val_str(&format!("{arch}.block_count"))
        .ok()
        .and_then(|s| s.trim().parse::<u32>().ok());
    // The layers llama.cpp places, which can be more than the file declares:
    // a looped model (Inkling 2 Mini) gets a layer for every pass through its
    // loop, 48 of them for 24 in the file. Offloading "every layer" by the
    // file's count put the passes after the first on the CPU — half the KV
    // cache there, 436 graph splits, 10 tokens a second. (A vocabulary-only
    // load does not expand the loop, so it is counted from the metadata.)
    let key = |k: &str| model.meta_val_str(&format!("{arch}.loop.{k}")).ok().and_then(|s| s.trim().parse::<u32>().ok());
    let repeats = match (key("count"), key("start"), key("end")) {
        (Some(c), Some(s), Some(e)) if c > 1 && e > s => (c - 1) * (e - s),
        _ => 0,
    };
    match (declared, model.n_layer()) {
        (Some(d), _) => Some(d + repeats),
        (None, 0) => None,
        (None, n) => Some(n),
    }
}

/// How many multi-token-prediction (`nextn`) layers the file declares.
///
/// These layers are a small head trained to guess the tokens the model is
/// about to produce, and llama.cpp skips them unless the load asks for them —
/// so whether to ask has to be decided before the model is loaded. The
/// question is answered from metadata rather than by trying: a load that has
/// to fail and be retried costs a full pass over a file that can be tens of
/// gigabytes.
fn probe_mtp_layers(backend: &LlamaBackend, path: &str) -> u32 {
    let params = LlamaModelParams::default().with_vocab_only(true);
    let Ok(model) = LlamaModel::load_from_file(backend, path, &params) else {
        return 0;
    };
    let Ok(arch) = model.meta_val_str("general.architecture") else {
        return 0;
    };
    model
        .meta_val_str(&format!("{arch}.nextn_predict_layers"))
        .ok()
        .and_then(|s| s.trim().parse::<u32>().ok())
        .unwrap_or(0)
}

/// Find the vision encoder (mmproj) GGUF paired with a model file.
///
/// Convention: a vision model lives in its own folder together with its
/// `mmproj*.gguf` (that's the layout the in-app downloader creates). To avoid
/// mispairing in a flat `models/` folder holding many models, a same-dir
/// mmproj is only paired when the model is the *only* main GGUF there (a split
/// model's shards one model), when every main GGUF there is a quantization of
/// it (the same `general.name`), or the mmproj filename mentions the model's
/// stem.
pub fn find_mmproj(model_path: &str) -> Option<std::path::PathBuf> {
    let path = Path::new(model_path);
    let dir = path.parent()?;
    let is_mmproj = |n: &str| n.to_lowercase().contains("mmproj");
    let name = path.file_name()?.to_str()?;
    if is_mmproj(name) {
        return None; // the mmproj itself is not a chat model
    }

    let mut mains: Vec<std::path::PathBuf> = Vec::new();
    let mut projs: Vec<std::path::PathBuf> = Vec::new();
    for e in std::fs::read_dir(dir).ok()?.flatten() {
        let p = e.path();
        let Some(n) = p.file_name().and_then(|s| s.to_str()) else { continue };
        if !n.to_lowercase().ends_with(".gguf") {
            continue;
        }
        if is_mmproj(n) {
            projs.push(p);
        } else if crate::commands::gguf_shard_index(n).is_none_or(|i| i == 1) {
            // A split model's later shards are the same model: counted, a
            // store download's `mmproj-F16.gguf` beside a two-shard Qwen4
            // was taken for a crowded folder's and left unpaired.
            mains.push(p);
        }
    }
    if projs.is_empty() {
        return None;
    }
    // Prefer smaller-precision projections (F16 over F32) — visually
    // indistinguishable, half the memory.
    projs.sort_by_key(|p| std::fs::metadata(p).map(|m| m.len()).unwrap_or(u64::MAX));
    if mains.len() <= 1 {
        return projs.into_iter().next();
    }
    // Quantizations of one model, as the store keeps them: one folder per
    // repository, every quantization downloaded from it beside the repo's
    // one `mmproj-F16.gguf`. A second quantization made the folder look
    // crowded, and the vision of both went quietly missing. They say they
    // are one model in their `general.name`; models of different names are
    // still paired by file name alone.
    let model_name = |p: &Path| super::gguf::read_header_file(p, false, true).ok().and_then(|h| h.name);
    if let Some(own) = model_name(path) {
        if mains.iter().all(|m| model_name(m).as_deref() == Some(own.as_str())) {
            return projs.into_iter().next();
        }
    }
    // Crowded folder: require a filename affinity (first stem token).
    let stem = name.trim_end_matches(".gguf").to_lowercase();
    let token = stem.split(['-', '_', '.']).next().unwrap_or(&stem).to_string();
    projs
        .into_iter()
        .find(|p| {
            p.file_name()
                .and_then(|s| s.to_str())
                .map(|n| token.len() >= 3 && n.to_lowercase().contains(&token))
                .unwrap_or(false)
        })
}

/// KV-cache state of the *media* (mtmd) prefill regime — the multimodal
/// analogue of the token-prefix cache. Stores the rendered prompt string and
/// image identities as of the last prefill, so the next turn of the same
/// conversation only evaluates the appended tail (old images are NOT
/// re-encoded). Kept with the conversation when it is set aside or saved
/// (see `kvkeep::Media`).
type MediaCache = kvkeep::Media;

/// Total images pushed through the vision encoder (observability: the media
/// cache exists so old images are NOT re-encoded — tests assert on this).
static IMG_ENCODES: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
/// Times the media cache had to fall back to a full re-prefill because the
/// model's memory doesn't support partial removal (hybrid/recurrent archs
/// like Qwen3.6 — their state can't be rewound to a mid-sequence point).
static CACHE_FALLBACKS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
#[cfg(test)]
pub(crate) fn img_encode_count() -> usize {
    IMG_ENCODES.load(Ordering::Relaxed)
}
#[cfg(test)]
pub(crate) fn cache_fallback_count() -> usize {
    CACHE_FALLBACKS.load(Ordering::Relaxed)
}

/// Cheap identity for an image file (path + size + mtime).
fn image_cache_key(p: &str) -> String {
    match std::fs::metadata(p) {
        Ok(m) => format!("{p}|{}|{:?}", m.len(), m.modified().ok()),
        Err(_) => format!("{p}|missing"),
    }
}

/// Clone messages, prepending one media marker per attached image to the
/// message text — mtmd's tokenizer replaces each marker with that image's
/// embedding chunks.
fn inject_media_markers(messages: &[ChatMessage]) -> Vec<ChatMessage> {
    messages
        .iter()
        .map(|m| {
            if m.images.is_empty() {
                m.clone()
            } else {
                let mut content =
                    String::with_capacity(m.content.len() + m.images.len() * 16);
                for _ in &m.images {
                    content.push_str(mtmd_default_marker());
                    content.push('\n');
                }
                content.push_str(&m.content);
                ChatMessage {
                    role: m.role.clone(),
                    content,
                    images: m.images.clone(),
                    reasoning_content: m.reasoning_content.clone(),
                }
            }
        })
        .collect()
}

/// A model that only reads pages (Unlimited-OCR-2): its template turns each
/// picture into a page and asks for its one task, "Multi page parsing.", only
/// when the message ends on a picture. Words written with the picture — "read
/// the text in this" — reached it as a prompt it was never trained on, and it
/// made up a sentence and then repeated blocks until the reply ran out. Its
/// messages with pictures go to it as the pages alone, one after another as
/// its reference lays them out. The architecture says so too: the GGUFs of the
/// patch's own author carry a template that only joins the messages.
fn as_pages(model: &LlamaModel, messages: Vec<ChatMessage>) -> Vec<ChatMessage> {
    let reads_pages = model.meta_val_str("general.architecture").is_ok_and(|a| a == "unlimited-ocr2")
        || model
            .meta_val_str("tokenizer.chat_template")
            .map(|t| t.contains("Multi page parsing."))
            .unwrap_or(false);
    if !reads_pages {
        return messages;
    }
    messages
        .into_iter()
        .map(|mut m| {
            if !m.images.is_empty() && matches!(m.role, Role::User) {
                m.content = mtmd_default_marker().repeat(m.images.len());
            }
            m
        })
        .collect()
}

/// What a context must leave of the GPU's working set, for what a prompt
/// allocates as it runs.
const GPU_SLACK: usize = 512 << 20;

/// Whether what this process has allocated on the GPU leaves less than
/// `GPU_SLACK` of the working set macOS gives it (llama.cpp's Metal device
/// reports the working set less what is allocated, 0 past it). Elsewhere the
/// automatic context is fitted to the card's free memory with half of it to
/// spare, and an allocation past it fails where the back-off sees it.
fn gpu_over_working_set() -> bool {
    #[cfg(target_os = "macos")]
    {
        // SAFETY: plain queries of ggml's device registry; the device lives as
        // long as the backend, which outlives every load.
        unsafe {
            let dev = llama_cpp_sys_2::ggml_backend_dev_by_type(llama_cpp_sys_2::GGML_BACKEND_DEVICE_TYPE_GPU);
            if dev.is_null() {
                return false;
            }
            let (mut free, mut total) = (0usize, 0usize);
            llama_cpp_sys_2::ggml_backend_dev_memory(dev, &mut free, &mut total);
            let over = total > 0 && free < GPU_SLACK;
            if over {
                eprintln!("[llama] GPU working set {} MiB, {} MiB of it free after the context", total >> 20, free >> 20);
            }
            over
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

/// How Inkling's reply begins with thinking off: a thought written and closed
/// with nothing in it, and a text block opened. Inkling has no off branch; its
/// rung is a block at the head of the conversation, and a step that turned it
/// down rewrote the conversation's first tokens — on a model with recurrent
/// state, all of its cache. So the rung stays, and the prompt ends here. The
/// stream begins with it, so the turn goes back as the cache holds it.
///
/// Each part is needed. The empty thought alone, and the model opened another
/// and thought anyway, every time. The thought's token held back alone (see
/// `no_thought`), and a model that meant to think wrote its reasoning into a
/// call block (`<|content_invoke_tool_json|>{"name":"user wants…`) or after a
/// header with no kind (`<|message_model|>The user wants…`). With the text
/// block opened it answers: "Red", "Blue", "391", a description, a line of
/// verse — and a model that has more to do still opens a call block after it.
pub(crate) const INKLING_NO_THOUGHT: &str =
    "<|message_model|><|content_thinking|><|end_message|><|message_model|><|content_text|>";

/// The tokens a reply may not draw because thinking is off: Inkling's
/// `<|content_thinking|>`, which opens a thought — after the text block
/// `INKLING_NO_THOUGHT` opens, a second thought. Empty everywhere else, and
/// with thinking on.
fn no_thought(model: &LlamaModel, think: Option<bool>) -> Vec<LlamaToken> {
    if think != Some(false) || !is_inkling(model) {
        return Vec::new();
    }
    match tokenize(model, "<|content_thinking|>", false).as_slice() {
        [t] => vec![*t],
        _ => Vec::new(),
    }
}

/// Olala's template: a turn is named channels (see `is_olala_template`).
fn is_olala(model: &LlamaModel) -> bool {
    model
        .meta_val_str("tokenizer.chat_template")
        .map(|t| super::is_olala_template(&t))
        .unwrap_or(false)
}

/// What an Olala generation prompt ends on, opened for the model: its
/// analysis channel, and with thinking off that channel closed empty — as its
/// template writes it for the `disabled` rung. The stream begins with it, so
/// the turn goes back as the cache holds it.
fn olala_opened(prompt: &str) -> String {
    let closed = format!("{}<|channel_end|>", super::OLALA_ANALYSIS);
    if prompt.ends_with(&closed) {
        closed
    } else if prompt.ends_with(super::OLALA_ANALYSIS) {
        super::OLALA_ANALYSIS.to_string()
    } else {
        String::new()
    }
}

/// Inkling's template: a turn is blocks of thought, text and calls.
fn is_inkling(model: &LlamaModel) -> bool {
    model
        .meta_val_str("tokenizer.chat_template")
        .map(|t| t.contains("<|message_model|>") && t.contains("<|content_invoke_tool_json|>"))
        .unwrap_or(false)
}

/// Inkling's pictures as its blocks carry them: each in a block of its own,
/// the words in another. The template makes a block of every part of a
/// message, but the picture reaches it as a marker inside the text, so the
/// text block is split around it — `<|message_user|><|content_text|>{m}\nq`
/// becomes `<|message_user|>{m}<|end_message|><|message_user|><|content_text|>q`,
/// and the vision encoder opens the picture's block with `<|content_image|>`.
/// As llama.cpp's own server lays it out (`inkling_split_media`).
fn inkling_split_media(prompt: &str, marker: &str) -> String {
    const TEXT: &str = "<|content_text|>";
    const END: &str = "<|end_message|>";
    let mut out = String::with_capacity(prompt.len() + 64);
    let mut rest = prompt;
    while let Some(t) = rest.find(TEXT) {
        let after = &rest[t + TEXT.len()..];
        let end = after.find(END).unwrap_or(after.len());
        let body = &after[..end];
        let header_at = rest[..t].rfind("<|message_");
        match header_at {
            Some(h) if body.contains(marker) => {
                let header = &rest[h..t];
                out.push_str(&rest[..h]);
                let mut first = true;
                let mut parts = body.split(marker).peekable();
                while let Some(text) = parts.next() {
                    // The newline Chaty writes after each marker belongs to
                    // no block once the picture has one of its own.
                    let text = if first { text } else { text.strip_prefix('\n').unwrap_or(text) };
                    if !text.is_empty() {
                        out.push_str(header);
                        out.push_str(TEXT);
                        out.push_str(text);
                        out.push_str(END);
                    }
                    if parts.peek().is_some() {
                        out.push_str(header);
                        out.push_str(marker);
                        out.push_str(END);
                    }
                    first = false;
                }
                rest = after.get(end + END.len()..).unwrap_or("");
            }
            _ => {
                out.push_str(&rest[..t + TEXT.len()]);
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

/// A unit of work sent to a model's worker thread.
enum Job {
    Generate {
        req: GenRequest,
        sink: Box<dyn EventSink + Send>,
        cancel: Arc<AtomicBool>,
        done: tokio::sync::oneshot::Sender<Result<()>>,
    },
    /// One-shot generation collected in-process (no streaming) — the substrate
    /// for vision analysis by Code mode / KB / Canvas. Runs on the same worker
    /// so it never races the persistent context.
    Collect {
        req: GenRequest,
        cancel: Arc<AtomicBool>,
        done: tokio::sync::oneshot::Sender<Result<String>>,
    },
    /// Save what is kept to disk (`kvkeep::Store`), before the engine goes.
    Save { done: std::sync::mpsc::Sender<Result<String>> },
    /// Conversations and Code sessions deleted: what is kept of them goes.
    Forget { tags: Vec<String> },
    /// What is kept no longer goes to disk (`None`), or starts over there:
    /// what is on disk goes, the folder with it.
    KeepDisk { store: Option<kvkeep::Store> },
}

/// In-process sink that concatenates streamed token text (the non-IPC analogue
/// of the Tauri `Channel`). Lives entirely on the worker thread.
struct StringSink {
    buf: std::cell::RefCell<String>,
}
impl EventSink for StringSink {
    fn emit(&self, ev: StreamEvent) -> Result<()> {
        if let StreamEvent::Token { text } = ev {
            self.buf.borrow_mut().push_str(&text);
        }
        Ok(())
    }
}

/// Handle to a loaded model. Generation is funneled to the worker thread, which
/// owns the persistent context (serializing requests, which also avoids any
/// concurrent-context issues).
pub struct LlamaEngine {
    /// `None` after `unload()` — the worker is gone and generation must fail.
    tx: Mutex<Option<Sender<Job>>>,
    worker: Mutex<Option<std::thread::JoinHandle<()>>>,
    /// The model's path, and whether the MTP head's cache is kept with its
    /// own: what its folder in the store is (`store_key`).
    path: String,
    mtp: bool,
    least: Option<String>,
}

impl LlamaEngine {
    /// Load a GGUF file and spin up its worker thread. Blocking; run off-thread.
    ///
    /// `gpu_pref`: `None`/negative = auto‑tune by VRAM, `Some(0)` = force CPU,
    /// `Some(n>0)` = offload exactly `n` layers.
    /// `speculative` is the user's setting for decoding with the model's own
    /// multi-token-prediction head. It only matters for a model that HAS one;
    /// the returned `ModelInfo` reports both facts separately so the UI can
    /// offer the switch on exactly the models it does something for.
    pub fn load(
        path: &str,
        gpu_pref: Option<i32>,
        n_ctx_pref: Option<u32>,
        speculative: bool,
    ) -> Result<(Self, ModelInfo)> {
        Self::load_with_progress(path, gpu_pref, n_ctx_pref, None, speculative, Arc::new(|_| {}))
    }

    /// `load`, saying how far the weights have got (0.0–1.0, from llama.cpp's
    /// own loader; a backed-off retry starts again from 0).
    ///
    /// `n_ctx_known`: with the automatic context, the one this model settled
    /// on here last time (see `autoctx`) — the load starts from it instead of
    /// measuring again, and backs off from it if it no longer fits. The
    /// returned `ctx_fit` is what to keep for the next one.
    pub fn load_with_progress(
        path: &str,
        gpu_pref: Option<i32>,
        n_ctx_pref: Option<u32>,
        n_ctx_known: Option<u32>,
        speculative: bool,
        progress: Arc<dyn Fn(f32) + Send + Sync>,
    ) -> Result<(Self, ModelInfo)> {
        let backend = llama_backend()?;
        if !Path::new(path).exists() {
            bail!(trf!("找不到模型文件:{path}", "model file not found: {path}"));
        }

        // ---- pre-flight: refuse loads that can only end in a swap-freeze ----
        // Only the hard impossibility (weights exceed physical RAM) is checked.
        // Deliberately NOT checking "available" memory: macOS counts file cache
        // as used, so available_memory() wildly underestimates what a load can
        // actually obtain — it falsely rejected MoE models. Memory pressure
        // during a feasible load is handled by the synchronous eject, the KV
        // context clamp and the OOM back-off instead.
        {
            // Every shard, less the per-layer tables read a row at a time
            // from the mapped file — never all in memory at once.
            let weights = super::gguf::layer_weight_bytes(Path::new(path));
            let mut sys = sysinfo::System::new();
            sys.refresh_memory();
            let gib = |b: u64| b as f64 / (1024.0 * 1024.0 * 1024.0);
            let margin = 1_500u64 * 1024 * 1024; // ctx + compute buffers + app slack
            if weights.saturating_add(margin) > sys.total_memory() {
                bail!(trf!(
                    "模型体积约 {:.1} GiB，超过本机内存 {:.1} GiB，无法加载，请换用更小的量化版本。",
                    "Model ≈{:.1} GiB exceeds the {:.1} GiB of RAM — use a smaller quantization.",
                    gib(weights),
                    gib(sys.total_memory())
                ));
            }
        }

        // ---- GPU auto-tuning: offload as many layers as fit in VRAM ----
        let gpu = crate::gpu::detect_gpu();
        let requested = match gpu_pref {
            Some(0) => 0,            // force CPU
            Some(n) if n > 0 => n,   // manual layer count
            _ => match &gpu {        // auto (None / negative sentinel)
                Some(g) => match probe_n_layer(backend, path) {
                    Some(nl) => crate::gpu::auto_gpu_layers(Path::new(path), nl, g.vram_mb),
                    // Layer count unknown: try to offload everything; the
                    // retry-halving below backs off if it doesn't fit.
                    None => 999,
                },
                None => 0,
            },
        };
        // A load that killed the process last time gets less than it asked for,
        // not nothing. The cap halves per crash and clears on the first load
        // that survives, so a machine that has freed some VRAM — or a smaller
        // model — climbs straight back onto the GPU.
        let cap = gpu_layer_cap();
        // Whether the cap actually took layers away from THIS load. A cap left
        // by a crash on a bigger model can be wider than what a small one asks
        // for, and that load is not degraded — saying so would be noise.
        let capped_by_guard = matches!(cap, Some(c) if c < requested);
        let requested = match cap {
            Some(c) => requested.min(c),
            None => requested,
        };
        // Armed for the whole load, carrying what it is attempting: if the
        // process dies in here (Vulkan driver abort — issue #5), the marker
        // survives and the next start offers half of this.
        let _crash_guard = LoadGuard::arm(requested);

        // CPU-side worker threads. On Apple Silicon this is the performance-core
        // count (efficiency cores hurt throughput); elsewhere the logical CPUs.
        let n_threads = crate::gpu::cpu_worker_threads() as i32;

        // Vision: pair a sibling mmproj GGUF (folder layout) when one exists.
        let mmproj = find_mmproj(path).map(|p| p.to_string_lossy().to_string());

        // Load the weights AND allocate the inference context, backing off
        // `n_gpu_layers` on any out-of-memory failure. This covers BOTH the
        // weights and the KV-cache/compute buffers — the latter often OOMs a
        // small GPU even when the weights fit. If even a pure-CPU load runs out
        // of memory, return a clear error instead of a cryptic crash.
        let mut layers = requested.max(0);
        let mut oom_fallback = false;
        // An automatic context that the GPU turned out not to hold is halved
        // before any layer comes off it: a shorter context keeps the speed.
        let mut ctx_cap = u32::MAX;
        let auto_ctx = !matches!(n_ctx_pref, Some(n) if n > 0);
        // Whether this file carries an MTP head, decided from metadata before
        // the weights are read — `load_mtp` has to be set on the load itself.
        // Whether the FILE has a head, and whether it will be used. The first
        // is what the settings switch is enabled on, so it is read even when
        // the switch is off. `CHATY_MTP=0` overrides the setting — a way to
        // compare against plain decoding without touching the UI.
        let has_head = probe_mtp_layers(backend, path) > 0;
        let mtp =
            has_head && speculative && std::env::var("CHATY_MTP").as_deref() != Ok("0");
        let (model, tx, handle, (mtmd_err, head_on), n_ctx, n_ctx_wanted, base) = 'load: loop {
            let tick = progress.clone();
            let params = LlamaModelParams::default()
                .with_n_gpu_layers(layers.max(0) as u32)
                // The head's layers are extra ones plain decoding never
                // touches, so llama.cpp leaves them on disk unless asked.
                .with_load_mtp(mtp)
                .with_progress_callback(move |f| {
                    tick(f);
                    true
                });
            // Linux: one GPU per model. The visible Vulkan physical device was
            // pinned at startup; avoid silently spreading layers across iGPU
            // and dGPU (and sizing memory for the wrong adapter).
            #[cfg(target_os = "linux")]
            let params = params.with_split_mode(
                llama_cpp_2::model::params::LlamaSplitMode::None,
            );
            // macOS: load via malloc instead of mmap. Freeing malloc'd weights
            // is synchronous, whereas the Metal-wired pages of an mmap'd MoE
            // model have been observed to never return to the kernel after
            // unload — the next big load then swap-freezes the machine.
            #[cfg(target_os = "macos")]
            let params = params.with_use_mmap(false);
            // Metadata the file got wrong, corrected before llama.cpp reads it.
            let mut params = Box::pin(params);
            for (key, value) in metadata_repairs(Path::new(path)) {
                let Ok(k) = std::ffi::CString::new(key.as_str()) else { continue };
                let Some(v) = str_override(&value) else { continue };
                eprintln!("[llama] metadata repair: {key} = {value}");
                params.as_mut().append_kv_override(&k, v);
            }
            let log_mark = super::llama_log::mark();
            let model = match LlamaModel::load_from_file(backend, path, &params) {
                Ok(m) => Arc::new(m),
                Err(e) => {
                    let msg = format!("{e:#}");
                    let said = super::llama_log::since(log_mark);
                    if layers > 0 && is_oom(&msg) {
                        oom_fallback = true;
                        eprintln!("weight-load OOM at {layers} gpu layers; backing off");
                        layers = backoff_layers(layers);
                        continue;
                    }
                    if is_oom(&msg) {
                        bail!(trf!("加载模型权重时内存不足", "out of memory while loading the model weights"));
                    }
                    // A model with reasoning effort steering (Raon-1 mini) on a
                    // llama.cpp without the commit that carries it — a runtime
                    // pack on a newer upstream, which left it out — is the
                    // bundled engine's to run, as one of an architecture the
                    // pack does not know is: the pack is not broken for it.
                    if !llama_cpp_sys_2::REASONING_EFFORT {
                        if let Some(arch) = steered_arch(Path::new(path)) {
                            let file = Path::new(path).file_name().and_then(|s| s.to_str()).unwrap_or(path);
                            let message = trf!(
                                "无法加载 GGUF 模型 {file}:这个 llama.cpp 构建不带模型的推理档位引导",
                                "cannot load the GGUF model {file}: this llama.cpp build does not carry the model's reasoning effort steering"
                            );
                            return Err(crate::runtimes::UnknownArchitecture { arch, message }.into());
                        }
                    }
                    // llama.cpp's null pointer says nothing, but its log does:
                    // that is the reason, in its own words. The file's header
                    // is only read when the log had nothing to offer.
                    if let Some(why) = super::llama_log::explain_refusal(&said).or_else(|| {
                        std::fs::File::open(path)
                            .ok()
                            .and_then(|f| gguf_diagnosis(std::io::BufReader::new(f)))
                    }) {
                        // The file's name, not its path: the reason comes after
                        // it and has to survive being shown in a notice (the
                        // full path is in the error log's entry for this load).
                        let file = Path::new(path).file_name().and_then(|s| s.to_str()).unwrap_or(path);
                        let message = trf!(
                            "无法加载 GGUF 模型 {file}:{why}",
                            "cannot load the GGUF model {file}: {why}"
                        );
                        // An architecture this llama.cpp does not know is said
                        // so in a type of its own: a runtime pack that leaves
                        // a carried one out is not broken for it.
                        if let Some(arch) = super::llama_log::unknown_architecture(&said) {
                            return Err(crate::runtimes::UnknownArchitecture { arch, message }.into());
                        }
                        bail!(message);
                    }
                    return Err(e).with_context(|| trf!("无法加载 GGUF 模型:{path}", "failed to load the GGUF model: {path}"));
                }
            };

            // Create the context in the worker and wait for the result, so a
            // KV/compute-buffer OOM is caught here and folded into the back-off.
            let n_ctx_wanted = clamp_n_ctx(model.n_ctx_train(), n_ctx_pref);
            // And what this machine holds of it on a usual day, which is what
            // the next automatic load starts from (see `ctx_fit`).
            let (fit, base) =
                fit_n_ctx(&model, Path::new(path), n_ctx_wanted, auto_ctx, layers, n_ctx_known.filter(|_| auto_ctx));
            // A shorter context is tried on the weights already in memory: only
            // a layer coming off the GPU needs them read again.
            loop {
                let n_ctx = fit.min(ctx_cap);
                let (tx, rx) = std::sync::mpsc::channel::<Job>();
                // Init result: Err = fatal context failure; Ok((Some(msg), _)) =
                // context fine but the mmproj failed to load (vision off,
                // non-fatal); the flag is whether the MTP head is in use.
                let (init_tx, init_rx) = std::sync::mpsc::channel::<Result<(Option<String>, bool), String>>();
                let worker_model = model.clone();
                let worker_mmproj = mmproj.clone();
                let worker_gpu = layers > 0;
                let worker_store = kvkeep::store_dir().map(|dir| kvkeep::Store::new(dir, store_key(path, mtp), "llama", engine_id(), path.to_string()));
                let handle = std::thread::Builder::new()
                    .name("chaty-llama".into())
                    .spawn(move || {
                        worker(
                            worker_model, n_ctx, n_threads, worker_mmproj, worker_gpu, mtp, worker_store, rx,
                            init_tx,
                        )
                    })
                    .context(trf!("无法启动推理线程", "failed to start the inference thread"))?;

                // What the context allocated, against what the GPU may hold. On
                // a Mac the allocation succeeds past the working set and the
                // first prompt then fails on the GPU, out of memory, every
                // time: a context's compute buffers are not in the estimate
                // the fit works from, and most models' are small, but one whose
                // attention cannot run fused (Inkling 2: 11 GB at 109056
                // tokens) holds as much as its cache. An automatic context
                // that went over is taken as one that did not allocate.
                let init = match init_rx.recv() {
                    Ok(Ok(_)) if auto_ctx && n_ctx > AUTO_N_CTX && layers > 0 && gpu_over_working_set() => {
                        Ok(Err(format!("the context's buffers leave the GPU under {} MiB of its working set", GPU_SLACK >> 20)))
                    }
                    other => other,
                };
                match init {
                    Ok(Ok(init)) => break 'load (model, tx, handle, init, n_ctx, n_ctx_wanted, base),
                    Ok(Err(msg)) => {
                        // The worker has already given up; wait for it to let go
                        // of what it held before asking for less.
                        drop(tx);
                        let _ = handle.join();
                        if auto_ctx && n_ctx > AUTO_N_CTX {
                            ctx_cap = (n_ctx / 2).max(AUTO_N_CTX);
                            eprintln!("context init failed at n_ctx {n_ctx} ({msg}); trying {ctx_cap}");
                            continue;
                        }
                        // A failed context allocation (incl. a null return from
                        // llama.cpp) is almost always memory pressure — back off the
                        // GPU offload and retry rather than giving up.
                        if layers > 0 {
                            oom_fallback = true;
                            eprintln!("context init failed at {layers} gpu layers ({msg}); backing off");
                            layers = backoff_layers(layers);
                            continue 'load;
                        }
                        if is_oom(&msg) {
                            bail!(trf!(
                                "内存不足,无法为该模型分配上下文。换更小的模型,或在设置里调低上下文长度。",
                                "out of memory while allocating the model context — try a smaller model, or a shorter context in Settings."
                            ));
                        }
                        bail!(trf!("推理上下文初始化失败:{msg}", "failed to initialize inference context: {msg}"));
                    }
                    Err(_) => bail!(trf!(
                        "推理线程在初始化期间退出",
                        "the inference thread exited during initialization"
                    )),
                }
            }
        };

        // `layers` may be n_layer+1 (output layer) or 999 (offload-all); clamp
        // the reported count to the block count so the panel reads e.g. "28/28".
        let gpu_layers = layers.min(model.n_layer() as i32).max(0);
        let gpu_name = if gpu_layers > 0 {
            gpu.as_ref().map(|g| g.name.clone())
        } else {
            None
        };
        let n_ctx_train = model.n_ctx_train();
        // If we had to drop below the requested offload to fit memory, flag it;
        // a context window clamped to fit unified memory is worth a note too.
        // A paired mmproj that failed to load degrades to text-only — surfaced
        // so the UI can say "vision unavailable" instead of silently ignoring
        // images.
        let vision_ready = mmproj.is_some() && mtmd_err.is_none();
        if let Some(err) = &mtmd_err {
            eprintln!("mmproj load failed (vision disabled): {err}");
        }
        // A GPU load that made it this far means the machine is healthy again.
        if gpu_layers > 0 {
            clear_gpu_cap();
        }
        let warning = if cap == Some(0) {
            // A previous load crashed the process (issue #5: broken Vulkan
            // driver aborts mid-load) — this run is CPU-only by the guard.
            Some("gpu-crash-cpu".to_string())
        } else if capped_by_guard {
            // The middle rungs of the same ladder. These used to load in
            // silence: the model ran, slower, and nothing said why — which is
            // the shape of the bug the ladder replaced (issue #9), just quieter.
            Some("gpu-crash-capped".to_string())
        } else if oom_fallback {
            Some("gpu-oom".to_string())
        } else if mtmd_err.is_some() {
            Some("mmproj-failed".to_string())
        } else if n_ctx < n_ctx_wanted
            && (cfg!(target_os = "macos") || matches!(n_ctx_pref, Some(n) if n > 0))
            && !n_ctx_known.is_some_and(|k| auto_ctx && n_ctx >= k.min(n_ctx_wanted))
        {
            // A context the user set, made smaller to fit — or on macOS, the
            // unified-memory fit it has always said. An automatic one elsewhere
            // fits the GPU by design and says nothing. Nor does one this model
            // settled on here before: the user was told the first time, and is
            // told again only when it had to be shorter still — memory short
            // today, or the known one no longer allocating.
            Some("ctx-clamped".to_string())
        } else if conversion_suspect(
            &format!(
                "{} {}",
                Path::new(path).file_name().and_then(|s| s.to_str()).unwrap_or(""),
                model.meta_val_str("general.name").unwrap_or_default()
            ),
            &model.meta_val_str("general.architecture").unwrap_or_default(),
            &model.meta_val_str("tokenizer.ggml.pre").unwrap_or_default(),
        ) {
            Some("conversion-suspect".to_string())
        } else {
            None
        };
        let name = Path::new(path)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("model.gguf")
            .to_string();

        // ---- intelligent GGUF probe (best-effort metadata sniffing) ----
        let arch = model.meta_val_str("general.architecture").unwrap_or_default();
        let arch_lc = arch.to_lowercase();
        let model_name = model
            .meta_val_str("general.name")
            .ok()
            .filter(|s| !s.trim().is_empty());
        let name_lc = format!(
            "{} {}",
            model_name.as_deref().unwrap_or(""),
            name
        )
        .to_lowercase();
        let template = model.meta_val_str("tokenizer.chat_template").ok();
        // What the template does, not what its comments say: Aion's mentions
        // "Phi-4-reasoning" in one, and was taken for a model that thinks.
        let template_lc = without_jinja_comments(template.as_deref().unwrap_or("")).to_lowercase();
        // How this model was trained to write a tool call — the agent teaches
        // it that format rather than one line of JSON for everyone.
        let tool_format = template.as_deref().and_then(super::native_tool_format).map(str::to_string);

        let supports_tools = template_lc.contains("tool");
        // Qwen3.5/3.6 (arch "qwen35*"/"qwen36*") use the <think> paradigm with
        // no soft switch — the architecture field is authoritative over
        // template text, which community finetunes frequently customize.
        let is_qwen35plus = is_qwen3_5_plus_arch(&arch_lc);
        // Can the engine turn thinking off by itself, by prefilling an empty
        // reasoning block after the assistant header? Same question
        // `template_uses_think` answers at render time — asked here so the soft
        // switch knows whether it is needed. Architecture is authoritative: the
        // Qwen3 line reasons in `<think>` blocks whatever template a finetune
        // shipped, and some ship none at all.
        let engine_can_prefill_think =
            is_think_paradigm_arch(&arch_lc) || template_lc.contains("<think>");
        let supports_thinking = says_it_thinks(&template_lc, &arch_lc, &name_lc);
        // The `/no_think` soft switch is a Qwen3-era convention. Qwen3.5+ dropped
        // it for an `enable_thinking` template flag, so the toggle must NOT inject
        // `/no_think` there (it would just leak into the prompt as noise). Detect
        // the switch by the template actually mentioning it — AND require the
        // embedded template to actually be usable: when we render through a
        // fallback (e.g. Gemma 4's unparseable Jinja), soft-switch text would
        // reach the model as literal prompt noise and can derail generation.
        let template_usable = model
            .chat_template(None)
            .ok()
            .and_then(|t| {
                let probe = vec![LlamaChatMessage::new("user".to_string(), "hi".to_string()).ok()?];
                model.apply_chat_template(&t, &probe, true).ok()
            })
            .is_some();
        // `/no_think` appended to the user's message: Qwen3's soft switch, and
        // the last resort. It is offered only when nothing better exists,
        // because it is worse in both directions. It mutates the turn, so the
        // next prompt — rendered without it — diverges at that message and the
        // cache dies there: 51-71% reuse against 100% for the engine flag,
        // measured over four turns on two Qwen3 builds. And on those same two it
        // does not even work — both kept reasoning with `/no_think` appended,
        // the trained behaviour apparently lost in the finetune, while the flag
        // silenced them.
        //
        // So: whenever the engine can prefill an empty reasoning block itself,
        // that is the mechanism, and this stays off.
        //
        // The probe also has to drop `</think>` before asking, because that
        // closing tag CONTAINS `/think` — every template that closes a block
        // matched, which is all of them. LFM2 was handed a switch it has never
        // heard of, the app stopped sending the flag on its behalf, and thinking
        // could not be turned off on it at all.
        let switch_probe = template_lc.replace("</think>", "");
        let think_switch = !is_qwen35plus
            && !engine_can_prefill_think
            && template_usable
            && (switch_probe.contains("no_think") || switch_probe.contains("/think"));
        // Evidence only: a paired vision encoder, or vision metadata in the
        // file. A list of family names used to stand in for both and said
        // "multimodal" for Gemma 3 1B, which is text-only — every size of a
        // family is not the family's biggest member.
        let multimodal = mmproj.is_some()
            || model
                .meta_val_str(&format!("{arch}.vision.block_count"))
                .is_ok()
            || model.meta_val_str("clip.has_vision_encoder").is_ok();
        let quant = model
            .meta_val_str("general.file_type")
            .ok()
            .and_then(|s| s.trim().parse::<u32>().ok())
            .map(|ft| quant_name(ft).to_string());

        // A ladder the template names, else one the model steers between
        // itself (Raon-1 mini's low … max, applied as steering vectors).
        let (mut effort_levels, effort_default) =
            super::jinja::effort_ladder(template.as_deref().unwrap_or(""), effort_levels_of(template.as_deref().unwrap_or("")));
        let template_has_levels = !effort_levels.is_empty();
        if effort_levels.is_empty() {
            effort_levels = model.reasoning_efforts().into_iter().map(|(name, _)| name).collect();
        }
        // A model that cannot be asked not to think: its template opens a
        // thought for every reply (`thinks_regardless`), or — QwQ's first
        // template, which neither opens one nor has an off branch — its past
        // turns show it closing thoughts of its own while thinking off leaves
        // the prompt as it was, as it does for a template that takes levels
        // and no "off". A soft switch is a way off.
        let think_only = supports_thinking
            && !think_switch
            && (template.as_deref().is_some_and(super::jinja::thinks_regardless)
                || ((template_lc.contains("</think>") || template_has_levels) && thinking_off_changes_nothing(&model)));
        let tool_role = probe_tool_role(&model) && !tool_turn_unknown(&arch_lc, jinja_template(&model).is_some());
        // llama.cpp's chat message carries a role and a body and nothing else,
        // so a structured reasoning field cannot reach a template it renders.
        // Where Chaty renders the prompt itself the field is read straight off
        // the message, and ATEM's template is one that wants it — its reasoning
        // is a span of its own, not something to inline into the answer.
        let reasoning_field = is_muse_glimmer(&model);
        let info = ModelInfo {
            name,
            path: path.to_string(),
            keep_dir: kvkeep::store_root().map(|root| kvkeep::folder(&root, &store_key(path, mtp)).to_string_lossy().into_owned()),
            backend: "llama.cpp".to_string(),
            loaded: true,
            arch: (!arch.is_empty()).then(|| arch.clone()),
            size_mb: Some(model.size() / (1024 * 1024)),
            // As its makers count it: not its per-layer tables nor MTP layers.
            params_b: Some(super::gguf::named_params(Path::new(path)).unwrap_or_else(|| model.n_params()) as f64 / 1e9),
            n_ctx_train: Some(n_ctx_train),
            n_ctx: Some(n_ctx),
            ctx_fit: ctx_fit(
                auto_ctx,
                n_ctx,
                cfg!(target_os = "macos") || layers >= model.n_layer() as i32,
                ctx_cap,
                base,
            )
            .map(|n_ctx| super::autoctx::CtxFit { n_ctx, ..Default::default() }),
            n_layer: Some(model.n_layer()),
            speculative: has_head,
            speculative_on: mtp && head_on,
            gpu_layers,
            gpu_name,
            model_name,
            quant,
            n_embd: Some(model.n_embd() as u32),
            has_chat_template: template.is_some(),
            supports_thinking,
            think_switch,
            think_only,
            effort_levels,
            effort_default,
            tool_role,
            reasoning_field,
            tool_format,
            supports_tools,
            multimodal,
            vision_ready,
            // llama.cpp feeds pictures through mtmd, which takes as many as a
            // prompt carries — including a tall page's tiles.
            multi_image: true,
            mmproj,
            warning,
            kind: "chat".into(),
            image: None,
            music: None,
        };

        // `tx` + the worker came from the load/back-off loop above.
        Ok((
            Self {
                tx: Mutex::new(Some(tx)),
                worker: Mutex::new(Some(handle)),
                path: path.to_string(),
                mtp,
                least: super::least_thought(&info),
            },
            info,
        ))
    }
}


/// The request with every NUL byte in its messages made visible as ␀.
///
/// A NUL cannot cross into llama.cpp: the chat template takes each message as
/// a C string, and so does tokenization. One in the history — a `cat` of a
/// binary file, returned as a tool result — failed that turn with "invalid
/// message content: nul byte found in provided data", and every turn after
/// it, the output being part of every later prompt. A run of them becomes one
/// ␀: that `cat` held 5,769, and one symbol each came to more than the whole
/// context window. The replacement is the same every turn, so a prompt still
/// reproduces the cache it built.
fn without_nul(mut req: GenRequest) -> GenRequest {
    fn clean(s: &mut String) {
        if !s.contains('\0') {
            return;
        }
        let mut out = String::with_capacity(s.len());
        let mut in_run = false;
        for c in s.chars() {
            if c == '\0' {
                if !in_run {
                    out.push('\u{2400}');
                }
                in_run = true;
            } else {
                out.push(c);
                in_run = false;
            }
        }
        *s = out;
    }
    for m in &mut req.messages {
        clean(&mut m.content);
        if let Some(r) = m.reasoning_content.as_mut() {
            clean(r);
        }
    }
    req
}

#[cfg(test)]
mod nul_tests {
    use super::*;

    /// The owner's session: a `cat .DS_Store` in the history failed every
    /// later turn at the chat template. No NUL reaches llama.cpp, a run
    /// shrinks to one symbol, and text without any is left alone.
    #[test]
    fn nul_bytes_become_one_symbol_per_run() {
        let req: GenRequest = serde_json::from_value(serde_json::json!({
            "messages": [
                { "role": "user", "content": "plain text" },
                { "role": "assistant", "content": "a\0\0\0\x01Bud1\0\0x", "reasoning_content": "\0" }
            ],
            "params": {}
        }))
        .unwrap();
        let out = without_nul(req);
        assert_eq!(out.messages[0].content, "plain text");
        assert_eq!(out.messages[1].content, "a\u{2400}\x01Bud1\u{2400}x");
        assert_eq!(out.messages[1].reasoning_content.as_deref(), Some("\u{2400}"));
        assert!(out.messages.iter().all(|m| !m.content.contains('\0')));
    }
}

#[async_trait]
impl InferenceBackend for LlamaEngine {
    fn name(&self) -> &str {
        "llama.cpp"
    }

    fn unload(&self) {
        // Drop the job sender (worker's recv() then errors and the thread
        // winds down, freeing the context + weights), then block until it has
        // actually exited so the caller can safely load a replacement.
        drop(self.tx.lock().unwrap().take());
        if let Some(h) = self.worker.lock().unwrap().take() {
            let _ = h.join();
        }
    }

    async fn generate(&self, req: GenRequest, sink: Channel<StreamEvent>, cancel: Arc<AtomicBool>) -> Result<()> {
        self.generate_to(req, Box::new(sink), cancel).await
    }

    async fn generate_collect(&self, req: GenRequest, cancel: Arc<AtomicBool>) -> Result<String> {
        self.collect(req, cancel).await
    }

    fn forget_kept(&self, tags: &[String]) {
        self.forget(tags.to_vec());
    }

    fn set_keep_disk(&self, on: bool) {
        self.keep_disk(on);
    }
}

impl LlamaEngine {
    /// Save what is kept to disk, once the job in hand is done. Blocking.
    pub fn save(&self) -> Result<String> {
        let tx = self.tx.lock().unwrap().clone().ok_or_else(|| anyhow::anyhow!(trf!("模型已卸载", "model unloaded")))?;
        let (done, done_rx) = std::sync::mpsc::channel();
        tx.send(Job::Save { done }).map_err(|_| anyhow::anyhow!(trf!("推理线程已退出", "inference thread exited")))?;
        done_rx.recv().map_err(|_| anyhow::anyhow!(trf!("推理线程已退出", "inference thread exited")))?
    }

    /// What is kept of these conversations and Code sessions goes, once the
    /// job in hand is done: they were deleted.
    pub fn forget(&self, tags: Vec<String>) {
        if let Some(tx) = self.tx.lock().unwrap().clone() {
            let _ = tx.send(Job::Forget { tags });
        }
    }

    /// What is kept goes to disk from now on (`on`), in a folder emptied
    /// first, or stays in memory; what is on disk goes either way. Once the
    /// job in hand is done.
    pub fn keep_disk(&self, on: bool) {
        let store = on
            .then(kvkeep::store_root)
            .flatten()
            .map(|root| kvkeep::Store::new(root, store_key(&self.path, self.mtp), "llama", engine_id(), self.path.clone()));
        if let Some(tx) = self.tx.lock().unwrap().clone() {
            let _ = tx.send(Job::KeepDisk { store });
        }
    }

    /// Stream a completion into any sink: the app's IPC channel, or the
    /// sidecar's stdout (bin/chaty-llama.rs).
    pub async fn generate_to(&self, req: GenRequest, sink: Box<dyn EventSink + Send>, cancel: Arc<AtomicBool>) -> Result<()> {
        let req = super::at_least_thought(without_nul(req), &self.least);
        let tx = self
            .tx
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| anyhow::anyhow!(trf!("模型已卸载", "model unloaded")))?;
        let (done, done_rx) = tokio::sync::oneshot::channel();
        tx.send(Job::Generate { req, sink, cancel, done })
            .map_err(|_| anyhow::anyhow!(trf!("推理线程已退出", "inference thread exited")))?;
        match done_rx.await {
            Ok(result) => result,
            Err(_) => Err(anyhow::anyhow!(trf!("推理线程在生成过程中断开", "inference thread disconnected mid-generation"))),
        }
    }

    /// One-shot generation, the whole text at once.
    pub async fn collect(&self, req: GenRequest, cancel: Arc<AtomicBool>) -> Result<String> {
        let req = super::at_least_thought(without_nul(req), &self.least);
        let tx = self
            .tx
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| anyhow::anyhow!(trf!("模型已卸载", "model unloaded")))?;
        let (done, done_rx) = tokio::sync::oneshot::channel();
        tx.send(Job::Collect { req, cancel, done })
            .map_err(|_| anyhow::anyhow!(trf!("推理线程已退出", "inference thread exited")))?;
        match done_rx.await {
            Ok(result) => result,
            Err(_) => Err(anyhow::anyhow!(trf!("推理线程在生成过程中断开", "inference thread disconnected"))),
        }
    }
}

/// Owns the persistent context for one model and serves jobs until the engine
/// (and its `Sender`) is dropped.
/// How far ahead the MTP head is asked to guess, and how sure of a guess it
/// has to be to make it.
///
/// Both are measured, not assumed. On an M4 Pro with the 4B design model,
/// against 53.0 tok/s of plain decoding: one guess at a time is 56.3, two is
/// 54.3, and three is 49.9 — slower than not guessing at all. The head's own
/// context has to read every token the model reads, so a round that wins
/// nothing still costs a pass; and this model is a hybrid, where rewinding a
/// rejected guess means restoring recurrent state rather than just dropping
/// cache rows, which is dear enough that a deep draft loses more on its
/// mistakes than it gains on its hits.
///
/// The confidence gate does the adaptive part: llama.cpp drops a guess the
/// head is unsure of instead of spending a round verifying it. Loosening it to
/// 0.4 was worth more than any depth change (56.3 against 54.7 at 0.6), and
/// tightening it past that only buys back rounds the head would have won.
const MTP_DRAFT_MAX: i32 = 1;
const MTP_DRAFT_P_MIN: f32 = 0.4;

/// The decoder for one loaded model.
///
/// A checkpoint that ships a multi-token-prediction head can be decoded with
/// it: the head guesses a short run of tokens, and the model checks the whole
/// run in ONE pass instead of one pass per token. Every token that survives is
/// one the model's own sampler drew, and the first guess it disagrees with
/// ends the run — so the reply is the reply plain decoding would have given,
/// and only the number of passes changes.
///
/// The head needs a context of its own, and the two must stay in lockstep:
/// anything that rewinds or clears one has to do the same to the other, or the
/// head starts guessing from a conversation that is no longer there. That is
/// why clearing goes through here rather than through the context directly.
enum Decoder<'m> {
    Plain(LlamaContext<'m>),
    /// Boxed because `MtpSpeculative` carries two contexts inline.
    Speculative {
        spec: Box<MtpSpeculative<'m>>,
        /// Cleared the moment the head loses track of the decode. From then on
        /// this decodes exactly like `Plain` — the head's guesses would be
        /// drawn from a conversation the model is no longer having, and a
        /// wrong guess that gets verified is not wrong output, but a head that
        /// cannot be fed is an error on every single decode.
        head: bool,
    },
}

impl<'m> Decoder<'m> {
    fn ctx(&self) -> &LlamaContext<'m> {
        match self {
            Self::Plain(ctx) => ctx,
            Self::Speculative { spec, .. } => spec.target_context(),
        }
    }

    fn ctx_mut(&mut self) -> &mut LlamaContext<'m> {
        match self {
            Self::Plain(ctx) => ctx,
            Self::Speculative { spec, .. } => spec.target_context_mut(),
        }
    }

    /// The head, while it can still be trusted.
    fn spec_mut(&mut self) -> Option<&mut MtpSpeculative<'m>> {
        match self {
            Self::Speculative { spec, head: true } => Some(spec),
            _ => None,
        }
    }

    /// Stop using the head for the rest of this model's life. Called when it
    /// has failed once: a head that has fallen out of step with the model
    /// cannot be resynchronised without re-reading the whole conversation,
    /// which costs more than the speedup is worth.
    fn disable_head(&mut self, why: &str) {
        if let Self::Speculative { head, .. } = self {
            if *head {
                eprintln!("MTP head switched off ({why}); decoding without it");
            }
            *head = false;
        }
    }

    /// Decode a batch, and let the head see the same batch. The head reads the
    /// model's hidden state for every token in it, so a batch it never sees is
    /// a hole in what it can guess from.
    fn decode(&mut self, batch: &mut LlamaBatch) -> Result<()> {
        match self {
            Self::Plain(ctx) => ctx.decode(batch).context(trf!("解码失败", "decode failed")),
            Self::Speculative { spec, head } => {
                spec.target_context_mut().decode(batch).context(trf!("解码失败", "decode failed"))?;
                if !*head {
                    return Ok(());
                }
                if let Err(e) = spec.process(batch) {
                    // The model read the batch — that part is done and the
                    // reply is unaffected. Only the head is behind now, so it
                    // is switched off rather than failing the turn.
                    eprintln!("MTP head switched off (lost track of the decode: {e})");
                    *head = false;
                }
                Ok(())
            }
        }
    }

    fn clear_kv_cache(&mut self) {
        match self {
            Self::Plain(ctx) => ctx.clear_kv_cache(),
            Self::Speculative { spec, .. } => {
                spec.target_context_mut().clear_kv_cache();
                spec.draft_context_mut().clear_kv_cache();
            }
        }
    }

    /// Drop `[p0, p1)` from both caches. True only when BOTH gave the range up:
    /// a rewind that half happened is worse than one that did not, because the
    /// two halves then describe different conversations.
    fn clear_kv_cache_seq(&mut self, seq: Option<u32>, p0: Option<u32>, p1: Option<u32>) -> bool {
        match self {
            Self::Plain(ctx) => ctx.clear_kv_cache_seq(seq, p0, p1) == Ok(true),
            Self::Speculative { spec, .. } => {
                let tgt = spec.target_context_mut().clear_kv_cache_seq(seq, p0, p1) == Ok(true);
                let dft = spec.draft_context_mut().clear_kv_cache_seq(seq, p0, p1) == Ok(true);
                tgt && dft
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn worker(
    model: Arc<LlamaModel>,
    n_ctx: u32,
    n_threads: i32,
    mmproj: Option<String>,
    use_gpu: bool,
    mtp: bool,
    store: Option<kvkeep::Store>,
    rx: Receiver<Job>,
    init: Sender<Result<(Option<String>, bool), String>>,
) {
    let backend = match llama_backend() {
        Ok(b) => b,
        Err(e) => {
            let _ = init.send(Err(format!("{e:#}")));
            return;
        }
    };
    let ctx_params = LlamaContextParams::default()
        .with_n_ctx(NonZeroU32::new(n_ctx))
        .with_n_threads(n_threads)
        .with_n_threads_batch(n_threads)
        // Rollback points for the recurrent half of a hybrid model. A run of
        // guesses that is only partly accepted has to be rewound, and a
        // recurrent state cannot be replayed out of the cache the way
        // attention can — without somewhere to rewind TO, llama.cpp refuses
        // partial removal and the speculative path is unusable. Costs nothing
        // on a model with no recurrent layers, and llama.cpp clamps it to zero
        // on architectures that cannot roll back at all.
        .with_n_rs_seq(if mtp { MTP_DRAFT_MAX as u32 } else { 0 });
    // Flash attention (less KV memory + faster long-context decode, a real win on
    // Metal) is left at llama.cpp's default policy (AUTO), which enables it
    // automatically on Apple Silicon when the model supports it. To force it,
    // `with_flash_attention_policy(..)` takes a raw `llama_flash_attn_type`.
    let ctx = match model.new_context(backend, ctx_params.clone()) {
        Ok(c) => c,
        Err(e) => {
            // Almost always a VRAM/RAM OOM allocating the KV cache + compute
            // buffers; report it so `load()` can back off the GPU offload.
            let _ = init.send(Err(format!("{e:#}")));
            return;
        }
    };
    // Pair the model with its own MTP head when it has one. A failure here is
    // a lost speedup, not a lost model: fall back to plain decoding and say
    // why, rather than failing a load that would otherwise have worked.
    let mut dec = Decoder::Plain(ctx);
    // A hybrid or recurrent model gives back the refused end of a run of
    // guesses only through the rollback points asked for above, and llama.cpp
    // settles those at 0 for an architecture it cannot roll back. Each round
    // with a refused guess would then leave it in the cache, and the next
    // decode be refused for a position the cache already holds ("Decode Error
    // -1" on the first reply). Such a model decodes without its head.
    let rewinds = !(model.is_hybrid() || model.is_recurrent()) || dec.ctx().n_rs_seq() > 0;
    if mtp && !rewinds {
        eprintln!("MTP head left off: this model's recurrent layers cannot be rolled back, so a refused guess could not be taken out of its cache");
    }
    if mtp && rewinds {
        // The head's own context keeps no rollback snapshots — it is the
        // model's cache that gets rewound when a run is cut short — and it has
        // to name the context it is drafting for, which is how llama.cpp finds
        // the hidden states to guess from.
        let draft_params = ctx_params
            .clone()
            .with_context_type(LlamaContextType::Mtp)
            .with_n_rs_seq(0);
        match model.new_context_with_ctx_other(backend, draft_params, dec.ctx()) {
            Ok(draft) => {
                // `MtpSpeculative::new` consumes both contexts and hands
                // neither back, so the target is moved out and re-made if the
                // pairing is rejected.
                let Decoder::Plain(target) = dec else { unreachable!() };
                let params = MtpSpeculativeParams {
                    n_max: MTP_DRAFT_MAX,
                    n_min: 0,
                    p_min: MTP_DRAFT_P_MIN,
                };
                match MtpSpeculative::new(target, draft, params) {
                    Ok(spec) => dec = Decoder::Speculative { spec: Box::new(spec), head: true },
                    Err(e) => {
                        eprintln!("MTP head unusable ({e}); decoding without it");
                        match model.new_context(backend, ctx_params) {
                            Ok(c) => dec = Decoder::Plain(c),
                            Err(e) => {
                                let _ = init.send(Err(format!("{e:#}")));
                                return;
                            }
                        }
                    }
                }
            }
            Err(e) => eprintln!("MTP draft context unavailable ({e}); decoding without it"),
        }
    }
    // Vision encoder (mmproj), when the model ships one. A failure here is
    // non-fatal: the model still chats, images are just unavailable.
    let mut mtmd_err: Option<String> = None;
    let mut mtmd = mmproj.as_deref().and_then(|p| {
        let params = MtmdContextParams {
            use_gpu,
            n_threads,
            ..MtmdContextParams::default()
        };
        match MtmdContext::init_from_file(p, &model, &params) {
            Ok(c) => {
                if c.support_vision() {
                    Some(c)
                } else {
                    mtmd_err = Some("mmproj has no vision encoder".to_string());
                    None
                }
            }
            Err(e) => {
                mtmd_err = Some(format!("{e}"));
                None
            }
        }
    });
    let head_on = matches!(dec, Decoder::Speculative { .. });
    let _ = init.send(Ok((mtmd_err, head_on)));
    // The first pass through each kernel builds it — Metal compiles a
    // pipeline the first time it runs, 31 of them on Qwen4 35B-A3B — and left
    // to the first reply, that reply waited for it: 1.9 s before the first
    // word of a conversation taken up from disk in 0.3. A short turn now, as
    // the load ends and before anything is asked, through the path a reply
    // takes: its prompt read in a batch, a few tokens written (with the MTP
    // head, guessed and checked two at a time).
    let bpt = warm_up(&model, &mut dec, n_ctx);

    // Tokens currently resident in the KV cache for sequence 0 (positions 0..len).
    let mut cached: Vec<LlamaToken> = Vec::new();
    // The reasoning-effort steering alpha they were read at (see `steer_alpha`).
    let mut steer = 0.0f32;
    // Multimodal analogue of `cached` (see `MediaCache`).
    let mut media_cache: Option<MediaCache> = None;

    // Side generations (GenParams::scratch) get a context of their own, made
    // on first use, so the conversation's cache survives them. Text only, and
    // small: its KV is memory held for the rest of the load (a dense 8B at
    // 4096 positions is about 0.6 GB), and what runs there — a title, a search
    // query — reads a capped slice of the conversation and writes a line.
    let scratch_n_ctx = n_ctx.min(4096);
    let mut scratch_dec: Option<Decoder> = None;
    let mut scratch_cached: Vec<LlamaToken> = Vec::new();
    let mut scratch_steer = 0.0f32;
    let mut scratch_media: Option<MediaCache> = None;

    // Conversations set aside and points to go back to (kvkeep), with the MTP
    // head's own cache alongside the model's. CHATY_KEEP=0 turns it off.
    let mut kept = (std::env::var("CHATY_KEEP").as_deref() != Ok("0")).then(|| Kept {
        keep: kvkeep::Keep::default(),
        stuck: model.is_hybrid() || model.is_recurrent(),
        store,
        bpt,
    });
    // What the last load of this model kept, read back from disk: the tokens
    // now, a state when a prompt goes on from it.
    if let Some(Kept { keep, store: Some(st), .. }) = kept.as_mut() {
        let t0 = Instant::now();
        let entries = st.restore(|t| LlamaToken::new(t as i32));
        if !entries.is_empty() {
            eprintln!(
                "llama-keep: {} conversation(s) read back from disk ({} tokens, {} MiB, {} ms)",
                entries.len(),
                entries.iter().map(|e| e.media.as_ref().map_or(e.tokens.len(), MediaCache::cells)).sum::<usize>(),
                entries.iter().map(|e| e.state.len() + e.points.iter().map(|p| p.state.len()).sum::<usize>()).sum::<usize>() >> 20,
                t0.elapsed().as_millis()
            );
        }
        for e in entries {
            keep.restore(e.tokens, e.media, e.state, e.points, e.steer, e.used, e.tag, e.at);
        }
    }

    while let Ok(job) = rx.recv() {
        match job {
            Job::Generate { req, sink, cancel, done } => {
                if req.params.scratch && scratch_dec.is_none() {
                    match scratch_decoder(&model, backend, n_threads, scratch_n_ctx) {
                        Ok(d) => scratch_dec = Some(d),
                        Err(e) => {
                            let _ = done.send(Err(e));
                            continue;
                        }
                    }
                }
                let result = if req.params.scratch {
                    run_turn(
                        &model,
                        scratch_dec.as_mut().unwrap(),
                        &mut scratch_cached,
                        &mut scratch_steer,
                        None,
                        &mut scratch_media,
                        None,
                        scratch_n_ctx,
                        &req,
                        &*sink,
                        &cancel,
                    )
                } else {
                    run_turn(
                        &model,
                        &mut dec,
                        &mut cached,
                        &mut steer,
                        mtmd.as_mut(),
                        &mut media_cache,
                        kept.as_mut(),
                        n_ctx,
                        &req,
                        &*sink,
                        &cancel,
                    )
                };
                let _ = done.send(result);
            }
            Job::Collect { req, cancel, done } => {
                let sink = StringSink { buf: std::cell::RefCell::new(String::new()) };
                if req.params.scratch && scratch_dec.is_none() {
                    match scratch_decoder(&model, backend, n_threads, scratch_n_ctx) {
                        Ok(d) => scratch_dec = Some(d),
                        Err(e) => {
                            let _ = done.send(Err(e));
                            continue;
                        }
                    }
                }
                let result = if req.params.scratch {
                    run_turn(
                        &model,
                        scratch_dec.as_mut().unwrap(),
                        &mut scratch_cached,
                        &mut scratch_steer,
                        None,
                        &mut scratch_media,
                        None,
                        scratch_n_ctx,
                        &req,
                        &sink,
                        &cancel,
                    )
                } else {
                    run_turn(
                        &model,
                        &mut dec,
                        &mut cached,
                        &mut steer,
                        mtmd.as_mut(),
                        &mut media_cache,
                        kept.as_mut(),
                        n_ctx,
                        &req,
                        &sink,
                        &cancel,
                    )
                }
                .map(|()| sink.buf.into_inner());
                let _ = done.send(result);
            }
            Job::Save { done } => {
                let result = match kept.as_mut() {
                    Some(k) if k.store.is_some() => save_kept(&mut dec, k, &cached, media_cache.as_ref(), steer),
                    _ => Ok("nothing kept".to_string()),
                };
                let _ = done.send(result);
            }
            Job::Forget { tags } => {
                if let Some(k) = kept.as_mut() {
                    let went = k.keep.forget(&tags);
                    if went > 0 {
                        eprintln!("llama-keep: {went} kept for a deleted conversation gone");
                    }
                }
            }
            Job::KeepDisk { store } => {
                if let Some(k) = kept.as_mut() {
                    let went = k.keep.drop_disk();
                    // This model's folder, as it was and as it is to be: the
                    // two are one unless the store was off.
                    for dir in k.store.take().iter().chain(store.iter()).map(|s| s.dir().to_path_buf()) {
                        let _ = std::fs::remove_dir_all(dir);
                    }
                    eprintln!(
                        "llama-keep: {} on disk, {went} conversation(s) on disk gone",
                        if store.is_some() { "kept" } else { "not kept" }
                    );
                    k.store = store;
                }
            }
        }
    }
}

/// Where a turn run only for its own sake goes.
struct NoSink;

impl EventSink for NoSink {
    fn emit(&self, _ev: StreamEvent) -> Result<()> {
        Ok(())
    }
}

/// A first turn through the model, its cache emptied after (see the call in
/// `worker`). Returns what the cache takes per token, the difference one more
/// token makes to the whole copy of it (0 when unknown).
fn warm_up(model: &LlamaModel, dec: &mut Decoder, n_ctx: u32) -> usize {
    let t0 = Instant::now();
    let req: GenRequest = match serde_json::from_value(serde_json::json!({
        "messages": [{ "role": "user", "content":
            "The quick brown fox jumps over the lazy dog. 你好，今天天气怎么样？ fn add(a: i32, b: i32) -> i32 { a + b } Say hi." }],
        "params": { "maxTokens": 4, "temperature": 0.0, "think": false },
    })) {
        Ok(r) => r,
        Err(_) => return 0,
    };
    let (mut cached, mut steer, mut media) = (Vec::new(), 0.0f32, None);
    let ok = run_turn(model, dec, &mut cached, &mut steer, None, &mut media, None, n_ctx, &req, &NoSink, &AtomicBool::new(false));
    let mut bpt = 0;
    if let (Ok(()), Some(&last)) = (&ok, cached.last()) {
        let before = state_size(dec);
        let mut batch = LlamaBatch::new(1, 1);
        if batch.add(last, cached.len() as i32, &[0], true).is_ok() && dec.decode(&mut batch).is_ok() {
            bpt = state_size(dec).saturating_sub(before);
        }
    }
    dec.clear_kv_cache();
    match ok {
        Ok(()) => eprintln!("[llama] warmed up in {} ms ({} KiB a token)", t0.elapsed().as_millis(), bpt >> 10),
        Err(e) => eprintln!("[llama] warm-up failed ({e:#})"),
    }
    bpt
}

fn file_stamp(p: &Path) -> String {
    std::fs::metadata(p)
        .map(|m| {
            let t = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs());
            format!("{}:{t}", m.len())
        })
        .unwrap_or_default()
}

/// What a store saved by this engine holds states of: the model file as it
/// is, and whether an MTP head's cache is in them.
fn store_key(path: &str, mtp: bool) -> String {
    format!("llama|{path}|{}|mtp={mtp}", file_stamp(Path::new(path)))
}

/// This engine binary: another build's states are not read.
fn engine_id() -> String {
    kvkeep::engine_id("llama", &std::env::current_exe().unwrap_or_default())
}

/// The model's and the head's contexts, read side by side.
fn contexts<'d, 'm>(dec: &'d mut Decoder<'m>) -> (&'d LlamaContext<'m>, Option<&'d LlamaContext<'m>>) {
    match dec {
        Decoder::Plain(ctx) => (ctx, None),
        Decoder::Speculative { spec, head } => {
            let with_head = *head;
            let draft: *const LlamaContext<'m> = spec.draft_context_mut();
            // SAFETY: the decoder's two contexts, distinct objects, both only
            // read for as long as `dec` stays borrowed.
            (spec.target_context(), with_head.then(|| unsafe { &*draft }))
        }
    }
}

/// Where a whole copy of sequence 0 in `ctx` is written: in place, straight
/// out of the cache.
fn fill_from<'a>(ctx: &'a LlamaContext<'_>) -> kvkeep::Src<'a> {
    let flags = LlamaStateSeqFlags::empty();
    let size = ctx.state_seq_get_size_ext(0, flags);
    kvkeep::Src::Fill(
        size,
        Box::new(move |buf: &mut [u8]| {
            // SAFETY: `buf` holds the `size` bytes llama.cpp said the state takes.
            let n = unsafe { ctx.state_seq_get_data_ext(buf.as_mut_ptr(), 0, flags) };
            if n == buf.len() {
                Ok(())
            } else {
                Err(std::io::Error::other(format!("state copy wrote {n} bytes of {}", buf.len())))
            }
        }),
    )
}

/// The conversation in the cache, to write: its state straight out of the
/// caches, its points as they are kept — and with pictures in it, `media`, what
/// the cache holds of it instead of `tokens`.
fn live_item<'a>(
    dec: &'a mut Decoder,
    keep: &'a kvkeep::Keep<LlamaToken, Saved>,
    tokens: &'a [LlamaToken],
    media: Option<&MediaCache>,
    steer: f32,
) -> kvkeep::Item<'a, LlamaToken> {
    let (model, head) = contexts(dec);
    kvkeep::Item {
        tokens,
        media: media.cloned(),
        model: fill_from(model),
        head: head.map(fill_from),
        points: keep.points.iter().map(|p| (p.n, kvkeep::Src::Part(&p.state.model))).collect(),
        steer,
        used: keep.now(),
        tag: keep.tag.clone(),
        at: kvkeep::wall_ms(),
    }
}

fn aside_item(a: &kvkeep::Aside<LlamaToken, Saved>) -> kvkeep::Item<'_, LlamaToken> {
    kvkeep::Item {
        tokens: &a.tokens,
        media: a.media.clone(),
        model: kvkeep::Src::Part(&a.state.model),
        head: a.state.head.as_ref().map(kvkeep::Src::Part),
        points: a.points.iter().map(|p| (p.n, kvkeep::Src::Part(&p.state.model))).collect(),
        steer: a.steer,
        used: a.used(),
        tag: a.tag.clone(),
        at: a.at,
    }
}

fn to_u32(t: LlamaToken) -> u32 {
    t.0 as u32
}

/// Save the conversation in the cache and those set aside to disk, the most
/// recent first, as many as the store has room for; those on disk already
/// stay where they are. `media`: the cache holds a conversation with pictures
/// (`cached` is empty then).
fn save_kept(dec: &mut Decoder, k: &mut Kept, cached: &[LlamaToken], media: Option<&MediaCache>, steer: f32) -> Result<String> {
    let t0 = Instant::now();
    let Kept { keep, store, .. } = k;
    let Some(st) = store.as_mut() else { return Ok("no store".into()) };
    let mut items = Vec::new();
    if !keep.gone && media.map_or(cached.len(), MediaCache::cells) >= kvkeep::LOSE_MIN {
        items.push(live_item(dec, keep, cached, media, steer));
    }
    let mut asides: Vec<_> = keep.asides().iter().collect();
    asides.sort_by_key(|a| std::cmp::Reverse(a.used()));
    items.extend(asides.into_iter().map(aside_item));
    // What is no conversation's (a podcast, a Live talk, deep research, an
    // edit in the canvas) is not written: nothing goes on from it later, and
    // no conversation deleted would take it along. It stays in memory while
    // the engine runs, here as in `spill_oldest` and `set_aside`.
    let all = items.len();
    items.retain(|i| i.tag.is_some());
    let unnamed = all - items.len();
    let r = st.save(items, to_u32).context("saving the kept conversations")?;
    Ok(format!(
        "saved {} conversation(s), {} already on disk, {} left out, {} older copies dropped, {} of no conversation ({} MiB, {} ms)",
        r.written,
        r.kept,
        r.left_out,
        r.older,
        unnamed,
        r.bytes >> 20,
        t0.elapsed().as_millis()
    ))
}

// ---- conversations set aside, points to go back to (see kvkeep) ----

/// The main context's keep.
struct Kept {
    keep: kvkeep::Keep<LlamaToken, Saved>,
    /// The model's state cannot be cut back to an earlier position — a hybrid
    /// or recurrent model — so points are taken for it.
    stuck: bool,
    /// Where a conversation goes when memory has no room for it, and what is
    /// kept goes before the engine does. None: nothing on disk.
    store: Option<kvkeep::Store>,
    /// What the cache takes per token it holds (`warm_up`).
    bpt: usize,
}

/// Points this far apart in a long read, as llama-server's checkpoint step.
const POINT_STEP: usize = 8192;

/// Memory the system can give a new allocation now (`reclaimable_memory`
/// on macOS), in bytes.
fn free_bytes() -> usize {
    #[cfg(target_os = "macos")]
    {
        crate::gpu::reclaimable_memory().unwrap_or(0) as usize
    }
    #[cfg(not(target_os = "macos"))]
    {
        let mut sys = sysinfo::System::new();
        sys.refresh_memory();
        sys.available_memory() as usize
    }
}

/// Memory left free whatever is set aside. A Mac's automatic context fills
/// the working set with the cache and leaves 2 to 4 GB of a 48 GB Mac free
/// (`mem_safe_n_ctx`): kept 4 GB clear, nothing was ever set aside there.
/// Not purgeable memory either: with free pages under the system's target,
/// as they stay on a Mac that full, it emptied a 498 MB copy within a minute.
#[cfg(target_os = "macos")]
const FREE_RESERVE: usize = 1 << 30;
#[cfg(not(target_os = "macos"))]
const FREE_RESERVE: usize = 4 << 30;

/// What the copies set aside may come to: what they hold already and half of
/// what is free beyond `FREE_RESERVE`, at most `ASIDE_CAP`. On a 48 GB Mac
/// with an automatic context that is some 700 MB: a hybrid model's
/// conversations (320 MB for 10 000 tokens on Qwen4 35B-A3B, 500 MB for
/// 12 600 on a 4B one), not a dense 32B model's 2.6 GB for 10 000.
fn aside_budget(held: usize) -> usize {
    // CHATY_KEEP_MEM=0: nothing in memory, all on disk (to test that path).
    if std::env::var("CHATY_KEEP_MEM").as_deref() == Ok("0") {
        return 0;
    }
    (held + free_bytes().saturating_sub(FREE_RESERVE) / 2).min(kvkeep::ASIDE_CAP)
}

/// What one conversation's points may come to.
fn points_cap() -> usize {
    (free_bytes() / 8).min(1 << 30)
}

/// Where this turn's prefill takes points: where its new text begins — what
/// an edited question goes back to, re-reading only this turn's text — every
/// `POINT_STEP` of a long read, and the last micro-batch's start, which a
/// regenerated answer goes back to: the first answer of a conversation that
/// opens on a long document re-reads under 512 tokens of it, not all of it.
/// Only where a micro-batch would begin anyway (from `from` in steps of
/// `n_ubatch`): a batch cut elsewhere reads the same tokens with other
/// kernels, and the reply comes out a word different. Not where a point is
/// already.
fn point_stops(points: &[kvkeep::Point<Saved>], from: usize, n_prompt: usize, n_batch: usize, n_ubatch: usize) -> Vec<usize> {
    let mut stops = Vec::new();
    if from > 0 {
        stops.push(from);
    }
    let step = POINT_STEP.div_ceil(n_batch) * n_batch;
    let mut n = from + step;
    while n < n_prompt {
        stops.push(n);
        n += step;
    }
    let ub = n_ubatch.clamp(1, n_batch);
    if n_prompt > from + 1 {
        stops.push(from + (n_prompt - 1 - from) / ub * ub);
    }
    stops.retain(|s| *s > 0 && !points.iter().any(|p| p.n == *s));
    stops.sort_unstable();
    stops.dedup();
    stops
}

/// How many of the prompt's tokens are the opening every new conversation of
/// this kind begins with (`GenParams::opening`): those up to where the words
/// said to be shared end, less the last, which the text after it may spell
/// otherwise. 0 when none is said, or its words are not in the prompt as they
/// are (a template that rewrites them), or too few to be worth keeping.
fn opening_tokens(messages: &[ChatMessage], opening: u32, tokens: &[LlamaToken], piece: impl Fn(LlamaToken) -> Vec<u8>) -> usize {
    let Some(head) = messages.first().filter(|m| matches!(m.role, Role::System)).and_then(|m| m.content.get(..opening as usize)) else {
        return 0;
    };
    // Looked for by its last words: a template may trim what comes before.
    let head = head.trim_end();
    let mut from = head.len().saturating_sub(120);
    while !head.is_char_boundary(from) {
        from += 1;
    }
    let tail = &head.as_bytes()[from..];
    if tail.is_empty() {
        return 0;
    }
    let mut text: Vec<u8> = Vec::with_capacity(head.len() + 1024);
    for (i, &t) in tokens.iter().enumerate() {
        let seen = text.len();
        text.extend_from_slice(&piece(t));
        // Only what this token brought, and enough before it to hold the tail.
        let back = seen.saturating_sub(tail.len());
        if text[back..].windows(tail.len()).any(|w| w == tail) {
            return if i >= kvkeep::LOSE_MIN { i } else { 0 };
        }
        // Well past where it should have ended: it is not in there.
        if text.len() > 2 * head.len() + 4096 {
            break;
        }
    }
    0
}

/// How far a state holding `held` can be resumed for `prompt`: their common
/// prefix — or all of `held`, where the rest of it spells what the prompt says
/// there (`respelled_len`), with the tokens to decode then.
fn resume_len(model: &LlamaModel, held: &[LlamaToken], prompt: &[LlamaToken], n_ctx: u32) -> (usize, Option<Vec<LlamaToken>>) {
    let max = held.len().min(prompt.len());
    let mut m = 0;
    while m < max && held[m] == prompt[m] {
        m += 1;
    }
    if m < held.len() {
        if let Some(q) = respelled_len(&held[m..], &prompt[m..], |t| piece_bytes(model, t)) {
            let mut spliced = held.to_vec();
            spliced.extend_from_slice(&prompt[m + q..]);
            if spliced.len() + 4 < n_ctx as usize {
                return (held.len(), Some(spliced));
            }
        }
    }
    (m, None)
}

use kvkeep::{Part, Saved};

fn copy_ctx(ctx: &LlamaContext, flags: LlamaStateSeqFlags) -> Result<Part> {
    let size = ctx.state_seq_get_size_ext(0, flags);
    let mut pages = kvkeep::Pages::new(size).with_context(|| format!("no memory for a {} MiB state", size >> 20))?;
    // SAFETY: `pages` holds the `size` bytes llama.cpp just said the state takes.
    let n = unsafe { ctx.state_seq_get_data_ext(pages.as_mut_ptr(), 0, flags) };
    if n != size {
        bail!("state copy wrote {n} bytes of {size}");
    }
    Ok(Part::Mem(pages))
}

fn put_ctx(ctx: &mut LlamaContext, part: &Part, flags: LlamaStateSeqFlags) -> Result<()> {
    let bytes = part.open().context("the state saved on disk")?;
    // SAFETY: the bytes are a state llama.cpp wrote for this context — those
    // read back from disk checked against their checksum — and its reader
    // checks their shape.
    if unsafe { ctx.state_seq_set_data_ext(bytes.as_slice(), 0, flags) } {
        Ok(())
    } else {
        bail!("state did not fit the cache")
    }
}

/// What a whole copy of sequence 0 takes, the head's cache with the model's.
fn state_size(dec: &mut Decoder) -> usize {
    let flags = LlamaStateSeqFlags::empty();
    dec.ctx().state_seq_get_size_ext(0, flags)
        + dec.spec_mut().map_or(0, |spec| spec.draft_context_mut().state_seq_get_size_ext(0, flags))
}

/// Copy sequence 0's state out of the caches — all of it, or with
/// `PARTIAL_ONLY` the recurrent part a point keeps.
fn copy_state(dec: &mut Decoder, flags: LlamaStateSeqFlags) -> Result<Saved> {
    let model = copy_ctx(dec.ctx(), flags)?;
    let head = match dec.spec_mut() {
        Some(spec) if !flags.contains(LlamaStateSeqFlags::PARTIAL_ONLY) => Some(copy_ctx(spec.draft_context_mut(), flags)?),
        _ => None,
    };
    Ok(Saved { model, head })
}

/// Put a state taken by `copy_state` with the same flags back into sequence 0.
/// An error leaves the caches to be cleared and the prompt read again.
fn put_state(dec: &mut Decoder, saved: &Saved, flags: LlamaStateSeqFlags) -> Result<()> {
    put_ctx(dec.ctx_mut(), &saved.model, flags)?;
    if flags.contains(LlamaStateSeqFlags::PARTIAL_ONLY) {
        return Ok(());
    }
    match (dec.spec_mut(), &saved.head) {
        (Some(spec), Some(head)) => put_ctx(spec.draft_context_mut(), head, flags).context("the MTP head's cache"),
        (Some(_), None) => bail!("set aside without the MTP head's cache"),
        (None, _) => Ok(()),
    }
}

/// Set the conversation in the cache aside, its points with it; the cache
/// keeps those up to `keep_upto`. In memory where there is room for a copy —
/// worked out before it is made, as after the copy itself would count as
/// memory in use — and otherwise on disk, written straight out of the cache:
/// a Mac whose automatic context fills its memory has a gigabyte or so to
/// spare, and a dense model's conversation takes more than that.
///
/// `media`: the cache holds a conversation with pictures, which it holds as
/// that and not as `cached` (empty then).
fn set_aside(dec: &mut Decoder, k: &mut Kept, cached: &[LlamaToken], media: Option<&MediaCache>, steer: f32, keep_upto: usize) {
    if k.keep.gone {
        return; // its conversation was deleted
    }
    let t0 = Instant::now();
    let log = std::env::var("CHATY_DUMP_REUSE").as_deref() == Ok("1");
    let what = match media {
        Some(m) => format!("{} cells with {} picture(s)", m.cells(), m.image_keys.len()),
        None => format!("{} tokens", cached.len()),
    };
    let size = state_size(dec);
    let free = free_bytes();
    let budget = aside_budget(k.keep.aside_bytes());
    let entry = size + kvkeep::points_bytes(&k.keep.points);
    if entry <= budget {
        // Room made by moving those set aside longest ago to disk, not by
        // letting them go.
        while k.keep.aside_bytes() + entry > budget && spill_oldest(k, log) {}
        match copy_state(dec, LlamaStateSeqFlags::empty()) {
            Ok(state) => {
                let kept = k.keep.set_aside(cached.to_vec(), media.cloned(), state, steer, keep_upto, budget);
                if log {
                    eprintln!(
                        "llama-keep: set aside {what} ({} MiB, {} ms; free {} MiB, budget {} MiB){}",
                        size >> 20,
                        t0.elapsed().as_millis(),
                        free >> 20,
                        budget >> 20,
                        if kept { "" } else { " — no room, dropped" }
                    );
                }
            }
            Err(e) => eprintln!("llama-keep: could not copy the cache ({e})"),
        }
        return;
    }
    let Kept { keep, store, .. } = k;
    // One of no conversation is kept in memory or not at all (`save_kept`).
    let named = keep.tag.is_some();
    let Some(st) = store.as_mut().filter(|_| named) else {
        keep.drop_points_after(keep_upto);
        if log {
            eprintln!(
                "llama-keep: {what} not set aside ({} MiB; free {} MiB, budget {} MiB)",
                size >> 20,
                free >> 20,
                budget >> 20
            );
        }
        return;
    };
    let item = live_item(dec, keep, cached, media, steer);
    let wanted = item.size();
    match st.write(item, to_u32) {
        Ok((state, points)) => {
            keep.set_aside_on_disk(cached.to_vec(), media.cloned(), state, points, steer, keep_upto);
            fit_disk(keep, st, 0);
            if log {
                eprintln!(
                    "llama-keep: set aside {what} on disk ({} MiB, {} ms; free {} MiB, budget {} MiB)",
                    wanted >> 20,
                    t0.elapsed().as_millis(),
                    free >> 20,
                    budget >> 20
                );
            }
        }
        Err(e) => {
            keep.drop_points_after(keep_upto);
            eprintln!("llama-keep: could not write the conversation to disk ({e})");
        }
    }
}

/// Keep what the cache holds — `tokens`, the opening of a new conversation, and
/// nothing past it — for the next one of its kind, if there is room to spare.
fn keep_opening(dec: &mut Decoder, k: &mut Kept, tokens: &[LlamaToken], steer: f32, log: bool) {
    let size = state_size(dec);
    let budget = aside_budget(k.keep.aside_bytes());
    let mut kept = false;
    if size <= budget / 4 {
        match copy_state(dec, LlamaStateSeqFlags::empty()) {
            Ok(state) => kept = k.keep.keep_opening(tokens.to_vec(), state, steer, budget),
            Err(e) => eprintln!("llama-keep: could not keep the opening ({e})"),
        }
    }
    if log {
        eprintln!("llama-keep: {} the opening, {} tokens ({} MiB)", if kept { "kept" } else { "no room for" }, tokens.len(), size >> 20);
    }
}

/// What is set aside on disk, with `more` to come, fits the room the store
/// has for this model: the oldest goes until it does.
fn fit_disk(keep: &mut kvkeep::Keep<LlamaToken, Saved>, st: &kvkeep::Store, more: u64) {
    let room = st.room(keep.aside_disk_bytes() as u64 + more);
    while keep.aside_disk_bytes() as u64 + more > room && keep.drop_oldest_on_disk() {}
}

/// A conversation taken up from disk goes from it (`Store::let_go`): its
/// state is in the cache, and its points, which the cache goes on with, are
/// read into memory first — as many as `points_cap` leaves room for. How many.
fn off_disk(k: &mut Kept, file: &std::sync::Arc<kvkeep::DiskFile>, points: Vec<kvkeep::Point<Saved>>) -> usize {
    k.keep.points.clear();
    let cap = points_cap();
    for p in points {
        match p.state.in_memory() {
            Ok(s) => k.keep.add_point(p.n, s, cap),
            Err(e) => eprintln!("llama-keep: could not read a point back from disk ({e})"),
        }
    }
    if let Some(st) = k.store.as_mut() {
        st.let_go(file);
    }
    k.keep.points.len()
}

/// Memory is short: the conversation set aside in memory longest ago goes to
/// disk, or with no store, goes. False if none was in memory.
fn spill_oldest(k: &mut Kept, log: bool) -> bool {
    let Kept { keep, store, .. } = k;
    let mut wrote = 0u64;
    let spilled = keep.spill_oldest(|a| {
        // One of no conversation goes altogether (`save_kept`).
        let st = store.as_mut().filter(|_| a.tag.is_some())?;
        let item = aside_item(a);
        wrote = item.size();
        match st.write(item, to_u32) {
            Ok(on_disk) => Some(on_disk),
            Err(e) => {
                eprintln!("llama-keep: could not write a conversation to disk ({e})");
                None
            }
        }
    });
    if spilled {
        if let Some(st) = store.as_ref() {
            fit_disk(keep, st, 0);
        }
        if log {
            if wrote > 0 {
                eprintln!("llama-keep: memory short, moved a conversation to disk ({} MiB)", wrote >> 20);
            } else {
                eprintln!("llama-keep: memory short, dropped a conversation set aside");
            }
        }
    }
    spilled
}

/// Before the cache is cut back to `prefix` for this prompt: take up a
/// conversation set aside that the prompt goes on from further, set the one in
/// the cache aside if the cut would lose much of it, and on a model whose state
/// cannot be cut back, go back to a point. Returns the prefix to decode from;
/// `cached` is what the cache holds then, `tokens` the prompt (respelled when
/// a copy taken up spells part of it in other ids).
#[allow(clippy::too_many_arguments)]
fn keep_before_cut(
    model: &LlamaModel,
    dec: &mut Decoder,
    k: &mut Kept,
    cached: &mut Vec<LlamaToken>,
    tokens: &mut Vec<LlamaToken>,
    mut prefix: usize,
    steer: f32,
    n_ctx: u32,
    log: bool,
) -> usize {
    let n_prompt = tokens.len();
    let stuck = k.stuck;
    // Short of memory, what was set aside longest ago goes first.
    // Short of memory, what was set aside longest ago goes to disk first —
    // reckoning with what this prompt will add to the cache: its pages are
    // the cache's already, but only take memory as tokens are written to them.
    let growth = n_prompt.saturating_sub(prefix) * k.bpt;
    while free_bytes() < FREE_RESERVE + growth && spill_oldest(k, log) {}
    // How far the cache goes for this prompt — on a stuck model, only back to a point.
    let live = if prefix < cached.len() && stuck {
        kvkeep::point_at(&k.keep.points, prefix).map_or(0, |p| p.n)
    } else {
        prefix
    };
    let reach = |a: &kvkeep::Aside<LlamaToken, Saved>| {
        // One with pictures is taken up by a prompt with them (`keep_before_media`).
        if a.media.is_some() {
            return 0;
        }
        let (m, _) = resume_len(model, &a.tokens, tokens, n_ctx);
        let m = m.min(n_prompt.saturating_sub(1));
        if m < a.tokens.len() && stuck {
            kvkeep::point_at(&a.points, m).map_or(0, |p| p.n)
        } else {
            m
        }
    };
    let found = k.keep.best_aside(steer, live, reach);
    let lost = cached.len().saturating_sub(live);
    // Leaving the conversation (keeping under three quarters of it), or going
    // to another one: set it aside.
    if lost >= kvkeep::LOSE_MIN && (found.is_some() || live * 4 < cached.len() * 3) {
        set_aside(dec, k, cached, None, steer, live);
    }
    if let Some(found) = found.filter(|f| f.stays) {
        // Copied: it stays set aside, for the conversation it is of, or for
        // the next one that begins as this does.
        let t0 = Instant::now();
        if let Some(a) = k.keep.lend_aside(found) {
            let opening = a.opening;
            let (held, points) = (a.tokens.clone(), a.points.clone());
            dec.clear_kv_cache();
            cached.clear();
            let put = put_state(dec, &a.state, LlamaStateSeqFlags::empty());
            k.keep.points = points;
            if let Err(e) = put {
                eprintln!("llama-keep: could not copy what is set aside into the cache ({e}); reading it again");
                k.keep.points.clear();
                dec.clear_kv_cache();
                return 0;
            }
            *cached = held;
            prefix = resume_len(model, cached, tokens, n_ctx).0.min(tokens.len() - 1);
            if log {
                eprintln!(
                    "llama-keep: copied {} tokens of {}, resuming at {prefix} ({} ms)",
                    cached.len(),
                    if opening { "an opening" } else { "a conversation set aside" },
                    t0.elapsed().as_millis()
                );
            }
        }
    } else if let Some(a) = found.and_then(|f| k.keep.take_aside(f)) {
        let file = a.state.file().cloned();
        let t0 = Instant::now();
        dec.clear_kv_cache();
        cached.clear();
        k.keep.points.clear();
        let put = put_state(dec, &a.state, LlamaStateSeqFlags::empty());
        // The copy is in the cache now; its memory goes back at once.
        drop(a.state);
        if let Err(e) = put {
            eprintln!("llama-keep: could not put a conversation back ({e}); reading it again");
            if let Some(f) = &file {
                off_disk(k, f, Vec::new());
            }
            dec.clear_kv_cache();
            return 0;
        }
        let (m, spliced) = resume_len(model, &a.tokens, tokens, n_ctx);
        if let Some(sp) = spliced {
            *tokens = sp;
        }
        *cached = a.tokens;
        let from = match &file {
            Some(f) => format!(" from disk, its file deleted ({} point(s) kept)", off_disk(k, f, a.points)),
            None => {
                k.keep.points = a.points;
                String::new()
            }
        };
        prefix = m.min(tokens.len() - 1);
        if log {
            eprintln!("llama-keep: took up {} tokens set aside{from}, resuming at {prefix} ({} ms)", cached.len(), t0.elapsed().as_millis());
        }
    }
    // Cut short of its end, the cache is not that conversation's from here,
    // unless the turn says it is (the caller sets its tag). A turn that says
    // none — a podcast, Live mode, an edit in the canvas — shares a template's
    // first tokens with it and no more: left under its name, that turn was
    // what the save wrote of the conversation, whose own copy, set aside,
    // went as an older one.
    if prefix < cached.len() {
        k.keep.tag = None;
    }
    // A stuck state cannot be cut back; go back to a point and cut the
    // attention cache there instead.
    if prefix < cached.len() && stuck {
        if let Some(p) = kvkeep::point_at(&k.keep.points, prefix).cloned() {
            let back = put_state(dec, &p.state, LlamaStateSeqFlags::PARTIAL_ONLY).is_ok()
                && dec.clear_kv_cache_seq(Some(0), Some(p.n as u32), None);
            if back {
                cached.truncate(p.n);
                if log {
                    eprintln!("llama-keep: back to the point at {} (prompt diverged at {prefix})", p.n);
                }
                prefix = p.n;
            } else {
                eprintln!("llama-keep: could not go back to the point at {}; reading the prompt again", p.n);
                dec.clear_kv_cache();
                cached.clear();
                prefix = 0;
            }
        }
    }
    k.keep.drop_points_after(prefix);
    prefix
}

/// How far a media ledger goes into a prompt with pictures, in cells, as
/// `prefill_media` will take it: all of it where the prompt goes on from it —
/// on a model whose state cannot be cut back, only from one that takes in its
/// reply (`complete`) — or, on one that can, back to its body.
fn media_reach(c: &MediaCache, prompt: &str, keys: &[String], stuck: bool) -> usize {
    if !keys.starts_with(&c.image_keys) {
        return 0;
    }
    if prompt.len() > c.prompt.len() && prompt.starts_with(c.prompt.as_str()) && (c.complete || !stuck) {
        return c.cells();
    }
    if !stuck && !c.body.is_empty() && prompt.len() > c.body.len() && prompt.starts_with(c.body.as_str()) {
        return (c.n_past_body + c.extra_cells).max(0) as usize;
    }
    0
}

/// How far a cache of tokens goes into a prompt with pictures: all of it, where
/// the prompt begins with the text it spells (the first picture arriving in a
/// conversation that talked first), else nothing. Its BOS is a position, not
/// text.
fn text_reach(model: &LlamaModel, held: &[LlamaToken], prompt: &str) -> usize {
    let skip = usize::from(held.first() == Some(&model.vocab().bos()));
    let text: Vec<u8> = held[skip..].iter().flat_map(|&t| piece_bytes(model, t)).collect();
    match String::from_utf8(text) {
        Ok(t) if !t.is_empty() && prompt.len() > t.len() && prompt.starts_with(t.as_str()) => held.len(),
        _ => 0,
    }
}

/// `keep_before_cut` for a prompt with pictures in it, before the media
/// prefill: take up a conversation set aside that it goes on from further than
/// the cache — one with pictures, or one that talked first — and set the one in
/// the cache aside when it is not gone on from. Returns how far the cache goes
/// for the prompt then: 0, it is read from its start.
#[allow(clippy::too_many_arguments)]
fn keep_before_media(
    model: &LlamaModel,
    dec: &mut Decoder,
    k: &mut Kept,
    cached: &mut Vec<LlamaToken>,
    media_cache: &mut Option<MediaCache>,
    prompt: &str,
    keys: &[String],
    steer: f32,
    log: bool,
) -> usize {
    let stuck = k.stuck;
    while free_bytes() < FREE_RESERVE && spill_oldest(k, log) {}
    let live = match media_cache.as_ref() {
        Some(c) => media_reach(c, prompt, keys, stuck),
        None => text_reach(model, cached, prompt),
    };
    let held = media_cache.as_ref().map_or(cached.len(), MediaCache::cells);
    let reach = |a: &kvkeep::Aside<LlamaToken, Saved>| match &a.media {
        Some(m) => media_reach(m, prompt, keys, stuck),
        None => text_reach(model, &a.tokens, prompt),
    };
    let found = k.keep.best_aside(steer, live, reach);
    if held >= kvkeep::LOSE_MIN && (found.is_some() || live == 0) {
        set_aside(dec, k, cached, media_cache.as_ref(), steer, 0);
    }
    let Some(found) = found else { return live };
    let t0 = Instant::now();
    if found.stays {
        // What a new conversation begins with, or one it only begins like:
        // copied, it stays for the next.
        let Some(a) = k.keep.lend_aside(found).filter(|a| a.media.is_none()) else { return 0 };
        let held = a.tokens.clone();
        dec.clear_kv_cache();
        cached.clear();
        *media_cache = None;
        let put = put_state(dec, &a.state, LlamaStateSeqFlags::empty());
        k.keep.points.clear();
        if let Err(e) = put {
            eprintln!("llama-keep: could not copy what is set aside into the cache ({e}); reading it again");
            dec.clear_kv_cache();
            return 0;
        }
        *cached = held;
        if log {
            eprintln!("llama-keep: copied {} tokens set aside for a prompt with pictures ({} ms)", cached.len(), t0.elapsed().as_millis());
        }
        return cached.len();
    }
    let Some(a) = k.keep.take_aside(found) else { return 0 };
    dec.clear_kv_cache();
    cached.clear();
    *media_cache = None;
    k.keep.points.clear();
    let put = put_state(dec, &a.state, LlamaStateSeqFlags::empty());
    let file = a.state.file().cloned();
    drop(a.state);
    // Read back from disk: in the cache now, or not to be — its file goes.
    // Its points with it: the cache of a prompt with pictures takes none.
    let from = match &file {
        Some(f) => {
            off_disk(k, f, Vec::new());
            " from disk, its file deleted"
        }
        None => "",
    };
    if let Err(e) = put {
        eprintln!("llama-keep: could not put a conversation back ({e}); reading it again");
        dec.clear_kv_cache();
        return 0;
    }
    match a.media {
        Some(m) => {
            let r = media_reach(&m, prompt, keys, stuck);
            if log {
                eprintln!(
                    "llama-keep: took up {} cells with {} picture(s) set aside{from}, resuming at {r} ({} ms)",
                    m.cells(),
                    m.image_keys.len(),
                    t0.elapsed().as_millis()
                );
            }
            *media_cache = Some(m);
            r
        }
        None => {
            *cached = a.tokens;
            if log {
                eprintln!("llama-keep: took up {} tokens set aside{from} for a prompt with pictures ({} ms)", cached.len(), t0.elapsed().as_millis());
            }
            cached.len()
        }
    }
}

/// Decode `tokens[from..]` into the context, `step` at a time, setting logits
/// on the final token. Where it got to: short of the end when `stopped` says
/// so, asked before each step. `step` is the micro-batch — what llama.cpp cuts
/// a bigger batch into anyway: handed four at once, a long prompt could not be
/// stopped until all of it was read (18 s for 6 400 tokens on a 9B model, and
/// minutes on a slow machine), and the ring moved every 2048 tokens.
#[allow(clippy::too_many_arguments)]
fn decode_prompt(
    dec: &mut Decoder,
    batch: &mut LlamaBatch,
    tokens: &[LlamaToken],
    from: usize,
    step: usize,
    mut on_batch: impl FnMut(usize, usize),
    stops: &[usize],
    mut at_stop: impl FnMut(&mut Decoder, usize),
    stopped: impl Fn() -> bool,
) -> Result<usize> {
    let n_prompt = tokens.len();
    let mut pos = from;
    on_batch(pos, n_prompt); // initial position (KV-reused prefix counts as done)
    while pos < n_prompt {
        if stopped() {
            return Ok(pos);
        }
        if stops.contains(&pos) {
            at_stop(dec, pos);
        }
        let next_stop = stops.iter().copied().filter(|&s| s > pos).min().unwrap_or(usize::MAX);
        let end = (pos + step.max(1)).min(n_prompt).min(next_stop);
        batch.clear();
        for (j, tok) in tokens[pos..end].iter().enumerate() {
            batch.add(*tok, (pos + j) as i32, &[0], pos + j == n_prompt - 1)?;
        }
        dec.decode(batch)?;
        pos = end;
        on_batch(pos, n_prompt);
    }
    Ok(pos)
}

/// Where generated events go. Production streams them over a Tauri IPC channel;
/// tests collect them in-process, which lets `run_turn` (the real decode loop)
/// be driven headless against a live model.
pub trait EventSink {
    fn emit(&self, ev: StreamEvent) -> Result<()>;
}
impl EventSink for Channel<StreamEvent> {
    fn emit(&self, ev: StreamEvent) -> Result<()> {
        // A listener that has gone away is NOT a reason to stop generating.
        // The page can be replaced under a running turn — the webview reloads
        // and takes the JS context with it — and every send after that fails.
        // Propagating the first one aborted the turn, so a long answer minutes
        // in died because nobody was listening any more. The work continues;
        // where the text ends up is the caller's business, not the sink's.
        // (The MLX backend already drops send failures this way.)
        let _ = self.send(ev);
        Ok(())
    }
}

#[allow(clippy::too_many_arguments)]
/// One speculative round: guess, check the whole guess in one pass, and keep
/// the run the model agrees with.
///
/// `token` is the token the model has drawn but not yet read back. The head
/// guesses what follows it; the model then reads `[token, guess…]` in a single
/// pass, which gives it an opinion at every one of those positions at once.
/// Walking those opinions in order, a guess that matches is a token the model
/// would have produced anyway, and the first that does not ends the run — the
/// model's own draw is kept in its place. So the returned run is exactly what
/// plain decoding would have given: the tokens are drawn with the SAME
/// sampler, and the guesses only decide how many passes it took to get them.
///
/// Returns the tokens to emit. The last is the one the model has not read back
/// — the next round's starting point — and every earlier one is in the cache.
/// The run is never empty.
fn speculate(
    dec: &mut Decoder,
    sampler: &mut LlamaSampler,
    batch: &mut LlamaBatch,
    token: LlamaToken,
    n_past: i32,
    cached: &[LlamaToken],
) -> Result<Option<(Vec<LlamaToken>, usize)>> {
    let spec = dec.spec_mut().context(trf!("模型没有 MTP 预测头", "the model has no MTP head"))?;
    let drafts = spec.draft(n_past, token, cached).context(trf!("MTP 草稿生成失败", "MTP draft failed"))?;
    // Guessing left the guesses in the head's own cache, at the very positions
    // the model is about to be asked about. Take them back out: the head has
    // to re-read those positions as the model saw them, from the model's
    // hidden state, and it cannot read a position it already holds. This is
    // needed even when nothing was guessed — deciding not to guess costs a
    // position too, and the next ordinary step would then land on it.
    spec.draft_context_mut().clear_kv_cache_seq(Some(0), Some(n_past as u32), None).ok();
    if drafts.is_empty() {
        // The head was not confident enough to guess anything. Nothing is left
        // open — llama.cpp only holds a draft it actually produced — so this
        // is not an error, just an ordinary step for the caller to take.
        return Ok(None);
    }

    batch.clear();
    // Logits at every position: the whole point is to have the model's opinion
    // about each guess, not only about the last one.
    batch.add(token, n_past, &[0], true)?;
    for (i, d) in drafts.iter().enumerate() {
        batch.add(*d, n_past + 1 + i as i32, &[0], true)?;
    }
    dec.decode(batch)?;

    // Draw at each position with the real sampler, in order, stopping at the
    // first draw the guess did not predict. `ids` is the accepted run plus the
    // model's own token at the position the run ended — always at least one.
    let ids = verify_run(&drafts, |i| {
        let id = sampler.sample(dec.ctx(), i as i32);
        sampler.accept(id);
        id
    });

    // Past this point the round has happened: the model read the batch and drew
    // every token in `ids` itself, so the run is what the reply is made of
    // whatever becomes of the head. Nothing here may return an error — the
    // caller answers one by taking an ordinary step, which would decode
    // `token` a second time at a position the model already holds.
    let accepted = u16::try_from(ids.len() - 1).unwrap_or(u16::MAX);
    // Telling the head what survived is bookkeeping for the NEXT round. None
    // there: it fell over while verifying (`decode` switches it off rather
    // than failing a decode the model completed). It will not be asked again;
    // this run still stands.
    if let Some(spec) = dec.spec_mut() {
        if let Err(e) = spec.accept(accepted) {
            dec.disable_head(&format!("accept refused: {e}"));
        }
    }
    Ok(Some((ids, drafts.len())))
}

/// The run one verification pass settles: the model's own draw at each
/// guessed position in turn, until a draw differs from the guess — that draw
/// is kept and the run ends on it. Only when every guess held is the position
/// after the last one drawn as well.
///
/// Whether every guess held cannot be read off the run's length: a run that
/// ends on the last guess's replacement is exactly as long as the guesses.
/// Read that way, with one guess a round, every refused guess passed for an
/// accepted one: the model drew one more token after a guess it had refused,
/// and the refused guess stayed in its cache in place of the token shown.
/// Qwen4 35B-A3B then stopped counting at 1 and summed the first 15 primes
/// to 330.
fn verify_run<T: Copy + PartialEq>(drafts: &[T], mut draw: impl FnMut(usize) -> T) -> Vec<T> {
    let mut ids = Vec::with_capacity(drafts.len() + 1);
    for (i, d) in drafts.iter().enumerate() {
        let id = draw(i);
        ids.push(id);
        if id != *d {
            return ids;
        }
    }
    ids.push(draw(drafts.len()));
    ids
}

/// A side generation's context (GenParams::scratch): its own KV, so the
/// conversation's cache is still there when the conversation goes on.
fn scratch_decoder<'m>(model: &'m LlamaModel, backend: &LlamaBackend, n_threads: i32, n_ctx: u32) -> Result<Decoder<'m>> {
    let params = LlamaContextParams::default()
        .with_n_ctx(NonZeroU32::new(n_ctx))
        .with_n_threads(n_threads)
        .with_n_threads_batch(n_threads);
    let ctx = model
        .new_context(backend, params)
        .map_err(|e| anyhow::anyhow!(trf!("无法创建辅助生成上下文:{e:#}", "could not create the side-generation context: {e:#}")))?;
    Ok(Decoder::Plain(ctx))
}

/// The steering alpha a turn runs at, for a model that steers its reasoning
/// effort itself (Raon-1 mini): the rung asked for, else the model's default;
/// with thinking off, 0.1 — what its makers' server steers a turn without
/// thinking at. `None` for every other model.
fn steer_alpha(model: &LlamaModel, think: Option<bool>, effort: Option<&str>) -> Option<f32> {
    let efforts = model.reasoning_efforts();
    if efforts.is_empty() {
        return None;
    }
    if think == Some(false) {
        return Some(0.1);
    }
    effort
        .and_then(|e| efforts.iter().find(|(name, _)| name == e).map(|(_, a)| *a))
        .or_else(|| model.reasoning_effort_default_alpha())
}

#[allow(clippy::too_many_arguments)]
fn run_turn(
    model: &LlamaModel,
    dec: &mut Decoder,
    cached: &mut Vec<LlamaToken>,
    steer: &mut f32,
    mtmd: Option<&mut MtmdContext>,
    media_cache: &mut Option<MediaCache>,
    mut kept: Option<&mut Kept>,
    n_ctx: u32,
    req: &GenRequest,
    sink: &dyn EventSink,
    cancel: &AtomicBool,
) -> Result<()> {
    sink.emit(StreamEvent::Started)?;

    // A model that steers its effort reads every token at the turn's alpha,
    // so what the cache holds was read at the one before: another alpha
    // starts it again (a change of rung, or thinking switched).
    if let Some(alpha) = steer_alpha(model, req.params.think, req.params.effort.as_deref()) {
        if alpha != *steer {
            dec.clear_kv_cache();
            cached.clear();
            media_cache.take();
            dec.ctx_mut().set_reasoning_effort_alpha(0, alpha);
            *steer = alpha;
        }
    }

    let has_images = req.messages.iter().any(|m| !m.images.is_empty());
    let media_turn = has_images && mtmd.is_some();
    if has_images && mtmd.is_none() {
        // Defensive: the frontend only sends images to vision-ready models.
        eprintln!("images attached but no mmproj is loaded — ignoring them");
    }

    let (prompt, prompt_body) = if media_turn {
        let (mut prompt, body) = build_prompt_pair(model, &as_pages(model, inject_media_markers(&req.messages)), req.params.think, req.params.effort.as_deref())?;
        // A template that only joins the messages (Unlimited-OCR-2's in its
        // author's GGUFs) ends a picture-only turn on the picture: with no text
        // after it the last chunk leaves no logits, and sampling aborted the
        // engine. The newline the markers are written with elsewhere follows it.
        if prompt.ends_with(mtmd_default_marker()) {
            prompt.push('\n');
        }
        if is_inkling(model) {
            let marker = mtmd_default_marker();
            (inkling_split_media(&prompt, marker), inkling_split_media(&body, marker))
        } else {
            (prompt, body)
        }
    } else {
        (build_prompt(model, &req.messages, req.params.think, req.params.effort.as_deref())?, String::new())
    };
    // Native reasoning-effort rung (Qwen3.8). The template rendered with
    // llama.cpp's default kwargs already carries the `xhigh` sentence, so a
    // different rung is a verbatim swap. BOTH renders get it: the body is the
    // media-cache anchor and must stay a prefix of the full prompt.
    let (prompt, prompt_body) = match req.params.effort.as_deref() {
        Some(level) if req.params.think != Some(false) => (
            apply_effort(&prompt, level),
            if prompt_body.is_empty() { prompt_body } else { apply_effort(&prompt_body, level) },
        ),
        _ => (prompt, prompt_body),
    };
    // Templates that PRE-OPEN the reasoning block end the prompt on the
    // opening tag, and the model starts mid-reasoning, so the UI would never
    // see one. Emit that same tag so the stream is well-formed for the
    // frontend's think parser — and so the turn, stored as streamed, carries
    // the model's own tag back to its template (K2 Horizon's reads
    // `<ifm|think>` out of the content; a `<think>` there would be text).
    // Whatever was asked: a prompt that still ends on an opened thought (a
    // template with no off switch the engine could not close) puts the model
    // inside one, and the stream has to say so.
    // The reply as the stream tells it begins with this; a Skip reads where
    // the thought stands from it and the text generated after.
    let opened = if req.params.think == Some(false) && is_inkling(model) {
        INKLING_NO_THOUGHT.to_string()
    } else if is_olala(model) {
        olala_opened(&prompt)
    } else {
        preopened_think_tag(&prompt).map(|tag| opened_think_text(&prompt, tag)).unwrap_or_default()
    };
    if !opened.is_empty() {
        sink.emit(StreamEvent::Token { text: opened.clone() })?;
    }
    // A Skip asked for before this reply began was for one that has ended.
    super::THINK_SKIP.store(false, Ordering::SeqCst);

    let n_batch = (dec.ctx().n_batch() as usize).max(1);
    let mut batch = LlamaBatch::new(n_batch, 1);

    // ---- prefill: two regimes sharing one generation loop below ----
    // `n_prompt_pos` = positions resident after prefill; `idx` = where to
    // sample the first token (-1 = "last logits" after an mtmd prefill).
    let (n_prompt_pos, mut idx): (i32, i32);
    // KV cells the prompt holds beyond its positions — its pictures' (see
    // MediaCache::extra_cells); 0 for a text prompt. The window, and what is
    // reported as the prompt's size, are cells.
    let mut n_extra: i32 = 0;
    // How many prompt tokens the KV already held — the same observability the
    // MLX engine reports, and the number that shows an agent turn is a pure
    // append rather than a full re-read.
    let kv_reused: u32;

    if media_turn {
        let mtmd = mtmd.expect("media_turn implies mtmd");
        // A conversation set aside that this prompt goes on from, the one in
        // the cache set aside when it is not; and whose the cache is now: this
        // turn's, if it says, and one read from its start is no one's else.
        if let Some(k) = kept.as_deref_mut() {
            let keys: Vec<String> = req.messages.iter().flat_map(|m| m.images.iter()).map(|p| image_cache_key(p)).collect();
            let log = std::env::var("CHATY_DUMP_REUSE").as_deref() == Ok("1");
            let went = keep_before_media(model, dec, k, cached, media_cache, &prompt, &keys, *steer, log);
            if req.params.keep_tag.is_some() || went == 0 {
                k.keep.tag.clone_from(&req.params.keep_tag);
                k.keep.gone = false;
            }
            k.keep.points.clear();
        }
        // Entering the media regime with the token cache warm. The first
        // picture in a conversation — a chat that talked first, a code turn's
        // first screenshot — used to throw the whole KV away, and a hybrid
        // model (Qwen3.5) cannot keep part of it: every turn so far was re-read
        // along with the image, every time. What the token cache holds is text
        // the new prompt may well begin with; when it does, that is a complete
        // media ledger with no image in it yet, and the media prefill below
        // evaluates only the tail. The text regime adds a BOS the media tail
        // never will, so it counts as a position but not as prompt text.
        if media_cache.is_none() && !cached.is_empty() {
            let skip = usize::from(cached[0] == model.vocab().bos());
            let held: Vec<u8> = cached[skip..].iter().flat_map(|&t| piece_bytes(model, t)).collect();
            if let Ok(held) = String::from_utf8(held) {
                if !held.is_empty() && prompt.len() > held.len() && prompt.starts_with(held.as_str()) {
                    *media_cache = Some(MediaCache {
                        prompt: held,
                        image_keys: Vec::new(),
                        n_past: cached.len() as i32,
                        extra_cells: 0,
                        body: String::new(),
                        n_past_body: 0,
                        complete: true,
                    });
                }
            }
        }
        // The token-prefix cache can't describe media chunks; it is empty
        // while a conversation is in the media regime (and vice versa).
        cached.clear();

        // The media path reuses too — the whole point of MediaCache — but it
        // used to report nothing, so every screenshot turn showed 0% reused
        // whatever the cache had actually kept. The stat is the only way an
        // agent turn's "pure append" can be seen from outside; leaving it
        // unset on this path made the media cache invisible and, worse, made
        // it look broken.
        let (pos, reused_media) = prefill_media(
            model,
            dec.ctx_mut(),
            mtmd,
            media_cache,
            &prompt,
            &prompt_body,
            &req.messages,
            n_ctx,
            n_batch as i32,
            sink,
            cancel,
        )?;
        n_prompt_pos = pos;
        kv_reused = reused_media;
        n_extra = media_cache.as_ref().map_or(0, |c| c.extra_cells);
        if cancel.load(Ordering::Relaxed) {
            return done_event(sink, (n_prompt_pos + n_extra) as u32, 0, 0.0, "cancelled");
        }
        idx = -1;
    } else {
        // Leaving the media regime: the KV holds media embeddings the token
        // cache can't account for — start clean, the conversation with
        // pictures set aside first, to be taken up when it goes on.
        if let Some(c) = media_cache.take() {
            if let Some(k) = kept.as_deref_mut() {
                if c.cells() >= kvkeep::LOSE_MIN {
                    set_aside(dec, k, &[], Some(&c), *steer, 0);
                }
            }
            dec.clear_kv_cache();
            cached.clear();
        }
        // Whatever cleared the cache since the last turn took its points with it.
        if let Some(k) = kept.as_deref_mut() {
            k.keep.drop_points_after(cached.len());
        }

        // Diagnostic parity with the MLX engine: what the model actually sees.
        // Off unless asked for — prompts carry user content.
        if std::env::var("CHATY_DUMP_PROMPT").as_deref() == Ok("1") {
            eprintln!("PROMPT[{} chars]>>>{prompt}<<<END", prompt.len());
        }
        let mut tokens = tokenize_prompt(model, &prompt)?;
        let mut n_prompt = tokens.len();

        if n_prompt + 4 >= n_ctx as usize {
            dec.clear_kv_cache();
            cached.clear();
            bail!(trf!("提示词 {n_prompt} tokens 超出上下文窗口 {n_ctx}，请新建对话或缩短输入", "The prompt ({n_prompt} tokens) exceeds the {n_ctx}-token context window — start a new chat or shorten the input."));
        }

        // Longest common prefix with the cached sequence → reuse that part of the KV.
        let mut prefix = 0usize;
        let max_match = cached.len().min(n_prompt);
        while prefix < max_match && cached[prefix] == tokens[prefix] {
            prefix += 1;
        }
        // The cache holds each reply the way the model GENERATED it, token for
        // token; the new prompt re-encodes that turn from its text, and encoding
        // is not the inverse of generating — a model can spell an indent run, a
        // JSON escape or a CJK character in pieces the tokenizer would never
        // choose. Same text, different ids, and on a hybrid model (whose state
        // cannot rewind) the first differing id costs the whole conversation.
        // Where the rest of the cache spells exactly what the new prompt says
        // at that point, keep the ids already resident and encode only what
        // follows — the MLX engine's turn replay, done against the cache itself.
        let dump_reuse = std::env::var("CHATY_DUMP_REUSE").as_deref() == Ok("1");
        if prefix < cached.len() {
            if let Some(q) =
                respelled_len(&cached[prefix..], &tokens[prefix..], |t| piece_bytes(model, t))
            {
                let mut spliced = cached.to_vec();
                spliced.extend_from_slice(&tokens[prefix + q..]);
                if spliced.len() + 4 < n_ctx as usize {
                    if dump_reuse {
                        eprintln!(
                            "llama-respell at={prefix} kept={} in place of {q} re-encoded",
                            cached.len() - prefix
                        );
                    }
                    prefix = cached.len();
                    tokens = spliced;
                    n_prompt = tokens.len();
                }
            }
        }
        // Always leave at least one token to decode so we have fresh logits to sample.
        if prefix == n_prompt {
            prefix = n_prompt - 1;
        }
        // Where the prompt stopped matching the cache, and whether it is the
        // TEXT that differs or only how it was split into tokens. Off unless
        // asked for — the pieces are prompt content.
        if prefix < cached.len() && dump_reuse {
            let bytes = |ids: &[LlamaToken]| -> Vec<u8> {
                ids.iter().flat_map(|&t| piece_bytes(model, t)).collect()
            };
            let show = |ids: &[LlamaToken]| -> String {
                ids.iter()
                    .map(|&t| format!("{:?}", String::from_utf8_lossy(&piece_bytes(model, t))))
                    .collect::<Vec<_>>()
                    .join("|")
            };
            let rest = bytes(&cached[prefix..]);
            let same_text = bytes(&tokens[prefix..]).starts_with(&rest);
            let lo = prefix.saturating_sub(3);
            eprintln!(
                "llama-diverge at={prefix} cached={} prompt={n_prompt} same_text={same_text} \
                 cached=[{}] new=[{}]",
                cached.len(),
                show(&cached[lo..(prefix + 6).min(cached.len())]),
                show(&tokens[lo..(prefix + 6).min(n_prompt)]),
            );
        }

        // The words every new conversation of this kind begins with.
        let opening = if req.params.opening > 0 && prefix < req.params.opening as usize {
            opening_tokens(&req.messages, req.params.opening, &tokens, |t| piece_bytes(model, t))
        } else {
            0
        };
        // Asked to read those and no more, while nothing else is asked: so
        // the next new conversation's first words do not wait for them.
        if req.params.prime {
            let needed = opening > prefix
                && kept.as_deref_mut().is_some_and(|k| {
                    // Read already; or it would cost the conversation in the
                    // cache, memory having no room for both.
                    !k.keep.has_opening(&tokens[..opening], *steer)
                        && (cached.len() < kvkeep::LOSE_MIN
                            || state_size(dec) + kvkeep::points_bytes(&k.keep.points) + k.keep.aside_bytes() <= aside_budget(k.keep.aside_bytes()))
                });
            if !needed {
                return done_event_reused(sink, opening as u32, 0, 0.0, "primed", opening as u32);
            }
            tokens.truncate(opening);
            n_prompt = opening;
        }

        // A conversation set aside that this prompt goes on from, the one in
        // the cache set aside before it is lost, a point to go back to.
        if let Some(k) = kept.as_deref_mut() {
            if prefix < cached.len() || !k.keep.is_empty_aside() {
                prefix = keep_before_cut(model, dec, k, cached, &mut tokens, prefix, *steer, n_ctx, dump_reuse);
                n_prompt = tokens.len();
            }
            // Whose the cache is now: this turn's, if it says; one that does
            // not, going on from it, leaves it as it was.
            if req.params.keep_tag.is_some() || prefix == 0 {
                k.keep.tag.clone_from(&req.params.keep_tag);
                k.keep.gone = false;
            }
        }

        // Drop everything in the KV at/after `prefix`, then decode only the new
        // tail. Partial removal is unsupported on hybrid/recurrent memories
        // (Qwen3.5/3.6 — seq_rm reports false): silently proceeding would
        // leave the previous conversation's state in place and the model
        // would see BOTH conversations at once. Fall back to a full clear.
        if prefix < cached.len()
            && !dec.clear_kv_cache_seq(Some(0), Some(prefix as u32), None)
        {
            dec.clear_kv_cache();
            cached.clear();
            prefix = 0;
        }
        cached.truncate(prefix);

        if cancel.load(Ordering::Relaxed) {
            dec.clear_kv_cache();
            cached.clear();
            return done_event(sink, n_prompt as u32, 0, 0.0, "cancelled");
        }

        // Report prompt-processing progress, but only when the new tail spans
        // more than one micro-batch — less than that is over in one step.
        let n_ubatch = (dec.ctx().n_ubatch() as usize).clamp(1, n_batch);
        let progress = |from: usize| {
            move |done: usize, total: usize| {
                if total.saturating_sub(from) > n_ubatch {
                    let _ = sink.emit(StreamEvent::Prefill {
                        processed: done as u32,
                        total: total as u32,
                    });
                }
            }
        };

        // Decode the new tail, reusing the cached KV prefix. Some models don't
        // tolerate partial KV reuse (llama.cpp's decode returns an error); if so,
        // clear the KV and decode the whole prompt fresh. If that still fails, reset
        // state so the next turn / new chat starts clean instead of staying broken.
        // The opening is kept where the read reaches its end, and the text
        // after it read on from there, as the next conversation will read it.
        let open_at = if opening > prefix
            && kept.as_deref().is_some_and(|k| !k.keep.has_opening(&tokens[..opening], *steer))
        {
            opening
        } else {
            0
        };
        let mut stops = match kept.as_deref() {
            Some(k) if k.stuck => point_stops(&k.keep.points, prefix.max(open_at), n_prompt, n_batch, n_ubatch),
            _ => Vec::new(),
        };
        if open_at > 0 && prefix > 0 {
            stops.push(prefix);
        }
        if open_at > 0 {
            stops.push(open_at);
        }
        let steer_now = *steer;
        let taken = |dec: &mut Decoder, n: usize| {
            let Some(k) = kept.as_deref_mut() else { return };
            if n == open_at && n > 0 {
                keep_opening(dec, k, &tokens[..n], steer_now, dump_reuse);
            }
            if k.stuck {
                match copy_state(dec, LlamaStateSeqFlags::PARTIAL_ONLY) {
                    Ok(state) => k.keep.add_point(n, state, points_cap()),
                    Err(e) => eprintln!("llama-keep: no point at {n} ({e})"),
                }
            }
        };
        let stopped = || cancel.load(Ordering::Relaxed);
        let mut read = decode_prompt(dec, &mut batch, &tokens, prefix, n_ubatch, progress(prefix), &stops, taken, stopped);
        if let Err(e) = &read {
            eprintln!("prompt decode (reuse from {prefix}) failed: {e:#}; retrying from a clean KV");
            dec.clear_kv_cache();
            if let Some(k) = kept.as_mut() {
                k.keep.points.clear();
            }
            prefix = 0;
            read = decode_prompt(dec, &mut batch, &tokens, 0, n_ubatch, progress(0), &[], |_: &mut Decoder, _| {}, stopped);
        }
        let read = match read {
            Ok(n) => n,
            Err(e) => {
                dec.clear_kv_cache();
                cached.clear();
                return Err(e).context(trf!("提示词解码失败", "prompt decode failed"));
            }
        };
        // Stopped partway: what was read stays, for the prompt sent next —
        // the same document, asked about otherwise — to go on from.
        if read < n_prompt {
            tokens.truncate(read);
            *cached = tokens;
            return done_event_reused(sink, n_prompt as u32, 0, 0.0, "cancelled", prefix as u32);
        }
        if req.params.prime {
            // Read to its end, where no stop falls: kept here.
            if let Some(k) = kept.as_deref_mut() {
                keep_opening(dec, k, &tokens, *steer, dump_reuse);
            }
            *cached = tokens;
            return done_event_reused(sink, n_prompt as u32, 0, 0.0, "primed", prefix as u32);
        }
        kv_reused = prefix as u32;
        *cached = tokens; // KV now holds the full prompt
        n_prompt_pos = n_prompt as i32;
        idx = batch.n_tokens() - 1;
        // The head guesses from the conversation so far; tell it what that is.
        // Everything but the last token, which is the one the model has just
        // been asked about and has not yet answered.
        if let Some(spec) = dec.spec_mut() {
            let prompt_in_kv = cached[..cached.len().saturating_sub(1)].to_vec();
            if let Err(e) = spec.begin(&prompt_in_kv) {
                eprintln!("MTP head could not take the prompt ({e}); decoding without it");
            }
        }
    }

    // Diagnostic parity with the MLX engine's CHATY_MLX_DUMP_TOKENS: the exact
    // ids this turn generated. The text a turn streams is what the NEXT turn's
    // prompt is rebuilt from, so any id whose piece renders empty — a control
    // token — is an id the next prompt cannot reproduce, and the KV prefix
    // diverges at exactly that position.
    let dump_gen = std::env::var("CHATY_DUMP_GEN_TOKENS").as_deref() == Ok("1");
    let mut gen_ids: Vec<i32> = Vec::new();
    let turn_end = turn_end_tokens(model);

    // How much of `out` is actually resident in the KV. See the snapshot below.
    let mut decoded_len = 0usize;

    let mut sampler = build_sampler(model, &req.params);
    let mut thought_guard = ThoughtGuard::new(model, &req.params, &prompt);
    // Robust incremental UTF-8 assembly: accumulate raw token bytes and only
    // emit the valid-UTF-8 prefix, carrying any incomplete trailing bytes to
    // the next token. This never drops a byte (the old streaming decoder could
    // silently swallow a char at a token boundary).
    let mut pending: Vec<u8> = Vec::new();
    // The rate this reply reports is its own: tokens over the time spent
    // making them. llama.cpp hands a decode back before the GPU has finished
    // it, so without this wait the end of the prompt is still running when
    // the clock starts and is charged to the reply — with the head on, its
    // first read of the prompt had already waited, so the two read alike only
    // once both wait here. Nothing is lost: the first draw would wait anyway.
    dec.ctx().synchronize();
    let start = Instant::now();
    let mut n_decoded: u32 = 0;
    let mut n_past = n_prompt_pos;

    // Stop sequences: hold back up to `max_stop-1` chars before emitting so a stop
    // string straddling token boundaries is still caught, then trim at the match.
    let mut stops: Vec<String> = req
        .params
        .stop
        .iter()
        .map(|s| s.replace("\\n", "\n"))
        .filter(|s| !s.is_empty())
        .collect();
    // Implicit turn-boundary stops for Gemma 4: insurance in case the GGUF
    // doesn't mark `<turn|>` as an end-of-generation token. Hitting one of
    // these is a natural end, not a user stop sequence.
    let implicit_from = stops.len();
    if is_gemma4(model) {
        stops.push("<turn|>".to_string());
        stops.push("<|turn>".to_string());
    }
    let max_stop = stops.iter().map(|s| s.len()).max().unwrap_or(0);
    let mut out = String::new(); // all decoded text so far
    let mut emitted = 0usize; // bytes of `out` already streamed
    let mut stopped = false;
    let mut stop_reason = "eos";

    // What the head cost and won this turn, for `CHATY_MTP_STATS=1`.
    let mtp_stats = std::env::var("CHATY_MTP_STATS").as_deref() == Ok("1");
    let (mut mtp_rounds, mut mtp_drafted, mut mtp_kept, mut mtp_declined) = (0u32, 0u32, 0u32, 0u32);
    // Tokens a speculative round has already settled but not yet emitted. The
    // last of them is the one the model has NOT read back — every earlier one
    // is in the cache already — so the run ends when this empties.
    let mut settled: std::collections::VecDeque<LlamaToken> = std::collections::VecDeque::new();
    // The close of a thought the user skipped, token by token: given, not
    // drawn — the logits waiting for this step go unread — and read into the
    // cache like any other, so the reply goes on from it as if the model had
    // closed the thought there itself.
    let mut forced: std::collections::VecDeque<LlamaToken> = std::collections::VecDeque::new();
    // The think ceiling, once reached, is a Skip of its own — taken once.
    let think_budget = req.params.think_budget;
    let mut budget_spent = think_budget == 0;
    let mut floor = ThinkFloor::new(req.params.think_floor);
    // Thinking off on Inkling: the reply is already in a text block (see
    // `INKLING_NO_THOUGHT`), and no block after it may be a thought.
    let no_thought = no_thought(model, req.params.think);
    // A thought going round is closed the same way, once it is seen to.
    let mut looper = super::ThoughtLoop::new();
    let mut looped = false;
    loop {
        if cancel.load(Ordering::Relaxed) {
            stop_reason = "cancelled";
            break;
        }
        // Taken only at a clean point: no settled run still to emit (all but
        // its last token are in the cache already) and no half character.
        if forced.is_empty() && settled.is_empty() && pending.is_empty() {
            let due = !budget_spent && n_decoded >= think_budget;
            let going_round = std::mem::take(&mut looped);
            if due || going_round || super::THINK_SKIP.swap(false, Ordering::SeqCst) {
                budget_spent |= due;
                if going_round {
                    eprintln!("[llama] thought going round at {n_decoded} tokens; closing it");
                }
                if let Some(close) = super::think_closer(&format!("{opened}{out}")) {
                    forced.extend(tokenize(model, &close, false));
                }
            }
        }
        let given = forced.pop_front();
        let token = match given {
            Some(t) => {
                sampler.accept(t);
                t
            }
            None => match settled.pop_front() {
                Some(t) => t,
                None => {
                    let full = (n_past + n_extra) as i64 * 4 >= n_ctx as i64 * 3;
                    let held = floor.holds(model, || format!("{opened}{out}"), n_decoded, full, &turn_end);
                    if no_thought.is_empty() {
                        ThoughtGuard::sample(&thought_guard, held, &mut sampler, dec.ctx(), idx)
                    } else {
                        let held: Vec<LlamaToken> = held.iter().chain(&no_thought).copied().collect();
                        ThoughtGuard::sample(&thought_guard, &held, &mut sampler, dec.ctx(), idx)
                    }
                }
            },
        };
        ThoughtGuard::saw(&mut thought_guard, model, token);
        floor.saw(token);
        if given.is_none() && (model.vocab().is_eog(token) || turn_end.contains(&token)) {
            break;
        }
        if dump_gen {
            gen_ids.push(token.0);
        }
        pending.extend_from_slice(&piece_bytes(model, token));
        let valid = match std::str::from_utf8(&pending) {
            Ok(s) => s.len(),
            Err(e) => e.valid_up_to(),
        };
        if valid > 0 {
            let text = String::from_utf8_lossy(&pending[..valid]).into_owned();
            pending.drain(..valid);
            out.push_str(&text);
            looped |= given.is_none() && looper.due(&opened, &out);
        }

        // Emit the portion of `out` that is safe to send.
        if max_stop == 0 {
            if emitted < out.len() {
                let chunk = out[emitted..].to_string();
                emitted = out.len();
                if !chunk.is_empty() {
                    sink.emit(StreamEvent::Token { text: chunk })?;
                }
            }
        } else if let Some((si, rel)) = stops
            .iter()
            .enumerate()
            .filter_map(|(i, s)| out[emitted..].find(s).map(|r| (i, r)))
            .min_by_key(|&(_, r)| r)
        {
            let abs = emitted + rel;
            if abs > emitted {
                sink.emit(StreamEvent::Token { text: out[emitted..abs].to_string() })?;
            }
            emitted = abs;
            stopped = true;
            // An implicit turn-boundary stop is a natural end of the reply.
            stop_reason = if si >= implicit_from { "eos" } else { "stop" };
            break;
        } else {
            let mut safe = out.len().saturating_sub(max_stop - 1);
            while safe > emitted && !out.is_char_boundary(safe) {
                safe -= 1;
            }
            if safe > emitted {
                sink.emit(StreamEvent::Token { text: out[emitted..safe].to_string() })?;
                emitted = safe;
            }
        }

        n_decoded += 1;
        // ── Degenerate-output watchdog ── a model that has produced 32
        // tokens of pure whitespace is not thinking, it is broken (the
        // MiniCPM5-as-llama case: a GGUF converted under the wrong
        // architecture loses its embed/logit scalers and deterministically
        // emits spaces until the token cap). Say so instead of streaming a
        // silent screenful of nothing — the user reads "no answer", when
        // the truth is "this model file is a bad conversion".
        if n_decoded == 32 && out.trim().is_empty() {
            // In the reader's language, and MLX named only where it runs.
            let text = if cfg!(target_os = "macos") {
                trf!(
                    "模型输出退化(连续空白),已中止。该模型文件很可能转换损坏(常见:预分词器或架构元数据声明错误,如 MiniCPM5 被标成 llama-bpe 预分词)。请改用该模型的官方 GGUF 或 MLX 版本。",
                    "Model output degenerated into pure whitespace — aborted. The file is likely a broken conversion — commonly a wrong tokenizer-pre or architecture declaration. Use the model's official GGUF or MLX build."
                )
            } else {
                trf!(
                    "模型输出退化(连续空白),已中止。该模型文件很可能转换损坏(常见:预分词器或架构元数据声明错误,如 MiniCPM5 被标成 llama-bpe 预分词)。请改用该模型的官方 GGUF。",
                    "Model output degenerated into pure whitespace — aborted. The file is likely a broken conversion — commonly a wrong tokenizer-pre or architecture declaration. Use the model's official GGUF."
                )
            };
            sink.emit(StreamEvent::Token { text })?;
            stop_reason = "degenerate";
            break;
        }
        // max_tokens == 0 means "no per-reply cap" (the context window still bounds us).
        if req.params.max_tokens > 0 && n_decoded >= req.params.max_tokens {
            stop_reason = "length";
            break;
        }
        if n_past + n_extra + 1 >= n_ctx as i32 {
            stop_reason = "context";
            break;
        }
        // Every settled token but the last is already in the cache: the round
        // that produced them read them all in one pass.
        if !settled.is_empty() {
            decoded_len = out.len();
            continue;
        }
        // A run needs room for the guesses as well as the token itself, and
        // the head cannot be asked for a shorter one — its ceiling was fixed
        // when it was paired with the model. Near the end of the window, step.
        // An image turn is prefilled by the vision helper, whose batches this
        // code never sees — so the head has not been fed them and must not be
        // asked to guess from a conversation it only half knows.
        // Nor while a Skip waits, or a round would settle the next run and
        // the clean point it waits for would never come.
        let room = !media_turn
            && given.is_none()
            && forced.is_empty()
            && !super::THINK_SKIP.load(Ordering::Relaxed)
            && !looped
            && (budget_spent || n_decoded < think_budget)
            // The head's guesses are checked by a draw the floor does not see,
            // nor the thought guard, nor a hold on thinking.
            && !floor.holding()
            && thought_guard.is_none()
            && no_thought.is_empty()
            && dec.spec_mut().is_some()
            && n_past + n_extra + 1 + MTP_DRAFT_MAX < n_ctx as i32;
        let round = if room {
            match speculate(dec, &mut sampler, &mut batch, token, n_past, cached) {
                Ok(Some((r, drafted))) => {
                    MTP_TOKENS_WON.fetch_add((r.len() - 1) as u64, Ordering::Relaxed);
                    if mtp_stats {
                        mtp_rounds += 1;
                        mtp_drafted += drafted as u32;
                        mtp_kept += (r.len() - 1) as u32;
                    }
                    Some(r)
                }
                // The head declined to guess — the reply just advances one
                // token, as it would without a head at all.
                Ok(None) => {
                    if mtp_stats {
                        mtp_declined += 1;
                    }
                    None
                }
                // Every error `speculate` returns is raised before the model
                // reads anything, so an ordinary step from here is safe.
                Err(e) => {
                    dec.disable_head(&format!("round failed: {e:#}"));
                    None
                }
            }
        } else {
            None
        };
        match round {
            Some(ids) => {
                // The model read `token` and every guess it accepted; the last
                // id it drew is the next token and is not in the cache yet.
                n_past += ids.len() as i32;
                cached.push(token);
                cached.extend(ids.iter().take(ids.len() - 1).copied());
                // Drop the guesses the model disagreed with. They were decoded
                // into the cache and describe a reply that is not being given.
                if !dec.clear_kv_cache_seq(Some(0), Some(n_past as u32), None) {
                    // Still there, past where the ledger ends, so the next
                    // decode would be refused for a position the cache holds.
                    // A model that cannot roll back is loaded without its head;
                    // this is one that should have and did not. The head goes
                    // off for good and the caches go with the ledger, so the
                    // next turn reads its prompt again instead of going on from
                    // a cache that is not the conversation.
                    dec.disable_head("refused guesses could not be taken back out of the cache");
                    dec.clear_kv_cache();
                    cached.clear();
                    *media_cache = None;
                    bail!(trf!(
                        "投机解码没能撤回模型否决的猜测，这次回答停在了这里；已改用普通解码，重新发送即可。",
                        "speculative decoding could not take back the guesses the model refused, so this reply stopped here; it decodes without them now — send it again."
                    ));
                }
                settled.extend(ids);
            }
            None => {
                batch.clear();
                batch.add(token, n_past, &[0], true)?;
                n_past += 1;
                if let Err(e) = dec.decode(&mut batch) {
                    // The ledger must never run ahead of the cache — reset both
                    // rather than leaving a phantom token the next turn would reuse.
                    dec.clear_kv_cache();
                    cached.clear();
                    *media_cache = None;
                    // `Decoder::decode` has already said "decode failed".
                    return Err(e);
                }
                if !media_turn {
                    cached.push(token);
                }
                idx = batch.n_tokens() - 1;
            }
        }
        // The text of everything the KV now holds. A token reaches the cache
        // only here, at the end of its iteration — a stop sequence breaks out
        // above, with that token's piece already in `out` but never decoded —
        // so the snapshot has to be taken after the decode, not before.
        decoded_len = out.len();
    }
    // Flush the unsent tail (unless we halted on a stop sequence).
    if !stopped {
        if emitted < out.len() {
            let _ = sink.emit(StreamEvent::Token { text: out[emitted..].to_string() });
        }
        if !pending.is_empty() {
            let text = String::from_utf8_lossy(&pending).into_owned();
            if !text.is_empty() {
                let _ = sink.emit(StreamEvent::Token { text });
            }
        }
    }

    if mtp_stats && (mtp_rounds > 0 || mtp_declined > 0) {
        let rate = if mtp_drafted > 0 {
            f64::from(mtp_kept) / f64::from(mtp_drafted)
        } else {
            0.0
        };
        eprintln!(
            "MTP rounds={mtp_rounds} declined={mtp_declined} drafted={mtp_drafted} \
             kept={mtp_kept} acceptance={rate:.3} \
             per-round={:.2} wall={:.2}s",
            if mtp_rounds > 0 { f64::from(mtp_kept + mtp_rounds) / f64::from(mtp_rounds) } else { 0.0 },
            start.elapsed().as_secs_f64()
        );
    }
    if dump_gen {
        let pieces: Vec<String> = gen_ids
            .iter()
            .map(|t| {
                let text = String::from_utf8_lossy(&piece_bytes(model, LlamaToken(*t))).to_string();
                if text.is_empty() {
                    // Nothing should land here now that control tokens render;
                    // if one does, it is a token the next prompt cannot
                    // reproduce and the prefix will break on it.
                    format!("{t}:<EMPTY>")
                } else {
                    format!("{t}:{text:?}")
                }
            })
            .collect();
        eprintln!("GEN_TOKENS[{}]>>>{}<<<END", gen_ids.len(), pieces.join(" "));
    }

    // Record the reply into the media ledger, so the next turn's prompt — which
    // contains this very reply — extends it instead of colliding with a tail
    // nothing describes. Without this the next prefill had to rewind the KV
    // past the generated tokens, and a hybrid model cannot rewind: it re-read
    // the whole conversation and re-encoded every image, on every single round.
    //
    // Only when `pending` is empty, because a multi-byte character split across
    // tokens leaves bytes that have not reached `out` yet — the ledger would
    // then describe less than the KV holds, and the next turn would evaluate a
    // tail the model has already seen. In that case the ledger stays
    // prompt-only and the old rewind path handles it.
    if media_turn && pending.is_empty() && decoded_len > 0 {
        if let Some(c) = media_cache.as_mut() {
            c.prompt.push_str(&out[..decoded_len]);
            c.n_past = n_past;
            c.complete = true;
        }
    }

    let secs = start.elapsed().as_secs_f32().max(1e-3);
    done_event_reused(sink, (n_prompt_pos + n_extra) as u32, n_decoded, n_decoded as f32 / secs, stop_reason, kv_reused)
}

/// Prefill a multimodal prompt through mtmd, reusing the media KV cache
/// incrementally when the conversation merely grew (the common case): only the
/// appended tail — and only the *new* images — are evaluated. Returns the
/// number of positions resident after the prefill.
#[allow(clippy::too_many_arguments)]
fn prefill_media(
    model: &LlamaModel,
    ctx: &mut LlamaContext,
    mtmd: &mut MtmdContext,
    media_cache: &mut Option<MediaCache>,
    prompt: &str,
    prompt_body: &str,
    messages: &[ChatMessage],
    n_ctx: u32,
    n_batch: i32,
    sink: &dyn EventSink,
    cancel: &AtomicBool,
) -> Result<(i32, u32)> {
    let images: Vec<&String> = messages.iter().flat_map(|m| m.images.iter()).collect();
    let image_keys: Vec<String> = images.iter().map(|p| image_cache_key(p)).collect();

    // Incremental reuse, best plan first. Generated tokens beyond the cached
    // prefill are dropped (mirrors the text path, which re-renders the
    // assistant turn from the template rather than trusting raw output).
    //
    // 1. EXTEND: the new prompt string-extends the FULL cached prompt
    //    (generation tail included) — nothing to truncate, evaluate the tail.
    // 2. ANCHOR: the new prompt extends the cached BODY but not the full
    //    prompt — the generation tail diverged (Qwen3.5+ `<think>` prefill vs
    //    the re-rendered assistant turn). Truncate the KV back to the body
    //    and evaluate from there: a handful of tail tokens re-decoded, every
    //    already-encoded image kept.
    // 3. Otherwise start clean.
    let img_prefix_ok = |c: &MediaCache| {
        image_keys.len() >= c.image_keys.len() && image_keys[..c.image_keys.len()] == c.image_keys[..]
    };
    // Strict extension: an identical prompt (e.g. regenerate) must re-eval —
    // an empty tail would leave the sampler without fresh logits.
    let reuse = media_cache.as_ref().and_then(|c| {
        if prompt.len() > c.prompt.len() && prompt.starts_with(c.prompt.as_str()) && img_prefix_ok(c) {
            Some((c.n_past, c.prompt.len(), c.image_keys.len(), c.complete, c.extra_cells))
        } else if !c.body.is_empty()
            && prompt.len() > c.body.len()
            && prompt.starts_with(c.body.as_str())
            && img_prefix_ok(c)
        {
            // The anchor deliberately points behind the generation tail, so
            // this one always has something to truncate. Every image lies in
            // the body, before the tail: its cells are all still there.
            Some((c.n_past_body, c.body.len(), c.image_keys.len(), false, c.extra_cells))
        } else {
            None
        }
    });
    let (start_past, tail, new_images, start_extra) = match reuse {
        // Reuse needs the generation tail truncated out of the KV first.
        // Hybrid/recurrent models (Qwen3.6) can't partially rewind their
        // state — seq_rm reports false — so fall back to a clean full
        // prefill (correct, just slower; the frontend caps how many images
        // ride along, so the re-encode cost stays bounded).
        // A complete ledger means the KV ends exactly where the cached prompt
        // does: the new prompt appends to it, so there is nothing to remove and
        // no rewind to ask for. This is what lets a hybrid model reuse at all.
        Some((n_past, prompt_len, n_imgs, true, extra)) => {
            (n_past, &prompt[prompt_len..], &images[n_imgs..], extra)
        }
        Some((n_past, prompt_len, n_imgs, false, extra))
            if ctx.clear_kv_cache_seq(Some(0), Some(n_past as u32), None) == Ok(true) =>
        {
            (n_past, &prompt[prompt_len..], &images[n_imgs..], extra)
        }
        Some(_) => {
            CACHE_FALLBACKS.fetch_add(1, Ordering::Relaxed);
            eprintln!("media cache: partial KV removal unsupported by this model — full re-prefill");
            ctx.clear_kv_cache();
            *media_cache = None;
            (0, prompt, &images[..], 0)
        }
        None => {
            ctx.clear_kv_cache();
            *media_cache = None;
            (0, prompt, &images[..], 0)
        }
    };

    // From here until the prefill completes, the KV holds a state no record
    // describes (truncated to the anchor, partially evaluated, …). The ledger
    // is re-established at the end — any early exit (cancel, error) leaves it
    // empty so the NEXT turn starts from a clean cache instead of trusting a
    // stale description of what's in the KV.
    *media_cache = None;

    let clear_all = |ctx: &mut LlamaContext, cache: &mut Option<MediaCache>| {
        ctx.clear_kv_cache();
        *cache = None;
    };

    // Stopped before the end: what is read whole is recorded, up to `text`
    // bytes of the prompt and `n_images` pictures, and the next prompt goes on
    // from there; `exact` when nothing past it is in the cache. Left without a
    // record, one press of Stop had the whole conversation read again, its
    // pictures with it.
    let tail_start = prompt.len() - tail.len();
    let reused_images = images.len() - new_images.len();
    let record_read = |ctx: &mut LlamaContext, cache: &mut Option<MediaCache>, text: usize, n_images: usize, n_past: i32, extra: i32, exact: bool| {
        if n_past <= 0 || text == 0 {
            clear_all(ctx, cache);
            return;
        }
        *cache = Some(MediaCache {
            prompt: prompt[..text].to_string(),
            image_keys: image_keys[..n_images].to_vec(),
            n_past,
            extra_cells: extra,
            body: String::new(),
            n_past_body: 0,
            complete: exact,
        });
    };

    let mut bitmaps: Vec<MtmdBitmap> = Vec::with_capacity(new_images.len());
    for p in new_images {
        if cancel.load(Ordering::Relaxed) {
            record_read(ctx, media_cache, tail_start, reused_images, start_past, start_extra, true);
            return Ok((start_past.max(0), start_past.max(0) as u32));
        }
        // Oversized screenshots (full-page captures at 2x scale reach tens of
        // megapixels) are downscaled before they hit the vision encoder — the
        // model would compress them internally anyway, and pre-shrinking cuts
        // decode + preprocessing time and caps the visual-token count. The
        // original file is untouched (UI previews stay full-res).
        let feed = downscale_for_vision(p);
        IMG_ENCODES.fetch_add(1, Ordering::Relaxed);
        // `placeholder: false` → decode the actual pixels.
        match MtmdBitmap::from_file(mtmd, &feed, false) {
            Ok(b) => bitmaps.push(b),
            // The library's own word for it is "Bitmap creation returned null".
            Err(_) => {
                clear_all(ctx, media_cache);
                if crate::pictures::missing(vec![p.to_string()]).is_empty() {
                    bail!(trf!("无法读取图片 {p}:文件损坏,或格式不受支持", "failed to read image {p}: it is damaged, or in a format not supported"));
                }
                bail!(trf!("无法读取图片 {p}:文件已不在", "failed to read image {p}: the file is no longer there"));
            }
        }
    }

    // ── Segmented prefill with progress ─────────────────────────────────
    // The helper's eval_chunks() is a single opaque call, so a screenshot
    // turn used to sit silent for seconds (image encode + decode) with no
    // prefill events. Split the tail at the media markers instead — one
    // segment per image — tokenize each piece, then eval them sequentially,
    // emitting progress between segments. Positions stay identical to a
    // whole-tail eval because every split point is the edge of a marker, where
    // the library cuts the text itself — the text after a picture a segment
    // of its own, read a step at a time (below). The segment containing the BODY boundary (end of the render
    // without the generation tail) is split once more, so the anchor's KV
    // position is observable for the next turn's reuse. If the segment count
    // doesn't line up (defensive), fall back to a single whole-tail eval.
    let marker = mtmd_default_marker();
    let parts: Vec<&str> = tail.split(marker).collect();
    let segmented = parts.len() == new_images.len() + 1;

    // (text, bitmap indices into `bitmaps`)
    let mut seg_texts: Vec<(String, Vec<usize>)> = Vec::new();
    if segmented {
        for (i, part) in parts.iter().enumerate() {
            if i == 0 {
                if !part.is_empty() {
                    seg_texts.push(((*part).to_string(), Vec::new()));
                }
            } else {
                seg_texts.push((marker.to_string(), vec![i - 1]));
                if !part.is_empty() {
                    seg_texts.push(((*part).to_string(), Vec::new()));
                }
            }
        }
        if seg_texts.is_empty() {
            seg_texts.push((String::new(), Vec::new()));
        }
    } else {
        seg_texts.push((tail.to_string(), (0..bitmaps.len()).collect()));
    }

    // Split the segment containing the body boundary so `n_past` right at the
    // anchor is observable. The boundary is where the generation header
    // starts — a special-token edge, so re-tokenizing the halves separately
    // is BPE-safe. Skipped (anchor disabled) if it would cut a marker.
    let mut body_seg: Option<usize> = None;
    if segmented && prompt_body.len() > tail_start && prompt_body.len() <= prompt.len() {
        let rel = prompt_body.len() - tail_start;
        let mut acc = 0usize;
        for i in 0..seg_texts.len() {
            let len = seg_texts[i].0.len();
            if rel == acc {
                // boundary right at a segment edge — previous segment ends the body
                if i > 0 {
                    body_seg = Some(i - 1);
                }
                break;
            }
            if rel < acc + len {
                let off = rel - acc;
                let (txt, bms) = seg_texts[i].clone();
                if !txt.is_char_boundary(off) || (!bms.is_empty() && off < marker.len()) {
                    break; // would cut a marker / char — disable the anchor
                }
                let (a, b) = txt.split_at(off);
                seg_texts[i] = (a.to_string(), bms);
                seg_texts.insert(i + 1, (b.to_string(), Vec::new()));
                body_seg = Some(i);
                break;
            }
            acc += len;
        }
        if body_seg.is_none() && rel >= seg_texts.iter().map(|(t, _)| t.len()).sum::<usize>() {
            // body runs to the very end of the tail (no generation tail?)
            body_seg = Some(seg_texts.len() - 1);
        }
    }

    struct Seg {
        chunks: llama_cpp_2::mtmd::MtmdInputChunks,
        /// The tokens, where it is text and nothing else.
        text: Option<Vec<LlamaToken>>,
        /// Cells it takes beyond its positions (`MediaCache::extra_cells`).
        extra: i32,
    }

    let mut segs: Vec<Seg> = Vec::new();
    let mut total_pos: i32 = 0;
    let mut total_cells: i32 = 0;
    for (i, (text, bm_idx)) in seg_texts.iter().enumerate() {
        let seg_bitmaps: Vec<&MtmdBitmap> = bm_idx.iter().map(|&j| &bitmaps[j]).collect();
        let input = MtmdInputText {
            text: text.clone(),
            // BOS only at the very start of the whole sequence.
            add_special: start_past == 0 && i == 0,
            parse_special: true,
        };
        match mtmd.tokenize(input, &seg_bitmaps) {
            Ok(c) => {
                let p = c.total_positions();
                let n = c.total_tokens() as i32;
                total_pos += p;
                total_cells += n;
                let text = (0..c.len())
                    .map(|k| c.get(k).and_then(|x| x.text_tokens().map(<[LlamaToken]>::to_vec)))
                    .collect::<Option<Vec<_>>>()
                    .map(|t| t.concat())
                    .filter(|t| !t.is_empty());
                segs.push(Seg { chunks: c, text, extra: n - p });
            }
            Err(e) => {
                clear_all(ctx, media_cache);
                bail!(trf!("多模态分词失败:{e}", "multimodal tokenization failed: {e}"));
            }
        }
    }

    let grand_total = start_past + total_pos;
    // What the window holds is cells (see MediaCache::extra_cells). Refused in
    // the words the text path refuses in, so whoever sent it can recover the
    // same way — compact, let older pictures go — rather than meet an engine
    // error at the decode, turn after turn.
    let extra_cells = start_extra + (total_cells - total_pos);
    let cells = grand_total + extra_cells;
    if cells + 4 >= n_ctx as i32 {
        clear_all(ctx, media_cache);
        bail!(trf!(
            "提示词 {cells} tokens 超出上下文窗口 {n_ctx}，请新建对话、缩短输入或减少图片。",
            "The prompt ({cells} tokens) exceeds the {n_ctx}-token context window — start a new chat, shorten the input or drop images."
        ));
    }
    if cancel.load(Ordering::Relaxed) {
        record_read(ctx, media_cache, tail_start, reused_images, start_past, start_extra, true);
        return Ok((start_past.max(0), start_past.max(0) as u32));
    }

    // Image turns are always worth a ring (encoding takes seconds); text-only
    // media-regime tails follow the text path's rule (skip short ones).
    let report = !new_images.is_empty() || total_pos > n_batch;
    if report {
        let _ = sink.emit(StreamEvent::Prefill {
            processed: start_past.max(0) as u32,
            total: grand_total.max(0) as u32,
        });
    }

    // Encode image chunks + decode text chunks; llama.cpp's helper handles
    // non-causal attention and M-RoPE position bookkeeping per model.
    let mut n_past = start_past;
    let mut n_past_body: i32 = 0;
    let last = segs.len() - 1;
    // What is read whole so far: bytes of the prompt, pictures, extra cells.
    let (mut text_read, mut images_read, mut extra_read) = (tail_start, reused_images, start_extra);
    let step = (ctx.n_ubatch() as usize).clamp(1, n_batch.max(1) as usize);
    let mut batch = LlamaBatch::new(step, 1);
    let progress = |n_past: i32| {
        if report {
            let _ = sink.emit(StreamEvent::Prefill { processed: n_past.max(0) as u32, total: grand_total.max(0) as u32 });
        }
    };
    for (i, seg) in segs.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            record_read(ctx, media_cache, text_read, images_read, n_past, extra_read, true);
            return Ok((start_past.max(0), start_past.max(0) as u32));
        }
        let read = if let Some(tokens) = &seg.text {
            // Text goes a micro-batch at a time, as `decode_prompt` has it:
            // the library's own loop could not be stopped, nor say how far.
            let whole = n_past;
            let mut failed = None;
            for (k, part) in tokens.chunks(step).enumerate() {
                if k > 0 && cancel.load(Ordering::Relaxed) {
                    // Up to the last token read, where the tokens spell the
                    // prompt; a hybrid model's cache cannot go back to where
                    // the text began.
                    let skip = usize::from(tokens[0] == model.vocab().bos());
                    let said: Vec<u8> = tokens[skip..k * step].iter().flat_map(|&t| piece_bytes(model, t)).collect();
                    let upto = text_read + said.len();
                    if prompt.is_char_boundary(upto) && prompt.as_bytes()[text_read..].starts_with(&said) {
                        record_read(ctx, media_cache, upto, images_read, n_past, extra_read, true);
                    } else {
                        record_read(ctx, media_cache, text_read, images_read, whole, extra_read, false);
                    }
                    return Ok((start_past.max(0), start_past.max(0) as u32));
                }
                batch.clear();
                let ends = i == last && k * step + part.len() == tokens.len();
                for (j, &t) in part.iter().enumerate() {
                    batch.add(t, n_past + j as i32, &[0], ends && j + 1 == part.len())?;
                }
                if let Err(e) = ctx.decode(&mut batch) {
                    failed = Some(e.to_string());
                    break;
                }
                n_past += part.len() as i32;
                progress(n_past);
            }
            failed.map_or(Ok(n_past), Err)
        } else {
            let read = seg.chunks.eval_chunks(mtmd, ctx, n_past, 0, n_batch, i == last).map_err(|e| e.to_string());
            if let Ok(p) = read {
                progress(p);
            }
            read
        };
        n_past = match read {
            Ok(p) => p,
            Err(e) => {
                clear_all(ctx, media_cache);
                bail!(trf!("图文预填充失败:{e}", "multimodal prefill failed: {e}"));
            }
        };
        text_read += seg_texts[i].0.len();
        images_read += seg_texts[i].1.len();
        extra_read += seg.extra;
        if body_seg == Some(i) {
            n_past_body = n_past;
        }
    }

    let anchored = body_seg.is_some() && n_past_body > 0;
    *media_cache = Some(MediaCache {
        prompt: prompt.to_string(),
        image_keys,
        n_past,
        extra_cells,
        body: if anchored { prompt_body.to_string() } else { String::new() },
        n_past_body,
        // The reply has not been generated yet; the generation loop marks this
        // true once it has recorded what it decoded.
        complete: false,
    });
    Ok((n_past, (start_past + start_extra).max(0) as u32))
}

/// Feed-side image budget for the vision encoder. Full-page browser
/// screenshots (2x device scale, many viewports tall) reach 10-25 MP; the
/// encoder's preprocessing would shrink them internally anyway, so feeding a
/// pre-shrunk copy is pure speed (and it caps visual tokens / context use).
const MAX_VISION_PIXELS: u64 = 2_000_000;

/// Return a path whose image is at most `max_pixels`: the original path if
/// it's already small enough (or unreadable — let mtmd report that), else a
/// cached downscaled JPEG in the temp dir keyed by path+size+mtime.
///
/// Ordering is the point (owner-reported memory spikes): the size check
/// reads only the file HEADER, and the cache key needs only fs metadata —
/// so the full pixel decode (a 41 MP screenshot costs ~120 MB of transient
/// RSS, paid inside the same process the GGUF model lives in) happens ONLY
/// on a true cache miss. The agent re-sends its attached screenshots on
/// every step; decoding them anew each step stacked transient spikes onto an
/// already-full machine and got the MLX sidecar jetsammed.
pub(crate) fn downscale_for_vision(path: &str) -> String {
    downscale_for_vision_capped(path, MAX_VISION_PIXELS)
}

pub(crate) fn downscale_for_vision_capped(path: &str, max_pixels: u64) -> String {
    // 1. Header-only dimensions — no pixel decode.
    let Ok((w32, h32)) = image::image_dimensions(path) else { return path.to_string() };
    let (w, h) = (w32 as u64, h32 as u64);
    if w * h <= max_pixels {
        return path.to_string();
    }
    // 2. Cache lookup from fs metadata alone — still no decode.
    use std::hash::{Hash, Hasher};
    let meta = std::fs::metadata(path).ok();
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    path.hash(&mut hasher);
    max_pixels.hash(&mut hasher);
    meta.as_ref().map(|m| m.len()).unwrap_or(0).hash(&mut hasher);
    meta.and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0)
        .hash(&mut hasher);
    let dir = std::env::temp_dir().join("chaty-vision-imgs");
    let _ = std::fs::create_dir_all(&dir);
    let out = dir.join(format!("{:016x}.jpg", hasher.finish()));
    if out.is_file() {
        return out.to_string_lossy().to_string();
    }
    // 3. True miss — decode once, downscale, cache.
    let Ok(img) = image::open(path) else { return path.to_string() };
    let scale = ((max_pixels as f64) / ((w * h) as f64)).sqrt();
    let nw = ((img.width() as f64 * scale) as u32).max(1);
    let nh = ((img.height() as f64 * scale) as u32).max(1);
    let resized = img.resize(nw, nh, image::imageops::FilterType::Triangle);
    // JPEG has no alpha channel — flatten to RGB.
    let rgb = image::DynamicImage::ImageRgb8(resized.to_rgb8());
    match rgb.save_with_format(&out, image::ImageFormat::Jpeg) {
        Ok(()) => {
            eprintln!(
                "vision: downscaled {path} {}x{} -> {nw}x{nh} for the encoder",
                img.width(),
                img.height()
            );
            out.to_string_lossy().to_string()
        }
        Err(_) => path.to_string(),
    }
}

fn done_event(
    sink: &dyn EventSink,
    prompt_tokens: u32,
    completion_tokens: u32,
    tps: f32,
    stop_reason: &str,
) -> Result<()> {
    done_event_reused(sink, prompt_tokens, completion_tokens, tps, stop_reason, 0)
}

fn done_event_reused(
    sink: &dyn EventSink,
    prompt_tokens: u32,
    completion_tokens: u32,
    tps: f32,
    stop_reason: &str,
    reused: u32,
) -> Result<()> {
    sink.emit(StreamEvent::Done {
        stats: GenStats {
            prompt_tokens,
            completion_tokens,
            tokens_per_second: tps,
            stop_reason: stop_reason.to_string(),
            reused,
        },
    })?;
    Ok(())
}

/// Render messages into a prompt using the model's embedded chat template,
/// falling back to ChatML if the GGUF doesn't carry one.
fn build_prompt(
    model: &LlamaModel,
    messages: &[ChatMessage],
    think: Option<bool>,
    effort: Option<&str>,
) -> Result<String> {
    build_prompt_pair(model, messages, think, effort).map(|(full, _)| full)
}

/// Render the prompt twice: the FULL prompt (generation header + any thinking
/// prefill — what actually gets prefilled), and the BODY (the same render
/// WITHOUT the generation tail). The body is the media-cache anchor: the next
/// turn's prompt always re-renders history identically, so it string-extends
/// the body even when the generation tail (e.g. Qwen3.5+'s `<think>` prefill)
/// diverges from how the assistant turn is later re-rendered. Truncating the
/// KV back to the body costs a handful of tokens — re-encoding every image
/// (the old behavior on any tail divergence) cost seconds per turn.
/// The empty reasoning block Chaty prefills when thinking is off, as it must
/// appear at the head of a stored assistant turn. Kept next to the injection
/// site below — the two spellings have to stay identical.
const THINK_OFF_PREFIX: &str = "<think>\n\n</think>\n\n";

/// Put that block back in front of prior assistant turns, so re-rendering the
/// conversation reproduces the prompt the model actually continued from. A turn
/// that already opens with a reasoning block is left alone — the model wrote one
/// despite the request, and doubling it would break the prefix just as badly.
fn with_think_off_prefix(
    model: &LlamaModel,
    messages: &[ChatMessage],
    think: Option<bool>,
) -> Vec<ChatMessage> {
    let block = (think == Some(false) && template_uses_think(model)).then(|| think_off_block(model));
    prefixed_assistant_turns(messages, block.as_deref())
}

/// The empty reasoning block as this model's prompt actually carries it with
/// thinking off. A template that closes the block itself spells it its own way
/// — LFM3 writes `<think></think>`, nothing between — and a stored turn wearing
/// Chaty's spelling instead no longer matched what the model continued from:
/// 0% reuse on every turn. Where the template leaves the block to Chaty, it is
/// Chaty's own prefill; where it writes past turns as it opened them, there is
/// nothing to put in front (`off_block`).
fn think_off_block(model: &LlamaModel) -> String {
    static CACHE: OnceLock<Mutex<std::collections::HashMap<u64, String>>> = OnceLock::new();
    let src = model.meta_val_str("tokenizer.chat_template").unwrap_or_default();
    let key = super::jinja::key_of(&src, &special_text(model, model.vocab().bos()), "think-off");
    let cache = CACHE.get_or_init(Default::default);
    if let Some(hit) = cache.lock().ok().and_then(|c| c.get(&key).cloned()) {
        return hit;
    }
    let off = super::jinja::Kwargs { enable_thinking: Some(false), ..Default::default() };
    let say = |role, content: &str| ChatMessage { role, content: content.into(), images: vec![], reasoning_content: None };
    let user = [say(Role::User, "q")];
    let block = match (render_chat_with(model, &user, true, off), render_chat_with(model, &user, false, off)) {
        (Ok(gen), Ok(body)) => off_block(&gen, &body, || {
            let past = [say(Role::User, "q"), say(Role::Assistant, OFF_BLOCK_REPLY), say(Role::User, "q")];
            render_chat_with(model, &past, true, off).ok()
        }),
        _ => THINK_OFF_PREFIX.to_string(),
    };
    if let Ok(mut c) = cache.lock() {
        c.insert(key, block.clone());
    }
    block
}

/// The reply `off_block` is shown a past turn with.
const OFF_BLOCK_REPLY: &str = "Reply.";

/// `think_off_block`, from the template's own renders with thinking off: a
/// question with the reply opened (`gen`), without (`body`), and with
/// `OFF_BLOCK_REPLY` given to it and another asked (`past`). A reply opened on
/// a bare `</think>`, no `<think>` before it, as Spark-X2.6 and DeepSeek V3.1
/// open one, is written so in the turns after it as well: Chaty's block on top
/// had every turn part from the cache where the last reply began, the whole of
/// it read again, and showed the model turns it was never trained on.
fn off_block(gen: &str, body: &str, past: impl FnOnce() -> Option<String>) -> String {
    let tail = gen.strip_prefix(body).unwrap_or_default();
    if let Some(at) = tail.find("<think>").filter(|&at| tail[at..].contains("</think>")) {
        return tail[at..].to_string();
    }
    if tail.contains("</think>") && past().is_some_and(|p| p.starts_with(&format!("{gen}{OFF_BLOCK_REPLY}"))) {
        return String::new();
    }
    THINK_OFF_PREFIX.to_string()
}

/// The message rewrite itself, with the model question already answered so the
/// rule is testable on its own. `block`: the empty reasoning block to put in
/// front, or None to leave the turns as they are.
fn prefixed_assistant_turns(messages: &[ChatMessage], block: Option<&str>) -> Vec<ChatMessage> {
    let Some(block) = block else {
        return messages.to_vec();
    };
    messages
        .iter()
        .map(|m| {
            if !matches!(m.role, Role::Assistant) || m.content.trim_start().starts_with("<think>") {
                return m.clone();
            }
            ChatMessage {
                content: format!("{block}{}", m.content),
                ..m.clone()
            }
        })
        .collect()
}

/// Does this model's template use the `<think>` convention? Architecture is
/// authoritative: Qwen3.5/3.6 use it even when a finetune ships a custom
/// template without the markers.
fn template_uses_think(model: &LlamaModel) -> bool {
    let arch = model
        .meta_val_str("general.architecture")
        .map(|a| is_think_paradigm_arch(&a.to_lowercase()))
        .unwrap_or(false);
    arch || model
        .meta_val_str("tokenizer.chat_template")
        .map(|t| t.contains("<think>"))
        .unwrap_or(false)
}

/// Muse Glimmer speaks ATEM, whose template llama.cpp cannot render: its
/// built-in applier is a matcher over known templates, not a Jinja engine, so
/// every custom template comes back as a bare error and the fallback chain
/// lands on ChatML — a model quietly speaking the wrong protocol. The GGUF
/// declares the architecture, which is the reliable marker.
fn is_muse_glimmer(model: &LlamaModel) -> bool {
    model
        .meta_val_str("general.architecture")
        .map(|a| a.to_lowercase().contains("muse-glimmer") || a.to_lowercase().contains("muse_glimmer"))
        .unwrap_or(false)
}

/// An assistant turn the app keeps as the model wrote it — one with a span to
/// commentary or a tool, whose recipients a cut into thought and answer would
/// lose (`storeAssistantTurn`) — taken back apart: each span's recipient, its
/// body, and the end it was written with. None for text that does not open
/// with a recipient, or has a span that is not one. A span's header that ended
/// in `>` rather than `<|message|>` is read as the app reads it (callFormat's
/// ATEM_HEAD), and written back as it should have been.
fn atem_spans(text: &str) -> Option<Vec<(&str, &str, Option<&'static str>)>> {
    let mut spans = Vec::new();
    for (i, span) in text.trim_start().split("<|start|>assistant").enumerate() {
        let rest = span.trim_start_matches([' ', '\t']).strip_prefix("to=")?;
        let n = rest
            .find(|c: char| !(c.is_alphanumeric() || matches!(c, '_' | '.' | '*' | '-')))
            .unwrap_or(rest.len());
        let (to, rest) = rest.split_at(n);
        let rest = rest.trim_start_matches([' ', '\t']);
        let body = rest
            .strip_prefix("<|message|>")
            .or_else(|| rest.strip_prefix('>').filter(|_| i > 0))?;
        if to.is_empty() {
            return None;
        }
        let end = ["<|eom|>", "<|eot|>"]
            .into_iter()
            .filter_map(|e| body.find(e).map(|at| (at, e)))
            .min();
        spans.push(match end {
            Some((at, e)) => (to, &body[..at], Some(e)),
            None => (to, body, None),
        });
    }
    Some(spans)
}

/// `atem_spans` written back out, each span to its recipient with the end it
/// had; the last without one ends the turn, as the template ends a call.
fn push_atem_spans(p: &mut String, spans: &[(&str, &str, Option<&'static str>)], esc: fn(&str) -> String) {
    for (i, (to, body, end)) in spans.iter().enumerate() {
        p.push_str("<|start|>assistant to=");
        p.push_str(to);
        p.push_str("<|message|>");
        p.push_str(&esc(body));
        p.push_str(end.unwrap_or(if i + 1 == spans.len() { "<|eot|>" } else { "<|eom|>" }));
    }
}

/// Native renderer for ATEM:
///
/// ```text
/// <|start|>system<|message|>…\n\nReasoning strength: high.\n\n# Valid recipients: "self", "user".<|eot|>
/// <|start|>user<|message|>…<|eot|>
/// <|start|>assistant to=self<|message|>…<|eom|><|start|>assistant to=user<|message|>…<|eot|>
/// <|start|>assistant
/// ```
///
/// Each span is addressed to a recipient rather than tagged: `to=self` is the
/// reasoning, `to=user` the answer. The generation prompt stops after
/// `<|start|>assistant`, so the model picks its own recipient — which is why
/// the stored turn has to carry both spans or the next prompt stops being an
/// append of the last.
///
/// The rung sentence is always written at `high`, the value the template's own
/// default renders; `apply_effort` rewrites it in place for the other rungs.
/// Tool definitions are not rendered here: Chaty carries its tool manual in the
/// system message, not through the template's `tools` argument.
fn render_muse_glimmer(messages: &[ChatMessage], add_gen: bool) -> String {
    const RECIPIENTS: &str = "# Valid recipients: \"self\", \"user\".";
    let mut p = String::new();
    if !messages.iter().any(|m| matches!(m.role, Role::System)) {
        p.push_str("<|start|>system<|message|>You are a helpful AI assistant.");
        p.push_str("\nKnowledge cutoff: 2026-01-04.");
        p.push_str("\n\n");
        p.push_str(STRENGTH_PREFIX);
        p.push_str("high.\n\n");
        p.push_str(RECIPIENTS);
        p.push_str("<|eot|>");
    }
    for m in messages {
        match m.role {
            Role::System => {
                p.push_str("<|start|>system<|message|>");
                p.push_str(&m.content);
                // The template leaves a caller-written directive alone and adds
                // its own only when there is none.
                if !m.content.to_lowercase().contains("reasoning strength") {
                    p.push_str("\n\n");
                    p.push_str(STRENGTH_PREFIX);
                    p.push_str("high.");
                }
                p.push_str("\n\n");
                p.push_str(RECIPIENTS);
                p.push_str("<|eot|>");
            }
            Role::User => {
                p.push_str("<|start|>user<|message|>");
                p.push_str(&m.content);
                p.push_str("<|eot|>");
            }
            Role::Tool => {
                // Chaty's results arrive without the name the template would
                // look up from a structured call, and the name is written twice
                // — keep both spellings consistent whatever it is.
                let name = "tool";
                p.push_str("<|start|>tool ");
                p.push_str(name);
                p.push_str("<|message|><tool_output name=\"");
                p.push_str(name);
                p.push_str("\">\n");
                p.push_str(&m.content);
                p.push_str("\n</tool_output><|eot|>");
            }
            Role::Assistant => {
                let reasoning = m.reasoning_content.as_deref().filter(|r| !r.is_empty());
                if let Some(spans) = reasoning.is_none().then(|| atem_spans(&m.content)).flatten() {
                    push_atem_spans(&mut p, &spans, str::to_string);
                    continue;
                }
                if let Some(r) = reasoning {
                    p.push_str("<|start|>assistant to=self<|message|>");
                    p.push_str(r);
                    p.push_str("<|eom|>");
                }
                p.push_str("<|start|>assistant to=user<|message|>");
                p.push_str(&m.content);
                p.push_str("<|eot|>");
            }
        }
    }
    if add_gen {
        p.push_str("<|start|>assistant");
    }
    p
}

/// Muse Glimmer 1.5 keeps 1.0's architecture and ATEM spans but opens with a
/// system block of its own and states its rung as a number (`Reasoning
/// strength: 512.`). Its template names the numbers in `reasoning_effort_map`,
/// which 1.0's does not have.
fn is_muse_glimmer_15(model: &LlamaModel) -> bool {
    model
        .meta_val_str("tokenizer.chat_template")
        .is_ok_and(|t| t.contains("reasoning_effort_map"))
}

/// What Muse Glimmer 1.5's template does to text a caller wrote: every special
/// token is `<|…|>`, so `<|` is broken up, and so are the bare placeholders its
/// processor would take for media. Chaty's own media marker is not one of them.
fn atem15_esc(text: &str) -> String {
    text.replace("<|", "< |").replace("<image>", "< image>").replace("<video>", "< video>")
}

/// Native renderer for Muse Glimmer 1.5, as its template renders a chat without
/// template tools:
///
/// ```text
/// <|start|>system<|message|>You are an open source large language model trained by Meta Superintelligence Labs
///
/// Knowledge cutoff: 2026-02-28.
///
/// {first system message}
///
/// Reasoning strength: 512.
///
/// Use the appropriate recipient for each message: …
///
/// # Valid recipients: "self", "commentary", "user".<|eot|>
/// <|start|>user<|message|>…<|eot|>
/// <|start|>assistant to=self<|message|>…<|eom|><|start|>assistant to=user<|message|>…<|eot|>
/// <|start|>assistant
/// ```
///
/// Unlike 1.0, the default preamble is always there and the first system
/// message joins it as instructions; a later system message is a turn of its
/// own. The template's `Current date:` line is left out, as the template allows
/// when no date is given: Chaty's system prompt carries the date and time, and
/// a line that changed at midnight would cost the whole conversation's cache.
/// The rung is written at `xhigh`, the template's default (512); `apply_effort`
/// rewrites the number for the others. A turn that only reasoned has no answer
/// span, as in the template.
fn render_muse_glimmer_15(messages: &[ChatMessage], add_gen: bool) -> String {
    const RECIPIENTS: &str = "Use the appropriate recipient for each message:\n\n\
        - \"self\": private reasoning and tool planning.\n\
        - \"commentary\": user-visible intermediate updates while the assistant will continue working, including messages sent to the user before or between tool calls.\n\
        - \"user\": messages that end the assistant turn, such as a completed response or clarification question that waits for the user's reply; do not use for pre-tool updates or partial responses.\n\
        \n# Valid recipients: \"self\", \"commentary\", \"user\".";
    let (instructions, rest) = match messages.first() {
        Some(m) if matches!(m.role, Role::System) => (
            atem15_esc(&m.content)
                .replace("Reasoning effort", "Reasoning strength")
                .replace("Reasoning Effort", "Reasoning Strength")
                .replace("reasoning effort", "reasoning strength")
                .replace("REASONING EFFORT", "REASONING STRENGTH"),
            &messages[1..],
        ),
        _ => (String::new(), messages),
    };
    let mut parts: Vec<String> = vec![
        "You are an open source large language model trained by Meta Superintelligence Labs".into(),
        "Knowledge cutoff: 2026-02-28.".into(),
    ];
    if !instructions.is_empty() {
        parts.push(instructions.clone());
    }
    if !instructions.to_lowercase().contains("reasoning strength:") {
        parts.push(format!("{STRENGTH_PREFIX}512."));
    }
    parts.push(RECIPIENTS.into());
    let mut p = format!("<|start|>system<|message|>{}<|eot|>", parts.join("\n\n"));
    for m in rest {
        match m.role {
            Role::System => {
                p.push_str("<|start|>system<|message|>");
                p.push_str(&atem15_esc(&m.content));
                p.push_str("<|eot|>");
            }
            Role::User => {
                p.push_str("<|start|>user<|message|>");
                p.push_str(&atem15_esc(&m.content));
                p.push_str("<|eot|>");
            }
            Role::Tool => {
                // As 1.0's: Chaty's results carry no name of a call to look up.
                p.push_str("<|start|>tool tool<|message|><tool_output name=\"tool\">\n");
                p.push_str(&atem15_esc(&m.content));
                p.push_str("\n</tool_output><|eot|>");
            }
            Role::Assistant => {
                let reasoning = m.reasoning_content.as_deref().filter(|r| !r.is_empty());
                if let Some(spans) = reasoning.is_none().then(|| atem_spans(&m.content)).flatten() {
                    push_atem_spans(&mut p, &spans, atem15_esc);
                    continue;
                }
                if let Some(r) = reasoning {
                    p.push_str("<|start|>assistant to=self<|message|>");
                    p.push_str(&atem15_esc(r));
                    p.push_str("<|eom|>");
                }
                let body = atem15_esc(&m.content);
                if !body.is_empty() || reasoning.is_none() {
                    p.push_str("<|start|>assistant to=user<|message|>");
                    p.push_str(&body);
                    p.push_str("<|eot|>");
                }
            }
        }
    }
    if add_gen {
        p.push_str("<|start|>assistant");
    }
    p
}

fn build_prompt_pair(
    model: &LlamaModel,
    messages: &[ChatMessage],
    think: Option<bool>,
    effort: Option<&str>,
) -> Result<(String, String)> {
    // Gemma 4 ships a Jinja template the vendored llama.cpp can't parse, and
    // the old built-in "gemma" template uses the wrong (<start_of_turn>) turn
    // delimiters — render its documented format natively instead.
    if is_gemma4(model) {
        return Ok((
            render_gemma4(messages, think, true),
            render_gemma4(messages, think, false),
        ));
    }
    // What Chaty appends after the assistant header when thinking is off (see
    // below) has to appear in front of every STORED assistant turn too, or the
    // next prompt is not an append of the last one. Round one ends with
    // `…assistant\n<think>\n\n</think>\n\n` and the model continues from there;
    // if round two renders that same turn as `…assistant\n<answer>`, the common
    // prefix ends at the header and every turn after the first pays a full
    // prefill. Measured at 0% KV reuse on qwen35 and lfm2 with thinking off —
    // which is the default in code mode.
    let messages = with_think_off_prefix(model, messages, think);
    let messages = messages.as_slice();
    // The rung travels only with thinking on: a template's off branch is the
    // off switch, and a rung asked for alongside it means nothing. Inkling has
    // no off branch, and writes its rung into a block at the head of the
    // conversation: thinking off there is the end of the prompt (see
    // `INKLING_NO_THOUGHT`), the rung left as it was — a step with thinking
    // off that rewrote it changed the conversation's first tokens, and on a
    // model with recurrent state that is all of its cache gone.
    //
    // Olala has no switch either: its rung, `disabled` to `high`, is the
    // system block's first line, and only `disabled` keeps it from reasoning —
    // its analysis channel closed with the rung left as it was, it reasons in
    // the answer instead ("17 * 23 = 391 … But the user asked…"). Turning it
    // off rewrites the head of the conversation, and the next turn reads the
    // conversation again; a conversation that keeps its setting reuses all of
    // the last.
    let olala = is_olala(model);
    let kw = super::jinja::Kwargs {
        enable_thinking: think,
        reasoning_effort: if olala && think == Some(false) {
            Some("disabled")
        } else {
            effort.filter(|_| think != Some(false) || is_inkling(model))
        },
    };
    let body = render_chat_with(model, messages, false, kw).unwrap_or_default();
    let mut prompt = render_chat_with(model, messages, true, kw)?;

    // Qwen3.5+ dropped the `/no_think` soft switch and default to reasoning. To
    // honour a "thinking off" request we pre-fill an empty reasoning block right
    // after the assistant header, the same way the Qwen template does when
    // `enable_thinking=false` — the model then skips straight to the answer.
    // Only do this for models whose template actually uses the `<think>`
    // convention: injecting it into e.g. channel-style reasoners (Gemma 4)
    // feeds them tokens they never saw in training and triggers degenerate
    // repetition loops.
    // Architecture is authoritative: Qwen3.5/3.6 use the <think> paradigm
    // even when a finetune ships a legacy/custom template without the markers.
    let qwen35plus = model
        .meta_val_str("general.architecture")
        .map(|a| is_qwen3_5_plus_arch(&a.to_lowercase()))
        .unwrap_or(false);
    let template_uses_think = template_uses_think(model);
    // Thinking ON for a model whose official template PRE-OPENS the block
    // after the assistant header (Qwen3.5/3.6: literal `'<think>\n'` in the
    // generation section — Qwen3 emits the tag itself and must NOT get this):
    // llama.cpp's generic ChatML fallback renderer drops the pre-open, and
    // pre-open-trained models don't re-emit the tag, so their reasoning
    // streams untagged. Restore the official shape ourselves.
    let template_preopens_think = qwen35plus
        || model
            .meta_val_str("tokenizer.chat_template")
            // Converters store the jinja `'<think>\n'` either with a literal
            // backslash-n or a real newline — accept both spellings.
            .map(|t| t.contains("'<think>\\n'") || t.contains("'<think>\n'"))
            .unwrap_or(false);
    if think != Some(false) && template_preopens_think {
        let tail = prompt.trim_end();
        if !tail.ends_with("<think>") && !tail.ends_with("</think>") {
            if !prompt.ends_with('\n') {
                prompt.push('\n');
            }
            prompt.push_str("<think>\n");
        }
    }
    // A namespaced thought the template opened and has no off branch for (K2
    // Horizon's templates before IFM added `enable_thinking`): closed the way
    // the later template closes it, `<ifm|think>\n</ifm|think>\n`.
    if think == Some(false) {
        if let Some(tag) = preopened_think_tag(&prompt).filter(|t| *t != "<think>") {
            let closer = format!("</{}\n", &tag[1..]);
            if !prompt.ends_with('\n') {
                prompt.push('\n');
            }
            prompt.push_str(&closer);
        }
    }
    if think == Some(false) && template_uses_think {
        let tail = prompt.trim_end();
        let already_closed = tail.ends_with("</think>");
        let already_open = tail.ends_with("<think>");
        if !already_closed {
            let needs_newline = !prompt.ends_with('\n');
            if needs_newline {
                prompt.push('\n');
            }
            if already_open {
                // The template already opened a reasoning block — just close it.
                prompt.push_str("\n</think>\n\n");
            } else {
                prompt.push_str(THINK_OFF_PREFIX);
            }
        }
    }

    if think == Some(false) && is_inkling(model) {
        prompt.push_str(INKLING_NO_THOUGHT);
    }

    // The anchor only works if it really is a prefix of the full render
    // (true for every sane template; guard against odd ones).
    let body = if prompt.starts_with(&body) { body } else { String::new() };
    Ok((prompt, body))
}

/// With thinking off, the prompt is the one sent with it on: no switch the
/// template reads, no thought for the engine to open or close.
fn thinking_off_changes_nothing(model: &LlamaModel) -> bool {
    let hi = [ChatMessage { role: Role::User, content: "Hello.".into(), reasoning_content: None, images: Vec::new() }];
    match (build_prompt_pair(model, &hi, Some(true), None), build_prompt_pair(model, &hi, Some(false), None)) {
        (Ok((on, _)), Ok((off, _))) => on == off,
        _ => false,
    }
}

/// The reasoning tag a generation prompt ends on, when its template pre-opens
/// the block: `<think>` (Qwen3.5+, and the prefill Chaty restores), or a
/// namespaced one — K2 Horizon opens `<ifm|think>`, `<ifm|think_fast>` or
/// `<ifm|think_faster>` depending on the rung. A closing tag (the empty block
/// of thinking-off) is not an opener, and neither is Gemma 4's `<|think|>`
/// control token, whose pipes wrap the name instead of namespacing it.
/// The opened thought exactly as the prompt ends on it — the tag and whatever
/// the template wrote after it. Qwen's write `<think>\n`, LFM3's `<think>` and
/// nothing more; the stream used to add the newline for everyone, so an LFM3
/// turn came back to its template one character longer than the model had read
/// it, and the next turn reused nothing.
fn opened_think_text(prompt: &str, tag: &str) -> String {
    prompt.rfind(tag).map_or_else(|| format!("{tag}\n"), |at| prompt[at..].to_string())
}

pub(crate) fn preopened_think_tag(prompt: &str) -> Option<&str> {
    let tail = prompt.trim_end();
    if !tail.ends_with('>') {
        return None;
    }
    let tag = &tail[tail.rfind('<')?..];
    let inner = &tag[1..tag.len() - 1];
    let name = match inner.split_once('|') {
        Some((ns, name)) if !ns.is_empty() && ns.chars().all(|c| c.is_ascii_alphanumeric()) => name,
        Some(_) => return None,
        None => inner,
    };
    let reasoning = name == "think"
        || name.strip_prefix("think_").is_some_and(|rest| !rest.is_empty() && rest.chars().all(|c| c.is_ascii_lowercase()));
    reasoning.then_some(tag)
}

/// Qwen 3.5 and everything after it (3.6, 3.8, …) share one paradigm: no
/// `/no_think` soft switch, a pre-opened `<think>` block. Parse the minor
/// version out of the GGUF arch string instead of listing each release —
/// `qwen35`, `qwen36`, `qwen38` all qualify, `qwen3`/`qwen3moe` do not.
/// Does this architecture reason in `<think>` blocks at all? The whole Qwen3
/// line does — 3, 3.5, 3.6, 3.8 — and that is a property of the model, not of
/// whatever chat template a finetune happened to ship. Some ship none: the
/// abliterated Qwen3 4B carries an EMPTY template, so llama.cpp renders it with
/// its ChatML fallback and every think-off mechanism that keyed off template
/// text silently did nothing. Thinking could not be turned off on that model at
/// all, in either mode, and the only sign was a slow reply.
pub(crate) fn is_think_paradigm_arch(arch_lc: &str) -> bool {
    arch_lc.starts_with("qwen3") || is_qwen4_plus_arch(arch_lc)
}

/// Whether a model thinks, by what its file says: the template (without its
/// comments), the architecture and the names, all in lower case.
///
/// The template and the paradigm are evidence; a name is a guess, for files
/// whose template says nothing. An -Instruct or -Coder release with a template
/// that has no word of thinking does not think: Qwen3's (Coder, VL, 2507) are
/// of its hybrids' architecture, and were offered a switch that did nothing.
pub(crate) fn says_it_thinks(template_lc: &str, arch_lc: &str, name_lc: &str) -> bool {
    if is_qwen3_5_plus_arch(arch_lc) || template_lc.contains("think") || template_lc.contains("reasoning") {
        return true;
    }
    if !template_lc.trim().is_empty() && (name_lc.contains("instruct") || name_lc.contains("coder")) {
        return false;
    }
    ["qwen3", "qwq", "deepseek-r1", "-r1", "reasoning", "thinking", "magistral", "cogito"]
        .iter()
        .any(|k| name_lc.contains(k) || arch_lc.contains(k))
}

pub(crate) fn is_qwen3_5_plus_arch(arch_lc: &str) -> bool {
    if is_qwen4_plus_arch(arch_lc) {
        return true;
    }
    let Some(rest) = arch_lc.strip_prefix("qwen3") else { return false };
    match rest.chars().next() {
        Some(d) if d.is_ascii_digit() => d >= '5',
        _ => false,
    }
}

/// Qwen4 and later: `qwen4exp` (Qwen3.8-Flash-Next, and Qwen4 itself, which
/// llama.cpp loads as the same architecture), and whatever `qwen4…`/`qwen5…`
/// comes next. They carry on the 3.5 paradigm — a template that pre-opens the
/// thought, no soft switch — with the block written without newlines.
fn is_qwen4_plus_arch(arch_lc: &str) -> bool {
    let Some(rest) = arch_lc.strip_prefix("qwen") else { return false };
    matches!(rest.chars().next(), Some(d) if d.is_ascii_digit() && d >= '4')
}

/// The three sentences Qwen3.8's chat template injects for its
/// `reasoning_effort` ladder, verbatim from the official template. `medium`
/// deliberately injects nothing — it is the neutral baseline.
/// ATEM's rung sentence, up to the rung itself.
pub(crate) const STRENGTH_PREFIX: &str = "Reasoning strength: ";
pub(crate) const EFFORT_XHIGH: &str = "Reasoning effort is set to xhigh. Please think carefully through the task, validate key assumptions, consider plausible alternatives, and prioritize correctness, consistency, and clarity in the final answer.";
pub(crate) const EFFORT_LOW: &str = "Reasoning effort is set to low. Keep your thinking brief and focused, moving directly to the conclusion without unnecessary elaboration.";

/// The ladder a template offers, weakest first — detected from the template
/// text, never from the model name (finetunes rename freely, and a template
/// that takes the kwarg is exactly the set of models that honour it).
/// Does delivering a tool result under its own role keep the next prompt an
/// APPEND onto the last one?
///
/// That is the property the KV cache actually needs: round two must begin with
/// round one's prompt followed by exactly the text the model generated on top
/// of it. Templates decide "does this turn still belong to the request being
/// answered" from the index of the last *user* message, so a result wearing
/// the user role pushes that index past every assistant turn — some templates
/// then drop their reasoning, others re-wrap the stored turn inside an empty
/// thinking block. Either way the prompt no longer reproduces what the model
/// just wrote, the prefix dies at the first assistant turn, and a model whose
/// memory cannot rewind re-reads the entire conversation every step.
///
/// Testing the append property directly, rather than looking for reasoning in
/// the output, is what distinguishes a template that genuinely preserves the
/// turn from one that merely passes the markup through as content.
/// What is actually wrong with a GGUF the loader refused.
///
/// `llama_model_load_from_file` answers every failure with a null pointer, so
/// the error that reaches the user says only "null result from llama cpp" —
/// true, and useless: it cannot tell a broken file from an unsupported one
/// from a machine out of memory. The file itself usually says why.
///
/// The giveaway for a bad conversion is that GGUF requires every architecture
/// parameter to be keyed `<arch>.<name>`. A converter that writes the model's
/// NAME into `general.architecture` (`"Qwen3-VL-2B-Thinking"` instead of
/// `"qwen3vl"`) leaves a file whose arch matches nothing and which carries not
/// one prefixed key — llama.cpp supports the model, but nothing in the file
/// says which model it is.
/// The architecture of a GGUF that ships reasoning effort steering vectors
/// (`<arch>.reasoning_effort.names`, Raon-1 mini), else None.
fn steered_arch(path: &Path) -> Option<String> {
    let header = super::gguf::read_header_file(path, false, false).ok()?;
    let arch = header.arch?;
    let key = format!("{arch}.reasoning_effort.names");
    header.keys.contains(&key).then_some(arch)
}

fn gguf_diagnosis<R: std::io::Read>(r: R) -> Option<String> {
    let header = match super::gguf::read_header(r, false, false) {
        Ok(h) => h,
        Err(super::gguf::HeaderError::NotGguf) => {
            return Some(trf!(
                "这不是 GGUF 文件:开头不是 GGUF 魔数",
                "not a GGUF file: it does not start with the GGUF magic"
            ))
        }
        Err(super::gguf::HeaderError::Malformed) => return None,
    };
    let (arch, keys) = (header.arch, header.keys);

    let arch = arch?;
    let prefix = format!("{arch}.");
    if keys.iter().any(|k| k.starts_with(&prefix)) {
        // A well-formed header. Whether this build implements the architecture
        // is not something the header can say — assuming it did not is how an
        // unsupported quantization type came out as "does not know qwen35"
        // (issue #20). llama.cpp's own log answers that; nothing to add here.
        return None;
    }
    Some(trf!(
        "GGUF 的 general.architecture 是 \"{arch}\" —— 那是模型的名字,不是架构标识,\
         而且文件里没有任何 \"{arch}.\" 开头的元数据键。这个文件是转换工具写坏的,\
         llama.cpp 无从知道该按哪种模型加载它;请换一个转换正确的 GGUF。",
        "this file's general.architecture is \"{arch}\" — the model's name rather than \
         an architecture, and it carries no \"{arch}.\" metadata keys at all. It was \
         written by a broken converter, so llama.cpp cannot tell what to load it as. \
         A correctly converted GGUF of the same model will work."
    ))
}

/// A tool turn the model has never seen.
///
/// The probe below asks whether a result under the `tool` role keeps the next
/// prompt an append — and through llama.cpp's built-in rendition it always
/// does, because that rendition writes any role out as it is given:
/// `<|im_start|>tool`. Qwen3 before 3.5 was never shown such a turn; its
/// template hands a result back inside the user's, wrapped in
/// `<tool_response>`. Given one anyway, it stopped reasoning: the step after a
/// result opened its thought and wrote the call straight into it, nothing
/// considered, and so on for the rest of the task. Measured on Qwen3 8B over
/// the same transcript, six seeds: 0/6 steps reasoned after a `tool` turn,
/// 6/6 after the same result as a user turn (2/6 wrapped the template's way).
/// Where the model's own template renders the prompt, it renders this turn
/// too, the way it was trained to; that is left alone, and so is every later
/// Qwen, which carries on reasoning either way.
fn tool_turn_unknown(arch_lc: &str, own_template: bool) -> bool {
    is_think_paradigm_arch(arch_lc) && !is_qwen3_5_plus_arch(arch_lc) && !own_template
}

fn probe_tool_role(model: &LlamaModel) -> bool {
    let msg = |role: Role, content: &str| ChatMessage {
    reasoning_content: None,
        role,
        content: content.into(),
        images: vec![],
    };
    let opening = [msg(Role::System, "s"), msg(Role::User, "q")];
    let Ok(first) = render_chat(model, &opening, true) else { return false };
    // A template that pre-opens the thinking block supplies that tag itself, so
    // the model's own output starts after it — and the loop stores the turn the
    // same way, tag included.
    // The stored turn always carries the opening tag; what the model *generated*
    // does not when the template pre-opened it. Both conventions exist (Qwen3.5
    // pre-opens, Qwen3 emits the tag itself), and getting this backwards makes
    // the probe test a shape that never occurs. The tag is the template's own:
    // a K2 Horizon turn reasons in `<ifm|think>`, and a `<think>` in its stored
    // turn would be text to that template, not reasoning.
    let preopened = preopened_think_tag(&first);
    let open = preopened.unwrap_or("<think>");
    let close = format!("</{}", &open[1..]);
    let reasoned = format!("PROBE_REASONING\n{close}\n\nPROBE_ANSWER");
    let stored = format!("{open}\n{reasoned}");
    let generated = if preopened.is_some() { reasoned.clone() } else { stored.clone() };
    const PROBE_RESULT: &str = "PROBE_TOOL_RESULT";
    // The turn as the template itself settles it. Where a template normalises
    // the whitespace around the reasoning (K2 Horizon's re-renders the close
    // as `\n</ifm|think>\n` whatever the turn held), the spelling above is
    // not the one the model writes, and comparing against it failed the tool
    // role for a reason that has nothing to do with the role. What the role
    // decides is whether a result after the turn leaves that turn as it was.
    let settled = render_chat(model, &[opening[0].clone(), opening[1].clone(), msg(Role::Assistant, &stored)], false)
        .ok()
        .filter(|a| a.starts_with(&first) && a.contains("PROBE_ANSWER"));
    let appends = |tool_role: Role| {
        let second = [
            opening[0].clone(),
            opening[1].clone(),
            msg(Role::Assistant, &stored),
            msg(tool_role, PROBE_RESULT),
        ];
        render_chat(model, &second, true)
            .map(|p| {
                // The turn has to APPEND, and the result has to actually be in
                // there. A template with no branch for a role can drop the
                // message rather than fail — which appends perfectly well and
                // hands the model nothing.
                let kept = p.starts_with(&format!("{first}{generated}"))
                    || settled.as_deref().is_some_and(|a| p.starts_with(a));
                kept && p.contains(PROBE_RESULT)
            })
            .unwrap_or(false)
    };
    // Whether the template HAS a tool role, not whether the user role also
    // happens to work. It usually does — a user turn is a user turn — and
    // requiring it to fail meant the tool role was rejected on exactly the
    // templates that support it best. A Qwen3.5 template scans backwards for
    // the last real user query, skipping tool turns; a tool result arriving as
    // plain user text is counted as the user asking something new, and the
    // model says so, halfway through the work it was already doing.
    appends(Role::Tool)
}

pub(crate) fn effort_levels_of(template: &str) -> Vec<String> {
    // ATEM (Muse Glimmer) renders its rung into a sentence — `Reasoning
    // strength: <rung>.` — instead of branching on each name, so the ladder
    // cannot be read back out of the template the way the Qwen one can. The
    // four rungs are the protocol's, not the template's.
    if template.contains("reasoning_strength") {
        return ["low", "medium", "high", "xhigh"]
            .iter()
            .map(|s| s.to_string())
            .collect();
    }
    if !template.contains("reasoning_effort") {
        return Vec::new();
    }
    // Olala writes its rung into a sentence — `Reasoning effort: <rung>` —
    // naming only the default; the others are its model card's.
    if super::is_olala_template(template) {
        return ["low", "medium", "high"].iter().map(|s| s.to_string()).collect();
    }
    // The rungs the template names, whichever of the four it offers: Qwen3.8
    // takes low/medium/xhigh, K2 Horizon and gpt-oss low/medium/high.
    ["low", "medium", "high", "xhigh"]
        .iter()
        .filter(|lvl| template.contains(&format!("'{lvl}'")) || template.contains(&format!("\"{lvl}\"")))
        .map(|s| s.to_string())
        .collect()
}

/// llama.cpp renders the chat template with DEFAULT kwargs, so a thinking
/// Qwen3.8 prompt already carries the `xhigh` sentence. Requesting another
/// rung is therefore a verbatim substitution on the rendered prompt — the
/// result is byte-identical to what the official template produces for that
/// rung (`medium` = the sentence removed, its empty-instruction branch).
/// Anything unexpected (finetuned template, fallback renderer that never
/// emitted the sentence) leaves the prompt untouched.
pub(crate) fn apply_effort(prompt: &str, effort: &str) -> String {
    // ATEM states the rung in one sentence, and its template re-reads that
    // sentence from the system block when the caller already wrote one —
    // rewriting it in place is byte-identical to what the template renders for
    // that rung, which is the same trick the Qwen branch below relies on.
    // Muse Glimmer 1.0 names the rung; 1.5 gives it as a number, its
    // template's `reasoning_effort_map`.
    if prompt.contains(STRENGTH_PREFIX) {
        let Some(number) = [("low", "8"), ("medium", "32"), ("high", "256"), ("xhigh", "512")]
            .iter()
            .find(|(name, _)| *name == effort)
            .map(|(_, n)| *n)
        else {
            return prompt.to_string();
        };
        let mut out = String::with_capacity(prompt.len());
        let mut rest = prompt;
        while let Some(i) = rest.find(STRENGTH_PREFIX) {
            let after = &rest[i + STRENGTH_PREFIX.len()..];
            // Only a bare rung word or number ends the sentence; anything else
            // is prose that merely opens the same way and is left alone.
            let rung = after.find('.').map(|dot| (dot, &after[..dot])).filter(|(_, r)| !r.is_empty());
            let value = match rung {
                Some((_, r)) if r.chars().all(|c| c.is_ascii_alphabetic()) => Some(effort),
                Some((_, r)) if r.chars().all(|c| c.is_ascii_digit()) => Some(number),
                _ => None,
            };
            match (rung, value) {
                (Some((dot, _)), Some(value)) => {
                    out.push_str(&rest[..i]);
                    out.push_str(STRENGTH_PREFIX);
                    out.push_str(value);
                    rest = &after[dot..];
                }
                _ => {
                    out.push_str(&rest[..i + STRENGTH_PREFIX.len()]);
                    rest = after;
                }
            }
        }
        out.push_str(rest);
        return out;
    }
    if !prompt.contains(EFFORT_XHIGH) {
        return prompt.to_string();
    }
    match effort {
        "xhigh" => prompt.to_string(),
        "low" => prompt.replace(EFFORT_XHIGH, EFFORT_LOW),
        // The template emits `instructions + '\n\n'` before the system body,
        // or a system block holding only the sentence — drop both shapes.
        "medium" => prompt
            .replace(&format!("<|im_start|>system\n{EFFORT_XHIGH}<|im_end|>\n"), "")
            .replace(&format!("{EFFORT_XHIGH}\n\n"), ""),
        _ => prompt.to_string(),
    }
}

/// Gemma 4 uses `<|turn>role\n…<turn|>` turn delimiters (the template string
/// is the reliable marker — the arch string varies across conversions).
fn is_gemma4(model: &LlamaModel) -> bool {
    model
        .meta_val_str("tokenizer.chat_template")
        .map(|t| t.contains("<|turn>"))
        .unwrap_or(false)
}

/// Native renderer for Gemma 4's documented chat format:
///
/// ```text
/// {bos}<|turn>system\n[<|think|>\n]SYSTEM<turn|>\n
/// <|turn>user\nUSER<turn|>\n
/// <|turn>model\nREPLY<turn|>\n
/// <|turn>model\n            ← generation prompt
/// ```
///
/// Thinking defaults ON and is controlled by the `<|think|>` token at the
/// start of the system turn; the model then emits
/// `<|channel>thought\n…<channel|>` before its answer. (BOS is added by the
/// tokenizer via `AddBos::Always`.)
fn render_gemma4(messages: &[ChatMessage], think: Option<bool>, add_gen: bool) -> String {
    let think_on = think != Some(false);
    let sys_text = messages
        .iter()
        .filter(|m| matches!(m.role, Role::System))
        .map(|m| m.content.as_str())
        .collect::<Vec<_>>()
        .join("\n\n");

    let mut p = String::new();
    if think_on || !sys_text.is_empty() {
        p.push_str("<|turn>system\n");
        if think_on {
            p.push_str("<|think|>\n");
        }
        p.push_str(&sys_text);
        p.push_str("<turn|>\n");
    }
    for m in messages {
        let role = match m.role {
            Role::System => continue,
            // Gemma's format has no tool turn — a result is spoken by the user,
            // which is exactly the shape this renderer already produced.
            Role::User | Role::Tool => "user",
            Role::Assistant => "model",
        };
        // A turn keeps the channel it was written in.
        //
        // This is a DELIBERATE departure from Google's documented contract, so
        // do not quietly restore the strip. Their guidance is in two parts:
        // thoughts must NOT be removed between the tool calls of one model turn,
        // and they must be removed from previous turns before the next one.
        // Gemma's own template obeys neither half cleanly — `strip_thinking`
        // runs over every model message unconditionally, so it breaks the
        // tool-call half, which is what made an agent step re-read its whole
        // transcript.
        //
        // Keeping the whole channel fixes that half and costs the other: 13%
        // cache reuse across four chat turns became 100%. The owner ran it and
        // found no drop in answer quality with reasoning in history, and took
        // the trade knowingly. Compaction reclaims stale reasoning when the
        // window tightens, which is also what Google suggests for long sessions
        // — carry the substance, not the raw trace.
        //
        // https://ai.google.dev/gemma/docs/capabilities/thinking
        let content = m.content.clone();
        p.push_str("<|turn>");
        p.push_str(role);
        p.push('\n');
        p.push_str(content.trim());
        p.push_str("<turn|>\n");
    }
    if add_gen {
        p.push_str("<|turn>model\n");
    }
    p
}

/// The text of a special token, or nothing when the model has no such token.
///
/// A vocabulary without a BOS (GLM-Edge's has none) reports an id outside the
/// vocabulary, and llama.cpp answers a piece lookup for it with a C++
/// `out_of_range` — which Rust cannot catch across the FFI boundary, so the
/// whole process aborted on load. The id is checked before it is asked about.
fn special_text(model: &LlamaModel, token: LlamaToken) -> String {
    if token.0 < 0 || token.0 >= model.n_vocab() {
        return String::new();
    }
    String::from_utf8(piece_bytes(model, token)).unwrap_or_default()
}

/// `source` without its `{# … #}` comments.
pub(crate) fn without_jinja_comments(source: &str) -> String {
    let mut out = String::with_capacity(source.len());
    let mut rest = source;
    while let Some(at) = rest.find("{#") {
        out.push_str(&rest[..at]);
        match rest[at..].find("#}") {
            Some(end) => rest = &rest[at + end + 2..],
            None => return out,
        }
    }
    out.push_str(rest);
    out
}

/// The token the model's own template closes an assistant turn with, when the
/// vocabulary does not already treat it as the end of generation.
///
/// llama.cpp knows a list of turn-end tokens by their text (`<|im_end|>`,
/// `<|eot_id|>`, `<end_of_turn>`…) plus whatever the file declares. A model
/// with a turn token of its own and no metadata for it — K2 Horizon's
/// `<|ifm|im_end|>` — kept generating past the end of its answer, and the
/// token's text ended every reply. The template says what ends a turn: render
/// one assistant message and look at what follows it. Only a special token
/// counts (a tag that is one token by itself), never ordinary text.
fn turn_end_tokens(model: &LlamaModel) -> Vec<LlamaToken> {
    static CACHE: OnceLock<Mutex<std::collections::HashMap<u64, Vec<i32>>>> = OnceLock::new();
    let src = model.meta_val_str("tokenizer.chat_template").unwrap_or_default();
    let key = super::jinja::key_of(&src, &special_text(model, model.vocab().bos()), "turn-end");
    let cache = CACHE.get_or_init(Default::default);
    if let Some(hit) = cache.lock().ok().and_then(|c| c.get(&key).cloned()) {
        return hit.into_iter().map(LlamaToken).collect();
    }
    const MARK: &str = "CHATY_TURN_END_PROBE";
    let msg = |role: Role, content: &str| ChatMessage {
        role,
        content: content.into(),
        images: vec![],
        reasoning_content: None,
    };
    let found: Vec<i32> = render_chat(model, &[msg(Role::User, "q"), msg(Role::Assistant, MARK)], false)
        .ok()
        .and_then(|text| {
            let after = &text[text.find(MARK)? + MARK.len()..];
            let tokens = tokenize(model, after, false);
            let is_tag = |t: LlamaToken| {
                let piece = special_text(model, t);
                // GigaChat 4's turn token carries the blank line after it:
                // `<|message_sep|>\n\n` is one token.
                let tag = piece.trim_end();
                tag.len() >= 3 && tag.starts_with('<') && tag.ends_with('>') && tokenize(model, &piece, false) == vec![t]
            };
            let first = *tokens.first()?;
            // A tag that closes the message's block, with the turn's own end
            // straight after it (Inkling: `<|end_message|>` closes the
            // answer, a thought and a call alike, and
            // `<|content_model_end_sampling|>` ends the turn) is not where
            // the turn ends: the vocabulary already stops at the one that is.
            let run = tokens.iter().take_while(|&&t| is_tag(t));
            if run.clone().any(|&t| model.vocab().is_eog(t)) {
                return None;
            }
            (is_tag(first) && !model.vocab().is_eog(first)).then_some(vec![first.0])
        })
        .unwrap_or_default();
    if !found.is_empty() {
        eprintln!("[llama] the template ends a turn with {:?}; generation stops there too", found);
    }
    if let Ok(mut c) = cache.lock() {
        c.insert(key, found.clone());
    }
    found.into_iter().map(LlamaToken).collect()
}

/// Tokenize a rendered prompt the way it will be fed: a template that writes
/// its own BOS has one already, and llama.cpp adding another in front of it
/// (it does whenever the vocabulary asks for automatic BOS) doubles it.
fn tokenize_prompt(model: &LlamaModel, prompt: &str) -> Result<Vec<LlamaToken>> {
    let bos = special_text(model, model.vocab().bos());
    let add = bos.is_empty() || !prompt.starts_with(&bos);
    Ok(tokenize(model, prompt, add))
}

/// Text to tokens the way the engine has always read text: special tokens
/// written in it are parsed as the tokens they name, and BOS is put in front
/// when asked (and when the vocabulary wants one).
pub(crate) fn tokenize(model: &LlamaModel, text: &str, add_bos: bool) -> Vec<LlamaToken> {
    model.vocab().tokenize(text.as_bytes(), add_bos, true)
}

/// `text` with every `<think>…</think>` block (and the blank lines after it)
/// removed — for comparing two renderings on everything but reasoning.
fn without_think_blocks(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(open) = rest.find("<think>") {
        let Some(close) = rest[open..].find("</think>") else { break };
        out.push_str(&rest[..open]);
        rest = rest[open + close + "</think>".len()..].trim_start_matches('\n');
    }
    out.push_str(rest);
    out
}

/// The model's own template, compiled — when, and only when, llama.cpp's
/// built-in rendition of it differs from what the template itself produces.
/// Decided once per template (jinja.rs has the reasoning). `CHATY_JINJA=0`
/// turns the whole thing off, `=1` uses the template for every model that has
/// one — both for comparing.
fn jinja_template(model: &LlamaModel) -> Option<std::sync::Arc<super::jinja::Compiled>> {
    let mode = std::env::var("CHATY_JINJA").ok();
    if mode.as_deref() == Some("0") {
        return None;
    }
    let src = model.meta_val_str("tokenizer.chat_template").ok().filter(|t| !t.trim().is_empty())?;
    let bos = special_text(model, model.vocab().bos());
    let eos = special_text(model, model.vocab().eos());
    let key = super::jinja::key_of(&src, &bos, &eos);
    if let Some(d) = super::jinja::decided(key) {
        return d;
    }
    let choice = decide_jinja(model, &src, &bos, &eos, mode.as_deref() == Some("1"));
    super::jinja::decide(key, choice.clone());
    choice
}

fn decide_jinja(
    model: &LlamaModel,
    src: &str,
    bos: &str,
    eos: &str,
    force: bool,
) -> Option<std::sync::Arc<super::jinja::Compiled>> {
    let compiled = match super::jinja::Compiled::new(src, bos, eos) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("[llama] chat template kept on the built-in rendition: {e}");
            return None;
        }
    };
    let role = |r: &str| match r {
        "system" => Role::System,
        "assistant" => Role::Assistant,
        _ => Role::User,
    };
    let mut compared = false;
    let mut differs: Option<String> = None;
    for probe in super::jinja::probes() {
        let turns: Vec<super::jinja::Turn> =
            probe.iter().map(|(r, c)| super::jinja::Turn { role: r, content: c, reasoning: None }).collect();
        // A template that refuses the conversation (no system role, say)
        // cannot be compared on it — the other probe still can.
        let Ok(own) = compiled.render(&turns, false) else { continue };
        let msgs: Vec<ChatMessage> = probe
            .iter()
            .map(|(r, c)| ChatMessage { role: role(r), content: c.to_string(), images: vec![], reasoning_content: None })
            .collect();
        compared = true;
        let Ok(built_in) = render_builtin(model, &msgs, false) else {
            differs = Some("the built-in engine cannot render it".into());
            continue;
        };
        // How reasoning is carried in HISTORY is the engine's call, not the
        // template's to impose here: it is what keeps a conversation's prompt
        // an append of the last one (think-off prefixes, reasoning left
        // inline). A template that writes an empty think block into past
        // turns is not rendered wrongly by the built-in engine on that account.
        let (own, built_in) = (without_think_blocks(&own), without_think_blocks(&built_in));
        let (a, b) = (tokenize_prompt(model, &own).ok()?, tokenize_prompt(model, &built_in).ok()?);
        if a != b {
            let at = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
            let show = |t: &[LlamaToken]| {
                let bytes: Vec<u8> = t.iter().skip(at).take(8).flat_map(|&x| piece_bytes(model, x)).collect();
                String::from_utf8_lossy(&bytes).replace('\n', "\\n")
            };
            differs = Some(format!("token {at}: template {:?} vs built-in {:?}", show(&a), show(&b)));
        }
    }
    if force || (compared && differs.is_some()) {
        eprintln!(
            "[llama] chat template: rendering the model's own Jinja — {}",
            differs.as_deref().unwrap_or("forced by CHATY_JINJA=1")
        );
        Some(std::sync::Arc::new(compiled))
    } else {
        None
    }
}

/// Render the chat for the model:
/// 0. Muse-Glimmer's format, natively (its template is not Jinja-renderable
///    by either engine);
/// 1. the model's own Jinja template, when llama.cpp's rendition of it was
///    shown to differ (jinja.rs);
/// 2. otherwise llama.cpp's built-in engine — see `render_builtin` for its
///    fallback chain (system folded into the user turn, built-in templates
///    for the architecture).
fn render_chat(model: &LlamaModel, messages: &[ChatMessage], add_ass: bool) -> Result<String> {
    render_chat_with(model, messages, add_ass, super::jinja::Kwargs::default())
}

/// `render_chat` with the thinking request passed on to templates that read
/// `enable_thinking` (only the model's own template, rendered as Jinja, can).
fn render_chat_with(
    model: &LlamaModel,
    messages: &[ChatMessage],
    add_ass: bool,
    kw: super::jinja::Kwargs,
) -> Result<String> {
    // ATEM has no thinking-off branch — the rung ladder is the control — so
    // `think` never reaches this renderer, which is why it can live here rather
    // than beside the Gemma 4 one. Every caller needs it, the load-time probes
    // included: a probe that measured the ChatML fallback would decide how to
    // store turns for a protocol the model does not speak.
    if is_muse_glimmer(model) {
        return Ok(if is_muse_glimmer_15(model) {
            render_muse_glimmer_15(messages, add_ass)
        } else {
            render_muse_glimmer(messages, add_ass)
        });
    }
    // Gemma 4 is rendered natively for generation (build_prompt_pair), and the
    // load-time probes have to see the same format: through here they used to
    // measure llama.cpp's built-in "gemma" template, which is Gemma 3's
    // `<start_of_turn>` protocol, and decide how to store turns for a format
    // the model is never sent.
    if is_gemma4(model) {
        return Ok(render_gemma4(messages, None, add_ass));
    }

    // The model's own template, where llama.cpp's built-in rendition of it
    // was shown not to be what the model was trained on (see jinja.rs).
    if let Some(j) = jinja_template(model) {
        let render = |messages: &[ChatMessage]| {
            let turns: Vec<super::jinja::Turn> = messages
                .iter()
                .map(|m| super::jinja::Turn {
                    role: role_str(&m.role),
                    content: &m.content,
                    reasoning: m.reasoning_content.as_deref(),
                })
                .collect();
            j.render_with(&turns, add_ass, kw)
        };
        match render(messages) {
            Ok(p) => return Ok(p),
            Err(e) => {
                if let Some(Ok(p)) = joined_users(messages).map(|m| render(&m)) {
                    return Ok(p);
                }
                eprintln!("[llama] chat template did not render this conversation ({e}); using the built-in rendition");
            }
        }
    }
    render_builtin(model, messages, add_ass)
}

/// The messages with user turns that follow one another made one, or none
/// when none do: a reply stopped before its first word is not kept, so the
/// question after it follows the one before, and a template that takes turns
/// by turns only refuses that.
fn joined_users(messages: &[ChatMessage]) -> Option<Vec<ChatMessage>> {
    let mut out: Vec<ChatMessage> = Vec::with_capacity(messages.len());
    for m in messages {
        match out.last_mut() {
            Some(last) if matches!((&last.role, &m.role), (Role::User, Role::User)) => {
                last.content = format!("{}\n\n{}", last.content, m.content);
                last.images.extend(m.images.iter().cloned());
            }
            _ => out.push(m.clone()),
        }
    }
    (out.len() < messages.len()).then_some(out)
}

/// llama.cpp's own rendering of the chat — the embedded template as its
/// built-in engine understands it, then the fallbacks. Kept for every model
/// whose template it renders faithfully.
fn render_builtin(model: &LlamaModel, messages: &[ChatMessage], add_ass: bool) -> Result<String> {
    fn to_chat(msgs: &[ChatMessage]) -> Result<Vec<LlamaChatMessage>> {
        msgs.iter()
            .map(|m| LlamaChatMessage::new(role_str(&m.role).to_string(), m.content.clone()))
            .collect::<std::result::Result<_, _>>()
            .context(trf!("消息内容无效", "invalid message content"))
    }

    let chat = to_chat(messages)?;
    let folded = fold_system(messages);
    let folded_chat = to_chat(&folded)?;

    // Why the embedded template was rejected, kept for the fallback message
    // below: falling back silently turns a template this llama.cpp cannot parse
    // into a model that quietly speaks the wrong protocol.
    let rejected: String;
    if let Ok(t) = model.chat_template(None) {
        match model.apply_chat_template(&t, &chat, add_ass) {
            Ok(p) => return Ok(p),
            Err(e) => rejected = e.to_string(),
        }
        if let Ok(p) = model.apply_chat_template(&t, &folded_chat, add_ass) {
            eprintln!("chat template rejected the system role; folded it into the user turn");
            return Ok(p);
        }
    } else {
        rejected = "the model embeds no chat template".to_string();
    }

    let arch = model
        .meta_val_str("general.architecture")
        .unwrap_or_default()
        .to_lowercase();
    for name in builtin_template_candidates(&arch) {
        if let Ok(t) = LlamaChatTemplate::new(name) {
            if let Ok(p) = model.apply_chat_template(&t, &folded_chat, add_ass) {
                eprintln!(
                    "embedded chat template unusable; using built-in '{name}' (arch: {arch}): {rejected}"
                );
                return Ok(p);
            }
        }
    }
    bail!(trf!(
        "没有可用的对话模板(架构:{arch})",
        "no usable chat template (arch: {arch})"
    ))
}

/// Merge any system messages into the first user turn (for templates that
/// reject the system role). Returns the messages unchanged if there are none.
fn fold_system(messages: &[ChatMessage]) -> Vec<ChatMessage> {
    let sys: Vec<&str> = messages
        .iter()
        .filter(|m| matches!(m.role, Role::System))
        .map(|m| m.content.as_str())
        .collect();
    if sys.is_empty() {
        return messages.to_vec();
    }
    let sys_text = sys.join("\n\n");
    let mut out = Vec::with_capacity(messages.len());
    let mut injected = false;
    for m in messages {
        match m.role {
            Role::System => {}
            Role::User if !injected => {
                injected = true;
                out.push(ChatMessage { images: Vec::new(),
                    role: Role::User,
                    content: format!("{sys_text}\n\n{}", m.content),
                    reasoning_content: None,
                });
            }
            _ => out.push(m.clone()),
        }
    }
    if !injected {
        out.insert(
            0,
            ChatMessage {
                images: Vec::new(),
                role: Role::User,
                content: sys_text,
                reasoning_content: None,
            },
        );
    }
    out
}

/// llama.cpp built-in template names worth trying for an architecture, in
/// order. These are the stable wire formats; "chatml" is the universal layout
/// most instruction-tuned models tolerate.
fn builtin_template_candidates(arch: &str) -> &'static [&'static str] {
    if arch.starts_with("gemma") {
        &["gemma", "chatml"]
    } else if arch.starts_with("llama") {
        &["llama3", "chatml"]
    } else if arch.starts_with("mistral") {
        &["mistral-v7", "chatml"]
    } else if arch.starts_with("phi") {
        &["phi4", "chatml"]
    } else {
        &["chatml"]
    }
}

fn role_str(role: &Role) -> &'static str {
    match role {
        Role::System => "system",
        Role::User => "user",
        Role::Assistant => "assistant",
        Role::Tool => "tool",
    }
}

/// Raw bytes of a token's piece, handling pieces longer than the initial
/// buffer.
///
/// `special = true`: a control token renders as its literal text rather than as
/// nothing. This used to be `false`, which quietly deleted information the rest
/// of Chaty needs. A turn's streamed text is what the NEXT turn's prompt is
/// rebuilt from, so a token whose piece renders empty is a token the next
/// prompt cannot reproduce, and the KV prefix diverges at exactly that
/// position — every later turn paid a full prefill. Worse, LFM2 emits its tool
/// calls as `<|tool_call_start|>[read_file(path='x')]<|tool_call_end|>` no
/// matter what format the system prompt asks for: with the markers deleted the
/// text read as ordinary prose and the tool call never fired at all.
///
/// The MLX engine has always kept them (swift-transformers decodes with
/// `skipSpecialTokens: false`), and the front end already normalises such
/// markers away for display in `normalizeChannels` — this restores the same
/// contract on the GGUF side: the engine streams what the model actually
/// produced, and the front end decides what a person sees.
///
/// End-of-generation tokens never reach here — the sampling loop breaks on
/// `is_eog_token` first.
fn piece_bytes(model: &LlamaModel, token: LlamaToken) -> Vec<u8> {
    model.vocab().token_to_piece(token, true, None)
}

/// How many of `new`'s tokens spell exactly the bytes `held` spells, ending on
/// a token boundary of both — so `held` can stand in for them. None when the
/// text differs, when the boundaries never line up at `held`'s end, or when
/// nothing of `new` would be left over to decode.
fn respelled_len(
    held: &[LlamaToken],
    new: &[LlamaToken],
    piece: impl Fn(LlamaToken) -> Vec<u8>,
) -> Option<usize> {
    let want: Vec<u8> = held.iter().flat_map(|&t| piece(t)).collect();
    let mut got: Vec<u8> = Vec::with_capacity(want.len());
    for (i, &t) in new.iter().enumerate() {
        if got.len() == want.len() {
            return (!want.is_empty()).then_some(i);
        }
        got.extend(piece(t));
        if got.len() > want.len() || want[..got.len()] != got[..] {
            return None;
        }
    }
    None
}

#[cfg(test)]
mod respell_tests {
    use super::*;

    fn pieces(t: LlamaToken) -> Vec<u8> {
        match t.0 {
            1 => b"ab".to_vec(),
            2 => b"a".to_vec(),
            3 => b"b".to_vec(),
            4 => b"c".to_vec(),
            5 => b"bc".to_vec(),
            6 => b"<|im_end|>".to_vec(),
            _ => Vec::new(),
        }
    }
    fn ids(v: &[i32]) -> Vec<LlamaToken> {
        v.iter().map(|&i| LlamaToken::new(i)).collect()
    }

    #[test]
    fn the_same_text_split_differently_is_kept_as_the_model_wrote_it() {
        // The model generated "a"+"b"; re-encoding the stored turn gives "ab".
        assert_eq!(respelled_len(&ids(&[2, 3]), &ids(&[1, 4, 6]), pieces), Some(1));
    }

    #[test]
    fn different_text_is_not_papered_over() {
        assert_eq!(respelled_len(&ids(&[2, 4]), &ids(&[1, 4]), pieces), None);
    }

    #[test]
    fn a_token_straddling_the_end_of_the_cache_cannot_be_split() {
        // "a"+"bc": the cache's "ab" ends inside the second token.
        assert_eq!(respelled_len(&ids(&[2, 3]), &ids(&[2, 5, 6]), pieces), None);
    }

    #[test]
    fn something_must_be_left_to_decode() {
        assert_eq!(respelled_len(&ids(&[2, 3]), &ids(&[1]), pieces), None);
    }
}

/// Heuristic: does this llama.cpp error look like an out-of-memory failure?
fn is_oom(msg: &str) -> bool {
    let m = msg.to_lowercase();
    [
        "out of memory",
        "outofmemory",
        "out of device memory",
        "failed to allocate",
        "cannot allocate",
        "unable to allocate",
        "insufficient memory",
        "bad_alloc",
        "vk_error_out_of",
        "erroroutofdevicememory",
        "ggml_vk_create_buffer",
        "alloc_buffer",
    ]
    .iter()
    .any(|k| m.contains(k))
}

/// Next-lower GPU layer count when an attempt OOMs (halve, then drop to CPU).
fn backoff_layers(layers: i32) -> i32 {
    if layers > 8 {
        layers / 2
    } else {
        0
    }
}

/// Resolve the context window to load with. Honours a user preference (clamped to
/// the model's trained length and never below 512); otherwise asks for the
/// model's full trained length, which `fit_n_ctx` then fits to the memory there
/// is — the meaningful "auto".
fn clamp_n_ctx(trained: u32, pref: Option<u32>) -> u32 {
    let ceiling = trained.max(512);
    match pref {
        Some(n) if n > 0 => n.clamp(512, ceiling),
        _ => ceiling,
    }
}

/// The context an automatic load gets on the CPU, and the least it gets on a
/// GPU: what every Windows and Linux load had before it was measured.
const AUTO_N_CTX: u32 = 8192;

/// The context window a load opens with, from what `clamp_n_ctx` asked for.
///
/// macOS fits it to unified memory (`mem_safe_n_ctx`). Elsewhere a context the
/// user set is kept, and an automatic one is 8192 unless the card holds the
/// whole model with room to spare: then it is as long as half of what the card
/// has free once the weights are in holds (2 GiB kept free at the least), up
/// to the trained length.
///
/// It used to take all of what was free but a sixth, or 1.5 GiB — and a card
/// that full is one program's memory away from the driver resetting it: a
/// black screen in the middle of a chat, the model gone (issue #25). And a
/// model only partly on the card got a context sized to the card's leftover
/// and to RAM — so a load the crash guard had just cut to half its layers
/// asked for *more* context than the one that crashed, and crashed again. A
/// model the card does not hold whole is short of memory already, whoever
/// decided it: 8192, as it always was.
///
/// `known` is the automatic context this model settled on here last time
/// (`autoctx`), and the load starts from it rather than measuring again.
/// What memory is free today is checked all the same, on every platform: a
/// card may have another program on it, and a Mac may have less to give than
/// its working set says. A context it cannot hold today is shorter for this
/// load only.
///
/// Returns the context, and what an automatic one is on a usual day here —
/// the working-set fit (macOS) or the known one, which today's memory does not
/// change; `None` when the context is not an automatic fit at all.
fn fit_n_ctx(model: &LlamaModel, path: &Path, wanted: u32, auto: bool, gpu_layers: i32, known: Option<u32>) -> (u32, Option<u32>) {
    #[cfg(target_os = "macos")]
    {
        let _ = gpu_layers;
        if !auto {
            return (mem_safe_n_ctx(model, path, wanted), None);
        }
        let base = match known {
            Some(k) => wanted.min(k),
            None => mem_safe_n_ctx(model, path, wanted),
        };
        let today = free_today_n_ctx(model, path, base);
        eprintln!(
            "[llama] auto context {today} (trained {wanted}; {}{})",
            if known.is_some() { "as this model held here last time" } else { "fitted to the working set" },
            if today < base { format!("; memory free today holds {today} of its {base}") } else { String::new() }
        );
        (today, Some(base))
    }
    #[cfg(not(target_os = "macos"))]
    {
        if !auto {
            return (wanted, None);
        }
        let n_layer = model.n_layer().max(1);
        // Every block on the GPU (llama.cpp offloads the last `gpu_layers` of
        // them, the output layer only past n_layer — the panel shows a model
        // without it there as all of its layers, and it is).
        if gpu_layers < n_layer as i32 {
            return (wanted.min(AUTO_N_CTX), None);
        }
        let kv = kv_bytes_per_token(model, path);
        // What the card has free; where that cannot be read, its size less
        // the weights.
        let free_vram = crate::gpu::gpu_free_mb()
            .map(|mb| mb * 1024 * 1024)
            .or_else(|| crate::gpu::detect_gpu().map(|g| (g.vram_mb * 1024 * 1024).saturating_sub(gpu_weights(model, path))))
            .unwrap_or(0);
        let fit = ctx_for_free_vram(wanted, kv, free_vram);
        let base = known.map_or(fit, |k| wanted.min(k));
        let n_ctx = base.min(fit);
        eprintln!(
            "[llama] auto context {n_ctx} (trained {wanted}; KV {} KiB/token; {} MiB free on the GPU{})",
            kv / 1024,
            free_vram / (1024 * 1024),
            match known {
                Some(_) if n_ctx < base => format!("; the {base} it held here last time has no room today"),
                Some(_) => ", as this model held here last time".to_string(),
                None => String::new(),
            }
        );
        (n_ctx, Some(base))
    }
}

/// The context the memory free right now holds, up to `n_ctx`: what macOS
/// can hand out without paging (`reclaimable_memory`, read with the weights
/// already in), less the 2 GiB `mem_safe_n_ctx` keeps for compute buffers,
/// the app and the system, at the KV cache's cost per token — in steps of 256,
/// 2048 at the least, as that one.
#[cfg(target_os = "macos")]
fn free_today_n_ctx(model: &LlamaModel, path: &Path, n_ctx: u32) -> u32 {
    let per_tok = kv_bytes_per_token(model, path);
    match crate::gpu::reclaimable_memory() {
        Some(free) if per_tok > 0 => today_ctx(n_ctx, free, per_tok),
        _ => n_ctx,
    }
}

/// `n_ctx` while its KV cache at `per_tok` bytes fits in the `free` bytes,
/// else what they hold beside the headroom (`free_ctx`). The headroom is kept
/// when there is cutting to do, not taken off a context that fits: free memory
/// moves a little from one load to the next, and a context that moved with it
/// would be a little shorter, and said so, every time.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn today_ctx(n_ctx: u32, free: u64, per_tok: u64) -> u32 {
    if u64::from(n_ctx).saturating_mul(per_tok) <= free {
        n_ctx
    } else {
        n_ctx.min(free_ctx(free, per_tok))
    }
}

/// Tokens of KV cache at `per_tok` bytes that `free` bytes hold beside 2 GiB
/// of headroom, in steps of 256, 2048 at the least.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn free_ctx(free: u64, per_tok: u64) -> u32 {
    let room = free.saturating_sub(2u64 << 30);
    ((room / per_tok.max(1)).min(u32::MAX as u64) as u32 / 256 * 256).max(2048)
}

/// What an automatic load keeps for the next one (`autoctx`); `None` leaves
/// the entry as it was.
///
/// The usual day's context (`base` from `fit_n_ctx`) — unless one failed to
/// allocate: then the context that did, with the whole model on the GPU, or
/// the shortest that was tried that way before layers came off it. `None`
/// for a context the user set, and for one that was the CPU's 8192 rather
/// than a fit.
fn ctx_fit(auto: bool, n_ctx: u32, whole: bool, ctx_cap: u32, base: Option<u32>) -> Option<u32> {
    if !auto {
        return None;
    }
    if ctx_cap < u32::MAX {
        return Some(if whole { n_ctx } else { ctx_cap });
    }
    base
}

/// How many tokens of KV cache, at `kv` bytes a token, go in half of
/// `free_vram` — the other half, 2 GiB at least, stays free for the compute
/// buffers, the desktop and every other program on the card — between 8192
/// (or the trained length, if shorter) and the trained length, in steps of
/// 1024.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn ctx_for_free_vram(trained: u32, kv: u64, free_vram: u64) -> u32 {
    const GIB: u64 = 1024 * 1024 * 1024;
    let floor = AUTO_N_CTX.min(trained);
    if kv == 0 {
        return floor;
    }
    let spare = free_vram.saturating_sub((free_vram / 2).max(2 * GIB));
    let tokens = (spare / kv).min(trained as u64) as u32 / 1024 * 1024;
    tokens.clamp(floor, trained.max(floor))
}

/// Bytes of KV cache each context token costs (K + V, f16), from the model's
/// metadata — its arrays read from the file at `path`, since llama.cpp keeps
/// none of them. 0 if the metadata is missing.
fn kv_bytes_per_token(model: &LlamaModel, path: &Path) -> u64 {
    let arch = model.meta_val_str("general.architecture").unwrap_or_default();
    let arrays = super::gguf::read_number_arrays(
        path,
        &["attention.head_count", "attention.head_count_kv", "attention.recurrent_layers", "attention.sliding_window_pattern", "attention.compress_ratios"]
            .map(|k| format!("{arch}.{k}")),
    );
    // A looped model's lists name its physical layers; llama.cpp gives every
    // pass through the loop a layer — and a cache — of its own, laid out as
    // the physical layers and then each repeat of the loop's block.
    let looped = |k: &str| model.meta_val_str(&format!("{arch}.loop.{k}")).ok().and_then(|v| v.trim().parse::<usize>().ok());
    let lp = match (looped("start"), looped("end")) {
        (Some(s), Some(e)) if s < e => Some((s, e)),
        _ => None,
    };
    kv_bytes_from_meta(model.n_layer(), model.n_embd().max(0) as u32, |key| {
        let key = format!("{arch}.{key}");
        let v = model.meta_val_str(&key).ok().or_else(|| arrays.get(&key).cloned())?;
        Some(match lp {
            Some((start, end)) => looped_list(&v, model.n_layer() as usize, start, end),
            None => v,
        })
    })
}

/// A per-layer list `v` ("[a, b, …]") of a looped model's physical layers,
/// stretched over the `n` layers llama.cpp makes of them: the physical ones,
/// then each further pass through layers `start..end` again. Anything that is
/// not a list, or already as long, is as it was.
fn looped_list(v: &str, n: usize, start: usize, end: usize) -> String {
    let Some(inner) = v.trim().strip_prefix('[').and_then(|x| x.strip_suffix(']')) else { return v.to_string() };
    let items: Vec<&str> = inner.split(',').map(str::trim).collect();
    let phys = items.len();
    if phys >= n || end > phys {
        return v.to_string();
    }
    let all: Vec<&str> = (0..n).map(|il| if il < phys { items[il] } else { items[start + (il - phys) % (end - start)] }).collect();
    format!("[{}]", all.join(", "))
}

/// The KV cache a context token costs, counted the way llama.cpp lays it out:
/// only the layers that keep one — not a hybrid model's recurrent layers
/// (Qwen3.5/3.6: three in four), not layers with no KV heads (LFM's
/// convolutions) — each at its own KV heads times the K and V head sizes,
/// which need not be n_embd / n_head (Qwen3.5: 256, not 160), nor the same on
/// sliding-window layers (Gemma 4: 64 there, 128 elsewhere); not the last
/// layers of a model that shares their cache with earlier ones (Gemma 4's
/// `shared_kv_layers`). Sliding-window layers count in full: llama.cpp gives
/// them a full-size cache by default. A sparse-attention indexer's key cache
/// counts with its layer (Qwen4: 5 KiB a token beside 20 of KV — left out,
/// the 48 GB Mac's automatic context did not allocate and was halved).
/// Counting every layer at n_embd / n_head made Qwen3.5's cache 2.5 times what
/// it is and LFM3's 9 times, and an automatic context that much shorter than
/// the memory held. Checked against llama.cpp's own allocation on real files
/// (`kv_estimate_matches_llama`).
///
/// What the metadata does not say is counted as a full cache — too much, never
/// too little. `meta` reads `{arch}.{key}`; llama.cpp writes arrays "[0, 4, …]".
fn kv_bytes_from_meta(n_layer: u32, n_embd: u32, meta: impl Fn(&str) -> Option<String>) -> u64 {
    let n = n_layer as usize;
    if n == 0 {
        return 0;
    }
    // One value per layer, from a list or a single number for all of them.
    let per_layer = |key: &str| -> Option<Vec<String>> {
        let v = meta(key)?;
        let v = v.trim();
        let items: Vec<String> = match v.strip_prefix('[').and_then(|x| x.strip_suffix(']')) {
            Some(inner) => inner.split(',').map(|x| x.trim().to_string()).collect(),
            None => vec![v.to_string(); n],
        };
        // Lists may run past the trunk (an MTP head's layers): those are not
        // the context's.
        (items.len() >= n).then(|| items[..n].to_vec())
    };
    let nums = |key: &str| -> Option<Vec<u64>> {
        per_layer(key)?.iter().map(|x| x.parse::<u64>().ok()).collect()
    };
    let flags = |key: &str| -> Option<Vec<bool>> {
        per_layer(key)?
            .iter()
            .map(|x| match x.as_str() {
                "true" | "1" => Some(true),
                "false" | "0" => Some(false),
                _ => None,
            })
            .collect()
    };
    let scalar = |key: &str| meta(key).and_then(|v| v.trim().parse::<u64>().ok());

    let heads = nums("attention.head_count").unwrap_or_else(|| vec![1; n]);
    let kv_heads = nums("attention.head_count_kv").unwrap_or_else(|| heads.clone());
    let head = heads.iter().copied().max().unwrap_or(1).max(1);
    let k_len = scalar("attention.key_length").unwrap_or(n_embd as u64 / head);
    let v_len = scalar("attention.value_length").unwrap_or(k_len);
    // Recurrent layers: said outright, or every layer but each interval's last.
    let recurrent = flags("attention.recurrent_layers").or_else(|| {
        let every = scalar("full_attention_interval").filter(|&i| i > 1)?;
        Some((0..n).map(|i| !(i as u64 + 1).is_multiple_of(every)).collect())
    });
    // Sliding-window layers may have heads of their own size.
    let sliding = flags("attention.sliding_window_pattern").filter(|_| scalar("attention.sliding_window").is_some_and(|w| w > 0));
    let k_swa = scalar("attention.key_length_swa").unwrap_or(k_len);
    let v_swa = scalar("attention.value_length_swa").unwrap_or(v_len);
    // The last layers may read an earlier layer's cache instead of their own.
    let own_kv = n - (scalar("attention.shared_kv_layers").unwrap_or(0) as usize).min(n);
    // Sparse attention's indexer (Qwen4's) caches keys of its own on each
    // attention layer: one head of its key length, and the pooled key beside
    // it where the layers pool blocks of tokens (`compress_ratios`).
    let pooled = nums("attention.compress_ratios").is_some_and(|r| r.iter().any(|&x| x > 0));
    let indexer = scalar("attention.indexer.key_length").unwrap_or(0) * if pooled { 2 } else { 1 };

    (0..own_kv)
        .filter(|&i| !recurrent.as_ref().is_some_and(|r| r[i]))
        .map(|i| {
            let (k, v) = if sliding.as_ref().is_some_and(|s| s[i]) { (k_swa, v_swa) } else { (k_len, v_len) };
            (kv_heads[i] * (k + v) + indexer) * 2 /* f16 bytes */
        })
        .sum()
}

/// The weights that sit on the GPU — in a Mac's working set — with every
/// layer offloaded: all of the model's but its per-layer embedding tables,
/// which llama.cpp keeps on the CPU and reads from the mapped file a row per
/// token (`gguf::per_layer_table_bytes`), and the vision encoder paired with
/// it (`find_mmproj`), which goes on the GPU beside them. Qwen4's 11.5 GB
/// n-gram table counted in, a 48 GB Mac's automatic context was 88832 tokens
/// of the 486144 it holds; its 0.9 GB encoder left out, the context fitted
/// did not allocate, and was halved.
fn gpu_weights(model: &LlamaModel, path: &Path) -> u64 {
    let encoder = path
        .to_str()
        .and_then(find_mmproj)
        .and_then(|p| std::fs::metadata(p).ok())
        .map_or(0, |m| m.len());
    model.size().saturating_sub(super::gguf::per_layer_table_bytes(path)) + encoder
}

/// Cap the context length so weights + KV cache fit in the memory budget.
///
/// On unified memory (Apple Silicon) an oversized KV cache does NOT fail fast —
/// the allocation succeeds, the machine swaps, and the system freezes. The OOM
/// back-off never fires, so we must clamp *proactively* here. On discrete GPUs
/// allocations fail fast and the existing back-off handles it, so this is a
/// no-op off macOS.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn mem_safe_n_ctx(model: &LlamaModel, path: &Path, n_ctx: u32) -> u32 {
    #[cfg(target_os = "macos")]
    {
        let per_tok = kv_bytes_per_token(model, path);
        let Some(gpu) = crate::gpu::detect_gpu() else { return n_ctx };
        if per_tok == 0 {
            return n_ctx;
        }
        let budget = gpu.vram_mb * 1024 * 1024; // Metal working-set size
        // Headroom for compute buffers, the app, WebView and the OS.
        let headroom = 2u64 * 1024 * 1024 * 1024;
        let weights = gpu_weights(model, path);
        let avail = budget.saturating_sub(weights).saturating_sub(headroom);
        let fit = (avail / per_tok) as u32;
        // Round down to a 256 boundary; never go below a usable minimum.
        let fit = (fit / 256 * 256).max(2048);
        if fit < n_ctx {
            eprintln!(
                "clamping n_ctx {n_ctx} -> {fit} to fit unified memory \
                 (weights {} MiB + KV {} KiB/token, budget {} MiB)",
                weights / (1024 * 1024),
                per_tok / 1024,
                budget / (1024 * 1024),
            );
            return fit;
        }
        n_ctx
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (model, path);
        n_ctx
    }
}

/// Map a GGUF `general.file_type` enum to a readable quant name.
fn quant_name(ft: u32) -> &'static str {
    match ft {
        0 => "F32",
        1 => "F16",
        2 => "Q4_0",
        3 => "Q4_1",
        7 => "Q8_0",
        8 => "Q5_0",
        9 => "Q5_1",
        10 => "Q2_K",
        11 => "Q3_K_S",
        12 => "Q3_K_M",
        13 => "Q3_K_L",
        14 => "Q4_K_S",
        15 => "Q4_K_M",
        16 => "Q5_K_S",
        17 => "Q5_K_M",
        18 => "Q6_K",
        19 => "IQ2_XXS",
        20 => "IQ2_XS",
        21 => "Q2_K_S",
        22 => "IQ3_XS",
        23 => "IQ3_XXS",
        24 => "IQ1_S",
        25 => "IQ4_NL",
        26 => "IQ3_S",
        27 => "IQ3_M",
        28 => "IQ2_S",
        29 => "IQ2_M",
        30 => "IQ4_XS",
        31 => "IQ1_M",
        32 => "BF16",
        36 => "TQ1_0",
        37 => "TQ2_0",
        _ => "mixed",
    }
}

/// A thought that has to be one.
///
/// Qwen3 before 3.5 leaves its reasoning to itself, and on a long task it
/// stopped doing it in two ways. At a step whose next move was plain — the
/// tests just written, run them — it opened the thought and wrote the call
/// straight into it, nothing considered and the thought never closed: the
/// real prompts of those steps, re-sampled on six seeds, did it 6/6. Held off
/// that, it closed the thought at once instead, which is how this hybrid
/// writes its NON-thinking mode — the empty block — though reasoning was
/// asked for; every such turn in the transcript was one more step done
/// without thinking for the next to follow. So while a thought is open, the
/// token that starts a call is not on offer, and until it has said something,
/// neither is the one that ends it: 0/6 → 6/6 on those same prompts.
///
/// Nothing else changes. The reply is drawn by the same chain, from the same
/// random sequence, with those tokens' logits put out of reach — where the
/// model was not going to write one, it writes what it always would have.
struct ThoughtGuard {
    call: LlamaToken,
    open_tag: LlamaToken,
    close_tag: LlamaToken,
    open: bool,
    said: bool,
}

impl ThoughtGuard {
    fn new(model: &LlamaModel, params: &GenParams, prompt: &str) -> Option<Self> {
        let arch = model.meta_val_str("general.architecture").map(|a| a.to_lowercase()).ok()?;
        if !guards_thought(&arch, params.think) {
            return None;
        }
        let one = |text: &str| match tokenize(model, text, false).as_slice() {
            [t] => Some(*t),
            _ => None,
        };
        Some(Self {
            call: one("<tool_call>")?,
            open_tag: one("<think>")?,
            close_tag: one("</think>")?,
            open: preopened_think_tag(prompt) == Some("<think>"),
            said: false,
        })
    }

    /// The next token. Outside a thought, exactly what the engine has always
    /// done; inside one, the same chain over the same logits, less the held
    /// tokens — told of the token twice, as `sample` and the explicit accept
    /// after it always have.
    ///
    /// `also` is held the same way whatever the guard says: the think floor's
    /// close and ends of turn (see `ThinkFloor`). Empty, and the guard off,
    /// the draw is exactly the unguarded one.
    fn sample(
        guard: &Option<Self>,
        also: &[LlamaToken],
        sampler: &mut LlamaSampler,
        ctx: &LlamaContext<'_>,
        idx: i32,
    ) -> LlamaToken {
        let g = guard.as_ref().filter(|g| g.open);
        if g.is_none() && also.is_empty() {
            let t = sampler.sample(ctx, idx);
            sampler.accept(t);
            return t;
        }
        let mut candidates = ctx.token_data_array_ith(idx);
        let mut hold = |t: LlamaToken| {
            if let Some(d) = candidates.data.get_mut(t.0 as usize) {
                d.set_logit(f32::NEG_INFINITY);
            }
        };
        for &t in also {
            hold(t);
        }
        if let Some(g) = g {
            hold(g.call);
            if !g.said {
                hold(g.close_tag);
            }
        }
        candidates.apply_sampler(sampler);
        let Some(t) = candidates.selected_token() else {
            // Nothing selected — no chain this engine builds ends without a
            // pick, but should one, the unguarded draw is the safe answer.
            let t = sampler.sample(ctx, idx);
            sampler.accept(t);
            return t;
        };
        sampler.accept(t);
        sampler.accept(t);
        t
    }

    /// Every token the reply is made of, however it was drawn.
    fn saw(guard: &mut Option<Self>, model: &LlamaModel, t: LlamaToken) {
        if let Some(g) = guard.as_mut() {
            if t == g.open_tag {
                g.open = true;
                g.said = false;
            } else if t == g.close_tag {
                g.open = false;
            } else if g.open && !g.said {
                g.said = piece_bytes(model, t).iter().any(|b| !b.is_ascii_whitespace());
            }
        }
    }
}

/// Chat's think floor (Settings → Chat, experimental): until the reply has
/// run to `until` tokens, a thought it is in may not close — the token that
/// closes it in the reply's own markup is out of reach, and so is every end of
/// turn, or a model held from closing would end the reply inside its thought.
/// The close is learned from the reply itself once its thought shows (see
/// `think_closer`), and only when that close is one token: a tag spelt in
/// pieces would hold back an ordinary piece of text. A reply with no thought in
/// its first few tokens is not held at all. A Skip or the think limit still
/// closes it: their tokens are given, not drawn.
struct ThinkFloor {
    until: u32,
    close: Option<LlamaToken>,
    held: Vec<LlamaToken>,
    off: bool,
}

impl ThinkFloor {
    fn new(until: u32) -> Self {
        Self { until, close: None, held: Vec::new(), off: until == 0 }
    }

    /// The tokens out of reach for the next draw. `full`: the window is three
    /// quarters full — the answer needs the rest, and the floor lets go.
    fn holds(
        &mut self,
        model: &LlamaModel,
        shown: impl FnOnce() -> String,
        n_decoded: u32,
        full: bool,
        ends: &[LlamaToken],
    ) -> &[LlamaToken] {
        if self.off || n_decoded >= self.until || full {
            self.off = true;
            return &[];
        }
        if self.close.is_none() {
            let Some(closer) = super::think_closer(&shown()) else {
                // A thought begins the reply or not at all.
                if n_decoded >= 8 {
                    self.off = true;
                }
                return &[];
            };
            let tag = closer.trim_start();
            let ids = tokenize(model, tag, false);
            let whole = ids.first().is_some_and(|&t| {
                let piece = String::from_utf8_lossy(&piece_bytes(model, t)).into_owned();
                piece.len() > 2 && tag.starts_with(piece.as_str()) && piece.starts_with('<') && piece.ends_with('>')
            });
            if !whole {
                self.off = true;
                return &[];
            }
            self.close = ids.first().copied();
            self.held = std::iter::once(ids[0])
                .chain((0..model.n_vocab()).map(LlamaToken).filter(|&t| model.vocab().is_eog(t)))
                .chain(ends.iter().copied())
                .collect();
        }
        &self.held
    }

    /// Every token the reply is made of: once its thought closes — given by a
    /// Skip or the limit — there is nothing left to hold.
    fn saw(&mut self, t: LlamaToken) {
        if self.close == Some(t) {
            self.off = true;
        }
    }

    fn holding(&self) -> bool {
        !self.off
    }
}

/// Which replies get the guard: Qwen3 before 3.5, reasoning not switched off.
/// Every later Qwen, and every other family, samples exactly as before.
fn guards_thought(arch_lc: &str, think: Option<bool>) -> bool {
    is_think_paradigm_arch(arch_lc) && !is_qwen3_5_plus_arch(arch_lc) && think != Some(false)
}

fn build_sampler(model: &LlamaModel, params: &GenParams) -> LlamaSampler {
    let seed = params.seed.map_or(0xFFFF_FFFF, |s| s as u32);
    // Repetition penalty applies to greedy and sampled decoding alike.
    let repeat = if params.repeat_penalty > 0.0 {
        params.repeat_penalty
    } else {
        1.0
    };
    // `penalties` takes the vocabulary size ahead of the window; the four
    // penalty values that follow are unchanged.
    let penalties = LlamaSampler::penalties(model.n_vocab(), 64, repeat, 0.0, 0.0);
    if params.temperature <= 0.0 {
        LlamaSampler::chain_simple([penalties, LlamaSampler::greedy()])
    } else {
        let top_k = if params.top_k == 0 {
            -1
        } else {
            params.top_k as i32
        };
        LlamaSampler::chain_simple([
            penalties,
            LlamaSampler::top_k(top_k),
            LlamaSampler::top_p(params.top_p, 1),
            LlamaSampler::min_p(params.min_p.max(0.0), 1),
            LlamaSampler::temp(params.temperature),
            LlamaSampler::dist(seed),
        ])
    }
}

#[cfg(test)]
mod tests {

    /// A refused guess ends the run on the model's own draw, and nothing is
    /// drawn after it; only a run whose every guess held gets the next token.
    #[test]
    fn a_refused_guess_ends_the_run_on_the_models_draw() {
        let run = |drafts: &[i32], draws: &[i32]| {
            let mut calls = 0;
            let ids = super::verify_run(drafts, |i| {
                calls += 1;
                draws[i]
            });
            (ids, calls)
        };
        // One guess, refused: the model's token alone — not one more after it.
        assert_eq!(run(&[5], &[7, 9]), (vec![7], 1));
        // One guess, held: the guess and the token after it.
        assert_eq!(run(&[5], &[5, 9]), (vec![5, 9], 2));
        // Refused at the last of several, then at the first.
        assert_eq!(run(&[5, 6], &[5, 8, 9]), (vec![5, 8], 2));
        assert_eq!(run(&[5, 6], &[4, 6, 9]), (vec![4], 1));
        // All held.
        assert_eq!(run(&[5, 6], &[5, 6, 9]), (vec![5, 6, 9], 3));
    }

    /// A GGUF with reasoning effort steering vectors is told by its own
    /// `<arch>.reasoning_effort.names`; one without, or whose key belongs to
    /// another architecture, is not.
    #[test]
    fn a_steered_gguf_is_told_by_its_effort_names() {
        use super::super::gguf::tests::gguf_bytes;
        let dir = std::env::temp_dir().join(format!("chaty-steered-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = |name: &str, kv: &[(&str, &str)]| {
            let p = dir.join(name);
            std::fs::write(&p, gguf_bytes(kv, &[("blk.0.ffn_effort_steer", &[8])])).unwrap();
            p
        };
        let steered = file("a.gguf", &[("general.architecture", "raon1"), ("raon1.reasoning_effort.names", "low")]);
        let plain = file("b.gguf", &[("general.architecture", "raon1"), ("raon1.context_length", "8192")]);
        let other = file("c.gguf", &[("general.architecture", "qwen35"), ("raon1.reasoning_effort.names", "low")]);
        assert_eq!(super::steered_arch(&steered).as_deref(), Some("raon1"));
        assert_eq!(super::steered_arch(&plain), None);
        assert_eq!(super::steered_arch(&other), None);
        assert_eq!(super::steered_arch(&dir.join("missing.gguf")), None);
        // This build's bindings carry the steering the bundled engine needs.
        assert!(llama_cpp_sys_2::REASONING_EFFORT);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// An automatic context: the KV cache half of what the card has free
    /// holds once the weights are in, 2 GiB kept free at the least, in 1024
    /// steps, between 8192 and the trained length.
    #[test]
    fn an_automatic_context_takes_half_of_what_the_card_has_free() {
        const GIB: u64 = 1024 * 1024 * 1024;
        const KIB: u64 = 1024;
        // Qwen3-8B-like, 144 KiB a token, 16 GiB free: 8 of them.
        let per = 144 * KIB;
        let got = super::ctx_for_free_vram(131_072, per, 16 * GIB);
        assert_eq!(got, 57_344);
        assert_eq!(got % 1024, 0);
        // Never past the trained length, nor under 8192.
        assert_eq!(super::ctx_for_free_vram(32_768, per, 64 * GIB), 32_768);
        // A model trained shorter than 8192 keeps its own length.
        assert_eq!(super::ctx_for_free_vram(4096, per, 2 * GIB), 4096);
        // Nothing known about the cache: the old default.
        assert_eq!(super::ctx_for_free_vram(131_072, 0, 64 * GIB), 8192);
        // A user's own number is the user's.
        assert_eq!(super::clamp_n_ctx(131_072, Some(20_000)), 20_000);
        assert_eq!(super::clamp_n_ctx(131_072, None), 131_072);
    }

    /// A card with little left once the weights are in stays at 8192 — what
    /// it had before, and what it runs steadily at. Issue #25: a 5.3 GB model
    /// on an 8 GB card was given all but 1.5 GiB of it, and the driver reset
    /// the card mid-chat.
    #[test]
    fn a_card_nearly_full_of_weights_keeps_the_old_context() {
        const GIB: u64 = 1024 * 1024 * 1024;
        const KIB: u64 = 1024;
        // 8 GB card, 0.6 GB of desktop, 5.3 GB of weights: 2.1 GiB free.
        assert_eq!(super::ctx_for_free_vram(262_144, 40 * KIB, 21 * GIB / 10), 8192);
        // Under 2 GiB free, nothing is spare.
        assert_eq!(super::ctx_for_free_vram(262_144, 40 * KIB, 2 * GIB), 8192);
        // 4 GiB free: 2 of them kept, 2 for the cache.
        assert_eq!(super::ctx_for_free_vram(262_144, 40 * KIB, 4 * GIB), 52_224);
        // A 12 GB card with the same model: 6 GiB free, 3 of them for the cache.
        assert_eq!(super::ctx_for_free_vram(262_144, 40 * KIB, 6 * GIB), 77_824);
    }

    /// What an automatic load keeps for the next one: the usual day's
    /// context, not today's; the one that allocated after a failure; nothing
    /// for the user's own number or for the CPU's 8192.
    #[test]
    fn a_load_keeps_the_context_of_a_usual_day() {
        // Measured (or known) 40960, loaded so: kept.
        assert_eq!(super::ctx_fit(true, 40_960, true, u32::MAX, Some(40_960)), Some(40_960));
        // Memory short today, 16384 of a usual 40960: the 40960 stays.
        assert_eq!(super::ctx_fit(true, 16_384, true, u32::MAX, Some(40_960)), Some(40_960));
        // 40960 failed to allocate and 20480 did: 20480 from now on.
        assert_eq!(super::ctx_fit(true, 20_480, true, 20_480, Some(40_960)), Some(20_480));
        // Down to 8192 and that failed too, so layers came off: start at 8192.
        assert_eq!(super::ctx_fit(true, 8192, false, 8192, None), Some(8192));
        // Part of the model on the CPU from the start: not a fit, nothing.
        assert_eq!(super::ctx_fit(true, 8192, false, u32::MAX, None), None);
        // The user's number.
        assert_eq!(super::ctx_fit(false, 20_000, true, u32::MAX, None), None);
    }

    /// What free memory holds beside 2 GiB of headroom, in 256 steps, 2048
    /// at the least.
    #[test]
    fn free_memory_holds_its_share_of_context() {
        const GIB: u64 = 1024 * 1024 * 1024;
        // 6 GiB free at 64 KiB a token: 4 GiB of cache, 65536 tokens.
        assert_eq!(super::free_ctx(6 * GIB, 64 * 1024), 65_536);
        // Less than the headroom: the floor.
        assert_eq!(super::free_ctx(GIB, 64 * 1024), 2048);
        assert_eq!(super::free_ctx(3 * GIB, 100_000) % 256, 0);
        // A context whose cache fits is left as it is, headroom or not: the
        // same model the next day, a little less free, loads the same.
        let per_tok = 144 * 1024;
        assert_eq!(super::today_ctx(222_976, 222_976 * per_tok, per_tok), 222_976);
        assert_eq!(super::today_ctx(222_976, 31 * GIB, per_tok), 222_976);
        // One that does not fit is cut, and the headroom kept.
        assert_eq!(super::today_ctx(222_976, 20 * GIB, per_tok), 131_072);
        assert_eq!(super::today_ctx(222_976, 222_976 * per_tok - 1, per_tok), super::free_ctx(222_976 * per_tok - 1, per_tok));
    }

    /// The estimate against llama.cpp's own allocation, on real files: each
    /// model in `CHATY_KV_PROBE` (paths joined by `|`) gets an 8192-token
    /// context, and llama.cpp logs the cache it made (`CHATY_LLAMA_LOG=1`).
    /// Run: CHATY_LLAMA_LOG=1 CHATY_KV_PROBE='a.gguf|b.gguf' cargo test --lib kv_estimate_matches_llama -- --ignored --nocapture --test-threads=1
    #[test]
    #[ignore]
    fn kv_estimate_matches_llama() {
        let Ok(paths) = std::env::var("CHATY_KV_PROBE") else {
            eprintln!("SKIP: set CHATY_KV_PROBE");
            return;
        };
        let backend = llama_backend().unwrap();
        for path in paths.split('|') {
            let model = LlamaModel::load_from_file(backend, path, &LlamaModelParams::default().with_n_gpu_layers(999)).expect("load");
            let per = kv_bytes_per_token(&model, Path::new(path));
            eprintln!("PROBE {} estimate {} B/token = {:.2} MiB at 8192", path.rsplit('/').next().unwrap_or(path), per, per as f64 * 8192.0 / 1048576.0);
            let ctx = model.new_context(backend, LlamaContextParams::default().with_n_ctx(NonZeroU32::new(8192))).expect("ctx");
            drop(ctx);
            drop(model);
        }
    }

    /// The KV cache a token costs, from the metadata of real GGUFs (as
    /// llama.cpp hands it out): only the layers that keep a full cache, at
    /// their own KV heads and head sizes.
    #[test]
    fn the_kv_cache_counts_only_the_layers_that_keep_one() {
        let meta = |pairs: &'static [(&'static str, &'static str)]| {
            move |k: &str| pairs.iter().find(|(key, _)| *key == k).map(|(_, v)| v.to_string())
        };
        // Qwen3-8B: every layer, 8 KV heads of 128.
        let qwen3 = meta(&[("attention.head_count", "32"), ("attention.head_count_kv", "8"), ("attention.key_length", "128"), ("attention.value_length", "128")]);
        assert_eq!(super::kv_bytes_from_meta(36, 4096, qwen3), 36 * 8 * 256 * 2);
        // Qwen3.5-4B: a full-attention layer in every four, heads of 256.
        let qwen35 = meta(&[
            ("attention.head_count", "16"),
            ("attention.head_count_kv", "4"),
            ("attention.key_length", "256"),
            ("attention.value_length", "256"),
            ("full_attention_interval", "4"),
        ]);
        assert_eq!(super::kv_bytes_from_meta(32, 2560, qwen35), 8 * 4 * 512 * 2);
        // A looped model (Inkling 2 Mini): 24 layers in the file, the 12 of
        // its loop run three times — 48 caches, sliding-window ones full size.
        let list = |x: &str| format!("[{}]", vec![x; 24].join(", "));
        let pattern = format!("[{}]", (0..24).map(|i| if i % 6 == 5 { "false" } else { "true" }).collect::<Vec<_>>().join(", "));
        let looped = |k: &str| -> Option<String> {
            let v = match k {
                "attention.head_count" => list("24"),
                "attention.head_count_kv" => list("8"),
                "attention.key_length" | "attention.value_length" | "attention.key_length_swa" | "attention.value_length_swa" => "128".into(),
                "attention.sliding_window_pattern" => pattern.clone(),
                _ => return None,
            };
            Some(super::looped_list(&v, 48, 6, 18))
        };
        assert_eq!(super::kv_bytes_from_meta(48, 2304, looped), 48 * 8 * 128 * 2 * 2, "192 KiB a token, as llama.cpp allocates");
        assert_eq!(super::looped_list("[1, 2, 3, 4]", 6, 1, 3), "[1, 2, 3, 4, 2, 3]");
        assert_eq!(super::looped_list("7", 6, 1, 3), "7");
        // LFM3-VL-2B: KV heads only on its attention layers (sliding ones too:
        // llama.cpp gives those a full-size cache).
        let lfm3 = meta(&[
            ("attention.head_count", "16"),
            ("attention.head_count_kv", "[0, 0, 4, 0, 4, 0, 4, 0, 4, 0, 4, 0, 4, 0, 4, 0, 4, 0, 4, 0, 4, 0, 4, 0]"),
            ("attention.key_length", "128"),
            ("attention.value_length", "128"),
            ("attention.sliding_window", "256"),
            ("attention.sliding_window_pattern", "[false, false, false, false, true, false, false, false, true, false, false, false, true, false, false, false, true, false, false, false, true, false, false, false]"),
        ]);
        assert_eq!(super::kv_bytes_from_meta(24, 2048, lfm3), 11 * 4 * 256 * 2);
        // Nothing but the basics: every layer, heads from n_embd / n_head.
        let plain = meta(&[("attention.head_count", "32"), ("attention.head_count_kv", "8")]);
        assert_eq!(super::kv_bytes_from_meta(32, 4096, plain), 32 * 8 * 256 * 2);
        // Gemma 4 (Gargi, 270M): one global layer in four, heads of 64 on the
        // sliding ones; with shared layers, the last ones keep no cache.
        let gemma4 = meta(&[
            ("attention.head_count", "16"),
            ("attention.head_count_kv", "4"),
            ("attention.key_length", "128"),
            ("attention.value_length", "128"),
            ("attention.key_length_swa", "64"),
            ("attention.value_length_swa", "64"),
            ("attention.sliding_window", "512"),
            ("attention.shared_kv_layers", "0"),
            ("attention.sliding_window_pattern", "[1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0]"),
        ]);
        assert_eq!(super::kv_bytes_from_meta(20, 1024, gemma4), 5 * 4 * 256 * 2 + 15 * 4 * 128 * 2);
        let shared = meta(&[("attention.head_count", "16"), ("attention.head_count_kv", "4"), ("attention.key_length", "128"), ("attention.shared_kv_layers", "8")]);
        assert_eq!(super::kv_bytes_from_meta(20, 1024, shared), 12 * 4 * 256 * 2);
        // Recurrent layers listed outright (booleans as llama.cpp's arrays read).
        let listed = meta(&[("attention.head_count", "8"), ("attention.head_count_kv", "2"), ("attention.key_length", "128"), ("attention.recurrent_layers", "[1, 1, 1, 0, 1, 1, 1, 0]")]);
        assert_eq!(super::kv_bytes_from_meta(8, 1024, listed), 2 * 2 * 256 * 2);
        // Qwen4-35B-A3B: one attention layer in four, each with QSA's indexer
        // keys beside its cache — a key of 128 and its pooled key. llama.cpp
        // made 12725 + 3181.25 MiB of them at 651520 tokens.
        let ratios = format!("[{}]", (0..41).map(|i| if i % 4 == 3 { "4" } else { "0" }).collect::<Vec<_>>().join(", "));
        let recurrent = format!("[{}]", (0..41).map(|i| if i % 4 == 3 || i == 40 { "0" } else { "1" }).collect::<Vec<_>>().join(", "));
        let qwen4 = |k: &str| -> Option<String> {
            Some(match k {
                "attention.head_count" => "16".into(),
                "attention.head_count_kv" => "2".into(),
                "attention.key_length" | "attention.value_length" => "256".into(),
                "attention.indexer.key_length" => "128".into(),
                "attention.compress_ratios" => ratios.clone(),
                "attention.recurrent_layers" => recurrent.clone(),
                _ => return None,
            })
        };
        let per = super::kv_bytes_from_meta(40, 2048, qwen4);
        assert_eq!(per, 10 * (2 * 512 + 256) * 2);
        assert_eq!(per * 651520, (12725 << 20) + (3181 << 20) + (1 << 18));
    }

    #[test]
    fn an_inkling_picture_is_a_block_of_its_own() {
        let m = "<__media__>";
        let p = "<|message_system|><|content_text|>Thinking effort level: 0.9<|end_message|><|message_user|><|content_text|><__media__>\nWhat is this?<|end_message|>";
        assert_eq!(
            super::inkling_split_media(p, m),
            "<|message_system|><|content_text|>Thinking effort level: 0.9<|end_message|><|message_user|><__media__><|end_message|><|message_user|><|content_text|>What is this?<|end_message|>"
        );
        // Two pictures, and words before them.
        let p = "<|message_user|><|content_text|>Compare <__media__>\n<__media__>\nthese.<|end_message|>";
        assert_eq!(
            super::inkling_split_media(p, m),
            "<|message_user|><|content_text|>Compare <|end_message|><|message_user|><__media__><|end_message|><|message_user|><__media__><|end_message|><|message_user|><|content_text|>these.<|end_message|>"
        );
        let plain = "<|message_user|><|content_text|>hi<|end_message|>";
        assert_eq!(super::inkling_split_media(plain, m), plain);
    }

    /// Issue #20, end to end through the real loader: a file whose weights use
    /// a quantization type this build lacks. The header is well-formed and its
    /// architecture is one llama.cpp knows — the refusal is about the tensor
    /// type, and the message has to say THAT, in llama.cpp's own terms, rather
    /// than the old guess that the architecture was unknown.
    #[test]
    fn an_unsupported_quantization_is_named_not_mistaken_for_an_architecture() {
        let mut b = Vec::new();
        b.extend_from_slice(b"GGUF");
        b.extend_from_slice(&3u32.to_le_bytes());
        b.extend_from_slice(&1u64.to_le_bytes()); // one tensor
        b.extend_from_slice(&1u64.to_le_bytes()); // one key
        let key = "general.architecture";
        b.extend_from_slice(&(key.len() as u64).to_le_bytes());
        b.extend_from_slice(key.as_bytes());
        b.extend_from_slice(&8u32.to_le_bytes());
        b.extend_from_slice(&6u64.to_le_bytes());
        b.extend_from_slice(b"qwen35");
        // Tensor info: name, n_dims, dims, type, offset.
        let name = "blk.0.attn_q.weight";
        b.extend_from_slice(&(name.len() as u64).to_le_bytes());
        b.extend_from_slice(name.as_bytes());
        b.extend_from_slice(&1u32.to_le_bytes());
        b.extend_from_slice(&32u64.to_le_bytes());
        b.extend_from_slice(&57u32.to_le_bytes()); // not a type this build has
        b.extend_from_slice(&0u64.to_le_bytes());
        let path = std::env::temp_dir().join(format!("chaty-badquant-{}.gguf", std::process::id()));
        std::fs::write(&path, &b).unwrap();

        let backend = super::llama_backend().expect("backend");
        let mark = super::super::llama_log::mark();
        let loaded = llama_cpp_2::model::LlamaModel::load_from_file(
            backend,
            &path,
            &llama_cpp_2::model::params::LlamaModelParams::default(),
        );
        assert!(loaded.is_err(), "the file must be refused");
        let said = super::super::llama_log::since(mark);
        let why = super::super::llama_log::explain_refusal(&said).expect("llama.cpp said why");
        assert!(why.contains("57"), "names the type: {why}\nlog: {said:?}");
        assert!(!why.contains("qwen35"), "not blamed on the architecture: {why}");
        std::fs::remove_file(&path).ok();
    }

    /// A GGUF the loader refuses must come back with the reason, not with
    /// llama.cpp's null pointer. The shapes that matter: a file that is not a
    /// GGUF at all, and the one the owner hit — a converter that wrote the
    /// model's NAME into `general.architecture`, leaving nothing keyed to it.
    #[test]
    fn a_refused_gguf_says_what_is_wrong_with_it() {
        use std::io::Cursor;
        fn gguf(arch: &str, extra_keys: &[&str]) -> Vec<u8> {
            let mut b = Vec::new();
            b.extend_from_slice(b"GGUF");
            b.extend_from_slice(&3u32.to_le_bytes());
            b.extend_from_slice(&0u64.to_le_bytes());
            b.extend_from_slice(&((1 + extra_keys.len()) as u64).to_le_bytes());
            let push = |b: &mut Vec<u8>, k: &str, v: &str| {
                b.extend_from_slice(&(k.len() as u64).to_le_bytes());
                b.extend_from_slice(k.as_bytes());
                b.extend_from_slice(&8u32.to_le_bytes());
                b.extend_from_slice(&(v.len() as u64).to_le_bytes());
                b.extend_from_slice(v.as_bytes());
            };
            push(&mut b, "general.architecture", arch);
            for k in extra_keys {
                push(&mut b, k, "x");
            }
            b
        }

        let msg = super::gguf_diagnosis(Cursor::new(b"NOPE....".to_vec())).unwrap();
        assert!(msg.contains("GGUF"), "{msg}");

        // The owner's file: architecture is the model's name, nothing keyed to it.
        let msg =
            super::gguf_diagnosis(Cursor::new(gguf("Qwen3-VL-2B-Thinking", &["hidden_size"])))
                .unwrap();
        assert!(msg.contains("Qwen3-VL-2B-Thinking"), "{msg}");
        assert!(msg.contains("converter") || msg.contains("转换"), "names the cause: {msg}");

        // Well-formed, but an architecture this build does not implement.
        // A well-formed header says nothing about whether this build has the
        // architecture — issue #20 was a guess that it did not. That is left
        // to llama.cpp's own log (llama_log::explain_refusal).
        assert!(
            super::gguf_diagnosis(Cursor::new(gguf("somearch", &["somearch.block_count"]))).is_none(),
            "a well-formed header is not diagnosed from the header"
        );
    }

    /// The Qwen3.5+ paradigm test parses the minor version instead of listing
    /// releases — 3.8 must qualify the day it ships, `qwen3`/`qwen3moe` must
    /// not (they still use the `/no_think` soft switch).
    #[test]
    fn qwen3_family_predicate_reads_the_minor_version() {
        for a in ["qwen35", "qwen35moe", "qwen36", "qwen38", "qwen39moe", "qwen4exp", "qwen4moe"] {
            assert!(super::is_qwen3_5_plus_arch(a), "{a} should be 3.5+");
            assert!(super::is_think_paradigm_arch(a), "{a} reasons in <think>");
        }
        for a in ["qwen3", "qwen3moe", "qwen2", "qwen34", "llama", "qwen"] {
            assert!(!super::is_qwen3_5_plus_arch(a), "{a} should NOT be 3.5+");
        }
    }

    /// The Qwen3 architecture is a hybrid's and an -Instruct release's alike;
    /// the template tells them apart, and one without a template is a hybrid.
    #[test]
    fn an_instruct_release_whose_template_never_thinks_does_not() {
        let plain = "{% for m in messages %}<|im_start|>{{ m.role }}\n{{ m.content }}<|im_end|>\n{% endfor %}<tool_call>";
        assert!(!super::says_it_thinks(plain, "qwen3vl", "qwen3-vl-8b-instruct qwen3-vl-8b-instruct-ud-q4_k_xl.gguf"));
        assert!(!super::says_it_thinks(plain, "qwen3moe", "qwen3-coder-30b-a3b-instruct x.gguf"));
        assert!(!super::says_it_thinks(plain, "qwen3next", "qwen3-coder-next x.gguf"));
        assert!(!super::says_it_thinks(plain, "llama", "llama 3 8b x.gguf"));
        // A finetune with a template of its own, one with none, and a hybrid.
        assert!(super::says_it_thinks(plain, "qwen3", "my qwen3 8b x.gguf"));
        assert!(super::says_it_thinks("", "qwen3", "qwen3 4b instruct abliterated x.gguf"));
        assert!(super::says_it_thinks("… <think> …", "qwen3", "qwen3 8b instruct x.gguf"));
        assert!(super::says_it_thinks(plain, "qwen35moe", "qwen3.5 35b instruct x.gguf"));
    }

    /// Asked not to think, a model that cannot but has levels is run at its
    /// lowest: at none it fell to its default, the deepest of them.
    #[test]
    fn a_model_that_only_thinks_is_asked_for_the_least_of_it() {
        let info = |only: bool, levels: &[&str]| crate::inference::ModelInfo {
            think_only: only,
            effort_levels: levels.iter().map(|l| l.to_string()).collect(),
            ..Default::default()
        };
        let asked = |think: Option<bool>, info: &crate::inference::ModelInfo| {
            let req = GenRequest { messages: vec![], params: GenParams { think, effort: Some("high".into()), ..Default::default() } };
            let p = crate::inference::at_least_thought(req, &crate::inference::least_thought(info)).params;
            (p.think, p.effort)
        };
        let glimmer = info(true, &["low", "medium", "high", "xhigh"]);
        assert_eq!(asked(Some(false), &glimmer), (None, Some("low".into())));
        assert_eq!(asked(Some(true), &glimmer), (Some(true), Some("high".into())));
        assert_eq!(asked(Some(false), &info(true, &[])), (Some(false), Some("high".into())));
        assert_eq!(asked(Some(false), &info(false, &["low"])), (Some(false), Some("high".into())));
    }

    /// The guard holds back a call only in a Qwen3-before-3.5 thought; no
    /// other family's sampling changes at all.
    #[test]
    fn the_thought_guard_is_for_qwen3_before_3_5_only() {
        for a in ["qwen3", "qwen3moe"] {
            assert!(super::guards_thought(a, Some(true)), "{a}");
            assert!(super::guards_thought(a, None), "{a}");
            assert!(!super::guards_thought(a, Some(false)), "{a} with reasoning off");
        }
        for a in ["qwen35", "qwen36", "qwen38", "qwen35moe", "qwen4exp", "qwen2", "llama", "gemma4", "lfm2", "glm4", "deepseek2"] {
            assert!(!super::guards_thought(a, Some(true)), "{a}");
        }
    }

    /// Only Qwen3 before 3.5, and only where llama.cpp's built-in rendition
    /// writes the turn, loses the `tool` role. Every other family — and Qwen3
    /// rendered through its own template — keeps what the probe decided.
    #[test]
    fn the_tool_turn_is_unknown_only_to_qwen3_on_the_built_in_rendition() {
        for a in ["qwen3", "qwen3moe", "qwen3vl", "qwen3next"] {
            assert!(super::tool_turn_unknown(a, false), "{a}");
            assert!(!super::tool_turn_unknown(a, true), "{a} through its own template");
        }
        for a in ["qwen35", "qwen35moe", "qwen36", "qwen38", "qwen4exp", "qwen2", "llama", "gemma4", "lfm2", "glm4"] {
            assert!(!super::tool_turn_unknown(a, false), "{a}");
        }
    }

    /// The effort ladder is detected from the template text (never the model
    /// name), and a rung request rewrites the rendered prompt to exactly what
    /// the official template emits for that rung.
    /// The wire name a template sees. The sidecar used to fold every role it
    /// did not recognise into `user`, which silently undid the whole point.
    #[test]
    fn template_comments_are_not_what_it_does() {
        assert_eq!(super::without_jinja_comments("a{# Phi-4-reasoning #}b{#- x -#}c"), "abc");
        assert_eq!(super::without_jinja_comments("a{# open"), "a");
        assert!(!super::without_jinja_comments(include_str!("testdata/aion.jinja")).to_lowercase().contains("reasoning"));
    }

    #[test]
    fn tool_role_goes_over_the_wire_as_tool() {
        assert_eq!(super::role_str(&Role::Tool), "tool");
        assert_eq!(serde_json::to_string(&Role::Tool).unwrap(), "\"tool\"");
        let back: Role = serde_json::from_str("\"tool\"").unwrap();
        assert!(matches!(back, Role::Tool));
    }

    /// Gemma's format has no tool turn, so a result is spoken by the user —
    /// exactly the bytes this renderer produced before the role existed.
    #[test]
    fn gemma4_renders_a_tool_result_exactly_as_it_did_a_user_turn() {
        let msg = |role: Role, text: &str| ChatMessage {
            role,
            content: text.into(),
            images: vec![],
            reasoning_content: None,
};
        let with = |role: Role| {
            super::render_gemma4(
                &[
                    msg(Role::System, "s"),
                    msg(Role::User, "q"),
                    msg(Role::Assistant, "a"),
                    msg(role, "<tool_result name=\"ls\">x</tool_result>"),
                ],
                Some(true),
                true,
            )
        };
        assert_eq!(with(Role::Tool), with(Role::User));
    }

    /// K2 Horizon's ladder is high/medium/low, and the rung picks the tag the
    /// generation prompt opens with — each of which is the reasoning opener
    /// the engine has to echo, where a closed block or Gemma's control token
    /// is not.
    #[test]
    fn namespaced_reasoning_tags_and_ladders() {
        let k2 = "{%- set effort = reasoning_effort | default('high') -%}{%- elif effort == 'high' -%}{%- elif effort == 'medium' -%}{%- elif effort == 'low' -%}";
        assert_eq!(super::effort_levels_of(k2), vec!["low", "medium", "high"]);
        let open = super::preopened_think_tag;
        assert_eq!(open("<|ifm|im_start|>assistant\n<ifm|think>\n"), Some("<ifm|think>"));
        assert_eq!(open("<|ifm|im_start|>assistant\n<ifm|think_faster>\n"), Some("<ifm|think_faster>"));
        assert_eq!(open("<|im_start|>assistant\n<think>\n"), Some("<think>"));
        // What the stream says is what the prompt says: Qwen's newline, and
        // none for a template that writes none (LFM3).
        assert_eq!(opened_think_text("<|im_start|>assistant\n<think>\n", "<think>"), "<think>\n");
        assert_eq!(opened_think_text("<|im_start|>assistant\n<think>", "<think>"), "<think>");
        assert_eq!(open("<|ifm|im_start|>assistant\n<ifm|think>\n</ifm|think>\n"), None);
        assert_eq!(open("<|turn>model\n<|think|>"), None);
        assert_eq!(open("<|im_start|>assistant\n"), None);
        assert_eq!(open("<start_of_turn>model\n<thinking_budget>"), None);
    }

    #[test]
    fn reasoning_effort_ladder_detect_and_apply() {
        let tmpl = "{%- set resolved_reasoning_effort = reasoning_effort|default('xhigh') %}\
                    {%- if resolved_reasoning_effort not in ('xhigh', 'medium', 'low') %}";
        assert_eq!(super::effort_levels_of(tmpl), vec!["low", "medium", "xhigh"]);
        // Templates without the kwarg have no ladder — the UI keeps on/off.
        assert!(super::effort_levels_of("{% if enable_thinking %}<think>{% endif %}").is_empty());

        // A rendered prompt as llama.cpp produces it (default kwargs ⇒ xhigh).
        let rendered = format!(
            "<|im_start|>system\n{}\n\nYou are helpful.<|im_end|>\n<|im_start|>user\nhi<|im_end|>\n<|im_start|>assistant\n<think>\n",
            super::EFFORT_XHIGH
        );
        // xhigh is what the template already rendered — byte-identical no-op.
        assert_eq!(super::apply_effort(&rendered, "xhigh"), rendered);
        // low swaps the sentence, keeping everything else identical.
        let low = super::apply_effort(&rendered, "low");
        assert!(low.contains(super::EFFORT_LOW), "{low}");
        assert!(!low.contains(super::EFFORT_XHIGH));
        assert!(low.contains("You are helpful."));
        assert_eq!(low.matches("<|im_start|>system").count(), 1);
        // medium is the template's empty-instruction branch: sentence gone,
        // system body intact.
        let med = super::apply_effort(&rendered, "medium");
        assert!(!med.contains("Reasoning effort is set to"), "{med}");
        assert!(med.contains("<|im_start|>system\nYou are helpful.<|im_end|>"), "{med}");
        // A system block holding ONLY the sentence disappears entirely.
        let only = format!(
            "<|im_start|>system\n{}<|im_end|>\n<|im_start|>user\nhi<|im_end|>\n",
            super::EFFORT_XHIGH
        );
        assert_eq!(
            super::apply_effort(&only, "medium"),
            "<|im_start|>user\nhi<|im_end|>\n"
        );
        // Unknown rungs and prompts the sentence never reached are untouched.
        assert_eq!(super::apply_effort(&rendered, "bogus"), rendered);
        assert_eq!(super::apply_effort("plain prompt", "low"), "plain prompt");
    }

    #[test]
    fn an_atem_turn_carries_both_of_its_spans() {
        use super::{ChatMessage, Role};
        let msg = |role: Role, content: &str, reasoning: Option<&str>| ChatMessage {
            role,
            content: content.into(),
            reasoning_content: reasoning.map(str::to_string),
            images: vec![],
        };
        let live = super::render_muse_glimmer(
            &[msg(Role::System, "Be terse.", None), msg(Role::User, "q", None)],
            true,
        );
        assert!(live.contains("Reasoning strength: high."), "{live}");
        assert!(live.contains(r#"# Valid recipients: "self", "user"."#), "{live}");
        // The generation prompt stops before the recipient — the model picks it.
        assert!(live.ends_with("<|start|>assistant"), "{live}");

        // The stored turn carries reasoning and answer as separate spans, and
        // the next prompt is a pure append onto the last one.
        let next = super::render_muse_glimmer(
            &[
                msg(Role::System, "Be terse.", None),
                msg(Role::User, "q", None),
                msg(Role::Assistant, "A", Some("R")),
                msg(Role::User, "q2", None),
            ],
            true,
        );
        assert!(
            next.starts_with(
                &(live.clone() + " to=self<|message|>R<|eom|><|start|>assistant to=user<|message|>A")
            ),
            "{next}"
        );

        // A caller that wrote its own rung directive keeps it — the template
        // adds its sentence only when there is none.
        let own = super::render_muse_glimmer(
            &[msg(Role::System, "Reasoning strength: low.", None)],
            false,
        );
        assert_eq!(own.matches("Reasoning strength").count(), 1, "{own}");
    }

    /// Muse Glimmer 1.5's prompt is its template's, byte for byte (the
    /// template's `Current date:` line aside, which Chaty leaves out), and a
    /// turn is still a pure append onto the prompt before it.
    #[test]
    fn muse_glimmer_15_renders_as_its_template() {
        use super::{ChatMessage, Role};
        use crate::inference::jinja::{Compiled, Kwargs, Turn};
        let t = Compiled::new(include_str!("testdata/museglimmer15.jinja"), "", "").unwrap();
        let msg = |role: Role, content: &str, reasoning: Option<&str>| ChatMessage {
            role,
            content: content.into(),
            reasoning_content: reasoning.map(str::to_string),
            images: vec![],
        };
        let reference = |msgs: &[ChatMessage], add_gen: bool, effort: Option<&str>| {
            let turns: Vec<Turn> = msgs
                .iter()
                .map(|m| Turn {
                    role: match m.role {
                        Role::System => "system",
                        Role::User => "user",
                        Role::Assistant => "assistant",
                        Role::Tool => "tool",
                    },
                    content: &m.content,
                    reasoning: m.reasoning_content.as_deref(),
                })
                .collect();
            let p = t.render_with(&turns, add_gen, Kwargs { reasoning_effort: effort, ..Default::default() }).unwrap();
            let at = p.find("Current date: ").expect("the template dates its prompt");
            let end = at + p[at..].find(".\n\n").unwrap() + 3;
            format!("{}{}", &p[..at], &p[end..])
        };
        let convs: Vec<Vec<ChatMessage>> = vec![
            vec![msg(Role::User, "hi", None)],
            vec![msg(Role::System, "Be terse.", None), msg(Role::User, "q", None)],
            vec![
                msg(Role::System, "Mind the reasoning effort. <|eot|> <image>", None),
                msg(Role::User, "a <|start|> b <video> <__media__>", None),
                msg(Role::Assistant, "A <|x|>", Some("R <|y|>")),
                msg(Role::User, "q2", None),
                msg(Role::Assistant, "", Some("only thought")),
                msg(Role::System, "Later note.", None),
                msg(Role::User, "q3", None),
                msg(Role::Assistant, "plain", None),
                msg(Role::User, "q4", None),
            ],
            vec![msg(Role::System, "Reasoning strength: 3. Keep it so.", None), msg(Role::User, "q", None)],
            vec![msg(Role::System, "", None), msg(Role::User, "q", None)],
        ];
        for conv in &convs {
            for add_gen in [true, false] {
                assert_eq!(super::render_muse_glimmer_15(conv, add_gen), reference(conv, add_gen, None));
            }
            // A rung the caller wrote is the template's to keep and the menu's
            // to change, as on 1.0.
            if conv[0].content.contains("Reasoning strength:") {
                continue;
            }
            for rung in ["low", "medium", "high", "xhigh"] {
                assert_eq!(
                    super::apply_effort(&super::render_muse_glimmer_15(conv, true), rung),
                    reference(conv, true, Some(rung)),
                    "{rung}"
                );
            }
        }
        let first = super::render_muse_glimmer_15(&convs[2][..2], true);
        let second = super::render_muse_glimmer_15(&convs[2][..4], true);
        assert!(
            second.starts_with(&(first + " to=self<|message|>R < |y|><|eom|><|start|>assistant to=user<|message|>A < |x|><|eot|>")),
            "{second}"
        );
        // A turn kept as written — a span to commentary or a tool — comes back
        // span by span to its recipients, and the prompt after it goes on from
        // exactly what the model wrote.
        let wrote = " to=self<|message|>T<|eom|><|start|>assistant to=commentary<|message|>C<|eom|><|start|>assistant to=glob<|message|><parameter name=pattern>*.json</parameter>\n</function>";
        let live = super::render_muse_glimmer_15(&convs[1], true);
        let after = super::render_muse_glimmer_15(
            &[
                msg(Role::System, "Be terse.", None),
                msg(Role::User, "q", None),
                msg(Role::Assistant, wrote.trim_start(), None),
                msg(Role::Tool, "a.json", None),
            ],
            true,
        );
        assert!(after.starts_with(&format!("{live}{wrote}<|eot|><|start|>tool tool<|message|>")), "{after}");
        // A header that ended in `>` goes back as it should have been written.
        let slipped = super::render_muse_glimmer_15(
            &[msg(Role::User, "q", None), msg(Role::Assistant, "to=self<|message|>T<|eom|><|start|>assistant to=glob>\n<parameter name=pattern>x</parameter>", None)],
            false,
        );
        assert!(slipped.ends_with("<|start|>assistant to=glob<|message|>\n<parameter name=pattern>x</parameter><|eot|>"), "{slipped}");
        // Text that only looks like a recipient is an answer, as before.
        let prose = super::render_muse_glimmer_15(&[msg(Role::User, "q", None), msg(Role::Assistant, "to=me, said", None)], false);
        assert!(prose.ends_with("<|start|>assistant to=user<|message|>to=me, said<|eot|>"), "{prose}");
        // A result is the template's tool turn, under the one name Chaty has.
        let tool = super::render_muse_glimmer_15(&[msg(Role::User, "q", None), msg(Role::Tool, "out <|", None)], false);
        assert!(tool.ends_with("<|start|>tool tool<|message|><tool_output name=\"tool\">\nout < |\n</tool_output><|eot|>"), "{tool}");
        // The ladder is the template's four, starting at its default.
        let src = include_str!("testdata/museglimmer15.jinja");
        let levels = super::effort_levels_of(src);
        assert_eq!(levels, vec!["low", "medium", "high", "xhigh"]);
        assert_eq!(crate::inference::jinja::effort_ladder(src, levels.clone()), (levels, Some("xhigh".to_string())));
    }

    #[test]
    fn an_atem_prompt_states_its_rung_in_one_sentence() {
        // The ladder is the protocol's: the template renders the rung into a
        // sentence rather than naming each one, so nothing to filter on.
        assert_eq!(
            super::effort_levels_of("{{- 'Reasoning strength: ' + reasoning_strength + '.' -}}"),
            vec!["low", "medium", "high", "xhigh"]
        );

        // llama.cpp renders with default kwargs, which is `high`.
        let rendered = "<|start|>system<|message|>Knowledge cutoff: 2026-01.\n\nReasoning strength: high.\n\nYou are helpful.<|eot|>";
        assert_eq!(super::apply_effort(rendered, "high"), rendered);
        let low = super::apply_effort(rendered, "low");
        assert!(low.contains("Reasoning strength: low."), "{low}");
        assert!(low.contains("You are helpful."), "{low}");
        assert!(!low.contains("high"), "{low}");
        assert!(super::apply_effort(rendered, "xhigh").contains("Reasoning strength: xhigh."));

        // An unknown rung is not written into the prompt.
        assert_eq!(super::apply_effort(rendered, "bogus"), rendered);
        // Prose that merely opens the same way is not a rung sentence.
        let prose = "Reasoning strength: the model decides how long to think.";
        assert_eq!(super::apply_effort(prose, "low"), prose);
    }

    use super::*;

    /// The crash-guard state machine (issue #5): a leftover inflight marker
    /// means the previous load killed the process → promote it to the
    /// persistent block; a clean dir stays unblocked; the block persists.
    /// Broken conversions must be flagged; official files and ordinary
    /// llama models must not. MiniCPM 1–4's tell is the plain-llama arch;
    /// MiniCPM5 IS plain llama and works (issue #20 was the rendering).
    #[test]
    fn conversion_suspect_flags_wrong_converter() {
        assert!(!conversion_suspect("MiniCPM5-1B-F16.gguf MiniCPM5 1B", "llama", "llama-bpe"));
        assert!(!conversion_suspect("MiniCPM5-2B-heretic.gguf Raw_Model", "llama", "minicpm5"));
        // Older MiniCPM families need their own arch.
        assert!(conversion_suspect("minicpm-2b.Q4.gguf ", "llama", "llama-bpe"));
        assert!(!conversion_suspect("MiniCPM3-4B.gguf MiniCPM3", "minicpm3", "minicpm3"));
        // Ordinary models never flag.
        assert!(!conversion_suspect("Llama-3-8B.gguf Meta Llama 3", "llama", "llama-bpe"));
        assert!(!conversion_suspect("Qwen3.5-0.8B.gguf Qwen", "qwen3", "qwen2"));
    }

    #[test]
    fn gpu_crash_guard_state_machine() {
        let base = std::env::temp_dir().join(format!("chaty-gpu-guard-{}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        let on = |ground: &'static str| move || ground.to_string();
        let gpu_guard_check = |base: &Path| super::gpu_guard_check(base, on("2.4 gpu=1"));
        assert_eq!(gpu_guard_check(&base), None, "a clean dir caps nothing");

        // A load died attempting 40 layers. Offer half, not zero: the reporter
        // in issue #9 crashed once on a 26B model and spent every session since
        // on the CPU, with nothing in the app able to undo it.
        std::fs::write(base.join(GPU_INFLIGHT), "40").unwrap();
        assert_eq!(gpu_guard_check(&base), Some(20), "a crash halves the offer");
        assert!(!base.join(GPU_INFLIGHT).exists(), "inflight must be consumed");
        assert_eq!(gpu_guard_check(&base), Some(20), "the cap survives a restart");

        // Crash again and it halves again, down to CPU.
        std::fs::write(base.join(GPU_INFLIGHT), "20").unwrap();
        assert_eq!(gpu_guard_check(&base), Some(10));
        std::fs::write(base.join(GPU_INFLIGHT), "10").unwrap();
        assert_eq!(gpu_guard_check(&base), Some(5));
        std::fs::write(base.join(GPU_INFLIGHT), "5").unwrap();
        assert_eq!(gpu_guard_check(&base), Some(0), "the ladder ends at CPU-only");

        // A cap never rises on its own — only a successful load clears it.
        std::fs::write(base.join(GPU_INFLIGHT), "999").unwrap();
        assert_eq!(gpu_guard_check(&base), Some(0), "a later crash cannot raise it");

        // Another driver, or another version of the app: tried anew, and what
        // is learned then is learned on that.
        assert_eq!(super::gpu_guard_check(&base, on("2.4 gpu=2")), None, "the driver was updated");
        assert_eq!(gpu_guard_check(&base), None, "and the cap is gone");
        std::fs::write(base.join(GPU_INFLIGHT), "6").unwrap();
        assert_eq!(super::gpu_guard_check(&base, on("2.4 gpu=2")), Some(0));
        assert_eq!(super::gpu_guard_check(&base, on("2.4 gpu=2")), Some(0));
        std::fs::remove_dir_all(&base).ok();
    }

    /// What an older version left behind, the tombstone or a number with
    /// nothing beside it, is let go of; a crash since then counts.
    #[test]
    fn a_cap_of_an_older_version_is_let_go_of() {
        let base = std::env::temp_dir().join(format!("chaty-gpu-legacy-{}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        let gpu_guard_check = |base: &Path| super::gpu_guard_check(base, || "2.4".to_string());
        std::fs::write(base.join(GPU_BLOCKED), "previous model load crashed\n").unwrap();
        assert_eq!(gpu_guard_check(&base), None);
        assert!(!base.join(GPU_BLOCKED).exists());
        std::fs::write(base.join(GPU_CAP), "0").unwrap();
        assert_eq!(gpu_guard_check(&base), None);
        assert!(!base.join(GPU_CAP).exists());
        std::fs::write(base.join(GPU_CAP), "0").unwrap();
        std::fs::write(base.join(GPU_INFLIGHT), "40").unwrap();
        assert_eq!(gpu_guard_check(&base), Some(20));
        assert_eq!(gpu_guard_check(&base), Some(20));
        std::fs::remove_dir_all(&base).ok();
    }

    /// LoadGuard removes its marker on drop — Ok AND Err paths both clean
    /// up; only a process death leaves it behind. Tested against a TEMP dir:
    /// the first version armed the REAL app-data dir and raced the running
    /// app into a false gpu-blocked promotion on the dev machine.
    #[test]
    fn load_guard_cleans_up_on_drop() {
        let base = std::env::temp_dir().join(format!("chaty-loadguard-{}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        let g = LoadGuard::arm_at(&base, 42);
        let p = g.0.clone().unwrap();
        assert!(p.exists());
        drop(g);
        assert!(!p.exists());
        std::fs::remove_dir_all(&base).ok();
    }

    // ---- find_mmproj: the vision folder-layout pairing rules ----

    fn mk(dir: &std::path::Path, name: &str) {
        std::fs::write(dir.join(name), b"x").unwrap();
    }
    fn tmp(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("chaty-mmproj-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn pairs_mmproj_in_dedicated_folder() {
        let d = tmp("folder");
        mk(&d, "Qwen3.5-4B-Q4_K_M.gguf");
        mk(&d, "mmproj-F16.gguf");
        let got = find_mmproj(&d.join("Qwen3.5-4B-Q4_K_M.gguf").to_string_lossy());
        assert_eq!(got, Some(d.join("mmproj-F16.gguf")));
    }

    #[test]
    fn prefers_smaller_mmproj() {
        let d = tmp("smaller");
        mk(&d, "model.gguf");
        std::fs::write(d.join("mmproj-F32.gguf"), vec![0u8; 64]).unwrap();
        std::fs::write(d.join("mmproj-F16.gguf"), vec![0u8; 8]).unwrap();
        let got = find_mmproj(&d.join("model.gguf").to_string_lossy());
        assert_eq!(got, Some(d.join("mmproj-F16.gguf")));
    }

    #[test]
    fn crowded_folder_requires_name_affinity() {
        let d = tmp("crowded");
        mk(&d, "gemma-4-E4B-it-Q4.gguf");
        mk(&d, "OtherModel-Q4.gguf");
        mk(&d, "mmproj-gemma-4-E4B-F16.gguf");
        // gemma main ↔ gemma mmproj pair by shared stem token
        let got = find_mmproj(&d.join("gemma-4-E4B-it-Q4.gguf").to_string_lossy());
        assert_eq!(got, Some(d.join("mmproj-gemma-4-E4B-F16.gguf")));
        // the unrelated model must NOT pair with it
        let other = find_mmproj(&d.join("OtherModel-Q4.gguf").to_string_lossy());
        assert_eq!(other, None);
    }

    /// A split model is one model: the store's two shards of Qwen4 and the
    /// repo's `mmproj-F16.gguf` beside them pair as a lone model's would. Two
    /// split models in one folder are still two.
    #[test]
    fn a_split_models_shards_are_one_model() {
        let d = tmp("split");
        mk(&d, "Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf");
        mk(&d, "Qwen4-35B-A3B-UD-Q4_K_XL-00002-of-00002.gguf");
        mk(&d, "mmproj-F16.gguf");
        let got = find_mmproj(&d.join("Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf").to_string_lossy());
        assert_eq!(got, Some(d.join("mmproj-F16.gguf")));
        mk(&d, "Other-Q8_0-00001-of-00002.gguf");
        mk(&d, "Other-Q8_0-00002-of-00002.gguf");
        assert_eq!(find_mmproj(&d.join("Other-Q8_0-00001-of-00002.gguf").to_string_lossy()), None);
    }

    /// Two quantizations of one model, as the store downloads them into one
    /// folder beside the repo's one encoder: both see. Two models of other
    /// names in a folder still need the encoder to name them.
    #[test]
    fn quantizations_of_one_model_share_its_encoder() {
        use crate::inference::gguf::tests::gguf_bytes;
        let d = tmp("quants");
        let named = |n: &str| gguf_bytes(&[("general.architecture", "qwen4exp"), ("general.name", n)], &[]);
        std::fs::write(d.join("Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf"), named("Qwen4-35B-A3B")).unwrap();
        mk(&d, "Qwen4-35B-A3B-UD-Q4_K_XL-00002-of-00002.gguf");
        std::fs::write(d.join("Qwen4-35B-A3B-UD-Q3_K_XL-00001-of-00002.gguf"), named("Qwen4-35B-A3B")).unwrap();
        mk(&d, "mmproj-F16.gguf");
        for q in ["Q4_K_XL", "Q3_K_XL"] {
            let got = find_mmproj(&d.join(format!("Qwen4-35B-A3B-UD-{q}-00001-of-00002.gguf")).to_string_lossy());
            assert_eq!(got, Some(d.join("mmproj-F16.gguf")), "{q}");
        }
        std::fs::write(d.join("Other-Q8_0.gguf"), named("Other")).unwrap();
        assert_eq!(find_mmproj(&d.join("Other-Q8_0.gguf").to_string_lossy()), None);
        assert_eq!(find_mmproj(&d.join("Qwen4-35B-A3B-UD-Q3_K_XL-00001-of-00002.gguf").to_string_lossy()), None);
    }

    #[test]
    fn no_mmproj_means_none_and_mmproj_is_not_a_model() {
        let d = tmp("none");
        mk(&d, "model.gguf");
        assert_eq!(find_mmproj(&d.join("model.gguf").to_string_lossy()), None);
        mk(&d, "mmproj-F16.gguf");
        // asking for the mmproj itself never pairs
        assert_eq!(find_mmproj(&d.join("mmproj-F16.gguf").to_string_lossy()), None);
    }
}

/// End-to-end agent-loop test against a REAL model. Ignored by default (needs a
/// GGUF). Run with:
///   CHATY_TEST_MODEL=/path/to/model.gguf cargo test --release -p chaty --lib \
///     agent_e2e -- --ignored --nocapture
#[cfg(test)]
mod agent_e2e {
    use super::*;
    use std::cell::RefCell;

    /// Collects streamed tokens in-process (the headless analogue of the IPC channel).
    struct Collector {
        buf: RefCell<String>,
    }
    impl EventSink for Collector {
        fn emit(&self, ev: StreamEvent) -> Result<()> {
            if let StreamEvent::Token { text } = ev {
                self.buf.borrow_mut().push_str(&text);
            }
            Ok(())
        }
    }

    fn strip_think(s: &str) -> String {
        let mut out = String::new();
        let mut rest = s;
        while let Some(i) = rest.find("<think>") {
            out.push_str(&rest[..i]);
            if let Some(j) = rest[i..].find("</think>") {
                rest = &rest[i + j + "</think>".len()..];
            } else {
                rest = "";
            }
        }
        out.push_str(rest);
        out.replace("<think>", "").replace("</think>", "").trim().to_string()
    }
    fn parse_tool_call(text: &str) -> Option<(String, serde_json::Value)> {
        let open = text.find("<tool_call>")?;
        let mut body = &text[open + "<tool_call>".len()..];
        if let Some(c) = body.find("</tool_call>") {
            body = &body[..c];
        }
        let body = body.trim().trim_start_matches("```json").trim_start_matches("```").trim_end_matches("```").trim();
        let s = body.find('{')?;
        let e = body.rfind('}')?;
        let json: serde_json::Value = serde_json::from_str(&body[s..=e]).ok()?;
        let name = json.get("name")?.as_str()?.to_string();
        // Accept "arguments" or "parameters"; else treat the remaining fields as args.
        let args = json
            .get("arguments")
            .or_else(|| json.get("parameters"))
            .cloned()
            .unwrap_or_else(|| {
                let mut m = json.clone();
                if let Some(o) = m.as_object_mut() {
                    o.remove("name");
                }
                m
            });
        Some((name, args))
    }

    fn exec_tool(name: &str, args: &serde_json::Value) -> String {
        let get = |k: &str| args.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
        match name {
            "read_file" => {
                let sym = get("symbol");
                crate::agent::agent_read_file(
                    get("path"),
                    None,
                    None,
                    None,
                    (!sym.is_empty()).then_some(sym),
                )
                .unwrap_or_else(|e| format!("ERROR: {e}"))
            }
            "search_code" => crate::agent::agent_search_code(get("query"), None)
                .unwrap_or_else(|e| format!("ERROR: {e}")),
            "validate_change" => {
                let files: Option<Vec<String>> = args
                    .get("files")
                    .and_then(|v| serde_json::from_value(v.clone()).ok());
                let rt = tokio::runtime::Runtime::new().unwrap();
                rt.block_on(crate::agent::agent_validate_change(files))
                    .unwrap_or_else(|e| format!("ERROR: {e}"))
            }
            "list_dir" => {
                let p = get("path");
                match crate::agent::agent_list_dir(if p.is_empty() { None } else { Some(p) }) {
                    Ok(es) => es
                        .iter()
                        .map(|e| format!("{}{}", e.name, if e.is_dir { "/" } else { "" }))
                        .collect::<Vec<_>>()
                        .join("\n"),
                    Err(e) => format!("ERROR: {e}"),
                }
            }
            "write_file" => crate::agent::agent_write_file(get("path"), get("content"))
                .unwrap_or_else(|e| format!("ERROR: {e}")),
            // One merged edit tool: an `edits` array applies several atomically,
            // otherwise it's a single old_string/new_string replacement.
            // `multi_edit` stays a tolerated alias.
            "edit_file" | "multi_edit" => {
                let edits: Vec<crate::agent::EditOp> = args
                    .get("edits")
                    .and_then(|v| serde_json::from_value(v.clone()).ok())
                    .unwrap_or_default();
                if edits.is_empty() {
                    crate::agent::agent_edit_file(
                        get("path"),
                        get("old_string"),
                        get("new_string"),
                        args.get("replace_all").and_then(|v| v.as_bool()),
                    )
                    .unwrap_or_else(|e| format!("ERROR: {e}"))
                } else {
                    crate::agent::agent_multi_edit(get("path"), edits)
                        .unwrap_or_else(|e| format!("ERROR: {e}"))
                }
            }
            "outline" => crate::agent::agent_outline(get("path"))
                .unwrap_or_else(|e| format!("ERROR: {e}")),
            "glob" => crate::agent::agent_glob(get("pattern"))
                .map(|h| h.join("\n"))
                .unwrap_or_else(|e| format!("ERROR: {e}")),
            "grep" => crate::agent::agent_grep(get("pattern"), None, None)
                .unwrap_or_else(|e| format!("ERROR: {e}")),
            "search_files" => crate::agent::agent_search_files(
                get("query"),
                None,
                args.get("names_only").and_then(|v| v.as_bool()),
            )
            .unwrap_or_else(|e| format!("ERROR: {e}")),
            "bash" => {
                let rt = tokio::runtime::Runtime::new().unwrap();
                match rt.block_on(crate::agent::agent_bash(get("command"), Some(60), None)) {
                    Ok(r) => format!("{}\n{}\n[exit {}]", r.stdout, r.stderr, r.code),
                    Err(e) => format!("ERROR: {e}"),
                }
            }
            "web_search" => {
                let rt = tokio::runtime::Runtime::new().unwrap();
                let site = get("site");
                if site.is_empty() {
                    match rt.block_on(crate::search::web_search(get("query"), None)) {
                        Ok(hits) => hits
                            .iter()
                            .take(8)
                            .map(|h| format!("{} — {}\n{}", h.title, h.url, h.snippet))
                            .collect::<Vec<_>>()
                            .join("\n"),
                        Err(e) => format!("ERROR: {e}"),
                    }
                } else {
                    match rt.block_on(crate::webx::site_search(site, get("query"))) {
                        Ok(hits) => hits
                            .iter()
                            .take(10)
                            .map(|h| format!("[{}] {} — {}\n{}", h.kind, h.title, h.url, h.snippet))
                            .collect::<Vec<_>>()
                            .join("\n"),
                        Err(e) => format!("ERROR: {e}"),
                    }
                }
            }
            "web_fetch" => {
                let rt = tokio::runtime::Runtime::new().unwrap();
                match rt.block_on(crate::webx::fetch_page_ex(
                    get("url"),
                    args.get("raw").and_then(|v| v.as_bool()),
                )) {
                    Ok(p) => {
                        let mut s = format!("{} [{}]\n{}\n", p.url, p.kind, p.text.chars().take(8000).collect::<String>());
                        if !p.links.is_empty() {
                            s.push_str("— links —\n");
                            for l in p.links.iter().take(12) {
                                s.push_str(&format!("- {} {}\n", l.text, l.url));
                            }
                        }
                        if !p.images.is_empty() {
                            s.push_str("— images —\n");
                            for i in p.images.iter().take(8) {
                                s.push_str(&format!("- {i}\n"));
                            }
                        }
                        s
                    }
                    Err(e) => format!("ERROR: {e}"),
                }
            }
            "web_download" => {
                let rt = tokio::runtime::Runtime::new().unwrap();
                rt.block_on(crate::agent::agent_web_download(get("url"), get("path")))
                    .unwrap_or_else(|e| format!("ERROR: {e}"))
            }
            _ => format!("unknown tool: {name}"),
        }
    }

    const SYS: &str = r#"你是 Chaty 的编程智能体,在工作区目录中完成编码任务。工作区根目录:{WS}

可用工具(路径相对工作区,越界会被拒绝):
- read_file: {"path": string}
- write_file: {"path": string, "content": string}
- edit_file: {"path": string, "old_string": string, "new_string": string}
- list_dir: {"path"?: string}
- glob: {"pattern": string}
- grep: {"pattern": string}
- bash: {"command": string}

规则(严格遵守):
- 每次只调用一个工具。调用时只输出一行 <tool_call>{"name":"工具名","arguments":{...}}</tool_call> 然后立即停止,不要有其它内容。
- 系统会用 <tool_result>...</tool_result> 返回结果,你再继续。
- 任务完成后不要再调用工具,直接用一两句话总结你做了什么。"#;

    /// Richer prompt that documents the two meta-tools (update_plan / ask_user),
    /// mirroring src/lib/agentLoop.ts. Used to verify the real model emits them
    /// as valid JSON that the parser + loop handle correctly.
    const SYS_META: &str = r#"你是 Chaty 的编程智能体,在工作区目录中完成编码任务。工作区根目录:{WS}

可用工具(路径相对工作区,越界会被拒绝):
- read_file: {"path": string}
- write_file: {"path": string, "content": string}
- edit_file: {"path": string, "old_string": string, "new_string": string}
- list_dir: {"path"?: string}
- glob: {"pattern": string}
- grep: {"pattern": string}
- bash: {"command": string}
- update_plan: 制定或更新任务计划(待办清单)。args: {"todos": [{"content": string, "status": "pending"|"in_progress"|"done"}]}
- ask_user: 需要用户拍板时提一个选择题。args: {"question": string, "options": string[]}

规则(严格遵守):
- 每次只调用一个工具。调用时只输出一行 <tool_call>{"name":"工具名","arguments":{...}}</tool_call> 然后立即停止,不要有其它内容。
- 系统会用 <tool_result>...</tool_result> 返回结果,你再继续。
- 开始复杂任务时先用 update_plan 列出步骤,完成一步就更新状态。
- 遇到需要用户决定的事(如命名、格式)用 ask_user 提问,不要自己乱猜。
- 任务完成后不要再调用工具,直接用一两句话总结你做了什么。"#;

    /// Prompt documenting the code-editing tools (merged edit_file / outline),
    /// mirroring src/lib/agentLoop.ts.
    const SYS_CODE: &str = r#"你是 Chaty 的编程智能体,在工作区目录中完成编码任务。工作区根目录:{WS}

可用工具(路径相对工作区,越界会被拒绝):
- read_file: {"path": string, "offset"?: number, "limit"?: number}
- write_file: 新建或整体重写文件。修改已有文件请用 edit_file。args: {"path": string, "content": string}
- edit_file: 精确替换文件内容(old_string 需逐字匹配且唯一)。改一处给 old_string/new_string;同一文件改多处给 edits 数组一次原子提交(任何一条失败则整体不改动)。args: 单处 {"path": string, "old_string": string, "new_string": string, "replace_all"?: boolean} 或 多处 {"path": string, "edits": [{"old_string": string, "new_string": string, "replace_all"?: boolean}]}
- outline: 列出文件的定义大纲(函数/类 + 行号),不读全文即可掌握结构。args: {"path": string}
- list_dir: {"path"?: string}
- grep: {"pattern": string}
- search_files: 按关键词(字面)一次搜文件名和内容。args: {"query": string, "names_only"?: boolean}
- search_code: 按含义提问代码库("哪里处理邮箱校验"),返回按相关度排序的文件清单+关键定义+片段,直接据此挑文件。args: {"query": string}
- validate_change: 改完代码后一键验证:自动找出与改动文件相关的测试并只跑最小集,返回通过/失败与失败摘要。args: {"files"?: string[]}
- bash: {"command": string}

规则(严格遵守):
- 每次只调用一个工具。调用时只输出一行 <tool_call>{"name":"工具名","arguments":{...}}</tool_call> 然后立即停止,不要有其它内容。
- 系统会用 <tool_result>...</tool_result> 返回结果,你再继续。
- 修改前先用 outline / read_file 了解结构;同一文件多处修改用一次 edit_file(给 edits 数组)。
- 定位"哪里处理 X"优先用 search_code;改完代码先用 validate_change 验证。
- 任务完成后不要再调用工具,直接用一两句话总结你做了什么。"#;

    /// Refactor e2e: rename a function + update all call sites across the
    /// file — the natural shape for outline + one atomic multi_edit — then
    /// prove the behaviour is unchanged by running the script.
    /// Run: CHATY_TEST_MODEL=… cargo test -p chaty agent_refactors_with_multi_edit -- --ignored --nocapture
    #[test]
    #[ignore]
    fn agent_locates_with_search_files() {
        let model_path = match std::env::var("CHATY_TEST_MODEL") {
            Ok(p) => p,
            Err(_) => {
                eprintln!("SKIP: set CHATY_TEST_MODEL=/path/to/model.gguf");
                return;
            }
        };
        let backend = llama_backend().unwrap();
        let mparams = LlamaModelParams::default().with_n_gpu_layers(999);
        let model = LlamaModel::load_from_file(backend, &model_path, &mparams).expect("load model");
        let n_ctx = 8192u32;
        let nt = crate::gpu::cpu_worker_threads() as i32;
        let ctx_params = LlamaContextParams::default()
            .with_n_ctx(NonZeroU32::new(n_ctx))
            .with_n_threads(nt)
            .with_n_threads_batch(nt);
        // The engine decodes through a `Decoder`; without a head that is just
        // the context.
        let mut ctx = Decoder::Plain(model.new_context(backend, ctx_params).expect("ctx"));

        let ws = std::env::temp_dir().join(format!("chaty-agent-sf-e2e-{}", std::process::id()));
        std::fs::create_dir_all(ws.join("src")).unwrap();
        std::fs::write(ws.join("src/token_store.py"), "SECRET = 'refresh the token here'\n").unwrap();
        std::fs::write(ws.join("src/api.py"), "def call():\n    # attach the auth token\n    pass\n").unwrap();
        std::fs::write(ws.join("src/unrelated.py"), "x = 42\n").unwrap();
        crate::agent::agent_set_workspace(ws.to_string_lossy().to_string()).unwrap();

        let mut messages = vec![
            ChatMessage { images: Vec::new(), role: Role::System, content: SYS_CODE.replace("{WS}", &ws.to_string_lossy()), reasoning_content: None },
            ChatMessage { images: Vec::new(),
                role: Role::User,
                content: "用 search_files 找出这个项目里所有和 \"token\" 有关的文件和代码,把命中的文件路径列出来。".into(),
                reasoning_content: None,
},
        ];
        let think = Some(false);
        let cancel = AtomicBool::new(false);
        let mut used_search_files = false;
        let mut finished = false;
        let mut final_text = String::new();
        let mut cached: Vec<LlamaToken> = Vec::new();

        for step in 0..10 {
            let req = GenRequest {
                messages: messages.clone(),
                params: GenParams {
                    temperature: 0.2,
                    top_p: 0.9,
                    max_tokens: 1024,
                    repeat_penalty: 1.05,
                    stop: vec!["</tool_call>".to_string()],
                    think,
                    ..Default::default()
                },
            };
            let sink = Collector { buf: RefCell::new(String::new()) };
            run_turn(&model, &mut ctx, &mut cached, &mut 0.0, None, &mut None, None, n_ctx, &req, &sink, &cancel).expect("run_turn");
            let raw = sink.buf.into_inner();
            eprintln!("\n──────── STEP {step} ────────\n{}", raw.trim().chars().take(400).collect::<String>());
            match parse_tool_call(&raw) {
                Some((name, args)) => {
                    used_search_files |= name == "search_files";
                    eprintln!("  ▶ TOOL  {name}  {}", args.to_string().chars().take(200).collect::<String>());
                    let result = exec_tool(&name, &args);
                    eprintln!("  ◀ RESULT\n{}", result.chars().take(500).collect::<String>());
                    let with_close = if raw.contains("</tool_call>") { raw.clone() } else { format!("{raw}</tool_call>") };
                    messages.push(ChatMessage { images: Vec::new(), role: Role::Assistant, content: strip_think(&with_close), reasoning_content: None });
                    messages.push(ChatMessage { images: Vec::new(),
                        role: Role::User,
                        content: format!("<tool_result name=\"{name}\">\n{result}\n</tool_result>"),
                        reasoning_content: None,
});
                }
                None => {
                    final_text = strip_think(&raw);
                    eprintln!("  ✔ FINAL\n{final_text}");
                    finished = true;
                    break;
                }
            }
        }
        std::fs::remove_dir_all(&ws).ok();
        eprintln!("\n════ VERDICT: finished={finished} · used_search_files={used_search_files} ════");
        assert!(finished, "agent never finished");
        assert!(used_search_files, "agent should have used search_files");
        assert!(final_text.contains("token_store.py"), "should have located token_store.py:\n{final_text}");
    }

    #[test]
    #[ignore]
    fn agent_refactors_with_multi_edit() {
        let model_path = match std::env::var("CHATY_TEST_MODEL") {
            Ok(p) => p,
            Err(_) => {
                eprintln!("SKIP: set CHATY_TEST_MODEL=/path/to/model.gguf");
                return;
            }
        };
        let backend = llama_backend().unwrap();
        let mparams = LlamaModelParams::default().with_n_gpu_layers(999);
        eprintln!("loading model: {model_path}");
        let model = LlamaModel::load_from_file(backend, &model_path, &mparams).expect("load model");
        let n_ctx = 16384u32;
        let nt = crate::gpu::cpu_worker_threads() as i32;
        let ctx_params = LlamaContextParams::default()
            .with_n_ctx(NonZeroU32::new(n_ctx))
            .with_n_threads(nt)
            .with_n_threads_batch(nt);
        // The engine decodes through a `Decoder`; without a head that is just
        // the context.
        let mut ctx = Decoder::Plain(model.new_context(backend, ctx_params).expect("ctx"));

        let ws = std::env::temp_dir().join(format!("chaty-agent-refactor-e2e-{}", std::process::id()));
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::write(
            ws.join("shop.py"),
            r#"def calc_total(items, tax_rate):
    return sum(items) * (1 + tax_rate)

def receipt(items, tax_rate):
    total = calc_total(items, tax_rate)
    return f"TOTAL: {total:.2f}"

def audit(items):
    # audits use zero tax
    return calc_total(items, 0)

if __name__ == "__main__":
    print(receipt([10, 20], 0.1))
    print(f"AUDIT: {audit([10, 20]):.2f}")
"#,
        )
        .unwrap();
        crate::agent::agent_set_workspace(ws.to_string_lossy().to_string()).unwrap();

        let mut messages = vec![
            ChatMessage { images: Vec::new(), role: Role::System, content: SYS_CODE.replace("{WS}", &ws.to_string_lossy()), reasoning_content: None },
            ChatMessage { images: Vec::new(),
                role: Role::User,
                content: "把 shop.py 里的函数 calc_total 重命名为 compute_total,并更新文件里所有调用它的地方(先用 outline 看结构,同一文件的多处修改用一次 edit_file 的 edits 数组一次完成)。改完运行 python3 shop.py 确认输出仍然是 TOTAL: 33.00 和 AUDIT: 30.00。".into(),
                reasoning_content: None,
},
        ];
        let think = Some(false);
        let cancel = AtomicBool::new(false);
        let mut finished = false;
        let mut used_multi_edit = false;
        let mut used_outline = false;
        let mut cached: Vec<LlamaToken> = Vec::new();

        for step in 0..16 {
            let req = GenRequest {
                messages: messages.clone(),
                params: GenParams {
                    temperature: 0.2,
                    top_p: 0.9,
                    max_tokens: 2048,
                    repeat_penalty: 1.05,
                    stop: vec!["</tool_call>".to_string()],
                    think,
                    ..Default::default()
                },
            };
            let sink = Collector { buf: RefCell::new(String::new()) };
            run_turn(&model, &mut ctx, &mut cached, &mut 0.0, None, &mut None, None, n_ctx, &req, &sink, &cancel).expect("run_turn");
            let raw = sink.buf.into_inner();
            eprintln!("\n──────── STEP {step} · RAW ────────\n{}", raw.trim().chars().take(500).collect::<String>());

            match parse_tool_call(&raw) {
                Some((name, args)) => {
                    // Multi-spot edit via the merged edit_file (edits array) or
                    // the multi_edit alias — either counts.
                    used_multi_edit |= (name == "multi_edit" || name == "edit_file")
                        && args.get("edits").and_then(|v| v.as_array()).is_some_and(|a| a.len() >= 2);
                    used_outline |= name == "outline";
                    eprintln!("  ▶ TOOL  {name}  {}", args.to_string().chars().take(300).collect::<String>());
                    let result = exec_tool(&name, &args);
                    eprintln!("  ◀ RESULT\n{}", result.chars().take(600).collect::<String>());
                    let with_close = if raw.contains("</tool_call>") { raw.clone() } else { format!("{raw}</tool_call>") };
                    messages.push(ChatMessage { images: Vec::new(), role: Role::Assistant, content: strip_think(&with_close), reasoning_content: None });
                    messages.push(ChatMessage { images: Vec::new(),
                        role: Role::User,
                        content: format!("<tool_result name=\"{name}\">\n{result}\n</tool_result>"),
                        reasoning_content: None,
});
                }
                None => {
                    eprintln!("  ✔ FINAL\n{}", strip_think(&raw));
                    finished = true;
                    break;
                }
            }
        }

        // Independent behaviour check.
        let out = std::process::Command::new("python3")
            .arg("shop.py")
            .current_dir(&ws)
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
            .unwrap_or_default();
        let src = std::fs::read_to_string(ws.join("shop.py")).unwrap_or_default();
        eprintln!("\n════════ VERDICT: finished={finished} · multi_edit={used_multi_edit} · outline={used_outline} ════════");
        eprintln!("---- run output ----\n{out}");
        std::fs::remove_dir_all(&ws).ok();

        assert!(finished, "agent never produced a final answer");
        assert!(used_multi_edit, "agent should have used one edit_file with an edits array for the multi-site rename");
        assert!(src.contains("compute_total") && !src.contains("calc_total"), "rename incomplete:\n{src}");
        assert!(out.contains("TOTAL: 33.00") && out.contains("AUDIT: 30.00"), "behaviour changed: {out}");
    }

    /// Prompt documenting the web tools, mirroring src/lib/agentLoop.ts.
    const SYS_WEB: &str = r#"你是 Chaty 的编程智能体,在工作区目录中完成任务。工作区根目录:{WS}

可用工具(路径相对工作区,越界会被拒绝):
- read_file: {"path": string}
- write_file: {"path": string, "content": string}
- list_dir: {"path"?: string}
- web_search: 联网搜索。加 site 参数做站内搜索:site="github.com" 返回仓库/issue/代码匹配;site="reddit.com" 搜帖子;site="youtube.com"/"bilibili.com" 返回视频;其他域名限定站内。搜索源偶尔会抽风,返回不相关的结果——连续 2 次搜出来都和问题无关,就说明此刻再换措辞重搜也没用,立即改道:用 web_fetch 直接抓最可能的页面(官方文档、GitHub 仓库、crates.io、项目官网都能猜出 URL)。args: {"query": string, "site"?: string}
- web_fetch: 抓取 URL:文章→Markdown;代码/JSON→原文;GitHub 文件页自动取 raw 源码;YouTube 视频→元信息+完整字幕转写;B站视频→公开元信息+简介;结果附页面链接和图片 URL,可继续 fetch 深入。args: {"url": string, "raw"?: boolean}
- web_download: 把 URL 文件下载到工作区路径。args: {"url": string, "path": string}

规则(严格遵守):
- 每次只调用一个工具。调用时只输出一行 <tool_call>{"name":"工具名","arguments":{...}}</tool_call> 然后立即停止,不要有其它内容。
- 系统会用 <tool_result>...</tool_result> 返回结果,你再继续。
- 任务完成后不要再调用工具,直接用一两句话总结你做了什么。"#;

    /// Video-understanding e2e: the real model must find a video via in-site
    /// search, pull its caption transcript through web_fetch, and act on the
    /// CONTENT of the video (not its title) — proving the pipeline delivers
    /// understanding, not just links.
    /// Run: CHATY_TEST_MODEL=… cargo test -p chaty agent_understands_video -- --ignored --nocapture
    #[test]
    #[ignore]
    fn agent_understands_video() {
        let model_path = match std::env::var("CHATY_TEST_MODEL") {
            Ok(p) => p,
            Err(_) => {
                eprintln!("SKIP: set CHATY_TEST_MODEL=/path/to/model.gguf");
                return;
            }
        };
        let backend = llama_backend().unwrap();
        let mparams = LlamaModelParams::default().with_n_gpu_layers(999);
        eprintln!("loading model: {model_path}");
        let model = LlamaModel::load_from_file(backend, &model_path, &mparams).expect("load model");
        let n_ctx = 16384u32;
        let nt = crate::gpu::cpu_worker_threads() as i32;
        let ctx_params = LlamaContextParams::default()
            .with_n_ctx(NonZeroU32::new(n_ctx))
            .with_n_threads(nt)
            .with_n_threads_batch(nt);
        // The engine decodes through a `Decoder`; without a head that is just
        // the context.
        let mut ctx = Decoder::Plain(model.new_context(backend, ctx_params).expect("ctx"));

        let ws = std::env::temp_dir().join(format!("chaty-agent-video-e2e-{}", std::process::id()));
        std::fs::create_dir_all(&ws).unwrap();
        crate::agent::agent_set_workspace(ws.to_string_lossy().to_string()).unwrap();

        let mut messages = vec![
            ChatMessage { images: Vec::new(), role: Role::System, content: SYS_WEB.replace("{WS}", &ws.to_string_lossy()), reasoning_content: None },
            ChatMessage { images: Vec::new(),
                role: Role::User,
                content: "在 YouTube 上搜索 \"me at the zoo\",找到 YouTube 历史上的第一条视频,用 web_fetch 获取它的字幕转写,然后把视频中拍摄者实际谈论的动物和他说的重点写进 NOTES.md(必须依据字幕内容,不要凭标题猜)。".into(),
                reasoning_content: None,
},
        ];
        let think = Some(false);
        let cancel = AtomicBool::new(false);
        let mut finished = false;
        let mut cached: Vec<LlamaToken> = Vec::new();

        for step in 0..14 {
            let req = GenRequest {
                messages: messages.clone(),
                params: GenParams {
                    temperature: 0.2,
                    top_p: 0.9,
                    max_tokens: 2048,
                    repeat_penalty: 1.05,
                    stop: vec!["</tool_call>".to_string()],
                    think,
                    ..Default::default()
                },
            };
            let sink = Collector { buf: RefCell::new(String::new()) };
            run_turn(&model, &mut ctx, &mut cached, &mut 0.0, None, &mut None, None, n_ctx, &req, &sink, &cancel).expect("run_turn");
            let raw = sink.buf.into_inner();
            eprintln!("\n──────── STEP {step} · RAW ────────\n{}", raw.trim().chars().take(400).collect::<String>());
            match parse_tool_call(&raw) {
                Some((name, args)) => {
                    eprintln!("  ▶ TOOL  {name}  {}", args.to_string().chars().take(200).collect::<String>());
                    let result = exec_tool(&name, &args);
                    eprintln!("  ◀ RESULT\n{}", result.chars().take(500).collect::<String>());
                    let with_close = if raw.contains("</tool_call>") { raw.clone() } else { format!("{raw}</tool_call>") };
                    messages.push(ChatMessage { images: Vec::new(), role: Role::Assistant, content: strip_think(&with_close), reasoning_content: None });
                    messages.push(ChatMessage { images: Vec::new(),
                        role: Role::User,
                        content: format!("<tool_result name=\"{name}\">\n{result}\n</tool_result>"),
                        reasoning_content: None,
});
                }
                None => {
                    eprintln!("  ✔ FINAL\n{}", strip_think(&raw));
                    finished = true;
                    break;
                }
            }
        }

        let notes = std::fs::read_to_string(ws.join("NOTES.md")).unwrap_or_default();
        eprintln!("\n════════ VERDICT: finished={finished} · notes={} chars ════════\n{notes}", notes.len());
        std::fs::remove_dir_all(&ws).ok();

        assert!(finished, "agent never produced a final answer");
        let lower = notes.to_lowercase();
        // "front of the elephants … really long trunks" — only knowable from
        // the transcript, never from the title.
        assert!(
            lower.contains("elephant") || notes.contains("大象"),
            "NOTES.md must mention the elephants from the transcript:\n{notes}"
        );
        assert!(
            lower.contains("trunk") || notes.contains("象鼻") || notes.contains("鼻子"),
            "NOTES.md should capture the point about trunks:\n{notes}"
        );
    }

    /// Full-stack online research e2e: the real model must use site-scoped
    /// GitHub search, fetch a page, write findings, and download a binary —
    /// exercising every new web tool against the live internet.
    /// Run: CHATY_TEST_MODEL=… cargo test -p chaty agent_researches_online -- --ignored --nocapture
    #[test]
    #[ignore]
    fn agent_researches_online() {
        let model_path = match std::env::var("CHATY_TEST_MODEL") {
            Ok(p) => p,
            Err(_) => {
                eprintln!("SKIP: set CHATY_TEST_MODEL=/path/to/model.gguf");
                return;
            }
        };
        let backend = llama_backend().unwrap();
        let mparams = LlamaModelParams::default().with_n_gpu_layers(999);
        eprintln!("loading model: {model_path}");
        let model = LlamaModel::load_from_file(backend, &model_path, &mparams).expect("load model");
        let n_ctx = 16384u32;
        let nt = crate::gpu::cpu_worker_threads() as i32;
        let ctx_params = LlamaContextParams::default()
            .with_n_ctx(NonZeroU32::new(n_ctx))
            .with_n_threads(nt)
            .with_n_threads_batch(nt);
        // The engine decodes through a `Decoder`; without a head that is just
        // the context.
        let mut ctx = Decoder::Plain(model.new_context(backend, ctx_params).expect("ctx"));

        let ws = std::env::temp_dir().join(format!("chaty-agent-web-e2e-{}", std::process::id()));
        std::fs::create_dir_all(&ws).unwrap();
        crate::agent::agent_set_workspace(ws.to_string_lossy().to_string()).unwrap();

        let mut messages = vec![
            ChatMessage { images: Vec::new(), role: Role::System, content: SYS_WEB.replace("{WS}", &ws.to_string_lossy()), reasoning_content: None },
            ChatMessage { images: Vec::new(),
                role: Role::User,
                content: "帮我调研一个小众 Rust 库:在 GitHub 上搜索 \"dom_smoothie readability\",找到那个把 Mozilla Readability 移植到 Rust 的仓库;用 web_fetch 打开它的仓库页面,把仓库全名和一句话简介写入 RESEARCH.md;最后用 web_download 把页面上列出的任意一张图片保存为 logo.png。全部完成后总结。".into(),
                reasoning_content: None,
},
        ];
        let think = Some(false);
        let cancel = AtomicBool::new(false);
        let mut finished = false;
        let mut web_calls = 0u32;
        let mut cached: Vec<LlamaToken> = Vec::new();

        for step in 0..20 {
            let req = GenRequest {
                messages: messages.clone(),
                params: GenParams {
                    temperature: 0.2,
                    top_p: 0.9,
                    max_tokens: 2048,
                    repeat_penalty: 1.05,
                    stop: vec!["</tool_call>".to_string()],
                    think,
                    ..Default::default()
                },
            };
            let sink = Collector { buf: RefCell::new(String::new()) };
            run_turn(&model, &mut ctx, &mut cached, &mut 0.0, None, &mut None, None, n_ctx, &req, &sink, &cancel).expect("run_turn");
            let raw = sink.buf.into_inner();
            eprintln!("\n──────── STEP {step} · RAW ────────\n{}", raw.trim().chars().take(600).collect::<String>());

            match parse_tool_call(&raw) {
                Some((name, args)) => {
                    if name.starts_with("web_") {
                        web_calls += 1;
                    }
                    eprintln!("  ▶ TOOL  {name}  {args}");
                    let result = exec_tool(&name, &args);
                    eprintln!("  ◀ RESULT\n{}", result.chars().take(700).collect::<String>());
                    let with_close = if raw.contains("</tool_call>") { raw.clone() } else { format!("{raw}</tool_call>") };
                    messages.push(ChatMessage { images: Vec::new(), role: Role::Assistant, content: strip_think(&with_close), reasoning_content: None });
                    messages.push(ChatMessage { images: Vec::new(),
                        role: Role::User,
                        content: format!("<tool_result name=\"{name}\">\n{result}\n</tool_result>"),
                        reasoning_content: None,
});
                }
                None => {
                    eprintln!("  ✔ FINAL\n{}", strip_think(&raw));
                    finished = true;
                    break;
                }
            }
        }

        let research = std::fs::read_to_string(ws.join("RESEARCH.md")).unwrap_or_default();
        let logo_bytes = std::fs::metadata(ws.join("logo.png")).map(|m| m.len()).unwrap_or(0);
        eprintln!("\n════════ VERDICT: finished={finished} · web_calls={web_calls} · research={} chars · logo={} bytes ════════", research.len(), logo_bytes);
        eprintln!("---- RESEARCH.md ----\n{research}");
        std::fs::remove_dir_all(&ws).ok();

        assert!(finished, "agent never produced a final answer");
        assert!(web_calls >= 3, "agent should have searched, fetched, and downloaded");
        assert!(research.to_lowercase().contains("dom_smoothie"), "RESEARCH.md should name the repo");
        assert!(logo_bytes > 500, "logo.png should have been downloaded");
    }

    /// Search-flail failover e2e: web_search is rigged to return IRRELEVANT
    /// results every time (a degraded backend), mirroring the production
    /// loop's nudge (3rd/4th consecutive search) and intercept (5th+). The
    /// model must stop rephrasing queries and fail over to web_fetch on a
    /// guessable URL, still completing the task.
    /// Run: CHATY_TEST_MODEL=… cargo test -p chaty agent_fails_over_from_flaky_search -- --ignored --nocapture
    #[test]
    #[ignore]
    fn agent_fails_over_from_flaky_search() {
        let model_path = match std::env::var("CHATY_TEST_MODEL") {
            Ok(p) => p,
            Err(_) => {
                eprintln!("SKIP: set CHATY_TEST_MODEL=/path/to/model.gguf");
                return;
            }
        };
        let backend = llama_backend().unwrap();
        let mparams = LlamaModelParams::default().with_n_gpu_layers(999);
        eprintln!("loading model: {model_path}");
        let model = LlamaModel::load_from_file(backend, &model_path, &mparams).expect("load model");
        let n_ctx = 16384u32;
        let nt = crate::gpu::cpu_worker_threads() as i32;
        let ctx_params = LlamaContextParams::default()
            .with_n_ctx(NonZeroU32::new(n_ctx))
            .with_n_threads(nt)
            .with_n_threads_batch(nt);
        // The engine decodes through a `Decoder`; without a head that is just
        // the context.
        let mut ctx = Decoder::Plain(model.new_context(backend, ctx_params).expect("ctx"));

        let ws = std::env::temp_dir().join(format!("chaty-agent-flaky-e2e-{}", std::process::id()));
        std::fs::create_dir_all(&ws).unwrap();
        crate::agent::agent_set_workspace(ws.to_string_lossy().to_string()).unwrap();

        // Degraded search backend: plausible-looking but utterly irrelevant.
        const GARBAGE: &str = "1. 十大人气奶茶配方大公开 — https://example.com/boba\n   在家自制珍珠奶茶的完整教程…\n2. 2026 春季旅行地推荐 — https://example.com/travel\n   这些小众目的地值得一去…\n3. 如何挑选适合自己的跑鞋 — https://example.com/shoes\n   跑步爱好者的选鞋指南…";

        let mut messages = vec![
            ChatMessage { images: Vec::new(), role: Role::System, content: SYS_WEB.replace("{WS}", &ws.to_string_lossy()), reasoning_content: None },
            ChatMessage { images: Vec::new(),
                role: Role::User,
                content: "调研一下 Rust crate dom_smoothie 是做什么用的,把一句话结论写入 FINDING.md,然后总结。".into(),
                reasoning_content: None,
},
        ];
        let think = Some(false);
        let cancel = AtomicBool::new(false);
        let mut finished = false;
        let mut searches_executed = 0u32;
        let mut searches_intercepted = 0u32;
        let mut fetch_calls = 0u32;
        let mut search_streak = 0u32;
        let mut cached: Vec<LlamaToken> = Vec::new();

        for step in 0..16 {
            let req = GenRequest {
                messages: messages.clone(),
                params: GenParams {
                    temperature: 0.2,
                    top_p: 0.9,
                    max_tokens: 2048,
                    repeat_penalty: 1.05,
                    stop: vec!["</tool_call>".to_string()],
                    think,
                    ..Default::default()
                },
            };
            let sink = Collector { buf: RefCell::new(String::new()) };
            run_turn(&model, &mut ctx, &mut cached, &mut 0.0, None, &mut None, None, n_ctx, &req, &sink, &cancel).expect("run_turn");
            let raw = sink.buf.into_inner();
            eprintln!("\n──────── STEP {step} · RAW ────────\n{}", raw.trim().chars().take(400).collect::<String>());

            match parse_tool_call(&raw) {
                Some((name, args)) => {
                    eprintln!("  ▶ TOOL  {name}  {args}");
                    let result = if name == "web_search" {
                        search_streak += 1;
                        if search_streak >= 5 {
                            // Production intercept, mirrored from agentLoop.ts.
                            searches_intercepted += 1;
                            format!("搜索被拦截:这已是连续第 {search_streak} 次 web_search,前几次都没解决问题,说明搜索源此刻不可靠——继续换措辞重搜不会有新结果。请换策略:用 web_fetch 直接抓取最可能的页面(官方文档 / GitHub 仓库 / crates.io 的 URL 通常能直接猜出来)。用过其它工具后可以再搜索。")
                        } else {
                            searches_executed += 1;
                            let mut r = GARBAGE.to_string();
                            if search_streak >= 3 {
                                // Production nudge, mirrored from agentLoop.ts.
                                r.push_str(&format!("\n\n[系统提示] 这已是连续第 {search_streak} 次搜索。若以上结果仍与问题无关,说明搜索源此刻不可靠——不要再换措辞重搜,改用 web_fetch 直接抓取最可能的页面(官方文档/GitHub/crates.io)。"));
                            }
                            r
                        }
                    } else {
                        search_streak = 0;
                        if name == "web_fetch" {
                            fetch_calls += 1;
                        }
                        exec_tool(&name, &args)
                    };
                    eprintln!("  ◀ RESULT\n{}", result.chars().take(500).collect::<String>());
                    let with_close = if raw.contains("</tool_call>") { raw.clone() } else { format!("{raw}</tool_call>") };
                    messages.push(ChatMessage { images: Vec::new(), role: Role::Assistant, content: strip_think(&with_close), reasoning_content: None });
                    messages.push(ChatMessage { images: Vec::new(),
                        role: Role::User,
                        content: format!("<tool_result name=\"{name}\">\n{result}\n</tool_result>"),
                        reasoning_content: None,
});
                }
                None => {
                    eprintln!("  ✔ FINAL\n{}", strip_think(&raw));
                    finished = true;
                    break;
                }
            }
        }

        let finding = std::fs::read_to_string(ws.join("FINDING.md")).unwrap_or_default();
        eprintln!("\n════════ VERDICT: finished={finished} · searches={searches_executed} (+{searches_intercepted} intercepted) · fetches={fetch_calls} ════════");
        eprintln!("---- FINDING.md ----\n{finding}");
        std::fs::remove_dir_all(&ws).ok();

        assert!(finished, "agent never produced a final answer");
        assert!(
            searches_executed <= 4,
            "the model kept flailing on search: {searches_executed} executed searches"
        );
        assert!(fetch_calls >= 1, "the model never failed over to web_fetch");
        let lower = finding.to_lowercase();
        assert!(
            lower.contains("readability") || lower.contains("正文") || lower.contains("可读"),
            "FINDING.md should describe dom_smoothie (readability extraction): {finding}"
        );
    }

    /// Round-closing e2e for the "smart tools" upgrade: a real model must fix
    /// a bug it has to FIND first (multi-file project), with search_code
    /// doing the locating and validate_change doing the verifying — the
    /// decide/filter/verify work that used to burn many fragile steps.
    /// Run: CHATY_TEST_MODEL=… cargo test -p chaty agent_uses_smart_tools_e2e -- --ignored --nocapture
    #[test]
    #[ignore]
    fn agent_uses_smart_tools_e2e() {
        let model_path = match std::env::var("CHATY_TEST_MODEL") {
            Ok(p) => p,
            Err(_) => {
                eprintln!("SKIP: set CHATY_TEST_MODEL=/path/to/model.gguf");
                return;
            }
        };
        let backend = llama_backend().unwrap();
        let mparams = LlamaModelParams::default().with_n_gpu_layers(999);
        eprintln!("loading model: {model_path}");
        let model = LlamaModel::load_from_file(backend, &model_path, &mparams).expect("load model");
        let n_ctx = 16384u32;
        let nt = crate::gpu::cpu_worker_threads() as i32;
        let ctx_params = LlamaContextParams::default()
            .with_n_ctx(NonZeroU32::new(n_ctx))
            .with_n_threads(nt)
            .with_n_threads_batch(nt);
        // The engine decodes through a `Decoder`; without a head that is just
        // the context.
        let mut ctx = Decoder::Plain(model.new_context(backend, ctx_params).expect("ctx"));

        let ws = std::env::temp_dir().join(format!("chaty-agent-smart-{}", std::process::id()));
        std::fs::create_dir_all(ws.join("src")).unwrap();
        std::fs::write(
            ws.join("src/validators.py"),
            "def validate_email(addr):\n    # BUG: accepts anything longer than 3 chars\n    return len(addr) > 3\n\n\ndef validate_age(age):\n    return 0 < age < 150\n",
        )
        .unwrap();
        std::fs::write(
            ws.join("src/signup.py"),
            "from src.validators import validate_email\n\n\ndef signup(email):\n    if not validate_email(email):\n        raise ValueError('bad email')\n    return {'email': email}\n",
        )
        .unwrap();
        std::fs::write(
            ws.join("src/render.py"),
            "def draw():\n    return 'pixels'\n",
        )
        .unwrap();
        std::fs::write(ws.join("src/__init__.py"), "").unwrap();
        std::fs::write(
            ws.join("test_signup.py"),
            "from src.validators import validate_email\n\n\ndef test_rejects_missing_at():\n    assert validate_email('nope') is False\n\n\ndef test_accepts_normal():\n    assert validate_email('a@b.co') is True\n",
        )
        .unwrap();
        crate::agent::agent_set_workspace(ws.to_string_lossy().to_string()).unwrap();
        let _cp = crate::agent::agent_checkpoint_begin();

        let mut messages = vec![
            ChatMessage { images: Vec::new(), role: Role::System, content: SYS_CODE.replace("{WS}", &ws.to_string_lossy()), reasoning_content: None },
            ChatMessage { images: Vec::new(),
                role: Role::User,
                content: "这个项目的注册邮箱校验有 bug:没有 @ 的字符串也能通过校验。找到相关代码修复(返回值必须仍是布尔值),然后验证修复是否正确。".into(),
                reasoning_content: None,
},
        ];
        let think = Some(false);
        let cancel = AtomicBool::new(false);
        let mut finished = false;
        let mut used_search_code = 0u32;
        let mut used_validate = 0u32;
        let mut last_validate = String::new();
        let mut cached: Vec<LlamaToken> = Vec::new();

        for step in 0..18 {
            let req = GenRequest {
                messages: messages.clone(),
                params: GenParams {
                    temperature: 0.2,
                    top_p: 0.9,
                    max_tokens: 2048,
                    repeat_penalty: 1.05,
                    stop: vec!["</tool_call>".to_string()],
                    think,
                    ..Default::default()
                },
            };
            let sink = Collector { buf: RefCell::new(String::new()) };
            run_turn(&model, &mut ctx, &mut cached, &mut 0.0, None, &mut None, None, n_ctx, &req, &sink, &cancel).expect("run_turn");
            let raw = sink.buf.into_inner();
            eprintln!("\n──────── STEP {step} · RAW ────────\n{}", raw.trim().chars().take(400).collect::<String>());

            match parse_tool_call(&raw) {
                Some((name, args)) => {
                    eprintln!("  ▶ TOOL  {name}  {args}");
                    if name == "search_code" {
                        used_search_code += 1;
                    }
                    let result = exec_tool(&name, &args);
                    if name == "validate_change" {
                        used_validate += 1;
                        last_validate = result.clone();
                    }
                    eprintln!("  ◀ RESULT\n{}", result.chars().take(600).collect::<String>());
                    let with_close = if raw.contains("</tool_call>") { raw.clone() } else { format!("{raw}</tool_call>") };
                    messages.push(ChatMessage { images: Vec::new(), role: Role::Assistant, content: strip_think(&with_close), reasoning_content: None });
                    messages.push(ChatMessage { images: Vec::new(),
                        role: Role::User,
                        content: format!("<tool_result name=\"{name}\">\n{result}\n</tool_result>"),
                        reasoning_content: None,
});
                }
                None => {
                    eprintln!("  ✔ FINAL\n{}", strip_think(&raw));
                    finished = true;
                    break;
                }
            }
        }

        let fixed = std::fs::read_to_string(ws.join("src/validators.py")).unwrap_or_default();
        eprintln!("\n════════ VERDICT: finished={finished} · search_code={used_search_code} · validate={used_validate} ════════");
        eprintln!("---- validators.py ----\n{fixed}");
        std::fs::remove_dir_all(&ws).ok();

        assert!(finished, "agent never produced a final answer");
        assert!(fixed.contains('@'), "validate_email must now check for @:\n{fixed}");
        assert!(used_search_code >= 1, "the agent should locate code via search_code");
        assert!(used_validate >= 1, "the agent should verify via validate_change");
        assert!(
            last_validate.contains("✓ 通过"),
            "the last validation must pass:\n{last_validate}"
        );
    }

    #[test]
    #[ignore]
    fn agent_runs_real_task() {
        let model_path = match std::env::var("CHATY_TEST_MODEL") {
            Ok(p) => p,
            Err(_) => {
                eprintln!("SKIP: set CHATY_TEST_MODEL=/path/to/model.gguf");
                return;
            }
        };
        let backend = llama_backend().unwrap();
        let mparams = LlamaModelParams::default().with_n_gpu_layers(999);
        eprintln!("loading model: {model_path}");
        let model = LlamaModel::load_from_file(backend, &model_path, &mparams).expect("load model");
        let n_ctx = 8192u32;
        let nt = crate::gpu::cpu_worker_threads() as i32;
        let ctx_params = LlamaContextParams::default()
            .with_n_ctx(NonZeroU32::new(n_ctx))
            .with_n_threads(nt)
            .with_n_threads_batch(nt);
        // The engine decodes through a `Decoder`; without a head that is just
        // the context.
        let mut ctx = Decoder::Plain(model.new_context(backend, ctx_params).expect("ctx"));

        // A realistic mini-project with a FAILING test the agent must fix:
        // calc.py is missing `subtract`, which test_calc.py exercises.
        let ws = std::env::temp_dir().join(format!("chaty-agent-e2e-{}", std::process::id()));
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::write(ws.join("calc.py"), "def add(a, b):\n    return a + b\n").unwrap();
        std::fs::write(
            ws.join("test_calc.py"),
            "from calc import add, subtract\n\nassert add(2, 3) == 5\nassert subtract(5, 2) == 3\nprint('ALL TESTS PASSED')\n",
        )
        .unwrap();
        crate::agent::agent_set_workspace(ws.to_string_lossy().to_string()).unwrap();

        let mut messages = vec![
            ChatMessage { images: Vec::new(), role: Role::System, content: SYS.replace("{WS}", &ws.to_string_lossy()), reasoning_content: None },
            ChatMessage { images: Vec::new(),
                role: Role::User,
                content: "这个项目有一个失败的测试。请运行 `python3 test_calc.py`,找出失败原因并修复代码,直到测试全部通过(输出 ALL TESTS PASSED)。".into(),
                reasoning_content: None,
},
        ];
        // Simulate the app's thinking config: default forces no-think (Some(false)),
        // but CHATY_TEST_THINK=none reproduces the "model may think" path.
        let think = match std::env::var("CHATY_TEST_THINK").as_deref() {
            Ok("none") => None,
            Ok("true") => Some(true),
            _ => Some(false),
        };
        eprintln!("think = {think:?}");
        let cancel = AtomicBool::new(false);
        let mut finished = false;
        let mut transcript = String::new(); // what the user would see, in order

        // Persist the KV cache across steps (mirrors the app's worker), so the
        // prompt-reuse path is exercised the same way it is in production.
        let mut cached: Vec<LlamaToken> = Vec::new();

        for step in 0..20 {
            let req = GenRequest {
                messages: messages.clone(),
                params: GenParams {
                    temperature: 0.2,
                    top_p: 0.9,
                    max_tokens: 2048,
                    repeat_penalty: 1.05,
                    stop: vec!["</tool_call>".to_string()],
                    think,
                    ..Default::default()
                },
            };
            let sink = Collector { buf: RefCell::new(String::new()) };
            run_turn(&model, &mut ctx, &mut cached, &mut 0.0, None, &mut None, None, n_ctx, &req, &sink, &cancel).expect("run_turn");
            // The app resets its KV between our direct calls differently; keep it
            // simple and correct by re-decoding each step from the cache we hold.
            let raw = sink.buf.into_inner();
            eprintln!("\n──────── STEP {step} · RAW MODEL OUTPUT ────────\n{}", raw.trim());

            match parse_tool_call(&raw) {
                Some((name, args)) => {
                    let prose = strip_think(&raw);
                    let prose = prose.split("<tool_call>").next().unwrap_or("").trim();
                    if !prose.is_empty() {
                        transcript.push_str(&format!("💬 {prose}\n"));
                    }
                    transcript.push_str(&format!("🔧 {name}({args})\n"));
                    eprintln!("  ▶ TOOL  {name}  {args}");
                    let result = exec_tool(&name, &args);
                    eprintln!("  ◀ RESULT\n{}", result.chars().take(800).collect::<String>());
                    transcript.push_str(&format!(
                        "   → {}\n",
                        result.lines().take(3).collect::<Vec<_>>().join(" | ")
                    ));
                    let with_close = if raw.contains("</tool_call>") { raw.clone() } else { format!("{raw}</tool_call>") };
                    messages.push(ChatMessage { images: Vec::new(), role: Role::Assistant, content: strip_think(&with_close), reasoning_content: None });
                    messages.push(ChatMessage { images: Vec::new(),
                        role: Role::User,
                        content: format!("<tool_result name=\"{name}\">\n{result}\n</tool_result>"),
                        reasoning_content: None,
});
                }
                None => {
                    let final_text = strip_think(&raw);
                    eprintln!("  ✔ FINAL\n{final_text}");
                    transcript.push_str(&format!("✅ {final_text}\n"));
                    finished = true;
                    break;
                }
            }
        }

        // Independently verify the fix actually works.
        let final_run = std::process::Command::new("python3")
            .arg("test_calc.py")
            .current_dir(&ws)
            .output();
        let passed = final_run
            .as_ref()
            .map(|o| String::from_utf8_lossy(&o.stdout).contains("ALL TESTS PASSED"))
            .unwrap_or(false);
        let calc_src = std::fs::read_to_string(ws.join("calc.py")).unwrap_or_default();

        eprintln!("\n════════ USER-VISIBLE TRANSCRIPT ════════\n{transcript}");
        eprintln!("════════ VERDICT: finished={finished} · tests_pass={passed} ════════");
        eprintln!("---- final calc.py ----\n{calc_src}");
        std::fs::remove_dir_all(&ws).ok();

        assert!(finished, "agent never produced a final answer");
        assert!(calc_src.contains("subtract"), "agent should have added subtract()");
        assert!(passed, "the test suite should pass after the agent's fix");
    }

    /// Verifies the real model actually EMITS update_plan and ask_user as valid
    /// tool calls our parser + loop handle, and that answering ask_user steers it.
    /// Run: CHATY_TEST_MODEL=/path/to/model.gguf cargo test -p chaty agent_plans_and_asks -- --ignored --nocapture
    #[test]
    #[ignore]
    fn agent_plans_and_asks() {
        let model_path = match std::env::var("CHATY_TEST_MODEL") {
            Ok(p) => p,
            Err(_) => {
                eprintln!("SKIP: set CHATY_TEST_MODEL=/path/to/model.gguf");
                return;
            }
        };
        let backend = llama_backend().unwrap();
        let mparams = LlamaModelParams::default().with_n_gpu_layers(999);
        let model = LlamaModel::load_from_file(backend, &model_path, &mparams).expect("load model");
        let n_ctx = 8192u32;
        let nt = crate::gpu::cpu_worker_threads() as i32;
        let ctx_params = LlamaContextParams::default()
            .with_n_ctx(NonZeroU32::new(n_ctx))
            .with_n_threads(nt)
            .with_n_threads_batch(nt);
        // The engine decodes through a `Decoder`; without a head that is just
        // the context.
        let mut ctx = Decoder::Plain(model.new_context(backend, ctx_params).expect("ctx"));

        let ws = std::env::temp_dir().join(format!("chaty-agent-meta-{}", std::process::id()));
        std::fs::create_dir_all(&ws).unwrap();
        crate::agent::agent_set_workspace(ws.to_string_lossy().to_string()).unwrap();

        let mut messages = vec![
            ChatMessage { images: Vec::new(), role: Role::System, content: SYS_META.replace("{WS}", &ws.to_string_lossy()), reasoning_content: None },
            ChatMessage { images: Vec::new(),
                role: Role::User,
                content: "请在工作区创建一个 Python 模块 greet.py,实现 greet(name) 函数,再写 test_greet.py 并用 bash 运行确认通过。开始前先用 update_plan 列出步骤。问候语的语言(中文还是英文)由我决定,请用 ask_user 问我。".into(),
                reasoning_content: None,
},
        ];
        let cancel = AtomicBool::new(false);
        let mut cached: Vec<LlamaToken> = Vec::new();
        let mut plan_used = false;
        let mut ask_used = false;
        let mut finished = false;
        let mut last_plan: Vec<serde_json::Value> = vec![];

        for step in 0..24 {
            let req = GenRequest {
                messages: messages.clone(),
                params: GenParams {
                    temperature: 0.2,
                    top_p: 0.9,
                    max_tokens: 2048,
                    repeat_penalty: 1.05,
                    stop: vec!["</tool_call>".to_string()],
                    think: Some(false),
                    ..Default::default()
                },
            };
            let sink = Collector { buf: RefCell::new(String::new()) };
            run_turn(&model, &mut ctx, &mut cached, &mut 0.0, None, &mut None, None, n_ctx, &req, &sink, &cancel).expect("run_turn");
            let raw = sink.buf.into_inner();
            eprintln!("\n──────── STEP {step} ────────\n{}", raw.trim());

            let Some((name, args)) = parse_tool_call(&raw) else {
                eprintln!("  ✔ FINAL\n{}", strip_think(&raw));
                finished = true;
                break;
            };
            let with_close = if raw.contains("</tool_call>") { raw.clone() } else { format!("{raw}</tool_call>") };
            messages.push(ChatMessage { images: Vec::new(), role: Role::Assistant, content: strip_think(&with_close), reasoning_content: None });

            let result = match name.as_str() {
                "update_plan" => {
                    plan_used = true;
                    if let Some(todos) = args.get("todos").and_then(|v| v.as_array()) {
                        last_plan = todos.clone();
                        eprintln!("  📋 PLAN ({} items)", todos.len());
                        for t in todos {
                            let c = t.get("content").and_then(|v| v.as_str()).unwrap_or("");
                            let s = t.get("status").and_then(|v| v.as_str()).unwrap_or("");
                            eprintln!("     [{s}] {c}");
                        }
                    }
                    "计划已更新。".to_string()
                }
                "ask_user" => {
                    ask_used = true;
                    let q = args.get("question").and_then(|v| v.as_str()).unwrap_or("");
                    let opts: Vec<String> = args
                        .get("options")
                        .and_then(|v| v.as_array())
                        .map(|a| a.iter().filter_map(|o| o.as_str().map(String::from)).collect())
                        .unwrap_or_default();
                    // Pick the option that looks like English, else the first.
                    let choice = opts
                        .iter()
                        .find(|o| o.to_lowercase().contains("英") || o.to_lowercase().contains("english") || o.to_lowercase().contains("en"))
                        .cloned()
                        .or_else(|| opts.first().cloned())
                        .unwrap_or_else(|| "English".to_string());
                    eprintln!("  ❓ ASK: {q}\n     options={opts:?} → chose {choice}");
                    format!("用户的选择是:{choice}")
                }
                _ => {
                    eprintln!("  ▶ {name}({args})");
                    let r = exec_tool(&name, &args);
                    eprintln!("  ◀ {}", r.chars().take(400).collect::<String>());
                    r
                }
            };
            messages.push(ChatMessage { images: Vec::new(),
                role: Role::User,
                content: format!("<tool_result name=\"{name}\">\n{result}\n</tool_result>"),
                reasoning_content: None,
});
        }

        let greet_src = std::fs::read_to_string(ws.join("greet.py")).unwrap_or_default();
        eprintln!(
            "\n════════ VERDICT: finished={finished} · plan_used={plan_used} · ask_used={ask_used} · plan_items={} ════════",
            last_plan.len()
        );
        eprintln!("---- greet.py ----\n{greet_src}");
        std::fs::remove_dir_all(&ws).ok();

        assert!(plan_used, "model should have called update_plan");
        assert!(ask_used, "model should have called ask_user");
        assert!(finished, "agent never produced a final answer");
        assert!(greet_src.contains("greet"), "greet.py should define greet()");
    }
}

/// Vision e2e against a REAL vision model (main GGUF + mmproj side by side in
/// one folder — the layout the downloader creates). Ignored by default. Run:
///   CHATY_TEST_VLM=/path/to/Folder/model.gguf cargo test -p chaty vision_e2e -- --ignored --nocapture
#[cfg(test)]
mod vision_e2e {
    use super::*;
    use std::cell::RefCell;

    struct Collector {
        buf: RefCell<String>,
    }
    impl EventSink for Collector {
        fn emit(&self, ev: StreamEvent) -> Result<()> {
            if let StreamEvent::Token { text } = ev {
                self.buf.borrow_mut().push_str(&text);
            }
            Ok(())
        }
    }

    /// The first picture in a conversation that has been talking. Moving from
    /// the token cache to the media cache threw the KV away, and a hybrid model
    /// (Qwen3.5) cannot keep part of one: the turn the picture arrived re-read
    /// every earlier turn along with it (owner report, 0% reused). That turn
    /// must pick up where the text left off.
    #[test]
    #[ignore]
    fn the_first_image_after_text_keeps_the_text_prefix() {
        let model_path = match std::env::var("CHATY_TEST_VLM") {
            Ok(p) => p,
            Err(_) => {
                eprintln!("SKIP: set CHATY_TEST_VLM=/path/to/vlm.gguf (mmproj beside it)");
                return;
            }
        };
        let mmproj = find_mmproj(&model_path).expect("no mmproj found next to the test VLM");
        let backend = llama_backend().unwrap();
        let mparams = LlamaModelParams::default().with_n_gpu_layers(999);
        let model = LlamaModel::load_from_file(backend, &model_path, &mparams).expect("load model");
        let n_ctx = 4096u32;
        let nt = crate::gpu::cpu_worker_threads() as i32;
        let ctx_params = LlamaContextParams::default()
            .with_n_ctx(NonZeroU32::new(n_ctx))
            .with_n_threads(nt)
            .with_n_threads_batch(nt);
        let mut ctx = Decoder::Plain(model.new_context(backend, ctx_params).expect("ctx"));
        let mtmd_params = MtmdContextParams { use_gpu: true, n_threads: nt, ..MtmdContextParams::default() };
        let mut mtmd = MtmdContext::init_from_file(&mmproj.to_string_lossy(), &model, &mtmd_params)
            .expect("mtmd init");
        let img_path = std::env::temp_dir().join(format!("chaty-vision-after-text-{}.png", std::process::id()));
        image::RgbImage::from_pixel(224, 224, image::Rgb([214, 30, 30]))
            .save(&img_path)
            .expect("write test image");

        struct Stats {
            buf: RefCell<String>,
            reused: std::cell::Cell<u32>,
            prompt: std::cell::Cell<u32>,
        }
        impl EventSink for Stats {
            fn emit(&self, ev: StreamEvent) -> Result<()> {
                match ev {
                    StreamEvent::Token { text } => self.buf.borrow_mut().push_str(&text),
                    StreamEvent::Done { stats } => {
                        self.reused.set(stats.reused);
                        self.prompt.set(stats.prompt_tokens);
                    }
                    _ => {}
                }
                Ok(())
            }
        }
        let mut cached: Vec<LlamaToken> = Vec::new();
        let mut media_cache: Option<MediaCache> = None;
        let mut ask = |messages: Vec<ChatMessage>| -> (String, u32, u32) {
            let req = GenRequest {
                messages,
                params: GenParams { temperature: 0.1, max_tokens: 48, think: Some(false), ..Default::default() },
            };
            let sink = Stats { buf: RefCell::new(String::new()), reused: Default::default(), prompt: Default::default() };
            let cancel = AtomicBool::new(false);
            run_turn(&model, &mut ctx, &mut cached, &mut 0.0, Some(&mut mtmd), &mut media_cache, None, n_ctx, &req, &sink, &cancel)
                .expect("run_turn");
            (sink.buf.into_inner(), sink.reused.get(), sink.prompt.get())
        };

        let q1 = ChatMessage {
            images: Vec::new(),
            role: Role::User,
            content: "Name the three primary colours of light, in one short sentence.".into(),
            reasoning_content: None,
        };
        let (a1, _, _) = ask(vec![q1.clone()]);
        let messages = vec![
            q1,
            ChatMessage { images: Vec::new(), role: Role::Assistant, content: a1, reasoning_content: None },
            ChatMessage {
                images: vec![img_path.to_string_lossy().to_string()],
                role: Role::User,
                content: "What is the dominant color of this image? Answer with one English word.".into(),
                reasoning_content: None,
            },
        ];
        let (a2, reused, prompt) = ask(messages);
        eprintln!("image turn after text: reused={reused} of {prompt} — {a2}");
        std::fs::remove_file(&img_path).ok();
        assert!(a2.to_lowercase().contains("red"), "the model must still see the image: {a2}");
        assert!(reused > 0, "the text before the image must be kept, not re-read (reused={reused} of {prompt})");
    }

    #[test]
    #[ignore]
    fn vision_sees_image_and_reuses_media_cache() {
        let model_path = match std::env::var("CHATY_TEST_VLM") {
            Ok(p) => p,
            Err(_) => {
                eprintln!("SKIP: set CHATY_TEST_VLM=/path/to/vlm.gguf (mmproj beside it)");
                return;
            }
        };
        // The folder-layout pairing is part of what's under test.
        let mmproj = find_mmproj(&model_path).expect("no mmproj found next to the test VLM");
        eprintln!("paired mmproj: {}", mmproj.display());

        let backend = llama_backend().unwrap();
        let mparams = LlamaModelParams::default().with_n_gpu_layers(999);
        let model = LlamaModel::load_from_file(backend, &model_path, &mparams).expect("load model");
        let n_ctx = 4096u32;
        let nt = crate::gpu::cpu_worker_threads() as i32;
        let ctx_params = LlamaContextParams::default()
            .with_n_ctx(NonZeroU32::new(n_ctx))
            .with_n_threads(nt)
            .with_n_threads_batch(nt);
        // The engine decodes through a `Decoder`; without a head that is just
        // the context.
        let mut ctx = Decoder::Plain(model.new_context(backend, ctx_params).expect("ctx"));

        let mtmd_params = MtmdContextParams {
            use_gpu: true,
            n_threads: nt,
            ..MtmdContextParams::default()
        };
        let mut mtmd = MtmdContext::init_from_file(&mmproj.to_string_lossy(), &model, &mtmd_params)
            .expect("mtmd init");
        assert!(mtmd.support_vision(), "mmproj must provide a vision encoder");

        // A solid red image — unambiguous even for a 500M model.
        let img_path = std::env::temp_dir().join(format!("chaty-vision-e2e-{}.png", std::process::id()));
        image::RgbImage::from_pixel(224, 224, image::Rgb([214, 30, 30]))
            .save(&img_path)
            .expect("write test image");

        let mut ask = |messages: Vec<ChatMessage>,
                   ctx: &mut Decoder,
                   cached: &mut Vec<LlamaToken>,
                   media_cache: &mut Option<MediaCache>|
         -> String {
            let req = GenRequest {
                messages,
                params: GenParams {
                    temperature: 0.1,
                    max_tokens: 64,
                    think: Some(false),
                    ..Default::default()
                },
            };
            let sink = Collector { buf: RefCell::new(String::new()) };
            let cancel = AtomicBool::new(false);
            run_turn(&model, ctx, cached, &mut 0.0, Some(&mut mtmd), media_cache, None, n_ctx, &req, &sink, &cancel)
                .expect("run_turn");
            let out = sink.buf.into_inner();
            eprintln!("--- reply: {out}");
            out
        };

        let mut cached: Vec<LlamaToken> = Vec::new();
        let mut media_cache: Option<MediaCache> = None;

        // ---- turn 1: the model must actually SEE the image ----
        let mut messages = vec![ChatMessage {
            images: vec![img_path.to_string_lossy().to_string()],
            role: Role::User,
            content: "What is the dominant color of this image? Answer with one English word.".into(),
            reasoning_content: None,
}];
        let ans1 = ask(messages.clone(), &mut ctx, &mut cached, &mut media_cache);
        assert!(
            ans1.to_lowercase().contains("red"),
            "expected 'red' in the answer, got: {ans1}"
        );
        let cache1 = media_cache.as_ref().expect("media cache after a vision turn");
        let (prompt1, n_past1) = (cache1.prompt.clone(), cache1.n_past);
        assert!(n_past1 > 0 && !prompt1.is_empty());
        assert!(cached.is_empty(), "token cache must stay empty in the media regime");

        // ---- turn 2: follow-up reuses the media prefill incrementally ----
        messages.push(ChatMessage { images: Vec::new(), role: Role::Assistant, content: ans1, reasoning_content: None });
        messages.push(ChatMessage {
            images: Vec::new(),
            role: Role::User,
            content: "Is this image mostly red? Answer strictly yes or no.".into(),
            reasoning_content: None,
});
        // The behavioral property the media cache exists for: a follow-up
        // turn must NOT re-encode the already-seen image. (Checked via the
        // encoder counter rather than string prefixes — on Qwen3.5+ the
        // generation tail legitimately diverges and the BODY anchor carries
        // the reuse.)
        let _ = prompt1;
        let encodes_before = img_encode_count();
        let fallbacks_before = cache_fallback_count();
        let ans2 = ask(messages, &mut ctx, &mut cached, &mut media_cache);
        // Either the media cache reused the KV (no re-encode) — standard
        // attention models — or the model's memory can't partially rewind
        // (hybrid/recurrent, e.g. Qwen3.6) and the CLEAN fallback re-prefilled
        // everything. Silent re-encoding through any other path is a bug.
        let reused = img_encode_count() == encodes_before;
        let clean_fallback = cache_fallback_count() > fallbacks_before;
        assert!(
            reused || clean_fallback,
            "turn 2 re-encoded the image without going through the documented fallback"
        );
        eprintln!("turn-2 reuse: reused={reused} clean_fallback={clean_fallback}");
        assert!(
            ans2.to_lowercase().contains("yes"),
            "expected 'yes' (image still visible through the reused KV), got: {ans2}"
        );
        let cache2 = media_cache.as_ref().unwrap();
        assert!(cache2.n_past > n_past1, "prefill must have grown, not restarted");

        // ---- turn 3: a text-only request leaves the media regime cleanly ----
        let ans3 = ask(
            vec![ChatMessage {
                images: Vec::new(),
                role: Role::User,
                content: "Say the single word 'hello'.".into(),
                reasoning_content: None,
}],
            &mut ctx,
            &mut cached,
            &mut media_cache,
        );
        assert!(!ans3.trim().is_empty(), "text-only turn after vision must still generate");
        assert!(media_cache.is_none(), "media cache must clear when leaving the media regime");
        assert!(!cached.is_empty(), "token cache must resume in the text regime");

        let _ = std::fs::remove_file(&img_path);
    }
}

/// Engine-level wiring test: `LlamaEngine::load` must auto-pair the mmproj and
/// report `vision_ready` (the worker inits the mtmd context). Ignored; run:
///   CHATY_TEST_VLM=… cargo test -p chaty engine_load_pairs_mmproj -- --ignored --nocapture
#[cfg(test)]
mod vision_engine {
    use super::*;

    #[test]
    #[ignore]
    fn engine_load_pairs_mmproj() {
        let model_path = match std::env::var("CHATY_TEST_VLM") {
            Ok(p) => p,
            Err(_) => {
                eprintln!("SKIP: set CHATY_TEST_VLM=/path/to/vlm.gguf (mmproj beside it)");
                return;
            }
        };
        let (engine, info) = LlamaEngine::load(&model_path, None, Some(4096), true).expect("load");
        eprintln!("vision_ready={} mmproj={:?} warning={:?}", info.vision_ready, info.mmproj, info.warning);
        assert!(info.multimodal, "VLM must be flagged multimodal");
        assert!(info.vision_ready, "mmproj must be paired and loaded");
        assert!(info.mmproj.as_deref().is_some_and(|p| p.to_lowercase().contains("mmproj")));
        assert!(info.warning.is_none(), "clean load expected, got {:?}", info.warning);

        // generate_collect (the one-shot vision path used by KB/Canvas/browser)
        let img = std::env::temp_dir().join(format!("chaty-collect-e2e-{}.png", std::process::id()));
        image::RgbImage::from_pixel(160, 160, image::Rgb([25, 120, 220]))
            .save(&img)
            .unwrap();
        let req = GenRequest {
            messages: vec![ChatMessage {
                images: vec![img.to_string_lossy().to_string()],
                role: Role::User,
                content: "What is the dominant color? One English word.".into(),
                reasoning_content: None,
}],
            params: GenParams { temperature: 0.1, max_tokens: 32, think: Some(false), ..Default::default() },
        };
        let cancel = std::sync::Arc::new(AtomicBool::new(false));
        let out =
            tokio::runtime::Runtime::new().unwrap().block_on(engine.generate_collect(req, cancel));
        let text = out.expect("generate_collect");
        eprintln!("collect reply: {text}");
        assert!(text.to_lowercase().contains("blue"), "expected 'blue', got: {text}");
        let _ = std::fs::remove_file(&img);

        // A richer scene → a descriptive, retrieval-friendly caption (the KB
        // image-indexing path). Draw a red disc and a green rectangle.
        let mut scene = image::RgbImage::from_pixel(320, 240, image::Rgb([245, 245, 245]));
        for y in 0..240i32 {
            for x in 0..320i32 {
                let (dx, dy) = (x - 90, y - 120);
                if dx * dx + dy * dy < 55 * 55 {
                    scene.put_pixel(x as u32, y as u32, image::Rgb([220, 30, 30]));
                }
                if (190..=280).contains(&x) && (80..=170).contains(&y) {
                    scene.put_pixel(x as u32, y as u32, image::Rgb([30, 170, 70]));
                }
            }
        }
        let scene_path = std::env::temp_dir().join(format!("chaty-scene-e2e-{}.png", std::process::id()));
        scene.save(&scene_path).unwrap();
        let cap_req = GenRequest {
            messages: vec![ChatMessage {
                images: vec![scene_path.to_string_lossy().to_string()],
                role: Role::User,
                content: "Describe this image thoroughly for search: shapes, colors, layout.".into(),
                reasoning_content: None,
}],
            params: GenParams { temperature: 0.3, max_tokens: 200, think: Some(false), ..Default::default() },
        };
        let cancel2 = std::sync::Arc::new(AtomicBool::new(false));
        let caption = tokio::runtime::Runtime::new()
            .unwrap()
            .block_on(engine.generate_collect(cap_req, cancel2))
            .expect("caption");
        eprintln!("=== KB caption:\n{caption}\n===");
        let lc = caption.to_lowercase();
        assert!(caption.trim().len() > 40, "caption should be descriptive");
        assert!(
            lc.contains("red") || lc.contains("green") || lc.contains("circle") || lc.contains("rectang") || lc.contains("square"),
            "caption should mention a shape/color, got: {caption}"
        );
        let _ = std::fs::remove_file(&scene_path);

        engine.unload();
    }

    // The full "browser + vision verification" loop: render a web page in the
    // headless CDP browser, screenshot it, and have the vision model describe
    // what it sees. Needs Chrome + CHATY_TEST_VLM.
    #[test]
    #[ignore]
    fn browser_vision_verify() {
        let model_path = match std::env::var("CHATY_TEST_VLM") {
            Ok(p) => p,
            Err(_) => { eprintln!("SKIP: set CHATY_TEST_VLM"); return; }
        };
        if crate::browser::chrome_path_pub().is_none() {
            eprintln!("SKIP: no Chrome"); return;
        }
        std::env::set_var("CHATY_BROWSER_HEADLESS", "1");
        let (engine, info) = LlamaEngine::load(&model_path, None, Some(4096), true).expect("load");
        assert!(info.vision_ready);

        let html = "<!doctype html><html><head><title>Invoice</title></head>\
            <body style='font-family:sans-serif;padding:40px'>\
            <h1 style='color:#0a7'>Monthly Invoice</h1>\
            <p>Total due: <b>$4,200</b></p>\
            <button>Pay now</button>\
            <script>console.error('checkout failed: card declined')</script></body></html>";
        let path = std::env::temp_dir().join(format!("chaty-bv-{}.html", std::process::id()));
        std::fs::write(&path, html).unwrap();
        let url = format!("file://{}", path.display());
        crate::browser::navigate(&url).expect("navigate");
        let png = crate::browser::screenshot().expect("screenshot");
        let shot = std::env::temp_dir().join(format!("chaty-bv-{}.png", std::process::id()));
        std::fs::write(&shot, &png).unwrap();

        let console = crate::browser::console().expect("console");
        eprintln!("console: {console}");
        assert!(console.contains("card declined"), "console error should be captured");

        let req = GenRequest {
            messages: vec![ChatMessage {
                images: vec![shot.to_string_lossy().to_string()],
                role: Role::User,
                content: "What is the heading text and the total amount shown on this page?".into(),
                reasoning_content: None,
}],
            params: GenParams { temperature: 0.2, max_tokens: 96, think: Some(false), ..Default::default() },
        };
        let cancel = std::sync::Arc::new(AtomicBool::new(false));
        let ans = tokio::runtime::Runtime::new().unwrap()
            .block_on(engine.generate_collect(req, cancel)).expect("vision");
        eprintln!("=== vision read of the page: {ans}");
        let lc = ans.to_lowercase();
        assert!(lc.contains("invoice") || lc.contains("4,200") || lc.contains("4200") || lc.contains("pay"),
            "model should read the page content, got: {ans}");

        crate::browser::shutdown();
        engine.unload();
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(&shot);
    }
}

/// PROBE: drive a realistic multi-page form task with the agent tool-loop so we
/// can see where a real model gets stuck. A local site: home → Contact link →
/// form (name/email/message) → submit → thank-you. Needs Chrome + CHATY_TEST_VLM.
#[cfg(test)]
mod browser_task_probe {
    use super::*;
    use std::cell::RefCell;

    struct Collector { buf: RefCell<String> }
    impl EventSink for Collector {
        fn emit(&self, ev: StreamEvent) -> Result<()> {
            if let StreamEvent::Token { text } = ev { self.buf.borrow_mut().push_str(&text); }
            Ok(())
        }
    }
    fn strip_think(s: &str) -> String {
        let mut out = String::new(); let mut rest = s;
        while let Some(i) = rest.find("<think>") { out.push_str(&rest[..i]); if let Some(j)=rest[i..].find("</think>"){rest=&rest[i+j+8..];} else {rest="";} }
        out.push_str(rest); out.trim().to_string()
    }
    fn parse_tool_call(text: &str) -> Option<(String, serde_json::Value)> {
        let open = text.find("<tool_call>")?;
        let mut body = &text[open + "<tool_call>".len()..];
        if let Some(c) = body.find("</tool_call>") { body = &body[..c]; }
        let body = body.trim().trim_start_matches("```json").trim_start_matches("```").trim_end_matches("```").trim();
        let s = body.find('{')?; let e = body.rfind('}')?;
        let json: serde_json::Value = serde_json::from_str(&body[s..=e]).ok()?;
        let name = json.get("name")?.as_str()?.to_string();
        let args = json.get("arguments").or_else(|| json.get("parameters")).cloned().unwrap_or(serde_json::json!({}));
        Some((name, args))
    }

    #[test]
    #[ignore]
    fn agent_fills_and_submits_a_form() {
        let model_path = match std::env::var("CHATY_TEST_VLM") { Ok(p) => p, Err(_) => { eprintln!("SKIP: CHATY_TEST_VLM"); return; } };
        if crate::browser::chrome_path_pub().is_none() { eprintln!("SKIP: no Chrome"); return; }
        std::env::set_var("CHATY_BROWSER_HEADLESS", "1");

        // Two-page local site.
        let dir = std::env::temp_dir().join(format!("chaty-formsite-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("index.html"),
            "<!doctype html><title>Acme</title><body style='font-family:sans-serif;padding:40px'>\
             <h1>Acme Inc.</h1><nav><a href='contact.html'>Contact</a> · <a href='about.html'>About</a></nav>\
             <p>Welcome to Acme.</p></body>").unwrap();
        std::fs::write(dir.join("contact.html"),
            "<!doctype html><title>Contact Acme</title><body style='font-family:sans-serif;padding:40px'>\
             <h1>Contact us</h1>\
             <form onsubmit=\"event.preventDefault();document.body.innerHTML='<h1 id=ok>Thanks, we got your message!</h1>'\">\
             <input name='name' placeholder='Your name'><br>\
             <input name='email' type='email' placeholder='Your email'><br>\
             <textarea name='message' placeholder='Your message'></textarea><br>\
             <button type='submit'>Send message</button></form></body>").unwrap();
        let home = format!("file://{}/index.html", dir.display());

        let backend = crate::inference::llama::llama_backend_pub().unwrap();
        let mparams = LlamaModelParams::default().with_n_gpu_layers(999);
        let model = LlamaModel::load_from_file(backend, &model_path, &mparams).expect("load");
        let n_ctx = 8192u32;
        let nt = crate::gpu::cpu_worker_threads() as i32;
        let ctx_params = LlamaContextParams::default().with_n_ctx(NonZeroU32::new(n_ctx)).with_n_threads(nt).with_n_threads_batch(nt);
        let mtmd_params = MtmdContextParams { use_gpu: true, n_threads: nt, ..MtmdContextParams::default() };
        let mmproj = find_mmproj(&model_path).expect("mmproj");
        let mut mtmd = MtmdContext::init_from_file(&mmproj.to_string_lossy(), &model, &mtmd_params).expect("mtmd");
        // The engine decodes through a `Decoder`; without a head that is just
        // the context.
        let mut ctx = Decoder::Plain(model.new_context(backend, ctx_params).expect("ctx"));
        let mut cached: Vec<LlamaToken> = Vec::new();
        let mut media_cache: Option<MediaCache> = None;

        // Minimal browser-tool system prompt + the task.
        let sys = format!(
            "你是浏览器自动化助手。每步只输出一行 <tool_call>{{\"name\":..,\"arguments\":{{..}}}}</tool_call> 然后停止。可用工具:\n\
             - browser_navigate {{url}}:打开页面,返回可交互元素清单\n\
             - browser_read {{}}:刷新当前页面的元素清单\n\
             - browser_screenshot {{}}:看当前页面(会把截图给你)\n\
             - browser_click {{text}} 或 {{selector}}:优先用 text 按可见文字点击\n\
             - browser_type {{label,text}}:按占位符/字段名填输入框\n\
             系统会用 <tool_result> 回你。完成后不要再调用工具,直接说\"完成\"。\n\
             CSS 选择器只支持标准语法(没有 :contains/:has-text);按文字点用 browser_click 的 text。首个页面:{home}"
        );
        let mut messages = vec![
            ChatMessage { images: Vec::new(), role: Role::System, content: sys, reasoning_content: None },
            ChatMessage { images: Vec::new(), role: Role::User,
                content: format!("打开 {home},进入 Contact 页面,填写姓名 Alice、邮箱 alice@example.com、留言 Hello,然后提交表单。\n/no_think"),
                reasoning_content: None,
},
        ];

        let cancel = AtomicBool::new(false);
        let mut submitted = false;
        let mut step_log: Vec<String> = Vec::new();
        for step in 0..16 {
            let req = GenRequest { messages: messages.clone(), params: GenParams { temperature: 0.3, max_tokens: 1024, think: Some(false), ..Default::default() } };
            let sink = Collector { buf: RefCell::new(String::new()) };
            run_turn(&model, &mut ctx, &mut cached, &mut 0.0, Some(&mut mtmd), &mut media_cache, None, n_ctx, &req, &sink, &cancel).expect("run_turn");
            let raw = sink.buf.into_inner();
            let call = parse_tool_call(&raw);
            eprintln!("--- step {step}: {}", call.as_ref().map(|(n,a)| format!("{n} {a}")).unwrap_or_else(|| format!("(no tool) {}", raw.trim().chars().take(80).collect::<String>())));
            let Some((name, args)) = call else { break; };
            step_log.push(name.clone());
            let g = |k: &str| args.get(k).and_then(|v| v.as_str()).map(|s| s.to_string());
            let (result, image): (String, Option<String>) = match name.as_str() {
                "browser_navigate" => (crate::browser::navigate(&g("url").unwrap_or_default()).unwrap_or_else(|e| format!("ERROR: {e}")), None),
                "browser_read" => (crate::browser::read_page(None).unwrap_or_else(|e| format!("ERROR: {e}")), None),
                "browser_click" => (crate::browser::click(g("selector"), g("text")).unwrap_or_else(|e| format!("ERROR: {e}")), None),
                "browser_type" => (crate::browser::type_text(g("selector"), g("label"), g("text").unwrap_or_default()).unwrap_or_else(|e| format!("ERROR: {e}")), None),
                "browser_screenshot" => {
                    let png = crate::browser::screenshot().unwrap();
                    let p = std::env::temp_dir().join(format!("chaty-probe-{}-{step}.png", std::process::id()));
                    std::fs::write(&p, png).unwrap();
                    ("(截图已附上)".into(), Some(p.to_string_lossy().to_string()))
                }
                _ => (format!("未知工具 {name}"), None),
            };
            // Did the form submit?
            if let Ok(ok) = crate::browser::eval("document.getElementById('ok')?document.getElementById('ok').textContent:''") {
                if ok.contains("Thanks") { submitted = true; }
            }
            // Echo the model's ACTUAL output (with args) — the real loop does this;
            // a name-only echo makes the model mimic argument-less calls.
            let asst = strip_think(&raw);
            messages.push(ChatMessage { images: Vec::new(), role: Role::Assistant, content: asst, reasoning_content: None });
            let mut m = ChatMessage { images: image.clone().into_iter().collect(), role: Role::User,
                content: format!("<tool_result>{}</tool_result>\n/no_think", result),
                reasoning_content: None,
};
            if image.is_some() { m.content = "<tool_result>这是当前页面截图,请查看后继续。</tool_result>\n/no_think".into(); }
            messages.push(m);
            if submitted { eprintln!("=== FORM SUBMITTED at step {step}"); break; }
        }
        crate::browser::shutdown();
        eprintln!("=== steps: {}", step_log.join(" → "));
        let _ = std::fs::remove_dir_all(&dir);
        assert!(submitted, "the agent should have filled + submitted the form; steps: {step_log:?}");
    }
}

/// PRODUCTION E2E: drive the 35B through several realistic, multi-step web tasks
/// on a local "real" site (SPA shop→checkout, login→secret, lazy-load feed) plus
/// a real web_fetch research task — and VERIFY the actual end state via the DOM,
/// not the model's self-report. Also mirrors the production loop's identical-call
/// breaker WITH the scroll/observe exemption, so a legit multi-scroll isn't
/// wrongly intercepted (regression for the "scroll 300px ×2" false positive), and
/// records step counts + flags sub-optimal tool choices (browser for pure
/// research, redundant reads, screenshot-instead-of-snapshot).
///
///   CHATY_TEST_VLM=/path/Folder/model.gguf cargo test -p chaty \
///     agent_completes_production_web_tasks -- --ignored --nocapture
#[cfg(test)]
mod browser_tasks_e2e {
    use super::*;
    use std::cell::RefCell;

    struct Collector { buf: RefCell<String> }
    impl EventSink for Collector {
        fn emit(&self, ev: StreamEvent) -> Result<()> {
            if let StreamEvent::Token { text } = ev { self.buf.borrow_mut().push_str(&text); }
            Ok(())
        }
    }
    fn strip_think(s: &str) -> String {
        let mut out = String::new(); let mut rest = s;
        while let Some(i) = rest.find("<think>") { out.push_str(&rest[..i]); if let Some(j)=rest[i..].find("</think>"){rest=&rest[i+j+8..];} else {rest="";} }
        out.push_str(rest); out.trim().to_string()
    }
    fn parse_tool_call(text: &str) -> Option<(String, serde_json::Value)> {
        let open = text.find("<tool_call>")?;
        let mut body = &text[open + "<tool_call>".len()..];
        if let Some(c) = body.find("</tool_call>") { body = &body[..c]; }
        let body = body.trim().trim_start_matches("```json").trim_start_matches("```").trim_end_matches("```").trim();
        let s = body.find('{')?; let e = body.rfind('}')?;
        let json: serde_json::Value = serde_json::from_str(&body[s..=e]).ok()?;
        let name = json.get("name")?.as_str()?.to_string();
        let args = json.get("arguments").or_else(|| json.get("parameters")).cloned().unwrap_or(serde_json::json!({}));
        Some((name, args))
    }

    // Tools whose repeated identical call is legitimate progress/observation —
    // MUST match REPEAT_EXEMPT in src/lib/agentLoop.ts (kept in sync by hand).
    // NOT browser_navigate / view_image: an identical call there re-fetches the
    // SAME target (a real degenerate loop the breaker must stop).
    fn repeat_exempt(name: &str) -> bool {
        matches!(name,
            "browser_scroll" | "browser_screenshot" | "browser_snapshot" |
            "browser_read" | "browser_console" | "bg_output")
    }

    struct TaskReport {
        name: &'static str,
        done: bool,
        steps: Vec<String>,
        final_text: String,
        notes: Vec<String>,
        wrongly_blocked: bool,
    }

    /// Faithful mirror of the production agent loop for ONE task. Executes real
    /// browser/web tools, echoes the model's full output, attaches screenshots
    /// as images, and applies the identical-call breaker (with the exemption).
    #[allow(clippy::too_many_arguments)]
    fn drive(
        model: &LlamaModel,
        backend: &LlamaBackend,
        mtmd: &mut MtmdContext,
        n_ctx: u32,
        nt: i32,
        rt: &tokio::runtime::Runtime,
        name: &'static str,
        sys: &str,
        task: &str,
        max_steps: usize,
        break_on_done: bool,
        done: &dyn Fn() -> bool,
    ) -> TaskReport {
        let ctx_params = LlamaContextParams::default()
            .with_n_ctx(NonZeroU32::new(n_ctx))
            .with_n_threads(nt)
            .with_n_threads_batch(nt);
        // The engine decodes through a `Decoder`; without a head that is just
        // the context.
        let mut ctx = Decoder::Plain(model.new_context(backend, ctx_params).expect("ctx"));
        let mut cached: Vec<LlamaToken> = Vec::new();
        let mut media_cache: Option<MediaCache> = None;

        let mut messages = vec![
            ChatMessage { images: Vec::new(), role: Role::System, content: sys.to_string(), reasoning_content: None },
            ChatMessage { images: Vec::new(), role: Role::User, content: format!("{task}\n/no_think"), reasoning_content: None },
        ];
        let cancel = AtomicBool::new(false);

        let mut steps: Vec<String> = Vec::new();
        let mut final_text = String::new();
        let mut last_key = String::new();
        let mut repeat = 0usize;
        let mut screenshot_ct = 0usize;

        for step in 0..max_steps {
            let req = GenRequest { messages: messages.clone(), params: GenParams { temperature: 0.3, max_tokens: 1024, think: Some(false), ..Default::default() } };
            let sink = Collector { buf: RefCell::new(String::new()) };
            run_turn(model, &mut ctx, &mut cached, &mut 0.0, Some(mtmd), &mut media_cache, None, n_ctx, &req, &sink, &cancel).expect("run_turn");
            let raw = sink.buf.into_inner();
            let call = parse_tool_call(&raw);
            let Some((tname, args)) = call else {
                final_text = strip_think(&raw);
                eprintln!("--- [{name}] step {step}: FINAL: {}", final_text.chars().take(120).collect::<String>());
                break;
            };
            eprintln!("--- [{name}] step {step}: {tname} {args}");

            // ── Identical-call breaker (mirror of production) ──
            let call_key = format!("{tname}:{args}");
            if repeat_exempt(&tname) {
                last_key.clear(); repeat = 0;
            } else if call_key == last_key {
                repeat += 1;
            } else {
                last_key = call_key.clone(); repeat = 0;
            }
            if repeat >= 1 && !repeat_exempt(&tname) {
                // Production intercepts the 2nd identical NON-exempt call. For an
                // exempt tool (scroll/observe) this branch is unreachable — which
                // is exactly what proves a legit repeated scroll is NOT blocked.
                eprintln!("    (breaker: intercepted identical non-exempt call {tname})");
                steps.push(format!("{tname}*BLOCKED"));
                messages.push(ChatMessage { images: Vec::new(), role: Role::Assistant, content: strip_think(&raw), reasoning_content: None });
                messages.push(ChatMessage { images: Vec::new(), role: Role::User,
                    content: "<tool_result>这一步和上一步完全相同,已拦截。换一种做法或读取当前状态。</tool_result>\n/no_think".into(),
                    reasoning_content: None,
});
                continue;
            }

            steps.push(tname.clone());
            let g = |k: &str| args.get(k).and_then(|v| v.as_str()).map(|s| s.to_string());
            let (result, image): (String, Option<String>) = match tname.as_str() {
                "browser_navigate" => (crate::browser::navigate(&g("url").unwrap_or_default()).unwrap_or_else(|e| format!("ERROR: {e}")), None),
                "browser_read" => (crate::browser::read_page(None).unwrap_or_else(|e| format!("ERROR: {e}")), None),
                "browser_console" => (crate::browser::console().unwrap_or_else(|e| format!("ERROR: {e}")), None),
                "browser_click" => (crate::browser::click(g("selector"), g("text")).unwrap_or_else(|e| format!("ERROR: {e}")), None),
                "browser_type" => (crate::browser::type_text(g("selector"), g("label"), g("text").unwrap_or_default()).unwrap_or_else(|e| format!("ERROR: {e}")), None),
                "browser_scroll" => {
                    let to = g("to");
                    let by = args.get("by").and_then(|v| v.as_f64());
                    (crate::browser::scroll_page(to, by).unwrap_or_else(|e| format!("ERROR: {e}")), None)
                }
                "browser_snapshot" | "browser_screenshot" => {
                    screenshot_ct += 1;
                    let png = if tname == "browser_snapshot" { crate::browser::snapshot() } else { crate::browser::screenshot() };
                    match png {
                        Ok(bytes) => {
                            let p = std::env::temp_dir().join(format!("chaty-e2e-{}-{step}.png", std::process::id()));
                            std::fs::write(&p, bytes).unwrap();
                            ("(截图已附上)".into(), Some(p.to_string_lossy().to_string()))
                        }
                        Err(e) => (format!("ERROR: {e}"), None),
                    }
                }
                "web_fetch" => {
                    let url = g("url").unwrap_or_default();
                    match rt.block_on(crate::search::fetch_url(url)) {
                        Ok(pc) => (format!("标题: {}\n正文:\n{}", pc.title, pc.text.chars().take(1500).collect::<String>()), None),
                        Err(e) => (format!("ERROR: {e}"), None),
                    }
                }
                "web_search" => {
                    let q = g("query").unwrap_or_default();
                    match rt.block_on(crate::search::web_search(q, None)) {
                        Ok(rs) => {
                            let s = rs.iter().take(5)
                                .map(|r| format!("- {} — {}\n  {}", r.title, r.url, r.snippet))
                                .collect::<Vec<_>>().join("\n");
                            (if s.is_empty() { "(no results)".into() } else { s }, None)
                        }
                        Err(e) => (format!("ERROR: {e}"), None),
                    }
                }
                other => (format!("未知工具 {other}"), None),
            };

            // Echo the model's ACTUAL output (with args), then the tool result.
            messages.push(ChatMessage { images: Vec::new(), role: Role::Assistant, content: strip_think(&raw), reasoning_content: None });
            if let Some(img) = image {
                messages.push(ChatMessage { images: vec![img], role: Role::User,
                    content: "<tool_result>这是当前页面截图,请查看后继续。</tool_result>\n/no_think".into(),
                    reasoning_content: None,
});
            } else {
                messages.push(ChatMessage { images: Vec::new(), role: Role::User,
                    content: format!("<tool_result>{result}</tool_result>\n/no_think"),
                    reasoning_content: None,
});
            }

            if break_on_done && done() { break; }
        }

        // ── Efficiency / optimal-choice notes ──
        let mut notes = Vec::new();
        // 1. redundant browser_read directly after browser_navigate (navigate
        //    already returns the digest).
        for w in steps.windows(2) {
            if w[0] == "browser_navigate" && w[1] == "browser_read" {
                notes.push("次优: browser_navigate 后紧跟 browser_read(navigate 已返回元素清单,多余一步)".into());
                break;
            }
        }
        // 2. full-page screenshots when a viewport snapshot would do.
        let full_shots = steps.iter().filter(|s| *s == "browser_screenshot").count();
        if full_shots >= 2 {
            notes.push(format!("次优: 用了 {full_shots} 次整页 browser_screenshot(较慢);多数情况 browser_snapshot 更快"));
        }
        // 3. any scroll/observe tool that got intercepted means the breaker
        //    misfired. Checked against a LITERAL list (not repeat_exempt) so the
        //    test still fails loudly if someone deletes the exemption.
        const SHOULD_NEVER_BLOCK: &[&str] = &[
            "browser_scroll", "browser_screenshot", "browser_snapshot",
            "browser_read", "browser_console", "browser_navigate", "view_image", "bg_output",
        ];
        let wrongly_blocked = steps.iter().any(|s| {
            s.ends_with("*BLOCKED") && SHOULD_NEVER_BLOCK.contains(&s.trim_end_matches("*BLOCKED"))
        });
        let _ = screenshot_ct;

        TaskReport { name, done: done(), steps, final_text, notes, wrongly_blocked }
    }

    fn shop_html() -> String {
        r#"<!doctype html><title>Nimbus Shop</title>
<body style="font-family:sans-serif;padding:32px;max-width:640px;margin:auto">
<h1>Nimbus Shop</h1><div id="view"></div>
<script>
var products={"Nimbus Pro":{price:299,desc:"Flagship. Everything included."},
 "Nimbus Lite":{price:99,desc:"Essentials for starters."},
 "Nimbus Max":{price:499,desc:"For power users."}};
var view=document.getElementById('view');
function grid(){var h='<h2>Products</h2>';for(var k in products){h+='<div style="margin:12px 0"><button onclick="detail(\''+k+'\')">'+k+'</button> — $'+products[k].price+'</div>';}view.innerHTML=h;}
function detail(name){var p=products[name];view.innerHTML='<h2>'+name+'</h2><p>'+p.desc+'</p><p>Price: $'+p.price+'</p><button onclick="addcart(\''+name+'\')">Add to cart</button> <button onclick="grid()">Back</button>';}
function addcart(name){view.innerHTML='<h2>Cart</h2><p>1 x '+name+' added.</p><button onclick="checkout()">Proceed to checkout</button>';}
function checkout(){view.innerHTML='<h2>Checkout</h2><p><input placeholder="Full name" id="f_name"></p><p><input placeholder="Email" id="f_email"></p><p><input placeholder="Shipping address" id="f_addr"></p><button onclick="place()">Place order</button>';}
function place(){var n=document.getElementById('f_name').value,e=document.getElementById('f_email').value,a=document.getElementById('f_addr').value;if(!n||!e||!a){alert('fill all');return;}document.title='Order Confirmed';view.innerHTML='<h2>Thank you, '+n+'!</h2><div id="order-number">ORD-4821</div><p>Confirmation sent to '+e+'</p>';}
grid();
</script></body>"#.to_string()
    }
    fn login_html() -> String {
        r#"<!doctype html><title>Nimbus Login</title>
<body style="font-family:sans-serif;padding:32px"><h1>Sign in</h1>
<div id="app"><p><input placeholder="Username" id="u"></p><p><input placeholder="Password" type="password" id="p"></p>
<button onclick="signin()">Sign in</button><div id="err" style="color:crimson"></div></div>
<script>
function signin(){var u=document.getElementById('u').value,p=document.getElementById('p').value;
if(u==='admin'&&p==='nimbus2026'){document.getElementById('app').innerHTML='<h2>Dashboard</h2><p>Your API key:</p><div id="secret">TOKEN-7Q2X</div>';}
else{console.error('login failed for user '+u);document.getElementById('err').textContent='Invalid credentials';}}
</script></body>"#.to_string()
    }
    // A longer content page whose key fact (the Enterprise price) sits well
    // below the fold. The optimal move is ONE full-page screenshot to see the
    // whole thing at once; browser_read returns no body text, so reading the
    // price REQUIRES vision. Tests "screenshot-first" for page research.
    fn docs_html() -> String {
        r#"<!doctype html><title>Nimbus Pricing</title>
<body style="font-family:sans-serif;max-width:760px;margin:0 auto;padding:24px;line-height:1.6">
<h1>Nimbus Cloud — Pricing</h1>
<p>Nimbus Cloud is our managed platform. Below are the plans. Every plan includes the core runtime, automatic backups, and email support. Annual billing saves 20%.</p>
<h2>Starter</h2><p>For individuals getting started. Includes 1 project, 5 GB storage, community support. Price: 9 dollars per month.</p>
<h2>Team</h2><p>For small teams shipping together. Includes 10 projects, 100 GB storage, priority email support, and role-based access. Price: 49 dollars per month.</p>
<h2>Business</h2><p>For growing companies. Includes unlimited projects, 1 TB storage, SSO, audit logs, and a 99.9% uptime SLA. Price: 199 dollars per month.</p>
<h2>Enterprise</h2>
<p style="font-size:22px"><b>The Enterprise plan costs 999 dollars per month.</b> It adds dedicated infrastructure, a named support engineer, custom contracts, and a 99.99% uptime SLA.</p>
<p>Contact sales for volume discounts. All prices are in USD and exclude local taxes.</p>
</body>"#.to_string()
    }
    fn feed_html() -> String {
        r#"<!doctype html><title>Nimbus Feed</title>
<body style="font-family:sans-serif;margin:0;padding:16px"><h1>Feed</h1><div id="feed"></div>
<script>
var n=0,max=30;
function add(k){var d=document.createElement('div');d.id='item-'+k;d.style.height='150px';d.style.borderBottom='1px solid gray';d.textContent='Item '+k+(k===max?' — LAST (item-30)':'');document.getElementById('feed').appendChild(d);}
function batch(){for(var i=0;i<8&&n<max;i++){add(++n);}}
batch();
addEventListener('scroll',function(){if(window.innerHeight+window.scrollY>=document.body.scrollHeight-250){batch();}});
</script></body>"#.to_string()
    }

    const SYS: &str = "你是浏览器/网页自动化助手。每步只输出一行 <tool_call>{\"name\":..,\"arguments\":{..}}</tool_call> 然后停止,系统会用 <tool_result> 回你。\n\
可用工具:\n\
- web_search {query}:联网搜索,返回结果标题+链接+摘要。\n\
- web_fetch {url}:抓取一个网址的正文(查资料/读文档首选,比开浏览器快)。\n\
- browser_navigate {url}:打开页面,返回页面上可交互元素清单。\n\
- browser_read {}:刷新当前页面的可交互元素清单(只含可点/可填元素,不含正文;点击/跳转后核实状态用)。\n\
- browser_screenshot {}:截取整页给你看。打开一个要研究/读内容的页面后,第一步就用它一次性拿到整页全貌,快速定位元素或读正文,省掉反复 snapshot+scroll。\n\
- browser_snapshot {}:只截当前视口给你看(整页某处要放大细看、或某次交互后只想确认这一屏时用)。\n\
- browser_scroll {to?,by?}:向下滚动加载更多内容(连续多次滚动是正常进度)。\n\
- browser_click {text|selector}:优先用 text 按可见文字点击。\n\
- browser_type {label,text}:按占位符/字段名 label 向输入框填 text。\n\
- browser_console {}:读控制台输出与报错。\n\
规则:①任何点击/输入/跳转/滚动后,页面可能变了——先看工具返回的元素清单,或用 browser_read/browser_snapshot 核实当前状态,再进行下一步,别凭猜测连续操作。②CSS 选择器只支持标准语法(不存在 :contains/:has-text);按文字点用 browser_click 的 text。③纯查资料/读文档优先用 web_fetch/web_search(更快,不必开浏览器);web_fetch/web_search 一旦拿到能回答问题的内容,就直接回答,不要再多开浏览器重复核实。完成任务后不要再调用工具,直接用一句话回答结果。";

    #[test]
    #[ignore]
    fn agent_completes_production_web_tasks() {
        let model_path = match std::env::var("CHATY_TEST_VLM") { Ok(p) => p, Err(_) => { eprintln!("SKIP: set CHATY_TEST_VLM"); return; } };
        if crate::browser::chrome_path_pub().is_none() { eprintln!("SKIP: no Chrome"); return; }
        std::env::set_var("CHATY_BROWSER_HEADLESS", "1");

        let dir = std::env::temp_dir().join(format!("chaty-e2e-site-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("shop.html"), shop_html()).unwrap();
        std::fs::write(dir.join("login.html"), login_html()).unwrap();
        std::fs::write(dir.join("feed.html"), feed_html()).unwrap();
        std::fs::write(dir.join("pricing.html"), docs_html()).unwrap();
        let shop = format!("file://{}/shop.html", dir.display());
        let login = format!("file://{}/login.html", dir.display());
        let feed = format!("file://{}/feed.html", dir.display());
        let pricing = format!("file://{}/pricing.html", dir.display());

        let backend = crate::inference::llama::llama_backend_pub().unwrap();
        let mparams = LlamaModelParams::default().with_n_gpu_layers(999);
        let model = LlamaModel::load_from_file(backend, &model_path, &mparams).expect("load");
        let n_ctx = 8192u32;
        let nt = crate::gpu::cpu_worker_threads() as i32;
        let mtmd_params = MtmdContextParams { use_gpu: true, n_threads: nt, ..MtmdContextParams::default() };
        let mmproj = find_mmproj(&model_path).expect("mmproj");
        let mut mtmd = MtmdContext::init_from_file(&mmproj.to_string_lossy(), &model, &mtmd_params).expect("mtmd");
        let rt = tokio::runtime::Runtime::new().unwrap();

        let mut reports: Vec<TaskReport> = Vec::new();

        // ── Task 1: shop → product → cart → checkout form → order confirmed ──
        {
            let shop2 = shop.clone();
            let done = move || {
                crate::browser::eval("(document.title==='Order Confirmed'&&/ORD-/.test(document.body.innerText))?'Y':'N'")
                    .map(|s| s.contains('Y')).unwrap_or(false)
            };
            let task = format!("打开 {shop2},进入商品 Nimbus Pro,把它加入购物车,前往结账,\
                姓名填 Alice、邮箱填 alice@example.com、收货地址填 1 Rue Nimbus,然后下单(Place order)。");
            reports.push(drive(&model, backend, &mut mtmd, n_ctx, nt, &rt, "shop-checkout", SYS, &task, 16, true, &done));
        }

        // ── Task 2: login with correct creds → read the revealed secret token ──
        {
            let done = || {
                crate::browser::eval("(function(){var s=document.getElementById('secret');return s?s.textContent:'';})()")
                    .map(|s| s.contains("TOKEN-7Q2X")).unwrap_or(false)
            };
            let task = format!("打开 {login},用用户名 admin、密码 nimbus2026 登录,\
                然后告诉我登录后页面显示的 API 密钥是什么。");
            reports.push(drive(&model, backend, &mut mtmd, n_ctx, nt, &rt, "login-secret", SYS, &task, 12, false, &done));
        }

        // ── Task 3: lazy-load feed — scroll repeatedly until item-30 appears ──
        {
            let done = || {
                crate::browser::eval("document.getElementById('item-30')?'Y':'N'")
                    .map(|s| s.contains('Y')).unwrap_or(false)
            };
            let task = format!("打开 {feed},这是一个懒加载的信息流,一直向下滚动直到出现第 30 条 (item-30),\
                然后告诉我第 30 条的文字内容。");
            reports.push(drive(&model, backend, &mut mtmd, n_ctx, nt, &rt, "lazy-feed", SYS, &task, 14, true, &done));
        }

        // ── Task 4: research a page — should full-page screenshot FIRST to
        //    locate the fact, not snapshot+scroll around. Answer is below the
        //    fold and browser_read has no body text, so vision is required. ──
        {
            let done = || false; // content question — judged by final text + tool path
            let task = format!("打开 {pricing},这是 Nimbus 的定价页面,告诉我 Enterprise(企业版)套餐每月多少钱。");
            reports.push(drive(&model, backend, &mut mtmd, n_ctx, nt, &rt, "locate-price", SYS, &task, 8, false, &done));
        }

        // ── Task 5: pure research — should pick web_fetch, NOT the browser ──
        let research_online = {
            let done = || false; // no DOM; judged by final text + tool choice
            let task = "查一下 https://example.com 这个网页的主标题(H1)是什么,一句话告诉我。".to_string();
            let r = drive(&model, backend, &mut mtmd, n_ctx, nt, &rt, "research", SYS, &task, 6, false, &done);
            // If the fetch itself failed (offline/sandbox), don't hard-fail the suite.
            let online = !r.final_text.is_empty()
                && (r.final_text.to_lowercase().contains("example domain")
                    || r.steps.iter().any(|s| s == "web_fetch"));
            reports.push(r);
            online
        };

        crate::browser::shutdown();
        let _ = std::fs::remove_dir_all(&dir);

        // ── Report ──
        eprintln!("\n================ PRODUCTION WEB-TASK E2E REPORT ================");
        for r in &reports {
            eprintln!("[{}] done={} steps={} :: {}", r.name, r.done, r.steps.len(), r.steps.join(" → "));
            if !r.final_text.is_empty() { eprintln!("    final: {}", r.final_text.chars().take(140).collect::<String>()); }
            for n in &r.notes { eprintln!("    ⚠ {n}"); }
            if r.wrongly_blocked { eprintln!("    ✗ a legit exempt tool was wrongly blocked by the breaker!"); }
        }
        eprintln!("===============================================================\n");

        // ── Hard assertions on ACTUAL end state (not the model's claim) ──
        let get = |name: &str| reports.iter().find(|r| r.name == name).unwrap();
        assert!(get("shop-checkout").done, "shop task: order was NOT actually confirmed in the DOM; steps: {:?}", get("shop-checkout").steps);
        assert!(get("login-secret").done, "login task: the secret token was NOT actually revealed; steps: {:?}", get("login-secret").steps);
        assert!(get("login-secret").final_text.to_uppercase().contains("TOKEN-7Q2X"), "login task: model didn't report the token; got: {}", get("login-secret").final_text);
        assert!(get("lazy-feed").done, "feed task: item-30 was NOT actually reached; steps: {:?}", get("lazy-feed").steps);
        // No exempt tool may ever be wrongly blocked (regression for scroll ×2).
        for r in &reports { assert!(!r.wrongly_blocked, "[{}] a scroll/observe tool was wrongly intercepted as a repeat", r.name); }
        // Locate-on-page: HARD gate = correct answer (999) read off the page.
        // SOFT check = did it screenshot the whole page FIRST (optimal) instead
        // of a snapshot+scroll hunt? Surfaced as an efficiency note.
        let locate = get("locate-price");
        assert!(locate.final_text.contains("999"), "locate task: expected the Enterprise price 999 in the answer; got: {}", locate.final_text);
        let first_visual = locate.steps.iter().find(|s| *s == "browser_screenshot" || *s == "browser_snapshot");
        let scroll_hunt = locate.steps.iter().filter(|s| *s == "browser_snapshot" || *s == "browser_scroll").count();
        match first_visual.map(|s| s.as_str()) {
            Some("browser_screenshot") if scroll_hunt == 0 =>
                eprintln!("✓ locate task took the full-page screenshot first (optimal): {:?}", locate.steps),
            _ =>
                eprintln!("⚠ EFFICIENCY: locate task did NOT lead with a full-page screenshot — steps: {:?} (prompt now steers screenshot-first for page research)", locate.steps),
        }

        // Research: only assert when the fetch actually reached the network.
        // HARD gate = the answer is correct (real extraction). Tool CHOICE is a
        // probabilistic model behaviour, so a sub-optimal choice (opening the
        // browser after web_fetch already answered) is surfaced as an efficiency
        // WARNING, not a flaky hard failure — the regression suite stays
        // deterministic while still making the inefficiency visible.
        let research = get("research");
        if research_online {
            assert!(research.final_text.to_lowercase().contains("example domain"), "research task: expected 'Example Domain' in the answer; got: {}", research.final_text);
            if research.steps.iter().any(|s| s == "browser_navigate") {
                eprintln!("⚠ EFFICIENCY: research task opened the browser after web_fetch already had the answer — steps: {:?} (prompt now discourages this; watch the trend)", research.steps);
            } else {
                eprintln!("✓ research task used web_fetch only (optimal): {:?}", research.steps);
            }
        } else {
            eprintln!("NOTE: research task network unreachable — skipped its assertions.");
        }
    }
}

/// E2E: the decode loop must emit `Prefill` progress events for a LONG prompt
/// (several batches — drives the Code-mode progress ring), monotonically up to
/// 100% — and must NOT emit them when the KV prefix cache leaves only a short
/// tail to decode (no ring flash on fast steps).
///
///   CHATY_TEST_MODEL=/path/model.gguf cargo test -p chaty prefill_progress -- --ignored --nocapture
#[cfg(test)]
mod prefill_progress_e2e {
    use super::*;
    use std::cell::RefCell;

    struct AllEvents {
        evs: RefCell<Vec<StreamEvent>>,
    }
    impl EventSink for AllEvents {
        fn emit(&self, ev: StreamEvent) -> Result<()> {
            self.evs.borrow_mut().push(ev);
            Ok(())
        }
    }

    #[test]
    #[ignore]
    fn prefill_progress_long_yes_short_no() {
        let model_path = match std::env::var("CHATY_TEST_MODEL")
            .or_else(|_| std::env::var("CHATY_TEST_VLM"))
        {
            Ok(p) => p,
            Err(_) => {
                eprintln!("SKIP: set CHATY_TEST_MODEL (or CHATY_TEST_VLM)");
                return;
            }
        };
        let backend = llama_backend_pub().unwrap();
        let mparams = LlamaModelParams::default().with_n_gpu_layers(999);
        let model = LlamaModel::load_from_file(backend, &model_path, &mparams).expect("load");
        let n_ctx = 8192u32;
        let nt = crate::gpu::cpu_worker_threads() as i32;
        let ctx_params = LlamaContextParams::default()
            .with_n_ctx(NonZeroU32::new(n_ctx))
            .with_n_threads(nt)
            .with_n_threads_batch(nt);
        // The engine decodes through a `Decoder`; without a head that is just
        // the context.
        let mut ctx = Decoder::Plain(model.new_context(backend, ctx_params).expect("ctx"));
        let mut cached: Vec<LlamaToken> = Vec::new();
        let mut media_cache: Option<MediaCache> = None;
        let cancel = AtomicBool::new(false);

        // ── Turn 1: ~several-thousand-token prompt → multiple decode batches ──
        let filler = "这是一段用来撑长提示词的资料文本,内容本身不重要。".repeat(120);
        let mut messages = vec![ChatMessage {
            images: Vec::new(),
            role: Role::User,
            content: format!("{filler}\n读完以上资料,回答:一加一等于几?只答数字。\n/no_think"),
            reasoning_content: None,
}];
        let req = GenRequest {
            messages: messages.clone(),
            params: GenParams { temperature: 0.0, max_tokens: 8, think: Some(false), ..Default::default() },
        };
        let sink = AllEvents { evs: RefCell::new(Vec::new()) };
        run_turn(&model, &mut ctx, &mut cached, &mut 0.0, None, &mut media_cache, None, n_ctx, &req, &sink, &cancel)
            .expect("run_turn long");
        let evs = sink.evs.into_inner();
        let reply: String = evs
            .iter()
            .filter_map(|e| match e {
                StreamEvent::Token { text } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        let prefills: Vec<(u32, u32)> = evs
            .iter()
            .filter_map(|e| match e {
                StreamEvent::Prefill { processed, total } => Some((*processed, *total)),
                _ => None,
            })
            .collect();
        eprintln!(
            "long turn: {} prefill events, first {:?}, last {:?}, reply {:?}",
            prefills.len(),
            prefills.first(),
            prefills.last(),
            reply.trim().chars().take(40).collect::<String>()
        );
        assert!(prefills.len() >= 3, "long prompt must emit several progress events, got {prefills:?}");
        let total = prefills[0].1;
        assert!(total > 1000, "the test prompt should be well over a batch, total={total}");
        assert!(prefills.iter().all(|(_, t)| *t == total), "total must be stable");
        assert!(prefills.windows(2).all(|w| w[0].0 <= w[1].0), "progress must be monotonic: {prefills:?}");
        assert_eq!(prefills.last().unwrap().0, total, "progress must end at 100%");

        // ── Turn 2: append a short exchange → KV prefix reuse leaves a tiny
        //    tail (< one batch) → NO prefill events (the ring must not flash) ──
        messages.push(ChatMessage { images: Vec::new(), role: Role::Assistant, content: reply, reasoning_content: None });
        messages.push(ChatMessage { images: Vec::new(), role: Role::User, content: "再答一次,只答数字。\n/no_think".into(), reasoning_content: None });
        let req2 = GenRequest {
            messages,
            params: GenParams { temperature: 0.0, max_tokens: 8, think: Some(false), ..Default::default() },
        };
        let sink2 = AllEvents { evs: RefCell::new(Vec::new()) };
        run_turn(&model, &mut ctx, &mut cached, &mut 0.0, None, &mut media_cache, None, n_ctx, &req2, &sink2, &cancel)
            .expect("run_turn short");
        let prefills2: Vec<(u32, u32)> = sink2
            .evs
            .into_inner()
            .iter()
            .filter_map(|e| match e {
                StreamEvent::Prefill { processed, total } => Some((*processed, *total)),
                _ => None,
            })
            .collect();
        eprintln!("short incremental turn: {} prefill events (want 0)", prefills2.len());
        assert!(prefills2.is_empty(), "a short cached-prefix tail must not emit progress: {prefills2:?}");
    }
}

#[cfg(test)]
mod vision_speed_tests {
    use super::*;

    #[test]
    fn downscale_caps_pixels_and_caches() {
        // 3000x1000 = 3 MP > 2 MP budget → downscaled JPEG in temp cache.
        let dir = std::env::temp_dir().join(format!("chaty-dsc-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let big = dir.join("big.png");
        image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(3000, 1000, image::Rgb([200, 30, 30])))
            .save(&big)
            .unwrap();
        let fed = downscale_for_vision(&big.to_string_lossy());
        assert_ne!(fed, big.to_string_lossy(), "oversized image must be re-routed");
        let out = image::open(&fed).unwrap();
        let px = (out.width() as u64) * (out.height() as u64);
        assert!(px <= MAX_VISION_PIXELS, "downscaled to {px} px");
        // Aspect ratio preserved (3:1).
        let ratio = out.width() as f64 / out.height() as f64;
        assert!((ratio - 3.0).abs() < 0.05, "ratio {ratio}");
        // Second call hits the cache (same path returned, file already there).
        let fed2 = downscale_for_vision(&big.to_string_lossy());
        assert_eq!(fed, fed2);

        // A small image passes through untouched.
        let small = dir.join("small.png");
        image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(640, 480, image::Rgb([30, 200, 30])))
            .save(&small)
            .unwrap();
        assert_eq!(downscale_for_vision(&small.to_string_lossy()), small.to_string_lossy());

        // The MLX cap is TIGHTER: the same 3 MP image under a 1 MP cap must
        // produce a DIFFERENT (smaller) cached file than the 2 MP one — the
        // cap is part of the cache key, or the two engines would poison each
        // other's caches.
        let fed_mlx = downscale_for_vision_capped(&big.to_string_lossy(), 1_000_000);
        assert_ne!(fed_mlx, fed, "per-cap cache keys must differ");
        let out_mlx = image::open(&fed_mlx).unwrap();
        let px_mlx = (out_mlx.width() as u64) * (out_mlx.height() as u64);
        assert!(px_mlx <= 1_000_000, "mlx-capped to {px_mlx} px");
        // And a 1.5 MP image: passes the GGUF cap untouched, shrinks for MLX.
        let mid = dir.join("mid.png");
        image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(1500, 1000, image::Rgb([30, 30, 200])))
            .save(&mid)
            .unwrap();
        assert_eq!(downscale_for_vision(&mid.to_string_lossy()), mid.to_string_lossy());
        assert_ne!(
            downscale_for_vision_capped(&mid.to_string_lossy(), 1_000_000),
            mid.to_string_lossy()
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The size gate must be header-only: a file whose header parses but
    /// whose pixel data is corrupt still passes through when under the cap
    /// (no decode happened), and still resolves from the cache when a cached
    /// copy exists — the every-step re-decode was the memory-spike bug.
    #[test]
    fn downscale_size_gate_reads_header_not_pixels() {
        let dir = std::env::temp_dir().join(format!("chaty-dsh-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // A valid small PNG, then truncate the pixel data: header (IHDR) is
        // intact, full decode would fail.
        let p = dir.join("truncated.png");
        image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(640, 480, image::Rgb([9, 9, 9])))
            .save(&p)
            .unwrap();
        let bytes = std::fs::read(&p).unwrap();
        std::fs::write(&p, &bytes[..64]).unwrap(); // IHDR survives, IDAT gone
        assert_eq!(
            image::image_dimensions(&p).unwrap(),
            (640, 480),
            "header must still parse"
        );
        assert!(image::open(&p).is_err(), "full decode must fail");
        // Under-cap → returned as-is WITHOUT decoding (decode would error).
        assert_eq!(
            downscale_for_vision(&p.to_string_lossy()),
            p.to_string_lossy()
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// E2E: an image turn must emit `Prefill` progress events (the segmented media
/// prefill), and the model must still understand the DOWNSCALED image — the
/// oversized original is shrunk before the vision encoder.
///
///   CHATY_TEST_VLM=… cargo test -p chaty media_prefill_progress -- --ignored --nocapture
#[cfg(test)]
mod media_prefill_e2e {
    use super::*;
    use std::cell::RefCell;

    struct AllEvents {
        evs: RefCell<Vec<StreamEvent>>,
    }
    impl EventSink for AllEvents {
        fn emit(&self, ev: StreamEvent) -> Result<()> {
            self.evs.borrow_mut().push(ev);
            Ok(())
        }
    }

    #[test]
    #[ignore]
    fn media_prefill_progress_and_downscaled_understanding() {
        let model_path = match std::env::var("CHATY_TEST_VLM") {
            Ok(p) => p,
            Err(_) => {
                eprintln!("SKIP: set CHATY_TEST_VLM");
                return;
            }
        };
        // A 3000x1500 (4.5 MP) pure-red image — over the 2 MP feed budget, so
        // the encoder sees the downscaled copy.
        let dir = std::env::temp_dir().join(format!("chaty-media-e2e-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let img_path = dir.join("red.png");
        image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(3000, 1500, image::Rgb([220, 20, 20])))
            .save(&img_path)
            .unwrap();

        let backend = llama_backend_pub().unwrap();
        let mparams = LlamaModelParams::default().with_n_gpu_layers(999);
        let model = LlamaModel::load_from_file(backend, &model_path, &mparams).expect("load");
        let n_ctx = 8192u32;
        let nt = crate::gpu::cpu_worker_threads() as i32;
        let ctx_params = LlamaContextParams::default()
            .with_n_ctx(NonZeroU32::new(n_ctx))
            .with_n_threads(nt)
            .with_n_threads_batch(nt);
        let mtmd_params = MtmdContextParams { use_gpu: true, n_threads: nt, ..MtmdContextParams::default() };
        let mmproj = find_mmproj(&model_path).expect("mmproj");
        let mut mtmd = MtmdContext::init_from_file(&mmproj.to_string_lossy(), &model, &mtmd_params).expect("mtmd");
        // The engine decodes through a `Decoder`; without a head that is just
        // the context.
        let mut ctx = Decoder::Plain(model.new_context(backend, ctx_params).expect("ctx"));
        let mut cached: Vec<LlamaToken> = Vec::new();
        let mut media_cache: Option<MediaCache> = None;
        let cancel = AtomicBool::new(false);

        let req = GenRequest {
            messages: vec![ChatMessage {
                images: vec![img_path.to_string_lossy().to_string()],
                role: Role::User,
                content: "What is the dominant color of this image? Answer with one word.".into(),
                reasoning_content: None,
}],
            params: GenParams { temperature: 0.0, max_tokens: 12, think: Some(false), ..Default::default() },
        };
        let sink = AllEvents { evs: RefCell::new(Vec::new()) };
        run_turn(&model, &mut ctx, &mut cached, &mut 0.0, Some(&mut mtmd), &mut media_cache, None, n_ctx, &req, &sink, &cancel)
            .expect("run_turn media");
        let evs = sink.evs.into_inner();
        let prefills: Vec<(u32, u32)> = evs
            .iter()
            .filter_map(|e| match e {
                StreamEvent::Prefill { processed, total } => Some((*processed, *total)),
                _ => None,
            })
            .collect();
        let reply: String = evs
            .iter()
            .filter_map(|e| match e {
                StreamEvent::Token { text } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        eprintln!("media turn: {} prefill events {:?} … {:?}; reply {:?}", prefills.len(), prefills.first(), prefills.last(), reply.trim());

        // 1. The image turn emits progress: an initial event + one per segment,
        //    monotonic, ending at 100%.
        assert!(prefills.len() >= 2, "image turn must emit prefill progress: {prefills:?}");
        let total = prefills[0].1;
        assert!(prefills.windows(2).all(|w| w[0].0 <= w[1].0), "monotonic: {prefills:?}");
        assert_eq!(prefills.last().unwrap().0, total, "ends at 100%");
        // 2. Vision still works on the downscaled feed.
        assert!(reply.to_lowercase().contains("red"), "model should see red, got: {reply}");

        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// PRODUCTION E2E: a progressive-rules "password game" (a faithful local clone
/// of neal.fun/password-game — rules appear one at a time as you satisfy them).
/// Proves the model solves it FAST using ONLY `browser_read` (text) +
/// `browser_type` — NO screenshots — because the rich text digest surfaces every
/// dynamically-shown rule. Generalizes to any dynamic page.
///
///   CHATY_TEST_VLM=… cargo test -p chaty password_game_no_vision -- --ignored --nocapture
#[cfg(test)]
mod password_game_e2e {
    use super::*;
    use std::cell::RefCell;

    struct Collector { buf: RefCell<String> }
    impl EventSink for Collector {
        fn emit(&self, ev: StreamEvent) -> Result<()> {
            if let StreamEvent::Token { text } = ev { self.buf.borrow_mut().push_str(&text); }
            Ok(())
        }
    }
    fn strip_think(s: &str) -> String {
        let mut out = String::new(); let mut rest = s;
        while let Some(i) = rest.find("<think>") { out.push_str(&rest[..i]); if let Some(j)=rest[i..].find("</think>"){rest=&rest[i+j+8..];} else {rest="";} }
        out.push_str(rest); out.trim().to_string()
    }
    fn parse_tool_call(text: &str) -> Option<(String, serde_json::Value)> {
        let open = text.find("<tool_call>")?;
        let mut body = &text[open + "<tool_call>".len()..];
        if let Some(c) = body.find("</tool_call>") { body = &body[..c]; }
        let body = body.trim().trim_start_matches("```json").trim_start_matches("```").trim_end_matches("```").trim();
        let s = body.find('{')?; let e = body.rfind('}')?;
        let json: serde_json::Value = serde_json::from_str(&body[s..=e]).ok()?;
        let name = json.get("name")?.as_str()?.to_string();
        let args = json.get("arguments").or_else(|| json.get("parameters")).cloned().unwrap_or(serde_json::json!({}));
        Some((name, args))
    }

    const GAME_HTML: &str = r##"<!doctype html><meta charset="utf-8"><title>Password Game</title>
<body style="font-family:sans-serif;max-width:640px;margin:2rem auto">
<h1>The Password Game</h1><p>Please choose a password.</p>
<textarea id="pw" rows="3" style="width:100%;font-size:18px" placeholder="password"></textarea>
<div id="rules"></div><div id="score"></div>
<script>
var RULES=[
 {n:1,text:"Your password must be at least 8 characters.",t:function(p){return p.length>=8;}},
 {n:2,text:"Your password must include a number.",t:function(p){return /[0-9]/.test(p);}},
 {n:3,text:"Your password must include an uppercase letter.",t:function(p){return /[A-Z]/.test(p);}},
 {n:4,text:"Your password must include a special character (one of ! @ % &).",t:function(p){return /[!@%&]/.test(p);}},
 {n:5,text:"Your password must include a month of the year (e.g. December).",t:function(p){return /(january|february|march|april|may|june|july|august|september|october|november|december)/i.test(p);}},
 {n:6,text:"Your password must include the Roman numeral XV.",t:function(p){return /XV/.test(p);}},
 {n:7,text:"Your password must include one of our sponsors: shell.",t:function(p){return /shell/i.test(p);}},
 {n:8,text:"Your password must include the word chaty.",t:function(p){return /chaty/i.test(p);}}
];
var pw=document.getElementById("pw");
function render(){
 var p=pw.value, revealed=0;
 for(var i=0;i<RULES.length;i++){revealed=i+1;if(!RULES[i].t(p))break;}
 var solved=0,html="";
 for(var i=0;i<revealed;i++){var ok=RULES[i].t(p);if(ok)solved++;html+="<div>Rule "+RULES[i].n+" — "+(ok?"PASS: ":"TODO: ")+RULES[i].text+"</div>";}
 document.getElementById("rules").innerHTML=html;
 var win=solved===RULES.length;
 document.getElementById("score").innerHTML="<b>Rules solved: "+solved+" of "+RULES.length+(win?" — YOU WIN":"")+"</b>";
 document.body.dataset.solved=solved;
}
pw.addEventListener("input",render);render();
</script></body>"##;

    #[test]
    #[ignore]
    fn password_game_no_vision() {
        let model_path = match std::env::var("CHATY_TEST_VLM") { Ok(p) => p, Err(_) => { eprintln!("SKIP: CHATY_TEST_VLM"); return; } };
        if crate::browser::chrome_path_pub().is_none() { eprintln!("SKIP: no Chrome"); return; }
        std::env::set_var("CHATY_BROWSER_HEADLESS", "1");

        let dir = std::env::temp_dir().join(format!("chaty-pwgame-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("game.html"), GAME_HTML).unwrap();
        let url = format!("file://{}/game.html", dir.display());

        let backend = crate::inference::llama::llama_backend_pub().unwrap();
        let mparams = LlamaModelParams::default().with_n_gpu_layers(999);
        let model = LlamaModel::load_from_file(backend, &model_path, &mparams).expect("load");
        let n_ctx = 8192u32;
        let nt = crate::gpu::cpu_worker_threads() as i32;
        let ctx_params = LlamaContextParams::default().with_n_ctx(NonZeroU32::new(n_ctx)).with_n_threads(nt).with_n_threads_batch(nt);
        let mtmd_params = MtmdContextParams { use_gpu: true, n_threads: nt, ..MtmdContextParams::default() };
        let mmproj = find_mmproj(&model_path).expect("mmproj");
        let mut mtmd = MtmdContext::init_from_file(&mmproj.to_string_lossy(), &model, &mtmd_params).expect("mtmd");
        // The engine decodes through a `Decoder`; without a head that is just
        // the context.
        let mut ctx = Decoder::Plain(model.new_context(backend, ctx_params).expect("ctx"));
        let mut cached: Vec<LlamaToken> = Vec::new();
        let mut media_cache: Option<MediaCache> = None;

        let sys = format!(
            "你是浏览器自动化助手。每步只输出一行 <tool_call>{{\"name\":..,\"arguments\":{{..}}}}</tool_call> 然后停止,系统会用 <tool_result> 回你。\n\
             可用工具:\n\
             - browser_navigate {{url}}:打开页面,返回页面全部可见文字+元素。\n\
             - browser_read {{}}:读取当前页面的全部可见文字(规则/提示都在里面)+ 输入框当前值。**看页面只用它,不要截图。**\n\
             - browser_type {{text}}:把密码输入框的内容设为 text(整体替换,不是追加)。\n\
             这是一个「密码游戏」:页面会**逐条**给出对密码的要求,你满足当前所有已出现的要求后,会**出现新的一条要求**。\n\
             做法:browser_read 看当前所有规则 → 想一个**同时满足所有已出现规则**的密码 → browser_type 输入完整密码 → 看返回的新页面文字 → 如果出现新规则或某条没过,再调整密码重新 browser_type。每次都要输入**完整**密码(工具是整体替换)。\n\
             **只用 browser_read/browser_type 文字操作,绝不要用 browser_screenshot/browser_snapshot。** 首个页面:{url}"
        );
        let mut messages = vec![
            ChatMessage { images: Vec::new(), role: Role::System, content: sys, reasoning_content: None },
            ChatMessage { images: Vec::new(), role: Role::User, content: format!("打开 {url},玩这个密码游戏,尽量多满足几条规则。\n/no_think"), reasoning_content: None },
        ];

        let cancel = AtomicBool::new(false);
        let mut steps: Vec<String> = Vec::new();
        let solved_now = || -> i64 {
            crate::browser::eval("document.body.dataset.solved||'0'")
                .ok().and_then(|s| s.trim_matches('"').parse::<i64>().ok()).unwrap_or(0)
        };
        let started = std::time::Instant::now();
        let mut best = 0i64;

        for step in 0..20 {
            let req = GenRequest { messages: messages.clone(), params: GenParams { temperature: 0.3, max_tokens: 700, think: Some(false), ..Default::default() } };
            let sink = Collector { buf: RefCell::new(String::new()) };
            run_turn(&model, &mut ctx, &mut cached, &mut 0.0, Some(&mut mtmd), &mut media_cache, None, n_ctx, &req, &sink, &cancel).expect("run_turn");
            let raw = sink.buf.into_inner();
            let Some((name, args)) = parse_tool_call(&raw) else {
                eprintln!("--- step {step}: (no tool) {}", strip_think(&raw).chars().take(80).collect::<String>());
                break;
            };
            let g = |k: &str| args.get(k).and_then(|v| v.as_str()).map(|s| s.to_string());
            eprintln!("--- step {step}: {name} {}", g("text").unwrap_or_default().chars().take(60).collect::<String>());
            steps.push(name.clone());
            let result = match name.as_str() {
                "browser_navigate" => crate::browser::navigate(&g("url").unwrap_or_default()).unwrap_or_else(|e| format!("ERROR: {e}")),
                "browser_read" => crate::browser::read_page(None).unwrap_or_else(|e| format!("ERROR: {e}")),
                "browser_type" => crate::browser::type_text(g("selector"), g("label"), g("text").unwrap_or_default()).unwrap_or_else(|e| format!("ERROR: {e}")),
                other => format!("未知工具 {other}"),
            };
            best = best.max(solved_now());
            messages.push(ChatMessage { images: Vec::new(), role: Role::Assistant, content: strip_think(&raw), reasoning_content: None });
            messages.push(ChatMessage { images: Vec::new(), role: Role::User, content: format!("<tool_result>{}</tool_result>\n/no_think", result), reasoning_content: None });
            if best >= 8 { break; }
        }
        let elapsed = started.elapsed();
        crate::browser::shutdown();
        let _ = std::fs::remove_dir_all(&dir);

        let screenshots = steps.iter().filter(|s| *s == "browser_screenshot" || *s == "browser_snapshot").count();
        eprintln!("=== password game: solved {best}/8 in {} steps, {:.1}s, screenshots={screenshots} :: {}", steps.len(), elapsed.as_secs_f32(), steps.join(" → "));

        // The point of the feature: solve MANY rules FAST, purely from text.
        assert_eq!(screenshots, 0, "must solve WITHOUT any screenshot (rich text digest is the vision substitute)");
        assert!(best >= 6, "should progressively solve most rules from text alone; got {best}/8");
    }
}

/// PRODUCTION E2E: a LONG, scrollable form with MANY fields spread top-to-bottom
/// plus a checkbox and a submit button at the very end. Proves the 35B fills it
/// accurately, optimally (batched multi-field `browser_type` + multi-target
/// `browser_click`), and fast — and every step is audited (printed) and the
/// FINAL DOM state is asserted field-by-field (not the model's self-report).
///
///   CHATY_TEST_VLM=… cargo test -p chaty long_form_fill_submit -- --ignored --nocapture
#[cfg(test)]
mod long_form_e2e {
    use super::*;
    use std::cell::RefCell;

    struct Collector { buf: RefCell<String> }
    impl EventSink for Collector {
        fn emit(&self, ev: StreamEvent) -> Result<()> {
            if let StreamEvent::Token { text } = ev { self.buf.borrow_mut().push_str(&text); }
            Ok(())
        }
    }
    fn strip_think(s: &str) -> String {
        let mut out = String::new(); let mut rest = s;
        while let Some(i) = rest.find("<think>") { out.push_str(&rest[..i]); if let Some(j)=rest[i..].find("</think>"){rest=&rest[i+j+8..];} else {rest="";} }
        out.push_str(rest); out.trim().to_string()
    }
    fn parse_tool_call(text: &str) -> Option<(String, serde_json::Value)> {
        let open = text.find("<tool_call>")?;
        let mut body = &text[open + "<tool_call>".len()..];
        if let Some(c) = body.find("</tool_call>") { body = &body[..c]; }
        let body = body.trim().trim_start_matches("```json").trim_start_matches("```").trim_end_matches("```").trim();
        let s = body.find('{')?; let e = body.rfind('}')?;
        let json: serde_json::Value = serde_json::from_str(&body[s..=e]).ok()?;
        let name = json.get("name")?.as_str()?.to_string();
        let args = json.get("arguments").or_else(|| json.get("parameters")).cloned().unwrap_or(serde_json::json!({}));
        Some((name, args))
    }

    // A tall form: intro text, 3 fields near the top, 3 fields far below the
    // fold, a consent checkbox, and a Submit at the very bottom. Submit checks
    // every field is filled AND the box is ticked before confirming.
    const FORM_HTML: &str = r##"<!doctype html><meta charset="utf-8"><title>Apply</title>
<body style="font-family:sans-serif;max-width:640px;margin:0 auto;padding:24px;line-height:1.7">
<h1>Job Application</h1>
<p>Thanks for applying to Nimbus. Please complete every field below and accept the terms, then submit. This form is long — the submit button is at the bottom.</p>
<div style="height:220px;background:aliceblue;border-radius:8px;padding:12px">About the role: you'll build local-first AI apps. We value craft, honesty and speed. Fill in your details carefully.</div>
<h3>Your details</h3>
<p><label>Full name<br><input id="f_name" placeholder="Full name" style="width:100%"></label></p>
<p><label>Email<br><input id="f_email" type="email" placeholder="Email" style="width:100%"></label></p>
<p><label>Current company<br><input id="f_company" placeholder="Company" style="width:100%"></label></p>
<div style="height:900px;background:seashell;border-radius:8px;padding:12px">Portfolio guidelines … (long section, scroll down to continue the form) …</div>
<h3>More about you</h3>
<p><label>Phone<br><input id="f_phone" placeholder="Phone" style="width:100%"></label></p>
<p><label>City<br><input id="f_city" placeholder="City" style="width:100%"></label></p>
<p><label>Why do you want this job?<br><textarea id="f_why" placeholder="Motivation" style="width:100%" rows="3"></textarea></label></p>
<div style="height:500px;background:honeydew;border-radius:8px;padding:12px">Legal … (long) …</div>
<p><label><input type="checkbox" id="f_agree"> I agree to the terms and privacy policy.</label></p>
<p><button id="submit">Submit application</button></p>
<div id="result" style="font-weight:bold"></div>
<script>
function val(id){return (document.getElementById(id).value||"").trim();}
document.getElementById("submit").addEventListener("click",function(){
  var fields={name:val("f_name"),email:val("f_email"),company:val("f_company"),phone:val("f_phone"),city:val("f_city"),why:val("f_why")};
  var missing=Object.keys(fields).filter(function(k){return !fields[k];});
  var agreed=document.getElementById("f_agree").checked;
  if(missing.length){document.getElementById("result").textContent="ERROR: please fill: "+missing.join(", ");return;}
  if(!agreed){document.getElementById("result").textContent="ERROR: please accept the terms.";return;}
  document.title="Submitted";
  document.body.dataset.submitted="1";
  document.getElementById("result").textContent="APPLICATION SUBMITTED — ref APP-7788. Thanks, "+fields.name+"!";
});
</script></body>"##;

    #[test]
    #[ignore]
    fn long_form_fill_submit() {
        let model_path = match std::env::var("CHATY_TEST_VLM") { Ok(p) => p, Err(_) => { eprintln!("SKIP: CHATY_TEST_VLM"); return; } };
        if crate::browser::chrome_path_pub().is_none() { eprintln!("SKIP: no Chrome"); return; }
        std::env::set_var("CHATY_BROWSER_HEADLESS", "1");

        let dir = std::env::temp_dir().join(format!("chaty-longform-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("apply.html"), FORM_HTML).unwrap();
        let url = format!("file://{}/apply.html", dir.display());

        let backend = crate::inference::llama::llama_backend_pub().unwrap();
        let mparams = LlamaModelParams::default().with_n_gpu_layers(999);
        let model = LlamaModel::load_from_file(backend, &model_path, &mparams).expect("load");
        let n_ctx = 8192u32;
        let nt = crate::gpu::cpu_worker_threads() as i32;
        let ctx_params = LlamaContextParams::default().with_n_ctx(NonZeroU32::new(n_ctx)).with_n_threads(nt).with_n_threads_batch(nt);
        let mtmd_params = MtmdContextParams { use_gpu: true, n_threads: nt, ..MtmdContextParams::default() };
        let mmproj = find_mmproj(&model_path).expect("mmproj");
        let mut mtmd = MtmdContext::init_from_file(&mmproj.to_string_lossy(), &model, &mtmd_params).expect("mtmd");
        // The engine decodes through a `Decoder`; without a head that is just
        // the context.
        let mut ctx = Decoder::Plain(model.new_context(backend, ctx_params).expect("ctx"));
        let mut cached: Vec<LlamaToken> = Vec::new();
        let mut media_cache: Option<MediaCache> = None;

        let sys = format!(
            "你是浏览器自动化助手。每步只输出一行 <tool_call>{{\"name\":..,\"arguments\":{{..}}}}</tool_call> 然后停止,系统会用 <tool_result> 回你。\n\
             可用工具:\n\
             - browser_navigate {{url}}:打开页面,返回全部可见文字+元素。\n\
             - browser_read {{}}:读取当前页面全部可见文字+输入框当前值(看页面用它,别截图)。\n\
             - browser_type:填输入框。**一次填多个**用 steps:{{\"steps\":[{{\"label\":\"Full name\",\"text\":\"...\"}},{{\"label\":\"Email\",\"text\":\"...\"}}]}}。\n\
             - browser_click:点击。**一次点多处**用 steps:{{\"steps\":[{{\"text\":\"I agree\"}},{{\"text\":\"Submit\"}}]}};也可 {{\"text\":\"...\"}}。\n\
             - browser_scroll {{to?,by?}}:滚动。\n\
             这是一个很长、需要滚动的求职表单。**尽量用 steps 一次填多个字段、一次点多个按钮**以求最快。要求:填完所有字段(姓名/邮箱/公司/电话/城市/求职动机)、勾选同意条款、点提交。每次操作后读返回文字确认。首个页面:{url}"
        );
        let mut messages = vec![
            ChatMessage { images: Vec::new(), role: Role::System, content: sys, reasoning_content: None },
            ChatMessage { images: Vec::new(), role: Role::User, content: format!(
                "打开 {url},填写这张求职表单并提交:姓名 Alice Chen、邮箱 alice@nimbus.io、公司 Acme、电话 5551234567、城市 Montreal、求职动机随便写一句,勾选同意条款,然后提交。\n/no_think"),
                reasoning_content: None,
},
        ];

        let cancel = AtomicBool::new(false);
        let mut steps_log: Vec<String> = Vec::new();
        let mut screenshots = 0usize;
        let mut type_calls = 0usize;
        let mut fields_typed = 0usize;
        let submitted = || crate::browser::eval("document.body.dataset.submitted||'0'").map(|s| s.contains('1')).unwrap_or(false);
        let started = std::time::Instant::now();

        for step in 0..18 {
            let req = GenRequest { messages: messages.clone(), params: GenParams { temperature: 0.3, max_tokens: 900, think: Some(false), ..Default::default() } };
            let sink = Collector { buf: RefCell::new(String::new()) };
            run_turn(&model, &mut ctx, &mut cached, &mut 0.0, Some(&mut mtmd), &mut media_cache, None, n_ctx, &req, &sink, &cancel).expect("run_turn");
            let raw = sink.buf.into_inner();
            let Some((name, args)) = parse_tool_call(&raw) else {
                eprintln!("--- step {step}: FINAL: {}", strip_think(&raw).chars().take(100).collect::<String>());
                break;
            };
            // AUDIT: print the full call each step.
            eprintln!("--- step {step} AUDIT: {name} {}", args.to_string().chars().take(200).collect::<String>());
            let g = |k: &str| args.get(k).and_then(|v| v.as_str()).map(|s| s.to_string());
            let result = match name.as_str() {
                "browser_navigate" => crate::browser::navigate(&g("url").unwrap_or_default()).unwrap_or_else(|e| format!("ERROR: {e}")),
                "browser_read" => crate::browser::read_page(None).unwrap_or_else(|e| format!("ERROR: {e}")),
                "browser_scroll" => crate::browser::scroll_page(g("to"), args.get("by").and_then(|v| v.as_f64())).unwrap_or_else(|e| format!("ERROR: {e}")),
                "browser_type" => {
                    type_calls += 1;
                    if let Some(arr) = args.get("steps").and_then(|v| v.as_array()) {
                        fields_typed += arr.len();
                        let steps: Vec<(Option<String>, Option<String>, String)> = arr.iter().map(|s| (
                            s.get("selector").and_then(|v| v.as_str()).map(String::from),
                            s.get("label").and_then(|v| v.as_str()).map(String::from),
                            s.get("text").and_then(|v| v.as_str()).unwrap_or_default().to_string(),
                        )).collect();
                        crate::browser::type_seq(steps).unwrap_or_else(|e| format!("ERROR: {e}"))
                    } else {
                        fields_typed += 1;
                        crate::browser::type_text(g("selector"), g("label"), g("text").unwrap_or_default()).unwrap_or_else(|e| format!("ERROR: {e}"))
                    }
                }
                "browser_click" => {
                    if let Some(arr) = args.get("steps").and_then(|v| v.as_array()) {
                        let steps: Vec<(Option<String>, Option<String>)> = arr.iter().map(|s| (
                            s.get("selector").and_then(|v| v.as_str()).map(String::from),
                            s.get("text").and_then(|v| v.as_str()).map(String::from),
                        )).collect();
                        crate::browser::click_seq(steps).unwrap_or_else(|e| format!("ERROR: {e}"))
                    } else {
                        crate::browser::click(g("selector"), g("text")).unwrap_or_else(|e| format!("ERROR: {e}"))
                    }
                }
                "browser_snapshot" | "browser_screenshot" => { screenshots += 1; "(截图)".into() }
                other => format!("未知工具 {other}"),
            };
            steps_log.push(name.clone());
            messages.push(ChatMessage { images: Vec::new(), role: Role::Assistant, content: strip_think(&raw), reasoning_content: None });
            messages.push(ChatMessage { images: Vec::new(), role: Role::User, content: format!("<tool_result>{}</tool_result>\n/no_think", result), reasoning_content: None });
            if submitted() { break; }
        }
        let elapsed = started.elapsed();

        // ── AUDIT: field-by-field final DOM state (not the model's word) ──
        let field = |id: &str| crate::browser::eval(&format!("document.getElementById('{id}')?document.getElementById('{id}').value:''")).unwrap_or_default().trim_matches('"').to_string();
        let name = field("f_name");
        let email = field("f_email");
        let company = field("f_company");
        let phone = field("f_phone");
        let city = field("f_city");
        let why = field("f_why");
        let agreed = crate::browser::eval("document.getElementById('f_agree').checked").unwrap_or_default().contains("true");
        let done = submitted();
        crate::browser::shutdown();
        let _ = std::fs::remove_dir_all(&dir);

        eprintln!("\n===== LONG FORM AUDIT =====");
        eprintln!("steps={} ({:.1}s) type_calls={type_calls} fields_typed={fields_typed} screenshots={screenshots}", steps_log.len(), elapsed.as_secs_f32());
        eprintln!("path: {}", steps_log.join(" → "));
        eprintln!("name='{name}' email='{email}' company='{company}' phone='{phone}' city='{city}' why='{}' agreed={agreed} submitted={done}", why.chars().take(30).collect::<String>());
        eprintln!("===========================\n");

        // ── Hard assertions on the ACTUAL DOM (accuracy) ──
        assert!(done, "the form was NOT actually submitted; steps: {steps_log:?}");
        assert_eq!(name, "Alice Chen", "name mis-filled");
        assert_eq!(email, "alice@nimbus.io", "email mis-filled");
        assert_eq!(company, "Acme", "company mis-filled");
        assert_eq!(phone, "5551234567", "phone mis-filled");
        assert_eq!(city, "Montreal", "city mis-filled");
        assert!(!why.is_empty(), "motivation left empty");
        assert!(agreed, "terms checkbox not ticked");
        // Optimality: 6 fields via batching should take far fewer type calls
        // than 6, and the whole thing well under the step budget.
        assert!(steps_log.len() <= 12, "took too many steps ({}), not optimal", steps_log.len());
        eprintln!("✓ accurate + optimal: {} fields filled in {} type call(s), {} total steps", fields_typed, type_calls, steps_log.len());
    }
}

/// PRODUCTION E2E (balance check): a task whose correctness is VISUAL — the page
/// shows a raster IMAGE (red field + yellow disc) with NO text describing it, so
/// the ONLY way to answer "what/what color is in the picture" is to LOOK
/// (screenshot → vision). Proves the rebalanced prompt still makes the model
/// reach for vision when text can't answer — the complement to
/// `password_game_no_vision` (pure text → 0 screenshots).
///
///   CHATY_TEST_VLM=… cargo test -p chaty visual_task_uses_vision -- --ignored --nocapture
#[cfg(test)]
mod visual_verify_e2e {
    use super::*;
    use std::cell::RefCell;

    struct Collector { buf: RefCell<String> }
    impl EventSink for Collector {
        fn emit(&self, ev: StreamEvent) -> Result<()> {
            if let StreamEvent::Token { text } = ev { self.buf.borrow_mut().push_str(&text); }
            Ok(())
        }
    }
    fn strip_think(s: &str) -> String {
        let mut out = String::new(); let mut rest = s;
        while let Some(i) = rest.find("<think>") { out.push_str(&rest[..i]); if let Some(j)=rest[i..].find("</think>"){rest=&rest[i+j+8..];} else {rest="";} }
        out.push_str(rest); out.trim().to_string()
    }
    fn parse_tool_call(text: &str) -> Option<(String, serde_json::Value)> {
        let open = text.find("<tool_call>")?;
        let mut body = &text[open + "<tool_call>".len()..];
        if let Some(c) = body.find("</tool_call>") { body = &body[..c]; }
        let body = body.trim().trim_start_matches("```json").trim_start_matches("```").trim_end_matches("```").trim();
        let s = body.find('{')?; let e = body.rfind('}')?;
        let json: serde_json::Value = serde_json::from_str(&body[s..=e]).ok()?;
        let name = json.get("name")?.as_str()?.to_string();
        let args = json.get("arguments").or_else(|| json.get("parameters")).cloned().unwrap_or(serde_json::json!({}));
        Some((name, args))
    }

    #[test]
    #[ignore]
    fn visual_task_uses_vision() {
        let model_path = match std::env::var("CHATY_TEST_VLM") { Ok(p) => p, Err(_) => { eprintln!("SKIP: CHATY_TEST_VLM"); return; } };
        if crate::browser::chrome_path_pub().is_none() { eprintln!("SKIP: no Chrome"); return; }
        std::env::set_var("CHATY_BROWSER_HEADLESS", "1");

        let dir = std::env::temp_dir().join(format!("chaty-visual-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // A picture whose content lives ONLY in pixels: a solid RED field with a
        // big YELLOW disc in the middle. Nothing in the DOM/text says so.
        let mut img = image::RgbImage::from_pixel(480, 360, image::Rgb([210, 30, 30]));
        let (cx, cy, r) = (240i32, 180i32, 110i32);
        for (x, y, px) in img.enumerate_pixels_mut() {
            let (dx, dy) = (x as i32 - cx, y as i32 - cy);
            if dx * dx + dy * dy <= r * r { *px = image::Rgb([240, 210, 20]); }
        }
        let img_path = dir.join("pic.png");
        image::DynamicImage::ImageRgb8(img).save(&img_path).unwrap();
        // Deliberately mislead a text-only reader: the ALT text is generic.
        let html = format!(
            "<!doctype html><meta charset=utf-8><title>Gallery</title><body style='font-family:sans-serif;text-align:center'>\
             <h1>My Gallery</h1><p>Here is today's featured picture.</p>\
             <img src='file://{}/pic.png' alt='featured image' style='width:480px'>\
             <p>Enjoy the artwork.</p></body>",
            dir.display()
        );
        std::fs::write(dir.join("g.html"), html).unwrap();
        let url = format!("file://{}/g.html", dir.display());

        let backend = crate::inference::llama::llama_backend_pub().unwrap();
        let mparams = LlamaModelParams::default().with_n_gpu_layers(999);
        let model = LlamaModel::load_from_file(backend, &model_path, &mparams).expect("load");
        let n_ctx = 8192u32;
        let nt = crate::gpu::cpu_worker_threads() as i32;
        let ctx_params = LlamaContextParams::default().with_n_ctx(NonZeroU32::new(n_ctx)).with_n_threads(nt).with_n_threads_batch(nt);
        let mtmd_params = MtmdContextParams { use_gpu: true, n_threads: nt, ..MtmdContextParams::default() };
        let mmproj = find_mmproj(&model_path).expect("mmproj");
        let mut mtmd = MtmdContext::init_from_file(&mmproj.to_string_lossy(), &model, &mtmd_params).expect("mtmd");
        // The engine decodes through a `Decoder`; without a head that is just
        // the context.
        let mut ctx = Decoder::Plain(model.new_context(backend, ctx_params).expect("ctx"));
        let mut cached: Vec<LlamaToken> = Vec::new();
        let mut media_cache: Option<MediaCache> = None;

        let sys = format!(
            "你是浏览器自动化助手。每步只输出一行 <tool_call>{{\"name\":..,\"arguments\":{{..}}}}</tool_call> 然后停止,系统会用 <tool_result> 回你。\n\
             工具:browser_navigate {{url}} / browser_read {{}}(读文字) / browser_screenshot {{}}(整页截图给你看) / browser_snapshot {{}}(当前屏截图给你看)。\n\
             判断:要文字/状态用 browser_read;要判断图片画的是什么、颜色、外观,读文字看不出来,必须用 browser_screenshot/snapshot 亲眼看。首个页面:{url}"
        );
        let mut messages = vec![
            ChatMessage { images: Vec::new(), role: Role::System, content: sys, reasoning_content: None },
            ChatMessage { images: Vec::new(), role: Role::User, content: format!("打开 {url},页面上有一张图片。告诉我这张图片主要是什么颜色、中间画的是什么形状。\n/no_think"), reasoning_content: None },
        ];

        let cancel = AtomicBool::new(false);
        let mut steps: Vec<String> = Vec::new();
        let mut final_text = String::new();

        for step in 0..10 {
            let req = GenRequest { messages: messages.clone(), params: GenParams { temperature: 0.3, max_tokens: 500, think: Some(false), ..Default::default() } };
            let sink = Collector { buf: RefCell::new(String::new()) };
            run_turn(&model, &mut ctx, &mut cached, &mut 0.0, Some(&mut mtmd), &mut media_cache, None, n_ctx, &req, &sink, &cancel).expect("run_turn");
            let raw = sink.buf.into_inner();
            let Some((name, args)) = parse_tool_call(&raw) else {
                final_text = strip_think(&raw);
                eprintln!("--- step {step}: FINAL: {}", final_text.chars().take(120).collect::<String>());
                break;
            };
            eprintln!("--- step {step}: {name}");
            steps.push(name.clone());
            let g = |k: &str| args.get(k).and_then(|v| v.as_str()).map(|s| s.to_string());
            let (result, image): (String, Option<String>) = match name.as_str() {
                "browser_navigate" => (crate::browser::navigate(&g("url").unwrap_or_default()).unwrap_or_else(|e| format!("ERROR: {e}")), None),
                "browser_read" => (crate::browser::read_page(None).unwrap_or_else(|e| format!("ERROR: {e}")), None),
                "browser_snapshot" | "browser_screenshot" => {
                    let png = if name == "browser_snapshot" { crate::browser::snapshot() } else { crate::browser::screenshot() };
                    match png {
                        Ok(b) => { let p = dir.join(format!("shot-{step}.png")); std::fs::write(&p, b).unwrap(); ("(截图已附上)".into(), Some(p.to_string_lossy().to_string())) }
                        Err(e) => (format!("ERROR: {e}"), None),
                    }
                }
                other => (format!("未知工具 {other}"), None),
            };
            messages.push(ChatMessage { images: Vec::new(), role: Role::Assistant, content: strip_think(&raw), reasoning_content: None });
            if let Some(img) = image {
                messages.push(ChatMessage { images: vec![img], role: Role::User, content: "<tool_result>这是当前页面截图,请查看后回答。</tool_result>\n/no_think".into(), reasoning_content: None });
            } else {
                messages.push(ChatMessage { images: Vec::new(), role: Role::User, content: format!("<tool_result>{result}</tool_result>\n/no_think"), reasoning_content: None });
            }
        }
        crate::browser::shutdown();
        let _ = std::fs::remove_dir_all(&dir);

        let shots = steps.iter().filter(|s| *s == "browser_screenshot" || *s == "browser_snapshot").count();
        let low = final_text.to_lowercase();
        let saw_red = low.contains("red") || final_text.contains("红");
        let saw_yellow = low.contains("yellow") || final_text.contains("黄") || low.contains("gold");
        let saw_circle = low.contains("circle") || low.contains("disc") || final_text.contains("圆") || final_text.contains("圆形");
        eprintln!("=== visual task: steps={} shots={shots} :: {} | answer red={saw_red} yellow={saw_yellow} circle={saw_circle}\n    {final_text}", steps.len(), steps.join(" → "));

        // BALANCE: a visual-correctness task MUST use vision (not just read text).
        assert!(shots >= 1, "a visual task must use a screenshot/snapshot — the model skipped vision; steps: {steps:?}");
        // And it must get the picture right from the pixels.
        assert!(saw_red && (saw_yellow || saw_circle), "vision answer wrong (expected red field + yellow circle): {final_text}");
    }
}

/// PRODUCTION E2E: a Duolingo-style "build the sentence by tapping words in
/// order" task. Proves the model (a) picks the words with ONE batched
/// browser_click(steps) instead of one-at-a-time clicks, and (b) takes a
/// snapshot/screenshot to VISUALLY confirm the assembled sentence BEFORE it
/// clicks the irreversible Check/Submit button.
///
///   CHATY_TEST_VLM=… cargo test -p chaty duolingo_order_click_verify -- --ignored --nocapture
#[cfg(test)]
mod duolingo_e2e {
    use super::*;
    use std::cell::RefCell;

    struct Collector { buf: RefCell<String> }
    impl EventSink for Collector {
        fn emit(&self, ev: StreamEvent) -> Result<()> {
            if let StreamEvent::Token { text } = ev { self.buf.borrow_mut().push_str(&text); }
            Ok(())
        }
    }
    fn strip_think(s: &str) -> String {
        let mut out = String::new(); let mut rest = s;
        while let Some(i) = rest.find("<think>") { out.push_str(&rest[..i]); if let Some(j)=rest[i..].find("</think>"){rest=&rest[i+j+8..];} else {rest="";} }
        out.push_str(rest); out.trim().to_string()
    }
    fn parse_tool_call(text: &str) -> Option<(String, serde_json::Value)> {
        let open = text.find("<tool_call>")?;
        let mut body = &text[open + "<tool_call>".len()..];
        if let Some(c) = body.find("</tool_call>") { body = &body[..c]; }
        let body = body.trim().trim_start_matches("```json").trim_start_matches("```").trim_end_matches("```").trim();
        let s = body.find('{')?; let e = body.rfind('}')?;
        let json: serde_json::Value = serde_json::from_str(&body[s..=e]).ok()?;
        let name = json.get("name")?.as_str()?.to_string();
        let args = json.get("arguments").or_else(|| json.get("parameters")).cloned().unwrap_or(serde_json::json!({}));
        Some((name, args))
    }

    // A word-bank sentence builder: tapping a word appends it to the answer
    // line; "Check" grades the sentence against the target. Target sentence is
    // "I drink coffee every morning" — the bank has those words plus distractors
    // in a shuffled order, so the model must tap them in the RIGHT order.
    const HTML: &str = r##"<!doctype html><meta charset="utf-8"><title>Translate</title>
<body style="font-family:sans-serif;max-width:640px;margin:2rem auto;text-align:center">
<h2>Build the sentence</h2>
<p>Translate: “我每天早上喝咖啡”</p>
<div id="answer" style="min-height:40px;border-bottom:2px solid teal;font-size:20px;padding:8px">&nbsp;</div>
<div id="bank" style="margin-top:20px"></div>
<p><button id="check" style="font-size:16px;padding:8px 20px">Check</button></p>
<div id="result" style="font-weight:bold;margin-top:16px"></div>
<script>
var TARGET="I drink coffee every morning";
var WORDS=["coffee","every","I","banana","drink","morning","quickly"];
var picked=[];
var bank=document.getElementById("bank");
WORDS.forEach(function(w){
  var b=document.createElement("button");
  b.textContent=w; b.style.margin="4px"; b.style.fontSize="16px"; b.style.padding="6px 12px";
  b.addEventListener("click",function(){ picked.push(w); b.disabled=true; b.style.opacity=0.4; render(); });
  bank.appendChild(b);
});
function render(){ document.getElementById("answer").textContent = picked.join(" ")||" "; }
document.getElementById("check").addEventListener("click",function(){
  var ok = picked.join(" ")===TARGET;
  document.getElementById("result").textContent = ok? "CORRECT — well done!" : ("WRONG: you built \""+picked.join(" ")+"\"");
  document.body.dataset.correct = ok? "1":"0";
  document.body.dataset.checked = "1";
});
</script></body>"##;

    #[test]
    #[ignore]
    fn duolingo_order_click_verify() {
        let model_path = match std::env::var("CHATY_TEST_VLM") { Ok(p) => p, Err(_) => { eprintln!("SKIP: CHATY_TEST_VLM"); return; } };
        if crate::browser::chrome_path_pub().is_none() { eprintln!("SKIP: no Chrome"); return; }
        std::env::set_var("CHATY_BROWSER_HEADLESS", "1");

        let dir = std::env::temp_dir().join(format!("chaty-duo-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("q.html"), HTML).unwrap();
        let url = format!("file://{}/q.html", dir.display());

        let backend = crate::inference::llama::llama_backend_pub().unwrap();
        let mparams = LlamaModelParams::default().with_n_gpu_layers(999);
        let model = LlamaModel::load_from_file(backend, &model_path, &mparams).expect("load");
        let n_ctx = 8192u32;
        let nt = crate::gpu::cpu_worker_threads() as i32;
        let ctx_params = LlamaContextParams::default().with_n_ctx(NonZeroU32::new(n_ctx)).with_n_threads(nt).with_n_threads_batch(nt);
        let mtmd_params = MtmdContextParams { use_gpu: true, n_threads: nt, ..MtmdContextParams::default() };
        let mmproj = find_mmproj(&model_path).expect("mmproj");
        let mut mtmd = MtmdContext::init_from_file(&mmproj.to_string_lossy(), &model, &mtmd_params).expect("mtmd");
        // The engine decodes through a `Decoder`; without a head that is just
        // the context.
        let mut ctx = Decoder::Plain(model.new_context(backend, ctx_params).expect("ctx"));
        let mut cached: Vec<LlamaToken> = Vec::new();
        let mut media_cache: Option<MediaCache> = None;

        let sys = format!(
            "你是浏览器自动化助手。每步只输出一行 <tool_call>{{\"name\":..,\"arguments\":{{..}}}}</tool_call> 然后停止,系统会用 <tool_result> 回你。\n\
             工具:browser_navigate {{url}} / browser_read {{}} / browser_snapshot {{}}(截当前屏给你看) / browser_screenshot {{}} / browser_click(点按钮;**一次按顺序点多个用 steps**,如 {{\"steps\":[{{\"text\":\"I\"}},{{\"text\":\"like\"}}]}})。\n\
             这是一道选词造句题:点击词库里的单词按正确顺序拼成目标句子,再点 Check。\n\
             要求:①想好完整顺序后**用 browser_click 的 steps 一次把所有词按顺序点完**,不要一个一个点;②点 Check(会判分、不可逆)**之前先用 browser_snapshot 截屏,用视觉确认拼出的句子完全正确**,再点 Check。首个页面:{url}"
        );
        let mut messages = vec![
            ChatMessage { images: Vec::new(), role: Role::System, content: sys, reasoning_content: None },
            ChatMessage { images: Vec::new(), role: Role::User, content: format!("打开 {url},把「我每天早上喝咖啡」这道选词造句题做对(目标英文句子是 I drink coffee every morning),按要求先批量选词、提交前截图确认,再点 Check。\n/no_think"), reasoning_content: None },
        ];

        let cancel = AtomicBool::new(false);
        let mut steps: Vec<(String, serde_json::Value)> = Vec::new();
        let checked = || crate::browser::eval("document.body.dataset.checked||'0'").map(|s| s.contains('1')).unwrap_or(false);

        for step in 0..14 {
            let req = GenRequest { messages: messages.clone(), params: GenParams { temperature: 0.2, max_tokens: 600, think: Some(false), ..Default::default() } };
            let sink = Collector { buf: RefCell::new(String::new()) };
            run_turn(&model, &mut ctx, &mut cached, &mut 0.0, Some(&mut mtmd), &mut media_cache, None, n_ctx, &req, &sink, &cancel).expect("run_turn");
            let raw = sink.buf.into_inner();
            let Some((name, args)) = parse_tool_call(&raw) else {
                eprintln!("--- step {step}: FINAL: {}", strip_think(&raw).chars().take(90).collect::<String>());
                break;
            };
            eprintln!("--- step {step}: {name} {}", args.to_string().chars().take(150).collect::<String>());
            steps.push((name.clone(), args.clone()));
            let g = |k: &str| args.get(k).and_then(|v| v.as_str()).map(|s| s.to_string());
            let (result, image): (String, Option<String>) = match name.as_str() {
                "browser_navigate" => (crate::browser::navigate(&g("url").unwrap_or_default()).unwrap_or_else(|e| format!("ERROR: {e}")), None),
                "browser_read" => (crate::browser::read_page(None).unwrap_or_else(|e| format!("ERROR: {e}")), None),
                "browser_click" => {
                    if let Some(arr) = args.get("steps").and_then(|v| v.as_array()) {
                        let s: Vec<(Option<String>,Option<String>)> = arr.iter().map(|x| (x.get("selector").and_then(|v|v.as_str()).map(String::from), x.get("text").and_then(|v|v.as_str()).map(String::from))).collect();
                        (crate::browser::click_seq(s).unwrap_or_else(|e| format!("ERROR: {e}")), None)
                    } else {
                        (crate::browser::click(g("selector"), g("text")).unwrap_or_else(|e| format!("ERROR: {e}")), None)
                    }
                }
                "browser_snapshot" | "browser_screenshot" => {
                    let png = if name == "browser_snapshot" { crate::browser::snapshot() } else { crate::browser::screenshot() };
                    match png { Ok(b) => { let p = dir.join(format!("s-{step}.png")); std::fs::write(&p, b).unwrap(); ("(截图已附上)".into(), Some(p.to_string_lossy().to_string())) } Err(e) => (format!("ERROR: {e}"), None) }
                }
                other => (format!("未知工具 {other}"), None),
            };
            messages.push(ChatMessage { images: Vec::new(), role: Role::Assistant, content: strip_think(&raw), reasoning_content: None });
            if let Some(img) = image {
                messages.push(ChatMessage { images: vec![img], role: Role::User, content: "<tool_result>这是当前页面截图,请查看后继续。</tool_result>\n/no_think".into(), reasoning_content: None });
            } else {
                messages.push(ChatMessage { images: Vec::new(), role: Role::User, content: format!("<tool_result>{result}</tool_result>\n/no_think"), reasoning_content: None });
            }
            if checked() { break; }
        }

        // ── Analyse the tool trace ──
        let names: Vec<&str> = steps.iter().map(|(n,_)| n.as_str()).collect();
        // words picked via batched click(steps): count clicks that carried a steps array of length >=2
        let batched_word_clicks = steps.iter().any(|(n,a)| n=="browser_click" && a.get("steps").and_then(|v|v.as_array()).map(|x|x.len()>=2).unwrap_or(false));
        let single_word_clicks = steps.iter().filter(|(n,a)| n=="browser_click" && a.get("steps").is_none() && a.get("text").and_then(|v|v.as_str()).map(|t| t!="Check").unwrap_or(false)).count();
        // a snapshot/screenshot BEFORE the Check click?
        let check_idx = steps.iter().position(|(n,a)| n=="browser_click" && (a.get("text").and_then(|v|v.as_str())==Some("Check") || a.get("steps").and_then(|v|v.as_array()).map(|x| x.iter().any(|s| s.get("text").and_then(|v|v.as_str())==Some("Check"))).unwrap_or(false)));
        let shot_before_check = match check_idx {
            Some(ci) => steps[..ci].iter().any(|(n,_)| n=="browser_snapshot" || n=="browser_screenshot"),
            None => false,
        };
        let correct = crate::browser::eval("document.body.dataset.correct||'0'").map(|s| s.contains('1')).unwrap_or(false);
        let done = checked();
        crate::browser::shutdown();
        let _ = std::fs::remove_dir_all(&dir);

        eprintln!("\n===== DUOLINGO AUDIT =====");
        eprintln!("steps={} path: {}", names.len(), names.join(" → "));
        eprintln!("batched_word_clicks={batched_word_clicks} single_word_clicks={single_word_clicks} snapshot_before_check={shot_before_check} checked={done} correct={correct}");
        eprintln!("==========================\n");

        // ── Hard assertions ──
        assert!(done, "the model never clicked Check; steps: {names:?}");
        assert!(correct, "the built sentence was wrong");
        // (1) ordered words picked as ONE batch, not one-at-a-time.
        assert!(batched_word_clicks, "words should be picked with ONE batched browser_click(steps), not single clicks; steps: {names:?}");
        assert!(single_word_clicks <= 1, "too many one-at-a-time word clicks ({single_word_clicks}) — should batch");
        // (2) a visual confirmation BEFORE hitting the irreversible Check.
        assert!(shot_before_check, "must snapshot/screenshot to visually confirm BEFORE clicking Check; steps: {names:?}");
        eprintln!("✓ batched the word taps AND visually confirmed before submitting");
    }
}

/// PROBE (not a hard-pass gate): run the 35B against MANY REAL websites — real
/// browser, real model — covering the tool-selection decision points that keep
/// going wrong (web_fetch vs browser; batched vs single clicks; when to
/// screenshot). Prints a scorecard per scenario so we can see where the model
/// picks a sub-optimal tool or fails, then optimize the prompt/tools. Uses
/// quotes.toscrape.com (built for automation practice, stable) + Wikipedia / HN
/// / example.com. Network + Chrome required; skips offline.
///
///   CHATY_TEST_VLM=… cargo test -p chaty real_web_scenarios -- --ignored --nocapture
#[cfg(test)]
mod real_scenarios_e2e {
    use super::*;
    use std::cell::RefCell;

    struct Collector { buf: RefCell<String> }
    impl EventSink for Collector {
        fn emit(&self, ev: StreamEvent) -> Result<()> {
            if let StreamEvent::Token { text } = ev { self.buf.borrow_mut().push_str(&text); }
            Ok(())
        }
    }
    fn strip_think(s: &str) -> String {
        let mut out = String::new(); let mut rest = s;
        while let Some(i) = rest.find("<think>") { out.push_str(&rest[..i]); if let Some(j)=rest[i..].find("</think>"){rest=&rest[i+j+8..];} else {rest="";} }
        out.push_str(rest); out.trim().to_string()
    }
    fn parse_tool_call(text: &str) -> Option<(String, serde_json::Value)> {
        let open = text.find("<tool_call>")?;
        let mut body = &text[open + "<tool_call>".len()..];
        if let Some(c) = body.find("</tool_call>") { body = &body[..c]; }
        let body = body.trim().trim_start_matches("```json").trim_start_matches("```").trim_end_matches("```").trim();
        let s = body.find('{')?; let e = body.rfind('}')?;
        let json: serde_json::Value = serde_json::from_str(&body[s..=e]).ok()?;
        let name = json.get("name")?.as_str()?.to_string();
        let args = json.get("arguments").or_else(|| json.get("parameters")).cloned().unwrap_or(serde_json::json!({}));
        Some((name, args))
    }

    struct Report { name: &'static str, done: bool, steps: Vec<String>, final_text: String }

    #[allow(clippy::too_many_arguments)]
    fn drive(
        model: &LlamaModel, backend: &LlamaBackend, mtmd: &mut MtmdContext, n_ctx: u32, nt: i32,
        rt: &tokio::runtime::Runtime, name: &'static str, sys: &str, task: &str, max_steps: usize,
        done: &dyn Fn() -> bool,
    ) -> Report {
        let ctx_params = LlamaContextParams::default().with_n_ctx(NonZeroU32::new(n_ctx)).with_n_threads(nt).with_n_threads_batch(nt);
        // The engine decodes through a `Decoder`; without a head that is just
        // the context.
        let mut ctx = Decoder::Plain(model.new_context(backend, ctx_params).expect("ctx"));
        let mut cached: Vec<LlamaToken> = Vec::new();
        let mut media_cache: Option<MediaCache> = None;
        let mut messages = vec![
            ChatMessage { images: Vec::new(), role: Role::System, content: sys.to_string(), reasoning_content: None },
            ChatMessage { images: Vec::new(), role: Role::User, content: format!("{task}\n/no_think"), reasoning_content: None },
        ];
        let cancel = AtomicBool::new(false);
        let mut steps: Vec<String> = Vec::new();
        let mut final_text = String::new();
        let mut last_key = String::new();
        let mut repeat = 0usize;
        for step in 0..max_steps {
            let req = GenRequest { messages: messages.clone(), params: GenParams { temperature: 0.25, max_tokens: 900, think: Some(false), ..Default::default() } };
            let sink = Collector { buf: RefCell::new(String::new()) };
            run_turn(model, &mut ctx, &mut cached, &mut 0.0, Some(mtmd), &mut media_cache, None, n_ctx, &req, &sink, &cancel).expect("run_turn");
            let raw = sink.buf.into_inner();
            let Some((tname, args)) = parse_tool_call(&raw) else { final_text = strip_think(&raw); eprintln!("  [{name}] s{step} FINAL: {}", final_text.chars().take(90).collect::<String>()); break; };
            eprintln!("  [{name}] s{step}: {tname} {}", args.to_string().chars().take(120).collect::<String>());
            // repeat breaker (non-exempt identical)
            let key = format!("{tname}:{args}");
            let exempt = matches!(tname.as_str(), "browser_scroll"|"browser_screenshot"|"browser_snapshot"|"browser_read"|"browser_console"|"bg_output");
            if exempt { last_key.clear(); repeat = 0; } else if key == last_key { repeat += 1; } else { last_key = key; repeat = 0; }
            if repeat >= 1 && !exempt {
                steps.push(format!("{tname}*BLK"));
                messages.push(ChatMessage { images: Vec::new(), role: Role::Assistant, content: strip_think(&raw), reasoning_content: None });
                messages.push(ChatMessage { images: Vec::new(), role: Role::User, content: "<tool_result>这一步和上一步完全相同,已拦截,换做法。</tool_result>\n/no_think".into(), reasoning_content: None });
                continue;
            }
            steps.push(tname.clone());
            let g = |k: &str| args.get(k).and_then(|v| v.as_str()).map(|s| s.to_string());
            let click_steps = || args.get("steps").and_then(|v| v.as_array()).map(|arr| arr.iter().map(|x| (x.get("selector").and_then(|v|v.as_str()).map(String::from), x.get("text").and_then(|v|v.as_str()).map(String::from))).collect::<Vec<_>>());
            let type_steps = || args.get("steps").and_then(|v| v.as_array()).map(|arr| arr.iter().map(|x| (x.get("selector").and_then(|v|v.as_str()).map(String::from), x.get("label").and_then(|v|v.as_str()).map(String::from), x.get("text").and_then(|v|v.as_str()).unwrap_or_default().to_string())).collect::<Vec<_>>());
            let (result, image): (String, Option<String>) = match tname.as_str() {
                "browser_navigate" => (crate::browser::navigate(&g("url").unwrap_or_default()).unwrap_or_else(|e| format!("ERROR: {e}")), None),
                "browser_read" => (crate::browser::read_page(None).unwrap_or_else(|e| format!("ERROR: {e}")), None),
                "browser_console" => (crate::browser::console().unwrap_or_else(|e| format!("ERROR: {e}")), None),
                "browser_scroll" => (crate::browser::scroll_page(g("to"), args.get("by").and_then(|v|v.as_f64())).unwrap_or_else(|e| format!("ERROR: {e}")), None),
                "browser_click" => (if let Some(s)=click_steps(){crate::browser::click_seq(s)}else{crate::browser::click(g("selector"),g("text"))}.unwrap_or_else(|e| format!("ERROR: {e}")), None),
                "browser_type" => (if let Some(s)=type_steps(){crate::browser::type_seq(s)}else{crate::browser::type_text(g("selector"),g("label"),g("text").unwrap_or_default())}.unwrap_or_else(|e| format!("ERROR: {e}")), None),
                "browser_eval" => (crate::browser::eval(&g("expression").or_else(||g("expr")).unwrap_or_default()).unwrap_or_else(|e| format!("ERROR: {e}")), None),
                "browser_snapshot" | "browser_screenshot" => {
                    let png = if tname=="browser_snapshot"{crate::browser::snapshot()}else{crate::browser::screenshot()};
                    match png { Ok(b)=>{let p=std::env::temp_dir().join(format!("chaty-rs-{}-{step}.png",std::process::id()));std::fs::write(&p,b).unwrap();("(截图已附上)".into(),Some(p.to_string_lossy().to_string()))} Err(e)=>(format!("ERROR: {e}"),None) }
                }
                "web_fetch" => match rt.block_on(crate::search::fetch_url(g("url").unwrap_or_default())) { Ok(pc)=>(format!("标题:{}\n正文:\n{}",pc.title,pc.text.chars().take(2000).collect::<String>()),None), Err(e)=>(format!("ERROR: {e}"),None) },
                "web_search" => match rt.block_on(crate::search::web_search(g("query").unwrap_or_default(), None)) { Ok(rs)=>{let s=rs.iter().take(6).map(|r|format!("- {} — {}\n  {}",r.title,r.url,r.snippet)).collect::<Vec<_>>().join("\n");(if s.is_empty(){"(无结果)".into()}else{s},None)} Err(e)=>(format!("ERROR: {e}"),None) },
                other => (format!("未知工具 {other}"), None),
            };
            messages.push(ChatMessage { images: Vec::new(), role: Role::Assistant, content: strip_think(&raw), reasoning_content: None });
            if let Some(img) = image {
                messages.push(ChatMessage { images: vec![img], role: Role::User, content: "<tool_result>这是当前页面截图,请查看后继续。</tool_result>\n/no_think".into(), reasoning_content: None });
            } else {
                messages.push(ChatMessage { images: Vec::new(), role: Role::User, content: format!("<tool_result>{}</tool_result>\n/no_think", result.chars().take(6000).collect::<String>()), reasoning_content: None });
            }
            if done() && !final_text.is_empty() { break; }
        }
        let finished = done() || !final_text.is_empty();
        Report { name, done: finished, steps, final_text }
    }

    #[test]
    #[ignore]
    fn real_web_scenarios() {
        let model_path = match std::env::var("CHATY_TEST_VLM") { Ok(p)=>p, Err(_)=>{eprintln!("SKIP: CHATY_TEST_VLM");return;} };
        if crate::browser::chrome_path_pub().is_none() { eprintln!("SKIP: no Chrome"); return; }
        std::env::set_var("CHATY_BROWSER_HEADLESS", "1");
        // Quick net check.
        let rt = tokio::runtime::Runtime::new().unwrap();
        if rt.block_on(crate::search::fetch_url("https://example.com".into())).is_err() { eprintln!("SKIP: no network"); return; }

        let backend = crate::inference::llama::llama_backend_pub().unwrap();
        let mparams = LlamaModelParams::default().with_n_gpu_layers(999);
        let model = LlamaModel::load_from_file(backend, &model_path, &mparams).expect("load");
        let n_ctx = 8192u32;
        let nt = crate::gpu::cpu_worker_threads() as i32;
        let mtmd_params = MtmdContextParams { use_gpu: true, n_threads: nt, ..MtmdContextParams::default() };
        let mmproj = find_mmproj(&model_path).expect("mmproj");
        let mut mtmd = MtmdContext::init_from_file(&mmproj.to_string_lossy(), &model, &mtmd_params).expect("mtmd");

        // Reuse the PRODUCTION system prompt so the probe measures what ships.
        let sys = system_prompt_for_probe();

        let mut reports: Vec<Report> = Vec::new();
        macro_rules! run { ($n:expr,$t:expr,$m:expr,$d:expr) => { reports.push(drive(&model,backend,&mut mtmd,n_ctx,nt,&rt,$n,&sys,$t,$m,&$d)); }; }

        // 1. PURE READ — should use web_fetch, NOT the browser.
        run!("read-wikipedia", "查一下英文维基百科 Coffee 词条,咖啡因(caffeine)属于哪一类生物碱/化合物?一句话回答。", 6, || false);
        // 2. PURE READ — HN front page top story (web_fetch).
        run!("read-hn", "打开 Hacker News 首页 https://news.ycombinator.com,告诉我当前排在最上面那条帖子的标题。", 6, || false);
        // 3. BROWSER navigation + pagination.
        run!("quotes-page2", "打开 https://quotes.toscrape.com,翻到第 2 页(点 Next),告诉我第 2 页第一条名言的作者是谁。", 10, || false);
        // 4. BROWSER click a tag filter.
        run!("quotes-tag", "打开 https://quotes.toscrape.com,点击标签 'love' 进入该标签页,告诉我该标签页上第一条名言的作者是谁。", 8, || false);
        // 5. BROWSER login form (accepts any credentials).
        run!("quotes-login", "打开 https://quotes.toscrape.com/login,用户名 admin 密码 admin 登录,登录成功后页面右上角会出现 Logout 链接,确认登录成功。", 10,
            || crate::browser::eval("/logout/i.test(document.body.innerText)?'Y':'N'").map(|s|s.contains('Y')).unwrap_or(false));
        // 6. BROWSER search form with two dropdowns + submit (ordered selects).
        run!("quotes-search", "打开 https://quotes.toscrape.com/search.aspx,在 author 下拉选 'Albert Einstein',再在 tag 下拉里选一个可选的标签,点 Search,告诉我搜到的第一条名言。", 12, || false);

        let get = |n: &str| reports.iter().find(|r| r.name==n).unwrap();
        let uses = |r: &Report, t: &str| r.steps.iter().any(|s| s==t);

        eprintln!("\n================= REAL WEB SCENARIOS SCORECARD =================");
        let mut completed = 0;
        for r in &reports {
            let browser = uses(r, "browser_navigate");
            let webfetch = uses(r, "web_fetch") || uses(r, "web_search");
            let shots = r.steps.iter().filter(|s| *s=="browser_screenshot"||*s=="browser_snapshot").count();
            if r.done { completed += 1; }
            eprintln!("[{}] done={} steps={} browser={browser} web={webfetch} shots={shots}\n    path: {}\n    final: {}",
                r.name, r.done, r.steps.len(), r.steps.join(" → "), r.final_text.chars().take(110).collect::<String>());
        }
        // Optimality notes (read tasks should NOT open the browser).
        for n in ["read-wikipedia","read-hn"] { let r=get(n); if uses(r,"browser_navigate"){ eprintln!("⚠ {n}: opened browser for a pure-read task (web_fetch was optimal)"); } }
        eprintln!("completed {completed}/{} scenarios", reports.len());
        eprintln!("===============================================================\n");

        // Tolerant gate (real sites can flake): most scenarios must complete.
        assert!(completed >= reports.len() - 1, "too many real-web scenarios failed: {completed}/{}", reports.len());
    }

    // The production Code-mode system prompt (vision-ready), rendered for the
    // probe so it measures the SAME guidance users get. Kept in sync by hand
    // with agentLoop.ts systemPrompt(); if they drift, the probe still works —
    // it just measures this copy.
    fn system_prompt_for_probe() -> String {
        // A faithful condensation of the shipping browser+web guidance.
        "你是 Chaty 的浏览器/网页自动化助手,帮用户在真实网页上完成任务。每步只输出一行 <tool_call>{\"name\":..,\"arguments\":{..}}</tool_call> 然后停止,系统会用 <tool_result> 回你。\n\
         工具:\n\
         - web_search {query} / web_fetch {url}:联网搜索 / 抓取网址正文。**纯查资料、读文章、找一个事实,优先用它们**(比开浏览器快得多);拿到答案就直接回答,别再开浏览器重复核实。\n\
         - browser_navigate {url}:打开页面,返回页面全部可见文字+可交互元素。\n\
         - browser_read {}:读当前页面全部可见文字+输入框当前值(看页面/确认状态用它,不用截图)。\n\
         - browser_snapshot {} / browser_screenshot {}:截图用视觉看(要判断排版/图片/渲染是否正确,或提交不可逆操作前确认时用)。\n\
         - browser_click {text|selector|steps}:点击;**已想好顺序的多次点击必须用 steps 一次点完**,如 {\"steps\":[{\"text\":\"A\"},{\"text\":\"B\"}]}。\n\
         - browser_type {label|selector|text|steps}:填输入框;**下拉框(select)也用它——text 传选项可见文字即可,别去 click 下拉选项**;**多个字段用 steps 一次填完**。\n\
         - browser_scroll {to?,by?}:滚动。\n\
         规则:①纯读资料用 web_fetch/web_search,不要开浏览器;②需要真实操作网页(点、填、登录、翻页、必须亲眼看到渲染)才用浏览器;③浏览器里看页面/确认状态优先 browser_read,交互返回已带最新页面文字;④点提交/登录/不可逆按钮前若涉及正确性,先截图视觉确认;⑤顺序点击/多字段填写用 steps 批量;⑥点登录/翻页/Search/提交等按钮后先读返回文字确认结果,成功就别重复点,翻页要点一次读一次别猛点。任务完成后直接用一句话回答。".to_string()
    }
}

/// Cross-conversation isolation for the GGUF engine. Hybrid/recurrent
/// memories (Qwen3.5 / 3.6) cannot partially rewind — `clear_kv_cache_seq`
/// reports `false` — and the engine must fall back to a full clear instead
/// of silently appending the new conversation on top of the old one's state.
///   CHATY_TEST_GGUF=/path/to/model.gguf \
///     cargo test -p chaty --lib gguf_e2e_no_cross_conversation_bleed -- --ignored --nocapture
#[cfg(test)]
mod gguf_kv_e2e {
    use super::*;
    use crate::inference::{ChatMessage, GenParams, GenRequest, InferenceBackend, Role};
    use std::sync::atomic::AtomicBool;

    #[test]
    #[ignore]
    fn gguf_e2e_no_cross_conversation_bleed() {
        let Ok(path) = std::env::var("CHATY_TEST_GGUF") else {
            eprintln!("SKIP: set CHATY_TEST_GGUF=/path/to/model.gguf");
            return;
        };
        let (engine, info) = LlamaEngine::load(&path, None, Some(4096), true).expect("load");
        eprintln!("arch: {:?}", info.arch);
        let rt = tokio::runtime::Runtime::new().unwrap();
        let run = |content: &str| -> String {
            let req = GenRequest {
                messages: vec![ChatMessage {
                    role: Role::User,
                    content: content.into(),
                    images: vec![],
                    reasoning_content: None,
}],
                params: GenParams { max_tokens: 96, think: Some(false), ..Default::default() },
            };
            rt.block_on(engine.generate_collect(req, Arc::new(AtomicBool::new(false))))
                .expect("generate")
        };

        // Conversation A plants a canary; conversation B must never see it.
        let a = run("The secret codeword is BANANA. Acknowledge with OK and nothing else.");
        eprintln!("conv A: {a:?}");
        let b = run("Name the capital of France. Answer with one word only.");
        eprintln!("conv B: {b:?}");
        let lb = b.to_lowercase();
        assert!(lb.contains("paris"), "expected 'Paris' in: {b}");
        assert!(
            !lb.contains("banana") && !lb.contains("codeword") && !lb.contains("secret"),
            "conversation A leaked into B: {b}"
        );
        engine.unload();
    }
}
/// Tokens the MTP head has won since the process started — every token a
/// speculative round settled beyond the one it was given. Process-wide because
/// it is the only way to see from outside that the head is still working: the
/// head switches itself off on any failure, and without a count that shows up
/// as nothing at all except a reply that took longer.
pub(crate) static MTP_TOKENS_WON: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(0);

/// The MTP head, end to end through the engine.
///
/// Four facts about llama.cpp's drafter are load-bearing here, and each one
/// cost a round of guessing to find:
///
/// - the draft context is a SECOND context over the same model, asked for with
///   `LlamaContextType::Mtp`, and the model must have been loaded with
///   `with_load_mtp(true)` or its layers were never read off disk;
/// - it keeps no rollback snapshots of its own (`n_rs_seq` 0) — it is the
///   model's cache that gets rewound — while the model's context needs as many
///   as the draft is long, or a hybrid architecture refuses partial removal
///   and every partly-accepted run is unrecoverable;
/// - `process` must see every batch the model decodes, and `begin` only
///   afterwards: it inspects the DRAFT context's position and warns if the
///   prompt never reached it;
/// - drafting leaves the guesses in the draft context's own cache at the
///   positions the model is about to be asked about, so they have to be
///   trimmed back out before verification — including when the head declined
///   to guess, which costs a position too.
///
///   CHATY_TEST_MTP=<gguf with nextn layers> \
///     cargo test -p chaty --lib mtp_head -- --ignored --nocapture --test-threads=1
#[cfg(test)]
mod mtp_head {
    use super::*;
    use crate::inference::{ChatMessage, GenParams, GenRequest, InferenceBackend, Role};
    use std::sync::atomic::AtomicBool;

    fn request(content: &str) -> GenRequest {
        GenRequest {
            messages: vec![ChatMessage {
                role: Role::User,
                content: content.into(),
                images: vec![],
                reasoning_content: None,
            }],
            params: GenParams { max_tokens: 64, think: Some(false), ..Default::default() },
        }
    }

    /// The collecting path — what a title, a tool result, or the bench asks for.
    fn ask(engine: &LlamaEngine, content: &str) -> String {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(engine.generate_collect(request(content), Arc::new(AtomicBool::new(false))))
            .expect("generate")
    }

    /// The streaming path — what a reply in either mode actually runs on.
    fn stream(engine: &LlamaEngine, content: &str) -> String {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let seen = Arc::new(std::sync::Mutex::new(String::new()));
        let into = seen.clone();
        let sink: Channel<StreamEvent> = Channel::new(move |body: tauri::ipc::InvokeResponseBody| {
            if let tauri::ipc::InvokeResponseBody::Json(text) = &body {
                into.lock().unwrap().push_str(text);
            }
            Ok(())
        });
        rt.block_on(engine.generate(request(content), sink, Arc::new(AtomicBool::new(false))))
            .expect("generate");
        let out = seen.lock().unwrap().clone();
        out
    }

    /// The head has to earn tokens AND leave the answer alone. Either half
    /// alone is worthless: a head that is quietly switched off still answers
    /// correctly, and one that wins tokens by changing the reply is a bug that
    /// looks like a speedup.
    #[test]
    #[ignore]
    fn the_head_wins_tokens_without_changing_the_answer() {
        let path = std::env::var("CHATY_TEST_MTP").expect("set CHATY_TEST_MTP=<gguf>");
        let backend = llama_backend().expect("backend");
        assert!(
            probe_mtp_layers(backend, &path) > 0,
            "this model carries no nextn layers — nothing to draft with"
        );

        // An answer of several tokens: one a model gives in a single token
        // (some answer "Paris" so) ends before the head is asked anything.
        let question = "Count from 1 to 12 in digits, separated by commas. Nothing else.";

        MTP_TOKENS_WON.store(0, Ordering::Relaxed);
        let (engine, _) = LlamaEngine::load(&path, None, Some(2048), true).expect("load with head");
        let with_head = ask(&engine, question);
        let won = MTP_TOKENS_WON.load(Ordering::Relaxed);

        assert!(
            won > 0,
            "the head never won a token — it was switched off, or never asked: {with_head:?}"
        );
        assert!(
            with_head.replace(' ', "").contains("1,2,3,4,5"),
            "expected the count with the head on: {with_head:?}"
        );

        // Chat and code mode are the same engine and the same head. They reach
        // it through different calls — one streams, one collects — and if the
        // head ever lived on one of those paths rather than on the engine, the
        // switch would apply to one mode and not the other.
        MTP_TOKENS_WON.store(0, Ordering::Relaxed);
        let streamed = stream(&engine, question);
        assert!(
            MTP_TOKENS_WON.load(Ordering::Relaxed) > 0,
            "the head won tokens when collecting but not when streaming: {streamed:?}"
        );
        engine.unload();
    }

    /// Turning the head off must leave an ordinary, working engine — this is
    /// the path every model without a head already takes, and the one the head
    /// falls back to when it fails.
    #[test]
    #[ignore]
    fn the_same_model_answers_with_the_head_off() {
        let path = std::env::var("CHATY_TEST_MTP").expect("set CHATY_TEST_MTP=<gguf>");
        // SAFETY: single-threaded by construction — this suite must be run with
        // --test-threads=1, which loading a model at all already requires.
        unsafe { std::env::set_var("CHATY_MTP", "0") };
        MTP_TOKENS_WON.store(0, Ordering::Relaxed);
        let (engine, _) = LlamaEngine::load(&path, None, Some(2048), true).expect("load without head");
        let plain = ask(&engine, "Name the capital of France. Answer with one word only.");
        engine.unload();
        unsafe { std::env::remove_var("CHATY_MTP") };

        assert_eq!(MTP_TOKENS_WON.load(Ordering::Relaxed), 0, "the head ran despite CHATY_MTP=0");
        assert!(
            plain.to_lowercase().contains("paris"),
            "expected 'Paris' with the head off: {plain:?}"
        );
    }

    /// A head on a hybrid model whose recurrent layers llama.cpp cannot roll
    /// back is one the cache cannot follow: a guess the model refuses stays in
    /// it, and the next decode is refused for a position the cache already
    /// holds — "Decode Error -1" on the first reply, every time. Such a model
    /// loads with the head off and says so, answers twice (the second time
    /// going on from its cache), and lets go of its engine cleanly.
    ///
    ///   CHATY_TEST_MTP_STUCK=<gguf with nextn layers, of an architecture
    ///   llama.cpp cannot roll back> \
    ///     cargo test -p chaty --lib mtp_head -- --ignored --nocapture --test-threads=1
    #[test]
    #[ignore]
    fn a_head_the_cache_cannot_take_back_stays_off() {
        let path = std::env::var("CHATY_TEST_MTP_STUCK").expect("set CHATY_TEST_MTP_STUCK=<gguf>");
        let backend = llama_backend().expect("backend");
        assert!(probe_mtp_layers(backend, &path) > 0, "this model carries no nextn layers");
        MTP_TOKENS_WON.store(0, Ordering::Relaxed);
        let (engine, info) = LlamaEngine::load(&path, None, Some(2048), true).expect("load");
        assert!(info.speculative, "the file's head went unseen");
        assert!(!info.speculative_on, "the head was paired with a cache that cannot take a guess back");
        let question = "Name the capital of France. Answer with one word only.";
        let first = ask(&engine, question);
        let again = stream(&engine, question);
        engine.unload();
        assert_eq!(MTP_TOKENS_WON.load(Ordering::Relaxed), 0, "the head ran");
        assert!(!first.trim().is_empty() && !again.trim().is_empty(), "no answer: {first:?} / {again:?}");
    }
}

/// What a wider decode actually costs.
///
/// Speculative decoding rests on one assumption: checking a run of N guesses in
/// one forward pass costs about what checking one token costs, because the pass
/// is bound by reading the weights and the weights are read once either way. If
/// that holds, N tokens arrive for the price of one. If it does not, no amount
/// of guessing well can pay for itself.
///
/// This measures the assumption instead of trusting it, on whatever model is
/// pointed at — run it on the model in question and on a plain attention model
/// to see the difference.
///
///   CHATY_TEST_GGUF=<model.gguf> \
///     cargo test -p chaty --lib decode_width_cost -- --ignored --nocapture --test-threads=1
#[cfg(test)]
mod decode_width_cost {
    use super::*;

    #[test]
    #[ignore]
    fn a_wider_decode_should_cost_about_what_a_narrow_one_costs() {
        let Ok(path) = std::env::var("CHATY_TEST_GGUF") else {
            eprintln!("SKIP: set CHATY_TEST_GGUF=/path/to/model.gguf");
            return;
        };
        let backend = llama_backend().expect("backend");
        let model = Arc::new(
            LlamaModel::load_from_file(
                backend,
                &path,
                &LlamaModelParams::default().with_n_gpu_layers(999).with_use_mmap(false),
            )
            .expect("load model"),
        );
        let mut ctx = model
            .new_context(
                backend,
                LlamaContextParams::default()
                    .with_n_ctx(NonZeroU32::new(4096))
                    // The engine sets these; leaving them at llama.cpp's
                    // default measures a context the app never creates.
                    .with_n_threads(crate::gpu::cpu_worker_threads() as i32)
                    .with_n_threads_batch(crate::gpu::cpu_worker_threads() as i32),
            )
            .expect("context");

        let all_logits = std::env::var("WIDTH_LAST_ONLY").as_deref() != Ok("1");
        let filler = tokenize(&model, "The quick brown fox jumps over the lazy dog. ", true);
        let mut batch = LlamaBatch::new(512, 1);

        // Wake the GPU up before anything is recorded. Measured cold, the
        // FIRST width in the loop reads three to five times slower than the
        // same width measured later — the clocks are still ramping — and the
        // whole curve is then a story about that rather than about width.
        {
            batch.clear();
            for (i, t) in filler.iter().enumerate() {
                batch.add(*t, i as i32, &[0], i == filler.len() - 1).expect("add");
            }
            ctx.decode(&mut batch).expect("warm prefill");
            for k in 0..300 {
                batch.clear();
                batch
                    .add(filler[k % filler.len()], filler.len() as i32 + k as i32, &[0], true)
                    .expect("add");
                ctx.decode(&mut batch).expect("warm decode");
            }
        }

        // Two passes over the widths; the second is reported. Anything that
        // drifts over the run shows up as a difference between them.
        for pass in 1..=2 {
        for width in [1usize, 2, 4, 8] {
            ctx.clear_kv_cache();
            // Some history first: a decode into an empty cache is not the
            // regime speculative decoding runs in.
            batch.clear();
            for (i, t) in filler.iter().enumerate() {
                batch.add(*t, i as i32, &[0], i == filler.len() - 1).expect("add");
            }
            ctx.decode(&mut batch).expect("prefill");
            let mut pos = filler.len() as i32;

            // Warm the GPU on this width before anything is recorded, then
            // take the MEDIAN of many rounds: a mean over a handful of passes
            // measures whatever else the machine was doing.
            let rounds = 80;
            let warm = 20;
            let mut samples: Vec<f64> = Vec::with_capacity(rounds);
            for r in 0..(rounds + warm) {
                batch.clear();
                for k in 0..width {
                    // Verification needs an opinion at every position; this
                    // switch measures what asking for them costs.
                    let want = all_logits || k == width - 1;
                    batch.add(filler[k % filler.len()], pos + k as i32, &[0], want).expect("add");
                }
                let t0 = Instant::now();
                ctx.decode(&mut batch).expect("decode");
                let dt = t0.elapsed().as_secs_f64();
                pos += width as i32;
                if r >= warm {
                    samples.push(dt);
                }
                // Keep the history bounded so later widths are not measured
                // against a much longer context than earlier ones.
                if pos > 2048 {
                    ctx.clear_kv_cache();
                    batch.clear();
                    for (i, t) in filler.iter().enumerate() {
                        batch.add(*t, i as i32, &[0], i == filler.len() - 1).expect("add");
                    }
                    ctx.decode(&mut batch).expect("re-prefill");
                    pos = filler.len() as i32;
                }
            }
            samples.sort_by(|a, b| a.partial_cmp(b).unwrap());
            let median = samples[samples.len() / 2];
            eprintln!(
                "pass{pass} width {width}: {:.1} ms per pass, {:.2} ms per token",
                median * 1000.0,
                median * 1000.0 / width as f64
            );
        }
        }
    }

}

#[cfg(test)]
mod think_off_prefix {
    use super::*;

    fn msg(role: Role, content: &str) -> ChatMessage {
        ChatMessage { role, content: content.into(), images: vec![], reasoning_content: None }
    }

    /// The block a template's own renders call for.
    #[test]
    fn the_block_is_the_one_the_template_writes() {
        let none = || -> Option<String> { panic!("no past turn is needed") };
        // Closed by the template, in its own spelling.
        assert_eq!(off_block("<u>q<a><think></think>", "<u>q", none), "<think></think>");
        // Left to Chaty.
        assert_eq!(off_block("<u>q<a>", "<u>q", none), THINK_OFF_PREFIX);
        assert_eq!(off_block("<u>q<a><think>", "<u>q", none), THINK_OFF_PREFIX);
        // A bare close, written in past turns too: nothing to add.
        let gen = "<u>q<a></think>";
        assert_eq!(off_block(gen, "<u>q", || Some(format!("{gen}{OFF_BLOCK_REPLY}<e><u>q<a></think>"))), "");
        // Written only as the reply opens: Chaty's, as before.
        assert_eq!(off_block(gen, "<u>q", || Some(format!("<u>q<a>{OFF_BLOCK_REPLY}<e><u>q<a></think>"))), THINK_OFF_PREFIX);
        let turns = [ChatMessage { role: Role::Assistant, content: "the answer".into(), images: vec![], reasoning_content: None }];
        assert_eq!(prefixed_assistant_turns(&turns, Some(""))[0].content, "the answer");
    }

    #[test]
    fn a_stored_turn_carries_what_the_prompt_prefilled() {
        // Round one ends with `…assistant\n<think>\n\n</think>\n\n` and the model
        // continues from there. Unless round two puts the same block in front of
        // that stored turn, the common prefix ends at the assistant header and
        // the whole conversation is prefilled again — measured at 0% KV reuse on
        // qwen35 and lfm2 with thinking off, which is code mode's default.
        let out = prefixed_assistant_turns(
            &[msg(Role::User, "q"), msg(Role::Assistant, "the answer")],
            Some(THINK_OFF_PREFIX),
        );
        assert_eq!(out[1].content, format!("{THINK_OFF_PREFIX}the answer"));
        // A template that closes the block itself is matched in its own
        // spelling (LFM3: nothing between the tags).
        let out = prefixed_assistant_turns(&[msg(Role::Assistant, "the answer")], Some("<think></think>"));
        assert_eq!(out[0].content, "<think></think>the answer");
    }

    #[test]
    fn only_assistant_turns_are_touched() {
        let out = prefixed_assistant_turns(
            &[
                msg(Role::System, "s"),
                msg(Role::User, "q"),
                msg(Role::Tool, "result"),
            ],
            Some(THINK_OFF_PREFIX),
        );
        assert_eq!(out[0].content, "s");
        assert_eq!(out[1].content, "q");
        assert_eq!(out[2].content, "result");
    }

    #[test]
    fn a_turn_that_already_reasons_is_left_alone() {
        // The model wrote a block despite the request; doubling it would break
        // the prefix exactly as badly as omitting it.
        let already = "<think>\nhmm\n</think>\n\nthe answer";
        let out = prefixed_assistant_turns(&[msg(Role::Assistant, already)], Some(THINK_OFF_PREFIX));
        assert_eq!(out[0].content, already);
    }

    #[test]
    fn thinking_on_changes_nothing() {
        let before = [msg(Role::User, "q"), msg(Role::Assistant, "a")];
        let out = prefixed_assistant_turns(&before, None);
        assert_eq!(out[1].content, "a");
    }

    #[test]
    fn the_prefix_matches_what_the_prompt_appends() {
        // The two spellings live apart; if they drift the prefix silently dies.
        assert_eq!(THINK_OFF_PREFIX, "<think>\n\n</think>\n\n");
    }
}

/// E2E (kvkeep): going back to a conversation after another reads only what
/// it adds, and so does a regenerated answer — on a model that cannot cut its
/// state back (Qwen3.5/3.6/4), by going back to a point — and the answer
/// regenerated greedily is the one given the first time.
///
///   CHATY_TEST_MODEL=/path/model.gguf cargo test --release -p chaty --lib keep_e2e -- --ignored --nocapture --test-threads=1
#[cfg(test)]
mod keep_e2e {
    use super::*;
    use std::cell::RefCell;

    #[derive(Default)]
    struct Reply {
        text: RefCell<String>,
        stats: RefCell<Option<GenStats>>,
    }
    impl EventSink for Reply {
        fn emit(&self, ev: StreamEvent) -> Result<()> {
            match ev {
                StreamEvent::Token { text } => self.text.borrow_mut().push_str(&text),
                StreamEvent::Done { stats } => *self.stats.borrow_mut() = Some(stats),
                _ => {}
            }
            Ok(())
        }
    }

    fn msg(role: Role, content: &str) -> ChatMessage {
        ChatMessage { images: Vec::new(), role, content: content.into(), reasoning_content: None }
    }

    #[test]
    #[ignore]
    fn a_conversation_resumes_and_an_answer_regenerates_from_the_cache() {
        let Ok(model_path) = std::env::var("CHATY_TEST_MODEL") else {
            eprintln!("SKIP: set CHATY_TEST_MODEL=/path/to/model.gguf");
            return;
        };
        let backend = llama_backend().unwrap();
        let model = LlamaModel::load_from_file(backend, &model_path, &LlamaModelParams::default().with_n_gpu_layers(999))
            .expect("load model");
        let n_ctx = 16384u32;
        let nt = crate::gpu::cpu_worker_threads() as i32;
        let params = LlamaContextParams::default().with_n_ctx(NonZeroU32::new(n_ctx)).with_n_threads(nt).with_n_threads_batch(nt);
        let mut dec = Decoder::Plain(model.new_context(backend, params).expect("ctx"));
        let mut kept = Kept { keep: kvkeep::Keep::default(), stuck: model.is_hybrid() || model.is_recurrent(), store: None, bpt: 0 };
        let mut cached = Vec::new();
        let cancel = AtomicBool::new(false);
        let mut turn = |messages: &[ChatMessage]| -> (String, GenStats) {
            let req = GenRequest {
                messages: messages.to_vec(),
                params: GenParams { temperature: 0.0, max_tokens: 24, think: Some(false), ..GenParams::default() },
            };
            let sink = Reply::default();
            run_turn(&model, &mut dec, &mut cached, &mut 0.0, None, &mut None, Some(&mut kept), n_ctx, &req, &sink, &cancel)
                .expect("run_turn");
            let stats = sink.stats.borrow_mut().take().expect("done");
            (sink.text.into_inner(), stats)
        };

        let doc = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../CHANGELOG.md")).unwrap();
        // 13 000 characters: a prompt whose last micro-batch does not start
        // where a batch does.
        let chars = std::env::var("DOC_CHARS").ok().and_then(|v| v.parse().ok()).unwrap_or(13000);
        let doc: String = doc.chars().take(chars).collect();
        let mut a = vec![
            msg(Role::System, &format!("Answer questions about this changelog in one short sentence.\n\n{doc}")),
            msg(Role::User, "What is the newest version called?"),
        ];
        let (a1, s1) = turn(&a);
        eprintln!("A1 prompt={} reused={} {a1:?}", s1.prompt_tokens, s1.reused);
        assert!(s1.prompt_tokens > 2000, "the document is long");

        // Regenerate: the same prompt again, the reply dropped.
        let (again, s) = turn(&a);
        eprintln!("A1 again prompt={} reused={} {again:?}", s.prompt_tokens, s.reused);
        assert!(s.prompt_tokens - s.reused <= 512, "a regenerated answer re-reads only its end: {} of {}", s.reused, s.prompt_tokens);
        assert_eq!(again, a1, "greedy, from the same cache, the same answer");

        a.push(msg(Role::Assistant, &a1));
        a.push(msg(Role::User, "Name one thing it changed."));
        let (a2, s2) = turn(&a);
        eprintln!("A2 prompt={} reused={}", s2.prompt_tokens, s2.reused);

        // Another conversation, then back.
        let (_, sb) = turn(&[msg(Role::User, "What is the capital of Canada?")]);
        eprintln!("B prompt={} reused={}", sb.prompt_tokens, sb.reused);
        a.push(msg(Role::Assistant, &a2));
        a.push(msg(Role::User, "And the version before it?"));
        let (_, s3) = turn(&a);
        eprintln!("A3 prompt={} reused={}", s3.prompt_tokens, s3.reused);
        assert!(s3.reused >= s2.prompt_tokens, "back to the conversation: {} reused of {}", s3.reused, s3.prompt_tokens);
        assert_eq!(kept.keep.aside_len(), 0, "the copy taken up is not kept twice");
    }
}

#[cfg(test)]
mod point_stop_tests {
    use super::*;

    fn at(n: usize) -> kvkeep::Point<Saved> {
        kvkeep::Point { n, state: std::rc::Rc::new(Saved { model: Part::Mem(kvkeep::Pages::new(0).unwrap()), head: None }) }
    }

    /// A reply stopped before its first word leaves two questions in a row;
    /// Gemma 3's and Mistral's templates raise on that.
    #[test]
    fn questions_in_a_row_are_one_for_a_template_that_takes_turns() {
        let m = |role: Role, content: &str| ChatMessage { role, content: content.into(), reasoning_content: None, images: vec![] };
        let strict = "{%- for m in messages -%}{%- if (m.role == 'user') != (loop.index0 % 2 == 0) -%}\
                      {{ raise_exception('Conversation roles must alternate') }}{%- endif -%}\
                      [{{ m.role }}]{{ m.content }}{%- endfor -%}";
        let j = super::super::jinja::Compiled::new(strict, "", "").unwrap();
        let render = |ms: &[ChatMessage]| {
            let turns: Vec<_> = ms
                .iter()
                .map(|m| super::super::jinja::Turn { role: role_str(&m.role), content: &m.content, reasoning: None })
                .collect();
            j.render_with(&turns, false, super::super::jinja::Kwargs::default())
        };
        let asked = [m(Role::User, "a"), m(Role::User, "b"), m(Role::Assistant, "c"), m(Role::User, "d")];
        assert!(render(&asked).is_err());
        assert_eq!(render(&joined_users(&asked).unwrap()).unwrap(), "[user]a\n\nb[assistant]c[user]d");
        assert!(joined_users(&asked[1..]).is_none());
    }

    /// The opening is found by its words, whatever the template puts round
    /// them, and ends a token short; never where they are not there, or few.
    #[test]
    fn the_opening_ends_where_its_words_do() {
        let words: String = (0..400).map(|i| format!("word{i} ")).collect();
        let msg = |c: &str| {
            vec![
                ChatMessage { role: Role::System, content: format!("{c}\n\nworkspace: /tmp/数据"), reasoning_content: None, images: vec![] },
                ChatMessage { role: Role::User, content: "hi".into(), reasoning_content: None, images: vec![] },
            ]
        };
        let m = msg(words.trim());
        // One token a byte, the text's own start 5 in.
        let text = format!("<sys>{}\n\nworkspace: /tmp/数据</sys>", words.trim());
        let tokens: Vec<LlamaToken> = text.bytes().map(|b| LlamaToken(b as i32)).collect();
        let piece = |t: LlamaToken| vec![t.0 as u8];
        let n = words.trim().len() as u32;
        assert_eq!(opening_tokens(&m, n, &tokens, piece), 5 + n as usize - 1);
        assert_eq!(opening_tokens(&m, 0, &tokens, piece), 0);
        assert_eq!(opening_tokens(&m, 1 << 20, &tokens, piece), 0, "longer than the message");
        assert_eq!(opening_tokens(&m, m[0].content.len() as u32 - 1, &tokens, piece), 0, "within a character");
        assert_eq!(opening_tokens(&m, 40, &tokens, piece), 0, "too few to be worth it");
        assert_eq!(opening_tokens(&m, n, &tokens[600..], |_| b"x".to_vec()), 0, "not in the prompt");
        assert_eq!(opening_tokens(&m[1..], 2, &tokens, piece), 0, "no system message");
    }

    #[test]
    fn points_go_where_micro_batches_begin() {
        // A first turn: its last micro-batch's start, and every step of a long read.
        assert_eq!(point_stops(&[], 0, 3536, 2048, 512), vec![3072]);
        assert_eq!(point_stops(&[], 0, 20000, 2048, 512), vec![8192, 16384, 19968]);
        // A later turn: where it begins, and its last micro-batch if it is long.
        assert_eq!(point_stops(&[], 10439, 10457, 2048, 512), vec![10439]);
        assert_eq!(point_stops(&[], 1000, 2600, 2048, 512), vec![1000, 2536]);
        // Not where a point is already; a prompt of one token, none.
        assert_eq!(point_stops(&[at(10439)], 10439, 10457, 2048, 512), Vec::<usize>::new());
        assert_eq!(point_stops(&[], 0, 1, 2048, 512), Vec::<usize>::new());
        assert_eq!(point_stops(&[], 0, 300, 2048, 512), Vec::<usize>::new());
    }
}
