//! In-app model downloader: list GGUF files in a HuggingFace repo and stream one
//! into the writable `models/` folder with progress events.
//!
//! Plain `resolve/main` GETs redirect to `cas-bridge.xethub.hf.co`, which some
//! networks/ASNs block outright with CloudFront 403s (HF forum 158626,
//! xet-core #800) — every LFS file on every repo fails there. On 403 we fall
//! back to the xet chunk protocol via `hf-hub`, whose data plane
//! (`transfer.xethub.hf.co` / `cas-server`) is not behind the same block.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::Manager;

const UA: &str = "Chaty model downloader";

/// Sentinel error for a user-cancelled download (frontends match on it).
pub const CANCELLED: &str = "DOWNLOAD_CANCELLED";

static CANCELS: Mutex<Option<HashMap<String, Arc<AtomicBool>>>> = Mutex::new(None);

/// Register a fresh cancel flag for `key` (one in-flight download per key).
pub fn register_cancel(key: &str) -> Arc<AtomicBool> {
    let flag = Arc::new(AtomicBool::new(false));
    CANCELS
        .lock()
        .unwrap()
        .get_or_insert_with(HashMap::new)
        .insert(key.to_string(), flag.clone());
    flag
}

pub fn clear_cancel(key: &str) {
    if let Some(map) = CANCELS.lock().unwrap().as_mut() {
        map.remove(key);
    }
}

/// Ask an in-flight download to stop. `key` is the one passed to
/// `download_model` or `download_mlx_repo` — the file's or folder's name where
/// none was — or `"rag-embed"` for the knowledge-base model.
#[tauri::command]
pub fn cancel_download(key: String) {
    if let Some(map) = CANCELS.lock().unwrap().as_ref() {
        if let Some(flag) = map.get(&key) {
            flag.store(true, Ordering::SeqCst);
        }
    }
}

/// Ask every download in flight to stop: the program they run in is ending,
/// and each takes away what it has half fetched.
pub fn cancel_all() {
    if let Some(map) = CANCELS.lock().unwrap().as_ref() {
        for flag in map.values() {
            flag.store(true, Ordering::SeqCst);
        }
    }
}

/// `download_model` for a program without a window: into the models folder.
pub(crate) async fn download_model_into(
    models: &std::path::Path,
    url: &str,
    filename: &str,
    subdir: Option<&str>,
    on_progress: &Channel<DownloadProgress>,
) -> Result<(), String> {
    let cancel = register_cancel(filename);
    let result = download_inner(&crate::errlog::chaty_data_dir(), models, url, filename, subdir, None, on_progress, &cancel).await;
    clear_cancel(filename);
    result
}

/// `download_mlx_repo`, likewise.
pub(crate) async fn download_mlx_repo_into(
    models: &std::path::Path,
    repo: String,
    endpoint: Option<String>,
    on_progress: Channel<DownloadProgress>,
) -> Result<String, String> {
    download_mlx_repo_inner(&crate::errlog::chaty_data_dir(), models, repo, endpoint, None, on_progress).await
}

#[derive(Serialize, Clone)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum DownloadProgress {
    Progress { downloaded: u64, total: u64 },
    /// The connection is gone, and is being tried again.
    Waiting,
    /// `fresh`: there was no such file before.
    #[serde(rename_all = "camelCase")]
    Done { path: String, fresh: bool },
    Error { message: String },
}

/// Normalize a user-pasted repo reference to `owner/name`.
fn normalize_repo(input: &str) -> String {
    input
        .trim()
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .trim_start_matches("huggingface.co/")
        .trim_start_matches("hf-mirror.com/")
        .trim_matches('/')
        .split("/tree/")
        .next()
        .unwrap_or("")
        .split("/blob/")
        .next()
        .unwrap_or("")
        .trim_matches('/')
        .to_string()
}

/// Official HuggingFace host — the default endpoint and the only one the xet
/// fallback protocol works against.
pub(crate) const HF_OFFICIAL: &str = "https://huggingface.co";

/// Base URL for HF API / resolve calls. `None`/empty → official. A user-set
/// mirror (Settings → Model → HF endpoint, e.g. `https://hf-mirror.com`) is
/// path-compatible with the official API. Trailing slashes are trimmed so
/// `format!("{base}/api/…")` composes cleanly.
pub(crate) fn hf_base(endpoint: Option<&str>) -> String {
    let e = endpoint.unwrap_or("").trim().trim_end_matches('/');
    if e.is_empty() {
        HF_OFFICIAL.to_string()
    } else {
        e.to_string()
    }
}

/// Only the official endpoint speaks the xet chunk protocol (hf-mirror.com
/// does not) — gate the 403 CDN fallback on this.
pub(crate) fn is_official_hf(base: &str) -> bool {
    matches!(base, HF_OFFICIAL | "https://hf.co")
}

/// A 403/failure on a mirror endpoint, where the xet fallback is not
/// available by design — in the window's language, like every error (it was
/// both languages at once).
pub(crate) fn mirror_403_message(status: reqwest::StatusCode) -> String {
    trf!(
        "镜像端点拒绝了该文件（HTTP {status}），它不支持 xet 回退下载。请在 设置 → 模型 → Hugging Face 端点 切回官方端点（可能需要 VPN 或代理）后重试。",
        "The mirror endpoint rejected this file (HTTP {status}), and it does not support the xet fallback. Switch back to the official endpoint in Settings → Model → Hugging Face endpoint (possibly with a VPN or proxy) and try again."
    )
}

// ---------------------------------------------------------------------------
// xet fallback (CDN-blocked networks)
// ---------------------------------------------------------------------------

/// `(repo, revision, path)` out of a HuggingFace resolve URL such as
/// `https://huggingface.co/owner/name/resolve/main/sub/file.gguf?download=true`.
pub(crate) fn parse_hf_resolve_url(url: &str) -> Option<(String, String, String)> {
    let rest = url
        .strip_prefix("https://huggingface.co/")
        .or_else(|| url.strip_prefix("https://hf.co/"))
        .or_else(|| url.strip_prefix("http://huggingface.co/"))?;
    let rest = rest.split('?').next().unwrap_or(rest);
    let (repo, tail) = rest.split_once("/resolve/")?;
    let (revision, path) = tail.split_once('/')?;
    if repo.matches('/').count() != 1 || revision.is_empty() || path.is_empty() {
        return None;
    }
    Some((repo.to_string(), revision.to_string(), path.to_string()))
}

/// Escape glob metacharacters so a repo path can be used as an exact
/// `allow_patterns` entry (globset character classes match literals).
fn glob_escape(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for c in path.chars() {
        match c {
            '*' | '?' | '{' | '}' => {
                out.push('[');
                out.push(c);
                out.push(']');
            }
            '[' => out.push_str("[[]"),
            ']' => out.push_str("[]]"),
            _ => out.push(c),
        }
    }
    out
}

/// The "your network blocks the HF CDN" error (in the window's language) shown when the plain
/// GET got a 403 and the xet fallback failed too. Advice precedes the detail —
/// some surfaces truncate long messages.
pub(crate) fn cdn_blocked_message(detail: &str) -> String {
    trf!(
        "这个网络封锁了 Hugging Face 的下载 CDN（HTTP 403），xet 回退下载也失败了。这不是应用的问题，请换一个网络或开启 VPN/代理后重试。详情：{detail}",
        "This network blocks Hugging Face's download CDN (HTTP 403), and the xet fallback failed too. It is not the app: try another network or a VPN/proxy. Details: {detail}"
    )
}

/// Forwards hf-hub download progress into a caller-supplied `(downloaded, total)`
/// callback. Byte counts are kept monotonic across per-file deltas and xet
/// aggregate reports for the single-file snapshots we run.
struct XetProgress<F: Fn(u64, u64) + Send + Sync> {
    downloaded: AtomicU64,
    total: AtomicU64,
    emit: F,
}

impl<F: Fn(u64, u64) + Send + Sync> hf_hub::progress::ProgressHandler for XetProgress<F> {
    fn on_progress(&self, event: &hf_hub::progress::ProgressEvent) {
        use hf_hub::progress::{DownloadEvent, ProgressEvent};
        let ProgressEvent::Download(ev) = event else { return };
        match ev {
            DownloadEvent::Start { total_bytes, .. } => {
                self.total.store(*total_bytes, Ordering::SeqCst);
            }
            DownloadEvent::Progress { files } => {
                for f in files {
                    self.downloaded.fetch_max(f.bytes_completed, Ordering::SeqCst);
                }
            }
            DownloadEvent::AggregateProgress {
                bytes_completed,
                total_bytes,
                ..
            } => {
                self.downloaded.fetch_max(*bytes_completed, Ordering::SeqCst);
                if *total_bytes > 0 {
                    self.total.store(*total_bytes, Ordering::SeqCst);
                }
            }
            DownloadEvent::Complete => return,
        }
        (self.emit)(self.downloaded.load(Ordering::SeqCst), self.total.load(Ordering::SeqCst));
    }
}

/// Download one repo file over the xet protocol into `dest`.
///
/// Uses hf-hub's `snapshot_download` narrowed to the single file: unlike its
/// `download_file`, the snapshot path reads xet metadata off the resolve 302
/// with a no-redirect HEAD, so it never touches the blocked cas-bridge CDN.
/// The file lands in a throwaway dir under `tmp_root` first (xet writes with
/// repo path structure) and is renamed into `dest` on success.
pub(crate) async fn xet_fallback_download(
    repo: &str,
    revision: &str,
    path: &str,
    dest: &std::path::Path,
    tmp_root: &std::path::Path,
    on_progress: impl Fn(u64, u64) + Send + Sync + 'static,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let (owner, name) = repo.split_once('/').ok_or_else(|| trf!("非法仓库名:{repo}", "bad repo id: {repo}"))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_dir = tmp_root.join("xet-tmp").join(format!("dl-{stamp}"));
    std::fs::create_dir_all(&tmp_dir).map_err(crate::agent::io_said)?;

    let client = hf_hub::HFClient::builder()
        .user_agent(UA)
        .cache_enabled(false)
        .build()
        .map_err(|e| e.to_string())?;
    let handler = XetProgress {
        downloaded: AtomicU64::new(0),
        total: AtomicU64::new(0),
        emit: on_progress,
    };
    let model = client.model(owner, name);
    let fut = model
        .snapshot_download()
        .revision(revision.to_string())
        .allow_patterns(vec![glob_escape(path)])
        .local_dir(tmp_dir.clone())
        .progress(hf_hub::progress::Progress::new(handler))
        .send();
    tokio::pin!(fut);
    let result = loop {
        tokio::select! {
            r = &mut fut => break r,
            _ = tokio::time::sleep(std::time::Duration::from_millis(150)) => {
                if cancel.load(Ordering::SeqCst) {
                    // Best-effort: xet's own tasks may still flush into the
                    // dir briefly; clear_stale_xet_tmp at startup catches any
                    // survivor.
                    let _ = std::fs::remove_dir_all(&tmp_dir);
                    return Err(CANCELLED.into());
                }
            }
        }
    };
    let finish = result.map_err(|e| e.to_string()).and_then(|_| {
        let src = tmp_dir.join(path);
        if !src.is_file() {
            return Err(trf!("仓库中没有该文件:{path}", "file not found in repo: {path}"));
        }
        std::fs::rename(&src, dest).or_else(|_| std::fs::copy(&src, dest).map(|_| ())).map_err(crate::agent::io_said)
    });
    let _ = std::fs::remove_dir_all(&tmp_dir);
    finish
}

/// Remove leftovers of cancelled/crashed xet fallback downloads. Called once
/// at startup, when no download can be in flight.
pub fn clear_stale_xet_tmp(app: &tauri::AppHandle) {
    if let Ok(dir) = app.path().app_data_dir() {
        let _ = std::fs::remove_dir_all(dir.join("xet-tmp"));
    }
}

/// Full recursive file listing of a HuggingFace repo: `(path, size)` pairs.
async fn repo_tree(repo: &str, base: &str) -> Result<Vec<(String, u64)>, String> {
    Ok(repo_files(repo, base).await?.into_iter().map(|(path, size, _)| (path, size)).collect())
}

/// The same with the hash of each file: `(path, size, hash)`.
async fn repo_files(repo: &str, base: &str) -> Result<Vec<(String, u64, String)>, String> {
    let api = format!("{base}/api/models/{repo}/tree/main?recursive=true");
    // Metadata call — a whole-request timeout is right here; without one a
    // hung connection kept the "preparing download" spinner up forever.
    let client = crate::http::client_secs(UA, 30)?;
    let resp = hf_get(&client, &api).await?;
    // Hugging Face answers 401 for a repo that is not there (or is private),
    // as for one it cannot say; anything else is its own trouble, not the
    // repo's — a 504 here used to say the repo did not exist.
    if matches!(resp.status().as_u16(), 401 | 404) {
        return Err(trf!("未找到仓库:{repo}", "repo not found: {repo}"));
    }
    if !resp.status().is_success() {
        return Err(hf_status_error(resp.status()));
    }
    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    let json: serde_json::Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    if let Some(items) = json.as_array() {
        for it in items {
            let path = it.get("path").and_then(|p| p.as_str()).unwrap_or("");
            if !path.is_empty() {
                let size = it.get("size").and_then(|x| x.as_u64()).unwrap_or(0);
                let id = it.pointer("/lfs/oid").or_else(|| it.get("oid")).and_then(|x| x.as_str()).unwrap_or("");
                out.push((path.to_string(), size, id.to_string()));
            }
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// HF model store: search / browse / detail (quant-level, no raw file lists)
// ---------------------------------------------------------------------------

#[derive(Serialize, serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct HfModelHit {
    /// Repo id, `owner/name`.
    pub id: String,
    pub name: String,
    pub author: String,
    pub downloads: u64,
    pub likes: u64,
    pub updated_at: String,
    pub vision: bool,
    /// A text-to-image model (a diffusion GGUF) — loading it opens the image
    /// studio.
    pub image: bool,
    /// A text-to-music model (an audio.cpp GGUF) — loading it opens the
    /// music studio.
    #[serde(default)]
    pub music: bool,
    /// Parameter count guessed from the name ("Qwen3-4B…" → 4.0).
    pub params_b: Option<f64>,
}

/// One downloadable variant of a model — a GGUF quant (possibly multi-part)
/// or the single MLX build of a repo.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QuantOption {
    pub label: String,
    pub size: u64,
    /// Repo-relative file paths, in download order. Empty for MLX (the whole
    /// repo downloads as one unit).
    pub files: Vec<String>,
    /// What comes along with it, estimated: a music model's VAE, configs and
    /// the other parts of its package.
    pub extra: u64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct HfModelDetail {
    pub id: String,
    pub format: String,
    pub vision: bool,
    pub params_b: Option<f64>,
    pub arch: Option<String>,
    /// Sorted smallest → largest.
    pub quants: Vec<QuantOption>,
    /// Best paired vision encoder (GGUF repos), downloaded alongside a quant.
    pub mmproj: Option<String>,
    pub mmproj_size: u64,
    /// Raw README markdown ("" when absent).
    pub readme: String,
    /// Total machine RAM in MiB — lets the UI hint "fits fully in memory".
    pub total_ram_mb: u64,
    /// A text-to-image model.
    pub image: bool,
    /// For an image model of a known family: the VAE / text encoder it needs,
    /// fetched into the same folder with the chosen quant.
    pub companions: Vec<crate::imagegen::probe::Suggestion>,
    /// An image model needing a file nothing here downloads (the family is
    /// not known, or its file is only in a gated repository): to be added
    /// by hand after the download.
    pub image_incomplete: bool,
    /// Why Chaty could not run it once downloaded (an MLX image model of an
    /// architecture its engine does not run); None = no known obstacle.
    pub unsupported: Option<String>,
    /// A text-to-music model (audio.cpp GGUFs).
    pub music: bool,
    /// The music family it belongs to ("YuE2"), when known.
    pub music_family: Option<String>,
    /// The repository files are fetched from — `id` may name a package
    /// folder inside it (`audio-cpp/audio.cpp-gguf/HeartMuLa-GGUF`).
    pub repo: String,
}

/// The repo is a text-to-image model, by its pipeline tag or its tags.
fn is_image_repo(tags: &[String], pipeline: Option<&str>) -> bool {
    matches!(pipeline, Some("text-to-image") | Some("image-to-image"))
        || tags.iter().any(|t| matches!(t.as_str(), "text-to-image" | "image-to-image" | "image-generation"))
}

fn tag_vision(tags: &[String]) -> bool {
    tags.iter().any(|t| {
        t == "image-text-to-text" || t == "vision" || t == "multimodal" || t == "image-to-text"
    })
}

/// "…Qwen3-4B-Instruct…" → 4.0; "…0.6B…" → 0.6; MoE "35B-A3B" → 35.0 (first).
fn params_from_name(name: &str) -> Option<f64> {
    let bytes = name.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let start = i;
            while i < bytes.len() && (bytes[i].is_ascii_digit() || bytes[i] == b'.') {
                i += 1;
            }
            if i < bytes.len() && (bytes[i] == b'b' || bytes[i] == b'B') {
                // must be a token edge, not e.g. "…4Bit"
                let next = bytes.get(i + 1);
                let edge = next.is_none_or(|c| !c.is_ascii_alphanumeric());
                // and not preceded by a letter ("IQ4B"?) — digit start is enough
                let prev_ok = start == 0 || !bytes[start - 1].is_ascii_alphanumeric();
                if edge && prev_ok {
                    if let Ok(v) = name[start..i].parse::<f64>() {
                        if (0.05..=2000.0).contains(&v) {
                            return Some(v);
                        }
                    }
                }
            }
        } else {
            i += 1;
            continue;
        }
        i += 1;
    }
    None
}

fn arch_from_tags(tags: &[String]) -> Option<String> {
    const KNOWN: [&str; 10] =
        ["qwen", "llama", "gemma", "phi", "mistral", "smollm", "glm", "deepseek", "granite", "internlm"];
    tags.iter()
        .find(|t| {
            let t = t.to_lowercase();
            KNOWN.iter().any(|k| t.starts_with(k))
        })
        .cloned()
}

/// Strip a llama.cpp multi-part suffix: "…-00001-of-00003" → "…", true.
fn strip_multipart(stem: &str) -> (&str, bool) {
    let b = stem.as_bytes();
    // pattern: -DDDDD-of-DDDDD (15 bytes). The cut is a BYTE offset, and a
    // name outside ASCII can put it inside a character — slicing there panics
    // (中aaaaaaaaaaaaa.gguf lands on byte 1 of a three-byte character). The
    // pattern is all ASCII, so a cut that is not a boundary cannot be one.
    if b.len() > 15 && stem.is_char_boundary(stem.len() - 15) {
        let tail = &stem[stem.len() - 15..];
        let tb = tail.as_bytes();
        if tb[0] == b'-'
            && tb[1..6].iter().all(|c| c.is_ascii_digit())
            && &tail[6..10] == "-of-"
            && tb[10..15].iter().all(|c| c.is_ascii_digit())
        {
            return (&stem[..stem.len() - 15], true);
        }
    }
    (stem, false)
}

/// The quant label inside a GGUF filename: the token that looks like a
/// quantization ("Q4_K_M", "IQ4_XS", "F16", "BF16", "Q8_0", "MXFP4"…).
pub(crate) fn quant_label_of(stem: &str) -> String {
    let looks_quant = |tok: &str| -> bool {
        let t = tok.to_ascii_uppercase();
        t == "F16"
            || t == "F32"
            || t == "BF16"
            || t == "FP16"
            || t.starts_with("MXFP")
            || ((t.starts_with('Q') || t.starts_with("IQ"))
                && t.chars().nth(if t.starts_with("IQ") { 2 } else { 1 })
                    .is_some_and(|c| c.is_ascii_digit()))
            // Ternary types: llama.cpp's TQ1_0/TQ2_0, PrismML's PQ2_0/PTQ1_0.
            || ["TQ", "PQ", "PTQ"].iter().any(|p| {
                t.strip_prefix(p).is_some_and(|r| r.starts_with(|c: char| c.is_ascii_digit()))
            })
    };
    // scan '-'/'.'/'_'-separated tokens from the END; join trailing qualifier
    // parts split by '_' ("Q4_K_M" survives because we split on '-'/'.' only)
    for tok in stem.rsplit(['-', '.']) {
        if looks_quant(tok) {
            return tok.to_ascii_uppercase();
        }
    }
    "DEFAULT".into()
}

/// The repo is audio.cpp's (its GGUFs are audio.cpp's own format).
fn is_audiocpp_repo(tags: &[String]) -> bool {
    tags.iter().any(|t| t == "audio.cpp")
}

/// The family packages inside audio-cpp/audio.cpp-gguf that make music — one
/// folder each, offered on the music shelf as models of their own.
const AUDIOCPP_MUSIC_PACKAGES: &[(&str, &str)] = &[
    ("ACE-Step1.5-GGUF", "ace_step"),
    ("HeartMuLa-GGUF", "heartmula"),
    ("Stable-Audio-3-Small-Music-GGUF", "stable_audio"),
    ("Stable-Audio-3-Medium-GGUF", "stable_audio"),
    ("MiDashengLM-Gen-GGUF", "midashenglm_gen"),
];
const AUDIOCPP_MULTI_REPO: &str = "audio-cpp/audio.cpp-gguf";

/// A music package's download options: one per model file (music packages
/// are one file per quantization, never split), named by its quantization —
/// and by its folder where a package holds variants (ACE-Step's base and
/// turbo). Parts that come with the pick are not options: a YuE2 VAE, the
/// iOS build, a MiniMax component other than its language model. `extra`
/// estimates what comes along.
fn music_quants(tree: &[(String, u64)], root: &str, fam: Option<&crate::musicgen::family::Family>) -> Vec<QuantOption> {
    use crate::musicgen::family::Layout;
    let layout = fam.map(|f| f.layout);
    let size_of = |name: &str| tree.iter().find(|(p, _)| p.rsplit('/').next() == Some(name)).map(|(_, s)| *s);
    let mut out: Vec<QuantOption> = Vec::new();
    for (path, size) in tree {
        let rel = if root.is_empty() { path.as_str() } else { path.strip_prefix(&format!("{root}/")).unwrap_or(path) };
        let lower = rel.to_lowercase();
        if !lower.ends_with(".gguf") {
            continue;
        }
        let name = lower.rsplit('/').next().unwrap_or(&lower);
        match layout {
            Some(Layout::Yue2) if name.contains("vae") || name.contains("-ios-") => continue,
            Some(Layout::MiniMax) if !name.starts_with("language_model") => continue,
            _ => {}
        }
        let stem = &name[..name.len() - 5];
        let quant = match layout {
            Some(Layout::MiniMax) => stem.trim_start_matches("language_model_").to_ascii_uppercase(),
            _ => quant_label_of(stem),
        };
        let label = match rel.rsplit_once('/') {
            Some((folder, _)) => format!("{} · {quant}", folder.rsplit('/').next().unwrap_or(folder)),
            None => quant.clone(),
        };
        let extra = match layout {
            Some(Layout::Yue2) => {
                size_of("yue2-vae-f16.gguf").unwrap_or(265_218_656)
                    + ["yue2-model-config.json", "yue2-vae-config.json", "yue2-qwen.tiktoken", "yue2-generation-config.json"]
                        .iter()
                        .filter_map(|f| size_of(f))
                        .sum::<u64>()
            }
            Some(Layout::MiniMax) => {
                let q = quant.to_lowercase();
                let fixed: u64 = tree
                    .iter()
                    .filter(|(p, _)| {
                        let n = p.rsplit('/').next().unwrap_or(p);
                        n == "condition_encoder.gguf"
                            || n == "vocoder.gguf"
                            || p.contains("config/")
                            || p.contains("tokenizer/")
                            || n == "config.json"
                    })
                    .map(|(_, s)| *s)
                    .sum();
                let part = |prefix: &str, fallback: &str| {
                    size_of(&format!("{prefix}_{q}.gguf")).or_else(|| size_of(&format!("{prefix}_{fallback}.gguf"))).unwrap_or(0)
                };
                fixed + part("transformer", "q4_0") + part("rvq_depth_decoder", "q8_0")
            }
            _ => 0,
        };
        out.push(QuantOption { label, size: *size, files: vec![path.clone()], extra });
    }
    // Checkpoints side by side in one folder share their quant labels —
    // Magenta RealTime 2's small and base, each in F16 and Q8_0: told apart
    // by the word before the quantization (`magenta-rt2-small-q8_0`).
    let labels: Vec<String> = out.iter().map(|q| q.label.clone()).collect();
    for q in &mut out {
        if labels.iter().filter(|l| **l == q.label).count() < 2 {
            continue;
        }
        let file = q.files[0].rsplit('/').next().unwrap_or(&q.files[0]).to_lowercase();
        let stem = file.trim_end_matches(".gguf");
        let quant = q.label.to_lowercase();
        if let Some(head) = stem.strip_suffix(&quant).map(|h| h.trim_end_matches(['-', '_', '.'])) {
            if let Some(variant) = head.rsplit(['-', '_', '.']).next().filter(|v| !v.is_empty()) {
                q.label = format!("{variant} · {}", q.label);
            }
        }
    }
    out.sort_by_key(|q| q.size);
    out
}

/// A GGUF that rides beside the model rather than being one: a separate MTP
/// head (unsloth's `MTP/mtp-…`) or a speculative drafter (`dspark-…`,
/// DFlash). The engine reads a model's own prediction layers, never these;
/// grouped with the model by their quant label, a Q8_0 drafter was offered
/// as the "Q8_0" build, and a head downloaded beside the Q8_0 model sorted
/// first and was taken for the model.
fn is_auxiliary_gguf(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    let file = lower.rsplit('/').next().unwrap_or(&lower);
    lower.split('/').rev().skip(1).any(|dir| dir == "mtp")
        || ["mtp-", "dspark-", "dflash", "draft-", "drafter-"].iter().any(|p| file.starts_with(p))
}

/// Quantizations only a fork of llama.cpp reads: PrismML's PQ2_0 and PTQ1_0
/// (Ternary Bonsai), which the engine here refuses as unknown types. Offered,
/// they were gigabytes downloaded for a model that never loads.
fn engine_reads_quant(label: &str) -> bool {
    !(label.starts_with("PQ") || label.starts_with("PTQ"))
}

/// Group a GGUF repo's tree into quant options (multi-part shards summed,
/// mmproj excluded), sorted smallest → largest. A file with a
/// multi-token-prediction head (`…-Q2_0-mtp.gguf`) is an option of its own —
/// grouped with the file without one, the two were downloaded together as if
/// they were shards of one model.
fn gguf_quants(tree: &[(String, u64)]) -> Vec<QuantOption> {
    use std::collections::{BTreeMap, BTreeSet};
    // (label, variant shown, variant compared, path, size)
    let mut files: Vec<(String, String, String, String, u64)> = Vec::new();
    for (path, size) in tree {
        let lower = path.to_lowercase();
        if !lower.ends_with(".gguf") || lower.contains("mmproj") || is_auxiliary_gguf(path) {
            continue;
        }
        let file = path.rsplit('/').next().unwrap_or(path);
        let stem = &file[..file.len() - 5];
        let (stem, _multi) = strip_multipart(stem);
        let mut label = quant_label_of(stem);
        if !engine_reads_quant(&label) || is_convrot(stem) {
            continue;
        }
        let lower_stem = stem.to_ascii_lowercase();
        let mut base = stem;
        for tail in ["-mtp", "_mtp", ".mtp"] {
            if lower_stem.ends_with(tail) {
                label.push_str("-MTP");
                base = &stem[..stem.len() - tail.len()];
                break;
            }
        }
        let variant = variant_of(base);
        files.push((label, variant.clone(), variant.to_ascii_lowercase(), path.clone(), *size));
    }
    // Two models side by side in one repo (FIBO 2.0's dev and edit-turbo,
    // each in Q4_K_M …) are two choices, not the shards of one: where one
    // quantization covers files of more than one variant, each is named.
    let mut variants: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for (label, _, key, _, _) in &files {
        variants.entry(label.clone()).or_default().insert(key.clone());
    }
    let mut groups: BTreeMap<String, QuantOption> = BTreeMap::new();
    for (label, shown, _, path, size) in files {
        let label = if variants.get(&label).is_some_and(|v| v.len() > 1) && !shown.is_empty() {
            format!("{shown} · {label}")
        } else {
            label
        };
        let e = groups.entry(label.clone()).or_insert_with(|| QuantOption {
            label,
            size: 0,
            files: Vec::new(),
            extra: 0,
        });
        e.size += size;
        e.files.push(path);
    }
    let mut out: Vec<QuantOption> = groups.into_values().collect();
    for q in &mut out {
        q.files.sort(); // multipart shards in order
    }
    out.sort_by_key(|q| q.size);
    out
}

/// A ConvRot GGUF ("fibo2-dev_Q8_CR"): a rotated layout only ComfyUI's
/// gguf-reboot loader reads, not a ggml type.
fn is_convrot(stem: &str) -> bool {
    let l = stem.to_ascii_lowercase();
    l.strip_suffix("_cr").and_then(|h| h.rsplit(['_', '-', '.']).next()).is_some_and(|t| quant_label_of(t) != "DEFAULT")
}

/// What a GGUF's name says besides its quantization: "fibo2-dev" of
/// "fibo2-dev-Q4_K_M", "model-imat" of "model-Q4_K_M-imat".
fn variant_of(stem: &str) -> String {
    // Each '-'/'.'-separated token and where it starts.
    let mut tokens = Vec::new();
    let mut start = 0;
    for (i, c) in stem.char_indices() {
        if c == '-' || c == '.' {
            tokens.push((start, i));
            start = i + 1;
        }
    }
    tokens.push((start, stem.len()));
    let Some(&(a, b)) = tokens.iter().rev().find(|(a, b)| quant_label_of(&stem[*a..*b]) != "DEFAULT") else {
        return stem.to_string();
    };
    let sep = |c: char| c == '-' || c == '.' || c == '_';
    let (head, tail) = (stem[..a].trim_end_matches(sep), stem[b..].trim_start_matches(sep));
    match (head.is_empty(), tail.is_empty()) {
        (_, true) => head.to_string(),
        (true, false) => tail.to_string(),
        (false, false) => format!("{head}-{tail}"),
    }
}

/// Best mmproj in a GGUF repo (F16 > BF16 > Q8 > rest, then smallest) —
/// mirrors the frontend pairing rule.
fn best_mmproj(tree: &[(String, u64)]) -> Option<(String, u64)> {
    let score = |name: &str| -> u32 {
        let n = name.to_lowercase();
        if n.contains("f16") && !n.contains("bf16") {
            0
        } else if n.contains("bf16") {
            1
        } else if n.contains("q8") {
            2
        } else {
            3
        }
    };
    tree.iter()
        .filter(|(p, _)| {
            let l = p.to_lowercase();
            l.ends_with(".gguf") && l.contains("mmproj")
        })
        .min_by_key(|(p, s)| (score(p), *s))
        .cloned()
}

static AVATAR_CACHE: Mutex<Option<HashMap<String, Option<String>>>> = Mutex::new(None);

/// The author's official HF avatar (organizations first, then user accounts).
/// Cached per author for the app's lifetime; `None` when there isn't one —
/// known only when Hugging Face said so: when it failed to answer, an error,
/// and the next look asks again.
#[tauri::command]
pub async fn hf_author_avatar(author: String) -> Result<Option<String>, String> {
    if let Some(hit) = AVATAR_CACHE
        .lock()
        .unwrap()
        .get_or_insert_with(HashMap::new)
        .get(&author)
    {
        return Ok(hit.clone());
    }
    let client = crate::http::client(UA, std::time::Duration::from_secs(30))?;
    let mut url: Option<String> = None;
    let mut answered = true;
    for kind in ["organizations", "users"] {
        let resp = client
            .get(format!("https://huggingface.co/api/{kind}/{author}/avatar"))
            .send()
            .await;
        match resp {
            Ok(r) if r.status().is_success() => {
                if let Ok(v) = r.json::<serde_json::Value>().await {
                    url = v.get("avatarUrl").and_then(|u| u.as_str()).map(str::to_string);
                    if url.is_some() {
                        break;
                    }
                }
            }
            Ok(r) if r.status() == reqwest::StatusCode::NOT_FOUND => {}
            _ => answered = false,
        }
    }
    if url.is_none() && !answered {
        return Err(trf!("Hugging Face 没有响应", "Hugging Face did not answer"));
    }
    AVATAR_CACHE
        .lock()
        .unwrap()
        .get_or_insert_with(HashMap::new)
        .insert(author, url.clone());
    Ok(url)
}

/// One of the store's lists: the models, and — when Hugging Face could not
/// list them just now — why, and when the list shown instead was fetched.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HfShelf {
    pub hits: Vec<HfModelHit>,
    pub error: Option<String>,
    /// Milliseconds since the epoch; none when `hits` are fresh, or are only
    /// the official music packages.
    pub cached_at: Option<i64>,
}

/// Search / browse HF models by keyword, format and sort order. An empty
/// query browses trending models — the "storefront" view, kept on disk each
/// time it loads, to show when Hugging Face cannot list models.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // the frontend's named arguments
pub async fn hf_search(
    app: tauri::AppHandle,
    query: String,
    format: String,
    sort: String,
    limit: Option<u32>,
    endpoint: Option<String>,
    // "text" includes models that generate text, including vision-language
    // models; "image" and "music" select their studios.
    task: Option<String>,
) -> Result<HfShelf, String> {
    let shelves = app.path().app_data_dir().ok().map(|d| d.join(SHELVES_FILE));
    search_shelf(shelves.as_deref(), &query, &format, &sort, limit, endpoint.as_deref(), task.as_deref()).await
}

/// `hf_search`, with the storefront's lists kept in `shelves` (none: not kept).
async fn search_shelf(
    shelves: Option<&std::path::Path>,
    query: &str,
    format: &str,
    sort: &str,
    limit: Option<u32>,
    endpoint: Option<&str>,
    task: Option<&str>,
) -> Result<HfShelf, String> {
    let base = hf_base(endpoint);
    let music = task == Some("music");
    // MLX image models are mflux's saves. The "mlx" tag on text-to-image
    // repos mostly marks layouts Chaty cannot read (DiffusionKit, mlx-serve,
    // diffusers folders), and some mflux saves carry no pipeline tag at all.
    let mflux = format == "mlx" && task == Some("image");
    let q = query.trim();
    let visible_limit = limit.unwrap_or(30).min(50);
    // Filter text output locally: overfetch so excluded non-text models
    // do not leave the visible shelf arbitrarily half-empty.
    let fetch_limit = if matches!(task, Some("text" | "image" | "music")) { visible_limit.saturating_mul(4).min(200) } else { visible_limit };
    let mut list = if music {
        let sort = match sort {
            "likes" => "likes",
            "updated" => "lastModified",
            "trending" => "trendingScore",
            _ => "downloads",
        };
        // A keyword query must also find compatible untagged GGUFs.
        // Browsing starts with tagged audio.cpp packages and merges
        // other music-producing GGUFs below.
        let filter = if q.is_empty() { "audio.cpp" } else { "gguf" };
        format!("api/models?filter={filter}&sort={sort}&direction=-1&limit={fetch_limit}")
    } else {
        let filter = if mflux {
            "mflux"
        } else if format == "mlx" {
            "mlx"
        } else {
            "gguf"
        };
        let sort = match sort {
            "downloads" => "downloads",
            "likes" => "likes",
            "updated" => "lastModified",
            _ => "trendingScore",
        };
        let mut list = format!("api/models?filter={filter}&sort={sort}&direction=-1&limit={fetch_limit}");
        // Image search needs GGUFs with missing/image-to-image task tags.
        // Only browsing uses HF canonical task ranking; alternative
        // tasks and untagged repos are merged below.
        if task == Some("image") && !mflux && q.is_empty() {
            list.push_str("&pipeline_tag=text-to-image");
        }
        list
    };
    // The storefront's own lists are kept, by what they list; searches are not.
    let shelf_key = q.is_empty().then(|| list.clone());
    if !q.is_empty() {
        list.push_str(&format!("&search={}", percent_encoding::utf8_percent_encode(q, percent_encoding::NON_ALPHANUMERIC)));
    }
    let official = if music { music_packages(q) } else { Vec::new() };
    // Only browse needs multiple complementary HF views. Search never has a
    // server-side pipeline gate, so one broad query covers matching repos.
    let secondary = if q.is_empty() && task == Some("image") && !mflux {
        Some(list.replace("&pipeline_tag=text-to-image", "&pipeline_tag=image-to-image"))
    } else if q.is_empty() && music {
        Some(list.replace("filter=audio.cpp", "filter=gguf&pipeline_tag=text-to-audio"))
    } else { None };
    let broad = if q.is_empty() && task == Some("image") && !mflux {
        Some(list.split("&pipeline_tag=").next().unwrap_or(&list).to_string())
    } else if q.is_empty() && music {
        Some(list.replace("filter=audio.cpp", "filter=gguf"))
    } else { None };
    let fetched = async {
        let client = crate::http::client(UA, std::time::Duration::from_secs(30))?;
        // Fetch alternatives concurrently to avoid multiplying UI latency.
        let (first, second, third) = tokio::join!(
            fetch_media_shelf_page(&client, &base, Some(&list)),
            fetch_media_shelf_page(&client, &base, secondary.as_deref()),
            fetch_media_shelf_page(&client, &base, broad.as_deref()),
        );
        let mut batches: Vec<Vec<HfModelHit>> = Vec::new();
        let mut error = None;
        for response in [first, second, third] {
            match response {
                Ok(Some(items)) => {
                    let hits = hits_from(&items, mflux, music);
                    let hits = filter_text_hits(hits, &items, task);
                    batches.push(filter_media_hits(hits, task));
                }
                Ok(None) => {},
                Err(e) => { if error.is_none() { error = Some(e); } }
            }
        }
        if batches.is_empty() {
            return Err(error.unwrap_or_else(|| trf!("Hugging Face 没有返回模型列表", "Hugging Face returned no model lists")));
        }
        // Round-robin the filtered views: do not let the first canonical
        // task list crowd out image-edit or untagged but recognised families.
        // Deduplicate while retaining the ranking within each HF view.
        let mut seen = std::collections::HashSet::new();
        let mut found = Vec::new();
        let max_len = batches.iter().map(Vec::len).max().unwrap_or(0);
        for index in 0..max_len {
            for batch in &batches {
                if let Some(hit) = batch.get(index) {
                    if seen.insert(hit.id.clone()) {
                        found.push(hit.clone());
                    }
                }
            }
            if found.len() >= visible_limit as usize { break; }
        }
        found.truncate(visible_limit as usize);
        Ok(found)
    }
    .await;
    match fetched {
        Ok(found) => {
            if let (Some(key), Some(path)) = (&shelf_key, shelves) {
                shelf_put(path, key, &found);
            }
            Ok(HfShelf { hits: [official, found].concat(), error: None, cached_at: None })
        }
        Err(e) => {
            let kept = shelf_key.zip(shelves).and_then(|(key, path)| shelf_get(path, &key));
            let cached_at = kept.as_ref().map(|k| k.at);
            let hits = [official, kept.map(|k| k.hits).unwrap_or_default()].concat();
            if hits.is_empty() {
                return Err(e);
            }
            Ok(HfShelf { hits, error: Some(e), cached_at })
        }
    }
}

// The Text generation shelf is for models that OUTPUT text (chat, code,
// instruction and vision-language). HF's primary pipeline is not a reliable
// classifier: VLMs use image-text-to-text, and many GGUFs have no pipeline.
// Exclude confirmed other-output and non-generative tasks, never "vision".
fn hf_generates_text(item: &serde_json::Value) -> bool {
    const MEDIA_TASKS: &[&str] = &[
        "text-to-image", "image-to-image", "image-generation",
        "text-to-audio", "text-to-speech", "audio-to-audio", "audio-generation",
        "text-to-video", "image-to-video", "video-generation", "text-to-3d",
    ];
    const TEXT_TASKS: &[&str] = &[
        "text-generation", "text2text-generation", "image-text-to-text",
        "image-to-text", "visual-question-answering", "conversational",
        "video-text-to-text",
    ];
    const OTHER_TASKS: &[&str] = &[
        "feature-extraction", "sentence-similarity", "text-classification",
        "token-classification", "zero-shot-classification", "fill-mask",
        "text-ranking", "reranking", "question-answering",
        "table-question-answering", "automatic-speech-recognition",
        "audio-classification", "image-classification", "object-detection",
        "image-segmentation",
    ];

    let pipeline = item.get("pipeline_tag").and_then(|v| v.as_str()).unwrap_or("");
    let tags = item.get("tags").and_then(|v| v.as_array());
    let tagged_as = |tasks: &[&str]| -> bool {
        tags.is_some_and(|all| all.iter().any(|tag| {
            tag.as_str().is_some_and(|t| tasks.contains(&t))
        }))
    };
    // Output capability takes priority over an incorrect HF pipeline tag.
    if tagged_as(&["audio.cpp", "mflux"]) {
        return false;
    }
    let id = item.get("id").and_then(|v| v.as_str()).unwrap_or("");
    let tag_strings: Vec<String> = tags.into_iter().flatten()
        .filter_map(|v| v.as_str().map(str::to_string)).collect();
    let declared_task = (!pipeline.is_empty()).then_some(pipeline);
    if hf_is_image_model(id, &tag_strings, declared_task, false)
        || hf_is_music_model(id, &tag_strings) {
        return false;
    }
    // A declared primary pipeline takes priority over incidental tags. This
    // avoids excluding VLMs that also advertise other input modalities.
    if MEDIA_TASKS.contains(&pipeline) { return false; }
    if TEXT_TASKS.contains(&pipeline) { return true; }
    if OTHER_TASKS.contains(&pipeline) { return false; }
    if tagged_as(MEDIA_TASKS) { return false; }
    if tagged_as(TEXT_TASKS) { return true; }
    if tagged_as(OTHER_TASKS) { return false; }
    // For missing/unreliable HF metadata, known studio families are not chat.
    // Unknown GGUF/MLX repos stay visible rather than being silently lost.
    let id = item.get("id").and_then(|v| v.as_str()).unwrap_or("");
    crate::imagegen::family::guess_by_name(id).is_none()
        && crate::musicgen::family::guess_by_repo(id).is_none()
}

/// Apply one task classification AFTER fetching the broad GGUF/MLX list.
/// Filtering by HF pipeline on the server would permanently hide VLMs and
/// models with no task metadata before this function could examine them.
fn filter_text_hits(
    hits: Vec<HfModelHit>,
    items: &serde_json::Value,
    task: Option<&str>,
) -> Vec<HfModelHit> {
    if task != Some("text") {
        return hits;
    }
    let allowed: std::collections::HashSet<&str> = items.as_array()
        .into_iter()
        .flatten()
        .filter(|it| hf_generates_text(it))
        .filter_map(|it| it.get("id").and_then(|id| id.as_str()))
        .collect();
    hits.into_iter()
        .filter(|h| !h.image && !h.music && allowed.contains(h.id.as_str()))
        .collect()
}
/// The fields a store list shows. Asked for by name: the listing stopped
/// sending `lastModified` unasked, and every model's date went blank.
const LIST_FIELDS: &str =
    "&expand[]=downloads&expand[]=likes&expand[]=lastModified&expand[]=tags&expand[]=pipeline_tag";

/// The music shelf's official builds: the music packages kept as folders of
/// audio-cpp's multi-model repo, first on the shelf, whether or not Hugging
/// Face can list the rest.
fn music_packages(query: &str) -> Vec<HfModelHit> {
    let q = query.to_lowercase();
    AUDIOCPP_MUSIC_PACKAGES
        .iter()
        .filter(|(dir, fam)| {
            q.is_empty()
                || dir.to_lowercase().contains(&q)
                || crate::musicgen::family::by_id(fam).is_some_and(|f| f.name.to_lowercase().contains(&q))
        })
        .map(|(dir, _)| HfModelHit {
            id: format!("{AUDIOCPP_MULTI_REPO}/{dir}"),
            name: dir.to_string(),
            author: "audio-cpp".into(),
            downloads: 0,
            likes: 0,
            updated_at: String::new(),
            vision: false,
            image: false,
            music: true,
            params_b: params_from_name(dir),
        })
        .collect()
}

/// HF pipeline labels describe the hosted task, not the GGUF layout.
/// A known diffusion family, an image-output task, or an mflux save may
/// generate images, even if the canonical pipeline tag is missing.
/// Text-output VLMs and music packages must not enter the image shelf.
fn hf_is_image_model(id: &str, tags: &[String], pipeline: Option<&str>, mflux: bool) -> bool {
    if mflux || tags.iter().any(|t| t == "mflux") {
        return true;
    }
    if crate::imagegen::family::guess_by_repo(id, tags).is_some() {
        return true;
    }
    if is_audiocpp_repo(tags) || matches!(pipeline, Some(
        "text-generation" | "text2text-generation" | "image-text-to-text" |
        "image-to-text" | "text-to-audio" | "text-to-speech" |
        "audio-generation" | "automatic-speech-recognition"
    )) {
        return false;
    }
    is_image_repo(tags, pipeline)
}

/// Music in Chaty means an audio.cpp package of a family the engine runs. The
/// `audio.cpp` tag is the evidence the files are in the engine's layout: a
/// GGUF of the same family converted some other way (an LM stage on its own,
/// a llama.cpp conversion) downloads and then does not load.
fn hf_is_music_model(id: &str, tags: &[String]) -> bool {
    is_audiocpp_repo(tags) && crate::musicgen::family::guess_by_repo(id).is_some()
}

/// All media shelves use the same classification as the all-model listing.
fn filter_media_hits(hits: Vec<HfModelHit>, task: Option<&str>) -> Vec<HfModelHit> {
    match task {
        Some("image") => hits.into_iter().filter(|h| h.image && !h.music).collect(),
        Some("music") => hits.into_iter().filter(|h| h.music && !h.image).collect(),
        _ => hits,
    }
}

/// Fetch an optional HF list. For browse we combine complementary HF views:
/// canonical tasks (high precision) and a broad GGUF list (high recall).
/// Search uses one un-gated list, then local engine-aware classification.
async fn fetch_media_shelf_page(
    client: &reqwest::Client,
    base: &str,
    path: Option<&str>,
) -> Result<Option<serde_json::Value>, String> {
    let Some(path) = path else { return Ok(None); };
    let resp = hf_get(client, &format!("{base}/{path}{LIST_FIELDS}")).await?;
    if !resp.status().is_success() {
        return Err(hf_status_error(resp.status()));
    }
    let body: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    if !body.is_array() {
        return Err(trf!("Hugging Face 返回的模型列表无法解析", "invalid Hugging Face model listing"));
    }
    Ok(Some(body))
}

/// The hits in an `api/models` listing. On the music shelf, only repos of the
/// families the engine runs: a repo of another family (a TTS model tagged
/// text-to-audio) would download and then not load.
fn hits_from(items: &serde_json::Value, mflux: bool, music: bool) -> Vec<HfModelHit> {
    let mut out = Vec::new();
    for it in items.as_array().into_iter().flatten() {
        let id = it.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if id.is_empty() {
            continue;
        }
        let tags: Vec<String> = it
            .get("tags")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|t| t.as_str().map(str::to_string)).collect())
            .unwrap_or_default();
        let pipeline = it.get("pipeline_tag").and_then(|v| v.as_str());
        let is_music = hf_is_music_model(&id, &tags);
        if music && !is_music { continue; }
        let (author, name) = id.split_once('/').unwrap_or(("", id.as_str()));
        out.push(HfModelHit {
            name: name.to_string(),
            author: author.to_string(),
            downloads: it.get("downloads").and_then(|v| v.as_u64()).unwrap_or(0),
            likes: it.get("likes").and_then(|v| v.as_u64()).unwrap_or(0),
            updated_at: it.get("lastModified").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            // A VLM may have only the pipeline tag, not a "vision" tag.
            vision: !music && (tag_vision(&tags) || matches!(
                it.get("pipeline_tag").and_then(|v| v.as_str()),
                Some("image-text-to-text" | "image-to-text" | "visual-question-answering")
            )),
            image: !is_music && !music && hf_is_image_model(&id, &tags, pipeline, mflux),
            music: is_music,
            params_b: params_from_name(&id),
            id,
        });
    }
    out
}

// ---------------------------------------------------------------------------
// HF API calls: tried again past a bad moment, and said plainly when they fail
// ---------------------------------------------------------------------------

/// Pauses before trying an HF API call again. Hugging Face answers a bad
/// moment with a 5xx — a gateway timeout at about five seconds, an internal
/// error at once — that a try a moment later often gets past (10-14: the
/// model listing timed out on one call in twenty-six, before it went down).
const HF_RETRY_MS: [u64; 2] = [500, 1500];
/// No new try once this long has gone since the first: two gateway timeouts
/// are ten seconds of an empty store already.
const HF_RETRY_WITHIN: std::time::Duration = std::time::Duration::from_secs(10);

fn hf_transient(status: reqwest::StatusCode) -> bool {
    matches!(status.as_u16(), 500 | 502 | 503 | 504)
}

/// GET an HF API URL, trying again after a 5xx, a timeout or a failed
/// connection. Any other answer, error status or not, is the caller's.
async fn hf_get(client: &reqwest::Client, url: &str) -> Result<reqwest::Response, String> {
    let first = std::time::Instant::now();
    let mut tries = 0;
    loop {
        let res = client.get(url).send().await;
        let again = match &res {
            Ok(r) => hf_transient(r.status()),
            Err(e) => e.is_timeout() || e.is_connect(),
        };
        if !again || tries == HF_RETRY_MS.len() || first.elapsed() >= HF_RETRY_WITHIN {
            return res.map_err(|e| hf_net_error(&e));
        }
        tokio::time::sleep(std::time::Duration::from_millis(HF_RETRY_MS[tries])).await;
        tries += 1;
    }
}

/// Hugging Face's errors reach the UI as a marker the frontend says in the
/// UI's language (src/lib/hfError.ts): `HF_ERROR\t<kind>\t<status>`. The
/// backend's own language is the model's, set per agent turn — not the UI's.
const HF_ERROR: &str = "HF_ERROR";

/// When Hugging Face answers with an error status.
fn hf_status_error(status: reqwest::StatusCode) -> String {
    let kind = if status.is_server_error() {
        "server"
    } else if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        "limited"
    } else {
        "status"
    };
    format!("{HF_ERROR}\t{kind}\t{}", status.as_u16())
}

/// When Hugging Face could not be reached.
fn hf_net_error(e: &reqwest::Error) -> String {
    if e.is_timeout() {
        format!("{HF_ERROR}\ttimeout\t")
    } else if e.is_connect() {
        format!("{HF_ERROR}\tunreachable\t")
    } else {
        e.to_string()
    }
}

/// The store's lists as last fetched, in the app's data folder.
const SHELVES_FILE: &str = "store-shelves.json";

#[derive(Serialize, serde::Deserialize)]
struct KeptShelf {
    /// Milliseconds since the epoch.
    at: i64,
    hits: Vec<HfModelHit>,
}

/// One writer at a time: two lists can come back together.
static SHELVES: Mutex<()> = Mutex::new(());

fn shelf_get(path: &std::path::Path, key: &str) -> Option<KeptShelf> {
    let _held = SHELVES.lock().unwrap_or_else(|e| e.into_inner());
    let mut all: HashMap<String, KeptShelf> = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    all.remove(key).filter(|k| !k.hits.is_empty())
}

/// Keep a list. Best-effort: a list that cannot be kept is only not there
/// the next time Hugging Face is down.
fn shelf_put(path: &std::path::Path, key: &str, hits: &[HfModelHit]) {
    if hits.is_empty() {
        return;
    }
    let _held = SHELVES.lock().unwrap_or_else(|e| e.into_inner());
    let mut all: HashMap<String, KeptShelf> = std::fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64);
    all.insert(key.to_string(), KeptShelf { at, hits: hits.to_vec() });
    let Ok(bytes) = serde_json::to_vec(&all) else { return };
    let tmp = path.with_extension("json.part");
    if std::fs::write(&tmp, bytes).is_ok() && std::fs::rename(&tmp, path).is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
}

/// The family of a diffusion GGUF on Hugging Face, from its header — the
/// first megabytes of the file, read again with more until its tensor table
/// is in — and whether it carries its own VAE. None when it cannot be read
/// or is not a denoiser.
async fn remote_image_family(
    client: &reqwest::Client,
    base: &str,
    repo: &str,
    file: &str,
) -> Option<(&'static crate::imagegen::family::Family, bool)> {
    use crate::imagegen::family::{self, Tensors};
    let url = format!("{base}/{repo}/resolve/main/{file}");
    let mut want: u64 = 2 << 20;
    loop {
        let resp = client
            .get(&url)
            .header(reqwest::header::RANGE, format!("bytes=0-{}", want - 1))
            .timeout(std::time::Duration::from_secs(20))
            .send()
            .await
            .ok()?;
        // Anything but the range asked for — the whole file — is not read.
        if resp.status() != reqwest::StatusCode::PARTIAL_CONTENT {
            return None;
        }
        let bytes = resp.bytes().await.ok()?;
        match crate::inference::gguf::read_header(std::io::Cursor::new(&bytes[..]), true, true) {
            Ok(h) => {
                if h.has_tokenizer {
                    return None;
                }
                let names: Vec<(&str, &[u64])> = h.tensors.iter().map(|t| (t.name.as_str(), t.dims.as_slice())).collect();
                let t = Tensors::new(names);
                let known_arch = h.arch.as_deref().is_some_and(|a| family::DIFFUSION_ARCHS.contains(&a));
                if !known_arch && !t.is_denoiser() {
                    return None;
                }
                let name = file.rsplit('/').next().unwrap_or(file).to_lowercase();
                return Some((family::detect(&t, h.arch.as_deref(), &name), t.has_vae()));
            }
            // Cut off inside the table: read further, up to 32 MB.
            Err(crate::inference::gguf::HeaderError::Malformed) if bytes.len() as u64 >= want && want < (32 << 20) => {
                want *= 4;
            }
            Err(_) => return None,
        }
    }
}

/// Everything the store's detail pane needs for one repo, quant-level.
#[tauri::command]
pub async fn hf_model_detail(
    repo: String,
    format: String,
    endpoint: Option<String>,
) -> Result<HfModelDetail, String> {
    let base = hf_base(endpoint.as_deref());
    let id = normalize_repo(&repo);
    if id.is_empty() || !id.contains('/') {
        return Err(trf!("请输入有效的 Hugging Face 仓库(owner/name)", "enter a valid Hugging Face repo (owner/name)"));
    }
    // `owner/name/folder`: a package kept in a folder of a larger repo.
    let (repo, subdir) = {
        let mut parts = id.splitn(3, '/');
        let (o, n, rest) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""), parts.next());
        (format!("{o}/{n}"), rest.map(|r| r.trim_matches('/').to_string()).filter(|r| !r.is_empty()))
    };
    let client = crate::http::client(UA, std::time::Duration::from_secs(30))?;

    // tags (vision/arch/task) — tolerate failure, the tree is the critical part
    let info: serde_json::Value = match hf_get(&client, &format!("{base}/api/models/{repo}")).await {
        Ok(r) if r.status().is_success() => r.json::<serde_json::Value>().await.unwrap_or_default(),
        _ => serde_json::Value::Null,
    };
    let tags: Vec<String> = info
        .get("tags")
        .and_then(|t| t.as_array())
        .map(|a| a.iter().filter_map(|t| t.as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    let pipeline = info.get("pipeline_tag").and_then(|v| v.as_str()).map(str::to_string);

    let mut tree = repo_tree(&repo, &base).await?;
    if let Some(sub) = &subdir {
        let prefix = format!("{sub}/");
        tree.retain(|(p, _)| p.starts_with(&prefix));
        if tree.is_empty() {
            return Err(trf!("该仓库没有这个文件夹:{id}", "no such folder: {id}"));
        }
    }
    // An audio.cpp repo of a music family: its GGUFs are packages of parts,
    // offered file by file (see music_quants).
    let family_repo = subdir.as_deref().unwrap_or(&repo);
    let music_fam = if subdir.is_some() || hf_is_music_model(family_repo, &tags) {
        crate::musicgen::family::guess_by_repo(family_repo)
    } else {
        None
    };
    let music = music_fam.is_some();
    let (format, quants, mmproj) = if music {
        let quants = music_quants(&tree, subdir.as_deref().unwrap_or(""), music_fam);
        if quants.is_empty() {
            return Err(trf!("该仓库没有可下载的模型文件:{id}", "no model files: {id}"));
        }
        ("gguf".to_string(), quants, None)
    } else if format == "mlx" || (!tree.iter().any(|(p, _)| p.to_lowercase().ends_with(".gguf")) && mlx_repo_check(&mlx_files(&tree)).is_ok()) {
        let files = mlx_files(&tree);
        mlx_repo_check(&files).map_err(|e| {
            // An mflux repo in a layout other than a single save (weights at
            // the top, one save per quantization in subfolders) is not a chat
            // model missing its config: say what it is.
            if tags.iter().any(|t| t == "mflux") {
                trf!(
                    "这个 MLX 生图模型的目录结构 Chaty 读不了（不是单个 mflux 存档）。",
                    "Chaty cannot read this MLX image model's layout (it is not a single mflux save)."
                )
            } else {
                e
            }
        })?;
        let size: u64 = files.iter().map(|(_, s)| *s).sum();
        let label = ["8bit", "6bit", "5bit", "4bit", "3bit", "2bit", "bf16"]
            .iter()
            .find(|b| repo.to_lowercase().contains(**b))
            .map(|b| b.to_uppercase())
            .unwrap_or_else(|| "MLX".into());
        ("mlx".to_string(), vec![QuantOption { label, size, files: Vec::new(), extra: 0 }], None)
    } else {
        let quants = gguf_quants(&tree);
        if quants.is_empty() {
            return Err(trf!("该仓库没有可下载的模型文件:{repo}", "no model files: {repo}"));
        }
        ("gguf".to_string(), quants, best_mmproj(&tree))
    };

    // README (best-effort, capped) — the package folder's own, when it has
    // one.
    let readme_path = match &subdir {
        Some(sub) if tree.iter().any(|(p, _)| *p == format!("{sub}/README.md")) => format!("{sub}/README.md"),
        _ => "README.md".to_string(),
    };
    let readme = match hf_get(&client, &format!("{base}/{repo}/raw/main/{readme_path}")).await {
        Ok(r) if r.status().is_success() => {
            let mut t = r.text().await.unwrap_or_default();
            // strip YAML front-matter
            if t.starts_with("---") {
                if let Some(end) = t[3..].find("\n---") {
                    t = t[3 + end + 4..].trim_start().to_string();
                }
            }
            t.chars().take(60_000).collect()
        }
        _ => String::new(),
    };

    let (mmproj, mmproj_size) = mmproj.map_or((None, 0), |(p, s)| (Some(p), s));
    // Any GGUF in the repo is a diffusion model when the repo says it is one;
    // its family names the VAE and encoder to fetch alongside.
    // An mflux save is an image model whatever its tags say.
    let image = !music && (is_mflux_tree(&tree) || (format == "gguf" && hf_is_image_model(&repo, &tags, pipeline.as_deref(), false)));
    // What the file itself is, read from its first megabytes — the same
    // reading the model gets once it is here, which picks what to fetch
    // beside it. A name says less: fine-tunes go by names of their own, and
    // a turbo or an edit shares its family's.
    let (companions, image_incomplete) = if image && format == "gguf" {
        let first = quants.first().and_then(|q| q.files.first()).cloned();
        let read = match &first {
            Some(f) => remote_image_family(&client, &base, &repo, f).await,
            None => None,
        };
        let (fam, vae_inside) = match read {
            Some((f, inside)) => (Some(f), inside),
            None => (crate::imagegen::family::guess_by_repo(family_repo, &tags), false),
        };
        match fam {
            Some(f) => {
                let need: Vec<crate::imagegen::family::Role> =
                    f.requires.iter().copied().filter(|r| !(vae_inside && *r == crate::imagegen::family::Role::Vae)).collect();
                let companions: Vec<crate::imagegen::probe::Suggestion> = f
                    .companions
                    .iter()
                    .filter(|c| need.contains(&c.role))
                    .map(|c| crate::imagegen::probe::Suggestion { role: c.role, repo: c.repo.into(), file: c.file.into(), size: c.size })
                    .collect();
                let incomplete = need.iter().any(|r| !companions.iter().any(|c| c.role == *r));
                (companions, incomplete)
            }
            None => (Vec::new(), true),
        }
    } else {
        (Vec::new(), false)
    };
    let unsupported = if is_mflux_tree(&tree) { mflux_unsupported(&client, &base, &repo).await } else { None };
    Ok(HfModelDetail {
        image,
        companions,
        image_incomplete,
        unsupported,
        music,
        music_family: music_fam.map(|f| f.name.to_string()),
        repo: repo.clone(),
        vision: tag_vision(&tags) || mmproj.is_some(),
        params_b: params_from_name(&id),
        arch: arch_from_tags(&tags),
        quants,
        mmproj,
        mmproj_size,
        readme,
        total_ram_mb: {
            let mut sys = sysinfo::System::new();
            sys.refresh_memory();
            sys.total_memory() / (1024 * 1024)
        },
        id,
        format,
    })
}

// ---------------------------------------------------------------------------
// MLX repos (folder models: config.json + safetensors + tokenizer files)
// ---------------------------------------------------------------------------

/// Non-shard files worth pulling from an MLX repo.
///
/// Every top-level `.json`, rather than a list of the ones seen so far: the
/// list silently dropped `processor_config.json`, and a multimodal model whose
/// processor configuration never arrived loads with its vision half disabled.
/// A model folder's top-level JSON is configuration — small, and all of it is
/// something a loader may ask for — so the safe default is to take it.
fn mlx_aux_file(name: &str) -> bool {
    name.ends_with(".json") || matches!(name, "chat_template.jinja" | "merges.txt")
}

/// Why the MLX engine would refuse an mflux repo, read from its transformer's
/// index before anything is downloaded. None when the engine runs it, or when
/// the index cannot be read (the load will say).
async fn mflux_unsupported(client: &reqwest::Client, base: &str, repo: &str) -> Option<String> {
    let url = format!("{base}/{repo}/resolve/main/transformer/model.safetensors.index.json");
    let resp = client.get(&url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let v: serde_json::Value = resp.json().await.ok()?;
    let keys: Vec<&str> = v.get("weight_map")?.as_object()?.keys().map(String::as_str).collect();
    if keys.is_empty() {
        return None;
    }
    let name = repo.rsplit('/').next().unwrap_or(repo);
    match crate::imagegen::probe::mlx_engine_family(&keys, name) {
        Some(_) => None,
        None => Some(trf!(
            "Chaty 的 MLX 生图引擎还不支持这个模型的结构，下载后无法加载。",
            "Chaty's MLX image engine does not run this model's architecture yet — it would not load."
        )),
    }
}

/// The folders of an MLX image model (mflux's save): the denoiser, the VAE,
/// the text encoders and what reads the prompt.
const MFLUX_DIRS: &[&str] =
    &["transformer", "vae", "text_encoder", "text_encoder_2", "tokenizer", "tokenizer_2", "processor"];

/// An MLX image model repo: mflux's layout, one folder per component.
fn is_mflux_tree(tree: &[(String, u64)]) -> bool {
    let has = |d: &str| tree.iter().any(|(p, _)| p.starts_with(&format!("{d}/")) && p.to_lowercase().ends_with(".safetensors"));
    has("transformer") && has("vae") && (has("text_encoder") || has("text_encoder_2"))
}

/// The subset of a repo tree that makes up an MLX folder model: a chat
/// model's files are all top-level (mlx-community repos are flat); an image
/// model's sit in its component folders.
fn mlx_files(tree: &[(String, u64)]) -> Vec<(String, u64)> {
    if is_mflux_tree(tree) {
        return tree
            .iter()
            .filter(|(p, _)| match p.split_once('/') {
                Some((d, rest)) => MFLUX_DIRS.contains(&d) && !rest.contains('/'),
                None => mlx_aux_file(p),
            })
            .cloned()
            .collect();
    }
    tree.iter()
        .filter(|(p, _)| {
            !p.contains('/') && (p.to_lowercase().ends_with(".safetensors") || mlx_aux_file(p))
        })
        .cloned()
        .collect()
}

fn mlx_repo_check(files: &[(String, u64)]) -> Result<(), String> {
    if is_mflux_tree(files) {
        return Ok(());
    }
    let has_cfg = files.iter().any(|(p, _)| p == "config.json");
    let has_st = files.iter().any(|(p, _)| p.to_lowercase().ends_with(".safetensors"));
    if has_cfg && has_st {
        Ok(())
    } else {
        Err(trf!(
            "该仓库不是 MLX 模型（需要 config.json 与 .safetensors）",
            "not an MLX model repo: config.json + .safetensors required"
        ))
    }
}

/// Download a whole MLX repo into `models/<Name>/` with aggregate progress.
/// Cancel key = `key`, or the folder name without one. It comes together in a
/// folder of its own and takes its place once whole, so a half-downloaded
/// model never shows up in the picker, and one downloaded anew can be used
/// until then.
#[tauri::command]
pub async fn download_mlx_repo(
    app: tauri::AppHandle,
    repo: String,
    endpoint: Option<String>,
    key: Option<String>,
    on_progress: Channel<DownloadProgress>,
) -> Result<String, String> {
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let models = crate::commands::models_download_dir(&app)?;
    download_mlx_repo_inner(&root, &models, repo, endpoint, key, on_progress).await
}

/// Where model folders come together, inside the models folder.
pub(crate) const STAGED: &str = ".downloads";
/// In such a folder: the hash each finished file had when it came.
const CAME: &str = ".came.json";

fn read_came(staged: &std::path::Path) -> HashMap<String, String> {
    std::fs::read(staged.join(CAME)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

/// What a file's own progress is in a download of several: `base` came before.
fn tell(on: &Channel<DownloadProgress>, base: u64, total: u64) -> impl FnMut(crate::fetch::Said) + Send + '_ {
    move |s| {
        let _ = on.send(match s {
            crate::fetch::Said::At { done, total: own } => {
                DownloadProgress::Progress { downloaded: base + done, total: if total > 0 { total } else { own } }
            }
            crate::fetch::Said::Waiting => DownloadProgress::Waiting,
        });
    }
}

/// A repo's name as a folder's.
fn folder_name(s: &str) -> String {
    s.chars().map(|c| if "/\\:*?\"<>|".contains(c) { '_' } else { c }).collect()
}

async fn download_mlx_repo_inner(
    root: &std::path::Path,
    models_dir: &std::path::Path,
    repo: String,
    endpoint: Option<String>,
    key: Option<String>,
    on_progress: Channel<DownloadProgress>,
) -> Result<String, String> {
    let base = hf_base(endpoint.as_deref());
    let repo = normalize_repo(&repo);
    if repo.is_empty() || !repo.contains('/') {
        return Err(trf!("请输入有效的 Hugging Face 仓库(owner/name)", "enter a valid Hugging Face repo (owner/name)"));
    }
    let tree = repo_files(&repo, &base).await?;
    let mut files = mlx_files(&tree.iter().map(|(p, s, _)| (p.clone(), *s)).collect::<Vec<_>>());
    mlx_repo_check(&files)?;
    // Small aux files first, shards last — a failure wastes as little
    // bandwidth as possible.
    files.sort_by_key(|(_, s)| *s);

    let name = folder_name(repo.rsplit('/').next().unwrap_or(&repo));
    let dir = models_dir.join(&name);
    let staged = models_dir.join(STAGED).join(&name);
    std::fs::create_dir_all(models_dir.join(STAGED)).map_err(crate::agent::io_said)?;

    let key = key.unwrap_or_else(|| name.clone());
    let cancel = register_cancel(&key);
    let mut fresh = true;
    // Two repos of one name, from two makers, come together in one folder.
    let place = crate::fetch::hold(&staged, &cancel).await;
    let result = async {
        if place.is_none() {
            return Err(CANCELLED.into());
        }
        std::fs::create_dir_all(&staged).map_err(crate::agent::io_said)?;
        let client = crate::http::download_client(UA)?;
        let id_of: HashMap<&str, &str> = tree.iter().map(|(p, _, id)| (p.as_str(), id.as_str())).collect();
        let total: u64 = files.iter().map(|(_, s)| *s).sum();
        // What a download that failed had brought already, as long as it is
        // still what the repo has.
        let mut came = read_came(&staged);
        came.retain(|path, id| {
            let dest = staged.join(path);
            let size = files.iter().find(|(p, _)| p == path).map(|(_, s)| *s);
            let good = !id.is_empty() && id_of.get(path.as_str()) == Some(&id.as_str()) && size == std::fs::metadata(&dest).ok().map(|m| m.len());
            if !good {
                let _ = std::fs::remove_file(&dest);
            }
            good
        });
        let mut downloaded: u64 = files.iter().filter(|(p, _)| came.contains_key(p)).map(|(_, s)| *s).sum();
        let begun: u64 = files.iter().filter(|(p, _)| !came.contains_key(p)).map(|(p, _)| crate::fetch::present(&staged.join(p))).sum();
        crate::fetch::room_for(&staged, total.saturating_sub(downloaded + begun))?;
        let _ = on_progress.send(DownloadProgress::Progress { downloaded, total });
        for (path, size) in &files {
            if came.contains_key(path) {
                continue;
            }
            let url = format!("{base}/{repo}/resolve/main/{path}?download=true");
            let dest = staged.join(path);
            // An image model's files sit in component folders.
            if let Some(parent) = dest.parent() {
                std::fs::create_dir_all(parent).map_err(crate::agent::io_said)?;
            }
            match crate::fetch::fetch(&client, &url, &dest, &cancel, &mut tell(&on_progress, downloaded, total)).await {
                Ok(_) => {}
                Err(crate::fetch::Halt::Status(reqwest::StatusCode::FORBIDDEN)) => {
                    // Mirrors don't speak the xet protocol — no fallback there,
                    // just a clear "switch endpoints" error.
                    if !is_official_hf(&base) {
                        return Err(mirror_403_message(reqwest::StatusCode::FORBIDDEN));
                    }
                    // CDN block — fetch this file over xet instead (small JSON
                    // files are served by hf.co directly and never land here).
                    let done_base = downloaded;
                    let progress = on_progress.clone();
                    xet_fallback_download(
                        &repo,
                        "main",
                        path,
                        &dest,
                        root,
                        move |d, _| {
                            let _ = progress.send(DownloadProgress::Progress { downloaded: done_base + d, total });
                        },
                        &cancel,
                    )
                    .await
                    .map_err(|e| if e == CANCELLED { e } else { cdn_blocked_message(&e) })?;
                }
                Err(h @ crate::fetch::Halt::Status(_)) => return Err(format!("{} ({path})", h.words())),
                Err(h) => return Err(h.words()),
            }
            downloaded += size;
            let _ = on_progress.send(DownloadProgress::Progress { downloaded, total });
            came.insert(path.clone(), id_of.get(path.as_str()).unwrap_or(&"").to_string());
            let _ = std::fs::write(staged.join(CAME), serde_json::to_vec(&came).unwrap_or_default());
        }
        // Whole: into its place, the old copy — if there is one — out of it.
        let _ = std::fs::remove_file(staged.join(CAME));
        let previous = set_model_aside(&dir)?;
        if let Err(e) = std::fs::rename(&staged, &dir) {
            restore_set_aside(&dir, previous);
            return Err(trf!("无法把下载好的模型放进模型文件夹:{e}", "could not put the downloaded model into the models folder: {e}"));
        }
        fresh = previous.is_none();
        discard_set_aside(previous);
        Ok::<String, String>(dir.to_string_lossy().to_string())
    }
    .await;
    clear_cancel(&key);

    match &result {
        Ok(path) => {
            let _ = on_progress.send(DownloadProgress::Done { path: path.clone(), fresh });
        }
        Err(e) => {
            // Stopped, it goes; failed, it stays for the next time.
            if e == CANCELLED && place.is_some() {
                let _ = std::fs::remove_dir_all(&staged);
            }
            let _ = on_progress.send(DownloadProgress::Error { message: e.clone() });
        }
    }
    let _ = std::fs::remove_dir(models_dir.join(STAGED));
    result
}

/// A download that was stopped, or failed and is put away: what it had brought
/// goes too. `folder` is the model's folder and `files` what was being fetched
/// into it; `parts` are the parts of a split model that did arrive, of no use
/// without the rest. What is being fetched there by another stays.
#[tauri::command]
pub fn discard_download(app: tauri::AppHandle, folder: String, files: Vec<String>, parts: Vec<String>) -> Result<(), String> {
    let name = folder_name(folder.trim());
    if name.is_empty() || name == "." || name == ".." {
        return Ok(());
    }
    let models = crate::commands::models_download_dir(&app)?;
    let dir = models.join(&name);
    let busy = |f: &String| crate::fetch::being_fetched(&dir.join(f));
    for f in files.iter().map(|f| folder_name(f)).filter(|f| !busy(f)) {
        crate::fetch::drop_part(&dir.join(f));
    }
    for f in parts.iter().map(|f| folder_name(f)).filter(|f| gguf_part(f) && !busy(f)) {
        let _ = std::fs::remove_file(dir.join(f));
    }
    // The folder too, if that leaves nothing in it.
    let _ = std::fs::remove_dir(&dir);
    let staged = models.join(STAGED).join(&name);
    if !crate::fetch::being_fetched(&staged) {
        let _ = std::fs::remove_dir_all(staged);
        let _ = std::fs::remove_dir(models.join(STAGED));
    }
    Ok(())
}

fn gguf_part(name: &str) -> bool {
    crate::commands::gguf_shard_index(&name.to_lowercase()).is_some()
}

/// Unfinished downloads nobody has gone on with for a week. Called once at
/// startup.
pub fn clear_old_parts(app: &tauri::AppHandle) {
    let roots = crate::commands::model_dirs(app);
    std::thread::spawn(move || {
        for root in roots {
            for e in std::fs::read_dir(&root).into_iter().flatten().flatten() {
                if e.path().is_dir() && e.file_name() != STAGED {
                    crate::fetch::drop_old_parts_in(&e.path());
                }
            }
            for e in std::fs::read_dir(root.join(STAGED)).into_iter().flatten().flatten() {
                if newest(&e.path()).and_then(|t| t.elapsed().ok()).is_some_and(|a| a.as_secs() > 7 * 24 * 3600) {
                    let _ = std::fs::remove_dir_all(e.path());
                }
            }
            let _ = std::fs::remove_dir(root.join(STAGED));
        }
    });
}

/// When anything in `dir` was last written.
fn newest(dir: &std::path::Path) -> Option<std::time::SystemTime> {
    let own = std::fs::metadata(dir).and_then(|m| m.modified()).ok();
    std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| if e.path().is_dir() { newest(&e.path()) } else { e.metadata().and_then(|m| m.modified()).ok() })
        .chain(own)
        .max()
}

/// Move an existing model folder out of the way before downloading over it.
///
/// Files used to be renamed into the folder one at a time, so a download that
/// failed half-way left new config beside old shards — a mixture that still
/// looks loadable. The old copy is kept under `<name>.previous` until the new
/// one is complete, and put back if it is not.
fn set_model_aside(dir: &std::path::Path) -> Result<Option<std::path::PathBuf>, String> {
    if !dir.exists() {
        return Ok(None);
    }
    let name = dir.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let prev = dir.with_file_name(format!("{name}.previous"));
    let _ = std::fs::remove_dir_all(&prev); // a leftover from an earlier run
    std::fs::rename(dir, &prev)
        .map_err(|e| trf!("无法为重新下载腾出目录:{e}", "could not set the existing model aside: {e}"))?;
    Ok(Some(prev))
}

/// The download finished: the copy set aside is no longer needed.
fn discard_set_aside(previous: Option<std::path::PathBuf>) {
    if let Some(prev) = previous {
        let _ = std::fs::remove_dir_all(prev);
    }
}

/// The download failed: put the old model back where it was.
fn restore_set_aside(dir: &std::path::Path, previous: Option<std::path::PathBuf>) {
    if let Some(prev) = previous {
        let _ = std::fs::rename(prev, dir);
    }
}

#[derive(serde::Deserialize)]
pub struct Group {
    files: Vec<String>,
    bytes: u64,
}

/// Stream `url` into `models/[subdir/]<filename>`, reporting progress on
/// `on_progress`. Writes to a `.part` file first and renames on success.
/// `subdir` (one path segment) is the folder layout used for vision models —
/// the main GGUF and its mmproj land side by side in their own folder.
#[tauri::command]
pub async fn download_model(
    app: tauri::AppHandle,
    url: String,
    filename: String,
    subdir: Option<String>,
    // An existing model folder to download into instead — an image model's
    // own folder, which is where its VAE and text encoder belong. Must be
    // inside one of the models roots.
    dir: Option<String>,
    // The files this one belongs with — a split model's parts, its vision
    // encoder — and how much they are in all: room for all of them is looked
    // for before the first.
    group: Option<Group>,
    // What `cancel_download` calls it: two models fetched at once can each have
    // an `mmproj-F16.gguf` on the way, and stopping one stopped the other.
    key: Option<String>,
    on_progress: Channel<DownloadProgress>,
) -> Result<(), String> {
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    // Where the weights land is the user's choice (issue #12); `root` stays
    // app-data, which is where the xet fallback wants its scratch space.
    let (models, subdir) = match dir.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
        Some(d) => {
            let canon = std::path::Path::new(d)
                .canonicalize()
                .map_err(|e| trf!("目标文件夹不存在:{e}", "folder not found: {e}"))?;
            let inside = crate::commands::model_dirs(&app)
                .iter()
                .any(|r| r.canonicalize().is_ok_and(|rc| canon.starts_with(&rc)));
            if !inside {
                return Err(trf!("目标文件夹不在模型文件夹内", "folder is outside the models folder"));
            }
            // A subfolder of it — where a music package keeps its configs.
            (canon, subdir)
        }
        None => (crate::commands::models_download_dir(&app)?, subdir),
    };
    let key = key.unwrap_or_else(|| filename.clone());
    let cancel = register_cancel(&key);
    let result =
        download_inner(&root, &models, &url, &filename, subdir.as_deref(), group.as_ref(), &on_progress, &cancel)
            .await;
    clear_cancel(&key);
    if let Err(ref e) = result {
        let _ = on_progress.send(DownloadProgress::Error { message: e.clone() });
    }
    result
}

async fn download_inner(
    root: &std::path::Path,
    models_dir: &std::path::Path,
    url: &str,
    filename: &str,
    subdir: Option<&str>,
    group: Option<&Group>,
    on_progress: &Channel<DownloadProgress>,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let sanitize = folder_name;
    let mut dir = models_dir.to_path_buf();
    if let Some(sub) = subdir {
        let sub = sanitize(sub.trim());
        if !sub.is_empty() && sub != "." && sub != ".." {
            dir = dir.join(sub);
        }
    }
    std::fs::create_dir_all(&dir).map_err(crate::agent::io_said)?;

    let safe: String = sanitize(filename);
    // GGUF weights, the safetensors an image model's VAE (and some text
    // encoders) are only published as, and the configs and tokenizers a music
    // model's package keeps beside its GGUFs.
    let lower = safe.to_lowercase();
    if !(lower.ends_with(".gguf")
        || lower.ends_with(".safetensors")
        || lower.ends_with(".sft")
        || lower.ends_with(".json")
        || lower.ends_with(".tiktoken"))
    {
        return Err(trf!("只能下载模型文件和它的配置", "only model files and their configs: .gguf / .safetensors / .json / .tiktoken"));
    }
    let dest = dir.join(&safe);
    let Some(_place) = crate::fetch::hold(&dest, cancel).await else { return Err(CANCELLED.into()) };
    let fresh = !dest.exists();
    let done = |path: &std::path::Path| {
        let _ = on_progress.send(DownloadProgress::Done { path: path.to_string_lossy().to_string(), fresh });
    };
    // Here already, letter for letter: a vision encoder that came with
    // another build of the model.
    if dest.is_file() {
        if let Some(n) = crate::fetch::here_already(UA, url, &dest).await {
            let _ = on_progress.send(DownloadProgress::Progress { downloaded: n, total: n });
            done(&dest);
            return Ok(());
        }
    }
    if let Some(g) = group {
        let here: u64 = g.files.iter().map(|f| crate::fetch::present(&dir.join(sanitize(f)))).sum();
        crate::fetch::room_for(&dir, g.bytes.saturating_sub(here))?;
    }

    let client = crate::http::download_client(UA)?;
    match crate::fetch::fetch(&client, url, &dest, cancel, &mut tell(on_progress, 0, 0)).await {
        Ok(_) => {}
        Err(crate::fetch::Halt::Cancelled) => {
            // The folder made for it, if there is nothing else in it.
            if dir != models_dir {
                let _ = std::fs::remove_dir(&dir);
            }
            return Err(CANCELLED.into());
        }
        Err(crate::fetch::Halt::Status(reqwest::StatusCode::FORBIDDEN)) => {
            // Network-level CDN block (cas-bridge 403) — retry over xet. Only
            // official resolve URLs parse here; mirror endpoints (which don't
            // speak xet) get a clear "switch endpoints" error instead.
            let Some((repo, revision, path)) = parse_hf_resolve_url(url) else {
                return Err(mirror_403_message(reqwest::StatusCode::FORBIDDEN));
            };
            let progress = on_progress.clone();
            xet_fallback_download(
                &repo,
                &revision,
                &path,
                &dest,
                root,
                move |downloaded, total| {
                    let _ = progress.send(DownloadProgress::Progress { downloaded, total });
                },
                cancel,
            )
            .await
            .map_err(|e| if e == CANCELLED { e } else { cdn_blocked_message(&e) })?;
        }
        Err(h) => return Err(h.words()),
    }
    done(&dest);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An mflux repo keeps each component in its own folder: those are
    /// taken whole, and nothing else from deeper down.
    #[test]
    fn mflux_repos_download_their_component_folders() {
        let tree: Vec<(String, u64)> = [
            ("README.md", 1),
            (".gitattributes", 1),
            ("transformer/0.safetensors", 100),
            ("transformer/model.safetensors.index.json", 1),
            ("text_encoder/0.safetensors", 50),
            ("text_encoder/model.safetensors.index.json", 1),
            ("vae/0.safetensors", 10),
            ("vae/model.safetensors.index.json", 1),
            ("tokenizer/tokenizer.json", 2),
            ("tokenizer/chat_template.jinja", 1),
            ("samples/example.png", 5),
        ]
        .iter()
        .map(|(p, s)| (p.to_string(), *s))
        .collect();
        assert!(is_mflux_tree(&tree));
        let files = mlx_files(&tree);
        let names: Vec<&str> = files.iter().map(|(p, _)| p.as_str()).collect();
        assert!(names.contains(&"transformer/0.safetensors"));
        assert!(names.contains(&"tokenizer/chat_template.jinja"));
        assert!(!names.contains(&"samples/example.png"));
        assert!(!names.contains(&"README.md"));
        assert!(mlx_repo_check(&files).is_ok());
    }

    #[test]
    fn mlx_file_selection_and_check() {
        let tree: Vec<(String, u64)> = [
            ("config.json", 1200),
            ("model-00001-of-00002.safetensors", 1_000_000),
            ("model-00002-of-00002.safetensors", 900_000),
            ("model.safetensors.index.json", 40_000),
            ("tokenizer.json", 5_000_000),
            ("tokenizer_config.json", 9_000),
            // A multimodal repo's processor configuration. The name list this
            // selection used to be dropped it, and the model then loaded with
            // its vision half disabled.
            ("processor_config.json", 400),
            ("preprocessor_config.json", 500),
            ("README.md", 3_000),          // skipped
            (".gitattributes", 100),       // skipped
            ("images/banner.png", 50_000), // skipped (nested)
        ]
        .iter()
        .map(|(p, s)| (p.to_string(), *s))
        .collect();
        let files = mlx_files(&tree);
        let names: Vec<&str> = files.iter().map(|(p, _)| p.as_str()).collect();
        assert!(names.contains(&"processor_config.json"), "{names:?}");
        assert!(names.contains(&"preprocessor_config.json"), "{names:?}");
        assert!(!names.contains(&"README.md"), "{names:?}");
        assert!(!names.contains(&"images/banner.png"), "{names:?}");
        assert_eq!(files.len(), 8);
        assert!(mlx_repo_check(&files).is_ok());
        // GGUF-style repo (no safetensors) must not pass as MLX.
        let gguf: Vec<(String, u64)> =
            vec![("config.json".into(), 10), ("model.Q4_K_M.gguf".into(), 10)];
        assert!(mlx_repo_check(&mlx_files(&gguf)).is_err());
    }

    #[test]
    fn resolve_url_parsing() {
        assert_eq!(
            parse_hf_resolve_url(
                "https://huggingface.co/Qwen/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf?download=true"
            ),
            Some(("Qwen/Qwen3-4B-GGUF".into(), "main".into(), "Qwen3-4B-Q4_K_M.gguf".into()))
        );
        // Nested path + no query.
        assert_eq!(
            parse_hf_resolve_url("https://huggingface.co/gpustack/bge-m3-GGUF/resolve/main/sub/dir/bge-m3-Q8_0.gguf"),
            Some(("gpustack/bge-m3-GGUF".into(), "main".into(), "sub/dir/bge-m3-Q8_0.gguf".into()))
        );
        // Not HF / not a resolve URL → no fallback.
        assert_eq!(parse_hf_resolve_url("https://example.com/a/b/resolve/main/f.gguf"), None);
        assert_eq!(parse_hf_resolve_url("https://huggingface.co/Qwen/Qwen3-4B-GGUF/blob/main/f.gguf"), None);
        assert_eq!(parse_hf_resolve_url("https://huggingface.co/api/models/x/tree/main"), None);
    }

    #[test]
    fn glob_escaping() {
        assert_eq!(glob_escape("model.Q4_K_M.gguf"), "model.Q4_K_M.gguf");
        assert_eq!(glob_escape("a[1]*?.gguf"), "a[[]1[]][*][?].gguf");
    }

    #[test]
    fn hf_base_normalizes_endpoints() {
        // default / empty / whitespace → official
        assert_eq!(hf_base(None), HF_OFFICIAL);
        assert_eq!(hf_base(Some("")), HF_OFFICIAL);
        assert_eq!(hf_base(Some("   ")), HF_OFFICIAL);
        // mirror kept, trailing slash trimmed
        assert_eq!(hf_base(Some("https://hf-mirror.com/")), "https://hf-mirror.com");
        assert_eq!(hf_base(Some("https://hf-mirror.com")), "https://hf-mirror.com");
        // xet gate: only the official endpoint qualifies
        assert!(is_official_hf(&hf_base(None)));
        assert!(!is_official_hf("https://hf-mirror.com"));
        // mirror repo pastes normalize too
        assert_eq!(
            normalize_repo("https://hf-mirror.com/Qwen/Qwen3-4B-GGUF/tree/main"),
            "Qwen/Qwen3-4B-GGUF"
        );
    }

    /// A music package's options are its model files, one each; the parts
    /// that come with a pick are not options, and what they add is counted.
    #[test]
    fn music_packages_offer_their_model_files() {
        use crate::musicgen::family;
        let t = |v: &[(&str, u64)]| v.iter().map(|(p, s)| (p.to_string(), *s)).collect::<Vec<_>>();
        let yue = t(&[
            ("yue2-3b-bf16.gguf", 7000),
            ("yue2-3b-ios-q4_0.gguf", 2300),
            ("yue2-3b-q4_0.gguf", 2600),
            ("yue2-3b-q8_0.gguf", 4200),
            ("yue2-vae-f16.gguf", 265),
            ("yue2-vae-f32.gguf", 530),
            ("sidecars/yue2-model-config.json", 1),
            ("sidecars/yue2-vae-config.json", 1),
            ("sidecars/yue2-qwen.tiktoken", 2),
            ("sidecars/yue2-generation-config.json", 1),
            ("examples/demo1.wav", 9999),
        ]);
        let q = music_quants(&yue, "", Some(&family::YUE2));
        assert_eq!(q.iter().map(|x| x.label.as_str()).collect::<Vec<_>>(), vec!["Q4_0", "Q8_0", "BF16"]);
        assert_eq!(q[0].files, vec!["yue2-3b-q4_0.gguf"]);
        assert_eq!(q[0].extra, 265 + 5, "the F16 VAE and the sidecars");

        let mm = t(&[
            ("language_model_q4_0.gguf", 6000),
            ("language_model_q8_0.gguf", 9800),
            ("transformer_q4_0.gguf", 1400),
            ("transformer_q8_0.gguf", 2600),
            ("rvq_depth_decoder_q8_0.gguf", 714),
            ("condition_encoder.gguf", 100),
            ("vocoder.gguf", 216),
            ("config.json", 1),
            ("config/transformer.json", 1),
            ("tokenizer/tokenizer.json", 11),
        ]);
        let q = music_quants(&mm, "", Some(&family::MINIMAX_MUSIC3));
        assert_eq!(q.iter().map(|x| x.label.as_str()).collect::<Vec<_>>(), vec!["Q4_0", "Q8_0"]);
        assert_eq!(q[0].extra, 100 + 216 + 1 + 1 + 11 + 1400 + 714);
        assert_eq!(q[1].extra, 100 + 216 + 1 + 1 + 11 + 2600 + 714, "the depth decoder falls back to Q8_0");

        let ace = t(&[
            ("ACE-Step1.5-GGUF/base/ace-step-1.5-base-q8_0.gguf", 6185),
            ("ACE-Step1.5-GGUF/turbo/ace-step-1.5-turbo-q8_0.gguf", 6186),
            ("ACE-Step1.5-GGUF/turbo/ace-step-1.5-turbo-bf16.gguf", 10090),
        ]);
        let q = music_quants(&ace, "ACE-Step1.5-GGUF", Some(&family::ACE_STEP));
        assert_eq!(q.iter().map(|x| x.label.as_str()).collect::<Vec<_>>(), vec!["base · Q8_0", "turbo · Q8_0", "turbo · BF16"]);
        assert_eq!(q[1].files, vec!["ACE-Step1.5-GGUF/turbo/ace-step-1.5-turbo-q8_0.gguf"]);
    }

    #[test]
    fn quant_labels_and_grouping() {
        // label extraction
        assert_eq!(quant_label_of("Qwen3-4B-Instruct-Q4_K_M"), "Q4_K_M");
        assert_eq!(quant_label_of("model.IQ4_XS"), "IQ4_XS");
        assert_eq!(quant_label_of("gemma-4-12b-it-qat-Q4_0"), "Q4_0");
        assert_eq!(quant_label_of("llama-f16"), "F16");
        assert_eq!(quant_label_of("weird-model-v2"), "DEFAULT");
        // multipart stripping
        assert_eq!(strip_multipart("m-Q8_0-00001-of-00003"), ("m-Q8_0", true));
        assert_eq!(strip_multipart("m-Q8_0"), ("m-Q8_0", false));

        // grouping: shards summed, mmproj excluded, sorted by size
        let tree: Vec<(String, u64)> = [
            ("a-Q4_K_M.gguf", 400u64),
            ("a-Q8_0-00001-of-00002.gguf", 300),
            ("a-Q8_0-00002-of-00002.gguf", 350),
            ("mmproj-F16.gguf", 90),
            ("README.md", 1),
        ]
        .iter()
        .map(|(p, s)| (p.to_string(), *s))
        .collect();
        let q = gguf_quants(&tree);
        assert_eq!(q.len(), 2);
        assert_eq!(q[0].label, "Q4_K_M");
        assert_eq!(q[0].size, 400);
        assert_eq!(q[1].label, "Q8_0");
        assert_eq!(q[1].size, 650);
        assert_eq!(q[1].files.len(), 2);
        assert!(q[1].files[0].ends_with("00001-of-00002.gguf"));
        // best mmproj picked
        assert_eq!(best_mmproj(&tree).unwrap().0, "mmproj-F16.gguf");

        // Ternary Bonsai 2.5: its fork-only types are not offered, and the
        // file with an MTP head is not a shard of the one without.
        assert_eq!(quant_label_of("Ternary-Bonsai-2.5-27B-PQ2_0"), "PQ2_0");
        assert_eq!(quant_label_of("Ternary-Bonsai-2.5-27B-PTQ1_0-mtp"), "PTQ1_0");
        assert_eq!(quant_label_of("model-TQ1_0"), "TQ1_0");
        let bonsai: Vec<(String, u64)> = [
            ("Ternary-Bonsai-2.5-27B-PQ2_0-mtp.gguf", 7492u64),
            ("Ternary-Bonsai-2.5-27B-PQ2_0.gguf", 7253),
            ("Ternary-Bonsai-2.5-27B-PTQ1_0-mtp.gguf", 6232),
            ("Ternary-Bonsai-2.5-27B-PTQ1_0.gguf", 5993),
            ("Ternary-Bonsai-2.5-27B-Q2_0-mtp.gguf", 7912),
            ("Ternary-Bonsai-2.5-27B-Q2_0.gguf", 7673),
            ("Ternary-Bonsai-2.5-27B-mmproj-Q8_0.gguf", 629),
        ]
        .iter()
        .map(|(p, s)| (p.to_string(), *s))
        .collect();
        let q = gguf_quants(&bonsai);
        let labels: Vec<&str> = q.iter().map(|o| o.label.as_str()).collect();
        assert_eq!(labels, ["Q2_0", "Q2_0-MTP"]);
        assert!(q.iter().all(|o| o.files.len() == 1), "{:?}", q.iter().map(|o| &o.files).collect::<Vec<_>>());

        // Two models in one repo, each in the same quantizations, are offered
        // apart rather than downloaded together (molbal/fibo-2.0-GGUF).
        let fibo: Vec<(String, u64)> = [
            ("fibo2-dev-Q4_K_M.gguf", 5544u64),
            ("fibo2-dev-Q8_0.gguf", 8910),
            ("fibo2-dev_Q8_CR.gguf", 8410),
            ("fibo2-edit-turbo-Q4_K_M.gguf", 5544),
            ("fibo2-edit-turbo-Q8_0.gguf", 8910),
        ]
        .iter()
        .map(|(p, s)| (p.to_string(), *s))
        .collect();
        let q = gguf_quants(&fibo);
        let labels: Vec<&str> = q.iter().map(|o| o.label.as_str()).collect();
        assert!(labels.contains(&"fibo2-dev · Q4_K_M") && labels.contains(&"fibo2-edit-turbo · Q8_0"), "{labels:?}");
        assert!(q.iter().all(|o| o.files.len() == 1), "{:?}", q.iter().map(|o| &o.files).collect::<Vec<_>>());
        assert!(q.iter().all(|o| !o.files[0].contains("_CR")), "{labels:?}");
        // One model's files keep their plain labels, shards and all.
        assert_eq!(variant_of("Qwen3.5-9B-UD-Q4_K_XL"), "Qwen3.5-9B-UD");
        assert_eq!(variant_of("model-Q4_K_M-imat"), "model-imat");

        // Music checkpoints side by side keep apart by their variant.
        let magenta: Vec<(String, u64)> = [
            ("magenta-rt2-base-f16.gguf", 5885u64),
            ("magenta-rt2-base-q8_0.gguf", 3665),
            ("magenta-rt2-small-f16.gguf", 1529),
            ("magenta-rt2-small-q8_0.gguf", 1326),
        ]
        .iter()
        .map(|(p, s)| (p.to_string(), *s))
        .collect();
        let q = music_quants(&magenta, "", crate::musicgen::family::by_id("magenta_realtime_2"));
        assert_eq!(
            q.iter().map(|o| o.label.as_str()).collect::<Vec<_>>(),
            ["small · Q8_0", "small · F16", "base · Q8_0", "base · F16"]
        );

        // A separate MTP head and a drafter are not builds of the model.
        let aux: Vec<(String, u64)> = [
            ("MTP/mtp-gemma-4-26B-A4B-it-Q8_0.gguf", 46u64),
            ("gemma-4-26B-A4B-it-Q8_0.gguf", 2686),
            ("gemma-4-26B-A4B-it-UD-Q4_K_M.gguf", 1695),
            ("dspark-Inkling-2-Mini-Q8_0.gguf", 50),
            ("dspark-Inkling-2-Mini-Q8_0_Old.gguf", 40),
        ]
        .iter()
        .map(|(p, s)| (p.to_string(), *s))
        .collect();
        let q = gguf_quants(&aux);
        assert_eq!(q.iter().map(|o| o.label.as_str()).collect::<Vec<_>>(), ["Q4_K_M", "Q8_0"]);
        assert_eq!(q[1].files, ["gemma-4-26B-A4B-it-Q8_0.gguf"]);
    }

    /// Downloading over a model that is already installed must not be able to
    /// leave new files mixed with old ones: the existing copy is set aside and
    /// comes back untouched when the download fails.
    #[test]
    fn a_re_download_keeps_the_old_model_until_the_new_one_is_whole() {
        let base = std::env::temp_dir().join(format!("chaty-redl-{}", std::process::id()));
        let dir = base.join("Model");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("config.json"), "{\"old\": true}").unwrap();
        std::fs::write(dir.join("model.safetensors"), "old weights").unwrap();

        // Aside: the folder is out of the way, its contents intact.
        let prev = super::set_model_aside(&dir).expect("set aside").expect("there was a model");
        assert!(!dir.exists(), "the name is free for the new download");
        assert_eq!(std::fs::read_to_string(prev.join("model.safetensors")).unwrap(), "old weights");

        // A download that fails half-way: partial files, then the restore.
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("config.json"), "{\"new\": true}").unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        super::restore_set_aside(&dir, Some(prev.clone()));
        assert!(!prev.exists(), "nothing left beside it");
        assert_eq!(std::fs::read_to_string(dir.join("config.json")).unwrap(), "{\"old\": true}");
        assert_eq!(std::fs::read_to_string(dir.join("model.safetensors")).unwrap(), "old weights");

        // And when the download succeeds, the old copy goes.
        let prev = super::set_model_aside(&dir).unwrap().unwrap();
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("config.json"), "{\"new\": true}").unwrap();
        super::discard_set_aside(Some(prev.clone()));
        assert!(!prev.exists());
        assert_eq!(std::fs::read_to_string(dir.join("config.json")).unwrap(), "{\"new\": true}");

        // Nothing there to begin with: nothing to set aside.
        let fresh = base.join("Unseen");
        assert!(super::set_model_aside(&fresh).unwrap().is_none());

        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn a_name_outside_ascii_is_not_a_shard() {
        // The 15-byte cut lands inside 中 — slicing there used to panic, and
        // with it the whole model listing.
        assert_eq!(super::strip_multipart("中aaaaaaaaaaaaa"), ("中aaaaaaaaaaaaa", false));
        assert_eq!(super::strip_multipart("模型-00001-of-00003"), ("模型", true));
        assert_eq!(super::strip_multipart("llama-00002-of-00003"), ("llama", true));
    }

    #[test]
    fn params_guess_from_names() {
        assert_eq!(params_from_name("Qwen/Qwen3-4B-Instruct-GGUF"), Some(4.0));
        assert_eq!(params_from_name("mlx-community/Qwen3-0.6B-4bit"), Some(0.6));
        assert_eq!(params_from_name("org/Qwen3.6-35B-A3B"), Some(35.0));
        assert_eq!(params_from_name("org/model-4bit"), None);
        assert_eq!(params_from_name("org/no-size-here"), None);
    }

    #[test]
    fn repo_normalization() {
        assert_eq!(normalize_repo("mlx-community/Qwen3-4B-4bit"), "mlx-community/Qwen3-4B-4bit");
        assert_eq!(
            normalize_repo("https://huggingface.co/mlx-community/Qwen3-4B-4bit/tree/main"),
            "mlx-community/Qwen3-4B-4bit"
        );
    }

    // -----------------------------------------------------------------------
    // download paths (local HTTP server — no network)
    // -----------------------------------------------------------------------

    fn test_channel() -> (Channel<DownloadProgress>, Arc<Mutex<Vec<String>>>) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let sink = seen.clone();
        let ch = Channel::new(move |body: tauri::ipc::InvokeResponseBody| {
            if let tauri::ipc::InvokeResponseBody::Json(j) = body {
                sink.lock().unwrap().push(j);
            }
            Ok(())
        });
        (ch, seen)
    }

    fn fresh_root(tag: &str) -> std::path::PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("chaty-dl-test-{tag}-{nanos}"));
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    /// One-shot HTTP server: answers the first request with `status` and `body`.
    fn serve_once(status: &'static str, body: Vec<u8>) -> u16 {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let (mut sock, _) = listener.accept().unwrap();
            let mut buf = [0u8; 4096];
            let _ = sock.read(&mut buf);
            let hdr = format!(
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = sock.write_all(hdr.as_bytes());
            let _ = sock.write_all(&body);
        });
        port
    }

    /// HTTP server answering successive requests with `answers`, in order,
    /// counting the requests it gets.
    fn serve_seq(answers: Vec<(&'static str, &'static str)>) -> (u16, Arc<AtomicU64>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = Arc::new(AtomicU64::new(0));
        let count = seen.clone();
        std::thread::spawn(move || {
            for (status, body) in answers {
                let Ok((mut sock, _)) = listener.accept() else { return };
                count.fetch_add(1, Ordering::SeqCst);
                let mut buf = [0u8; 4096];
                let _ = sock.read(&mut buf);
                let hdr = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = sock.write_all(hdr.as_bytes());
                let _ = sock.write_all(body.as_bytes());
            }
        });
        (port, seen)
    }

    #[tokio::test]
    async fn an_hf_call_gets_past_a_gateway_timeout() {
        let (port, seen) = serve_seq(vec![("504 Gateway Timeout", ""), ("200 OK", "[]")]);
        let client = crate::http::client_secs(UA, 5).unwrap();
        let r = hf_get(&client, &format!("http://127.0.0.1:{port}/api/models")).await.unwrap();
        assert_eq!(r.status(), 200);
        assert_eq!(seen.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn an_hf_call_gives_up_after_three_server_errors() {
        let answers = vec![("500 Internal Server Error", ""); 4];
        let (port, seen) = serve_seq(answers);
        let client = crate::http::client_secs(UA, 5).unwrap();
        let r = hf_get(&client, &format!("http://127.0.0.1:{port}/api/models")).await.unwrap();
        assert_eq!(r.status(), 500);
        assert_eq!(seen.load(Ordering::SeqCst), 3);
    }

    #[tokio::test]
    async fn an_hf_call_takes_a_missing_repo_at_its_word() {
        let (port, seen) = serve_seq(vec![("404 Not Found", ""), ("200 OK", "[]")]);
        let client = crate::http::client_secs(UA, 5).unwrap();
        let r = hf_get(&client, &format!("http://127.0.0.1:{port}/api/models/a/b")).await.unwrap();
        assert_eq!(r.status(), 404);
        assert_eq!(seen.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn an_unreachable_hf_is_said_so() {
        // A port nothing listens on: refused, tried three times, then said.
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let client = crate::http::client_secs(UA, 5).unwrap();
        let err = hf_get(&client, &format!("http://127.0.0.1:{port}/api/models")).await.unwrap_err();
        assert_eq!(err, "HF_ERROR\tunreachable\t");
    }

    #[tokio::test]
    async fn a_failing_hf_is_not_a_missing_repo() {
        let (port, _) = serve_seq(vec![("503 Service Unavailable", ""); 3]);
        let err = repo_tree("a/b", &format!("http://127.0.0.1:{port}")).await.unwrap_err();
        let missing = |e: &str| e.contains("repo not found") || e.contains("未找到仓库");
        assert!(err.contains("503") && !missing(&err), "{err}");
        let (port, _) = serve_seq(vec![("401 Unauthorized", "")]);
        let err = repo_tree("a/b", &format!("http://127.0.0.1:{port}")).await.unwrap_err();
        assert!(missing(&err), "{err}");
    }

    fn hit(id: &str) -> HfModelHit {
        HfModelHit {
            id: id.into(),
            name: id.rsplit('/').next().unwrap().into(),
            author: id.split('/').next().unwrap().into(),
            downloads: 7,
            likes: 1,
            updated_at: "2026-10-01T00:00:00.000Z".into(),
            vision: true,
            image: false,
            music: false,
            params_b: Some(4.0),
        }
    }

    #[test]
    fn media_classification_matrix_all_formats_and_tasks() {
        let cases = serde_json::json!([
            {"id":"models/Chat-GGUF", "pipeline_tag":"text-generation", "tags":["gguf"]},
            {"id":"models/Vision-GGUF", "pipeline_tag":"image-text-to-text", "tags":["gguf","vision"]},
            {"id":"models/Qwen-Image-2.1-GGUF", "tags":["gguf"]},
            {"id":"models/Z-Image-Turbo-GGUF", "pipeline_tag":"text-generation", "tags":["gguf"]},
            {"id":"models/Edit-Diffusion-GGUF", "pipeline_tag":"image-to-image", "tags":["gguf"]},
            {"id":"models/Generic-Image-GGUF", "pipeline_tag":"text-to-image", "tags":["gguf"]},
            {"id":"models/Tag-Only-Image-GGUF", "tags":["gguf", "image-generation"]},
            {"id":"models/Qwen3-VL-8B-GGUF", "pipeline_tag":"image-text-to-text", "tags":["gguf"]},
            {"id":"agosh/Yue2-3B-GGUF", "pipeline_tag":"text-to-audio", "tags":["audio.cpp","gguf"]},
            {"id":"models/Yue2-3B-GGUF", "tags":["gguf"]},
            {"id":"models/ACE-Step1.5-GGUF", "pipeline_tag":"text-to-audio", "tags":["gguf"]},
            {"id":"models/Stable-Audio-3-GGUF", "pipeline_tag":"text-to-audio", "tags":["gguf"]},
            {"id":"models/Kokoro-TTS-GGUF", "pipeline_tag":"text-to-speech", "tags":["gguf"]},
            {"id":"models/Unrelated-Music-GGUF", "pipeline_tag":"text-to-audio", "tags":["gguf"]},
            {"id":"models/Yue2-Language-GGUF", "pipeline_tag":"text-generation", "tags":["gguf"]},
            {"id":"models/SDXL-Reranker-GGUF", "pipeline_tag":"text-ranking", "tags":["gguf"]}
        ]);
        let list = hits_from(&cases, false, false);
        let text = filter_text_hits(list.clone(), &cases, Some("text"));
        assert!(text.iter().any(|h| h.id == "models/Vision-GGUF"));
        assert!(!text.iter().any(|h| h.id == "models/Qwen-Image-2.1-GGUF"));
        assert!(!text.iter().any(|h| h.id == "models/Z-Image-Turbo-GGUF"));
        let images = filter_media_hits(list.clone(), Some("image"));
        assert!(images.iter().any(|h| h.id == "models/Qwen-Image-2.1-GGUF"));
        assert!(images.iter().any(|h| h.id == "models/Edit-Diffusion-GGUF"));
        assert!(images.iter().any(|h| h.id == "models/Generic-Image-GGUF"));
        assert!(images.iter().any(|h| h.id == "models/Tag-Only-Image-GGUF"));
        assert!(!images.iter().any(|h| h.id == "models/Vision-GGUF"));
        assert!(!images.iter().any(|h| h.id == "models/SDXL-Reranker-GGUF"));
        let music = filter_media_hits(list.clone(), Some("music"));
        assert!(music.iter().any(|h| h.id == "agosh/Yue2-3B-GGUF"), "missing the audio.cpp package");
        // A family's name on a GGUF the audio.cpp converter did not make is
        // not something the engine can load.
        for id in ["models/Kokoro-TTS-GGUF", "models/Unrelated-Music-GGUF",
                   "models/Yue2-Language-GGUF", "models/Yue2-3B-GGUF",
                   "models/ACE-Step1.5-GGUF", "models/Stable-Audio-3-GGUF"] {
            assert!(!music.iter().any(|h| h.id == id), "false positive: {id}");
        }
        assert_eq!(filter_media_hits(list.clone(), None).len(), list.len());
        assert_eq!(filter_media_hits(list, Some("text")).len(), cases.as_array().unwrap().len());
    }

    #[test]
    fn media_missing_metadata_and_false_positive_boundaries() {
        let tags = |items: &[&str]| -> Vec<String> { items.iter().map(|s| s.to_string()).collect() };
        assert!(hf_is_image_model("test/Qwen-Image-2.1-GGUF", &tags(&["gguf"]), None, false));
        assert!(hf_is_image_model("test/Image-edit-GGUF", &tags(&["gguf"]), Some("image-to-image"), false));
        assert!(!hf_is_image_model("test/Qwen-Vision-GGUF", &tags(&["gguf", "vision"]), Some("image-text-to-text"), false));
        assert!(!hf_is_image_model("test/Generic-LLM-GGUF", &tags(&["gguf"]), None, false));
        assert!(hf_is_image_model("test/MLX-Diffusion", &tags(&["mflux"]), None, true));
        // The audio.cpp tag is what says the engine reads it; a family name
        // on another conversion is not enough.
        assert!(hf_is_music_model("example/Yue2-3B-GGUF", &tags(&["audio.cpp", "gguf"])));
        assert!(!hf_is_music_model("example/Yue2-3B-GGUF", &tags(&["gguf"])));
        assert!(!hf_is_music_model("example/Kokoro-GGUF", &tags(&["audio.cpp"])));
        assert!(!hf_is_music_model("example/Yue2-3B", &[]));
        let items = serde_json::json!([
            {"id":"example/Yue2-3B-GGUF", "tags":["gguf", "audio.cpp"]},
            {"id":"example/Non-AudioCpp-GGUF", "tags":["gguf","text-to-audio"]}
        ]);
        let selected = hits_from(&items, false, true);
        assert_eq!(selected.len(), 1);
        assert_eq!(selected[0].id, "example/Yue2-3B-GGUF");
        assert!(selected[0].music);
    }

    #[tokio::test]
    async fn media_search_uses_broad_hf_results_then_filters_locally() {
        let image_list = serde_json::json!([
            {"id":"test/Chat-GGUF", "tags":["gguf"], "pipeline_tag":"text-generation"},
            {"id":"test/Qwen-Image-2.1-GGUF", "tags":["gguf"]},
            {"id":"test/Vision-GGUF", "tags":["gguf"], "pipeline_tag":"image-text-to-text"},
            {"id":"test/SD-Edit-GGUF", "tags":["gguf"], "pipeline_tag":"image-to-image"}
        ]);
        let port = serve_once("200 OK", image_list.to_string().into_bytes());
        let base = format!("http://127.0.0.1:{port}");
        let images = search_shelf(None, "image", "gguf", "downloads", Some(3), Some(&base), Some("image"))
            .await.unwrap().hits;
        assert_eq!(images.iter().map(|h| h.id.as_str()).collect::<Vec<_>>(), vec![
            "test/Qwen-Image-2.1-GGUF", "test/SD-Edit-GGUF"
        ]);

        let music_list = serde_json::json!([
            {"id":"example/Yue2-3B-GGUF", "tags":["gguf", "audio.cpp"]},
            {"id":"example/Kokoro-TTS-GGUF", "tags":["gguf"], "pipeline_tag":"text-to-speech"},
            {"id":"example/ACE-Step1.5-GGUF", "tags":["gguf", "audio.cpp"], "pipeline_tag":"text-to-audio"}
        ]);
        let port = serve_once("200 OK", music_list.to_string().into_bytes());
        let base = format!("http://127.0.0.1:{port}");
        let music = search_shelf(None, "example", "gguf", "downloads", Some(2), Some(&base), Some("music"))
            .await.unwrap().hits;
        assert!(music.iter().any(|h| h.id == "example/Yue2-3B-GGUF"));
        assert!(music.iter().any(|h| h.id == "example/ACE-Step1.5-GGUF"));
        assert!(!music.iter().any(|h| h.id == "example/Kokoro-TTS-GGUF"));
    }

    #[tokio::test]
    async fn media_browse_merges_multiple_task_views_without_duplicates() {
        let image_items = r#"[
            {"id":"models/Qwen-Image-2.1-GGUF", "tags":["gguf"]},
            {"id":"models/Generic-Image-GGUF", "pipeline_tag":"text-to-image", "tags":["gguf"]},
            {"id":"models/Video-GGUF", "pipeline_tag":"text-to-video", "tags":["gguf"]}
        ]"#;
        let (port, _) = serve_seq(vec![
            ("200 OK", image_items),
            ("200 OK", image_items),
            ("200 OK", image_items),
        ]);
        let base = format!("http://127.0.0.1:{port}");
        let shelf = search_shelf(None, "", "gguf", "downloads", Some(30), Some(&base), Some("image"))
            .await.unwrap();
        assert_eq!(shelf.hits.len(), 2);
        assert!(shelf.hits.iter().all(|h| h.image && !h.music));
    }
    #[test]
    fn text_generation_covers_all_text_output_families() {
        let items = serde_json::json!([
            {"id":"example/Plain-Chat-GGUF", "pipeline_tag":"text-generation", "tags":["gguf"]},
            {"id":"example/Coder-GGUF", "pipeline_tag":"text2text-generation", "tags":["gguf"]},
            {"id":"example/Vision-Language-GGUF", "pipeline_tag":"image-text-to-text", "tags":["gguf"]},
            {"id":"example/Image-Caption-GGUF", "pipeline_tag":"image-to-text", "tags":["gguf"]},
            {"id":"example/Visual-QA-GGUF", "pipeline_tag":"visual-question-answering", "tags":["gguf"]},
            {"id":"example/Multimodal-Without-Pipeline-GGUF", "tags":["gguf", "vision"]},
            {"id":"example/Untagged-GGUF", "tags":["gguf"]},
            {"id":"example/Conversational-MLX", "pipeline_tag":"conversational", "tags":["mlx"]},
            {"id":"example/Diffusion-GGUF", "pipeline_tag":"text-to-image", "tags":["gguf"]},
            {"id":"example/Image-Edit-GGUF", "pipeline_tag":"image-to-image", "tags":["gguf"]},
            {"id":"example/Music-GGUF", "pipeline_tag":"text-to-audio", "tags":["gguf"]},
            {"id":"example/AudioCpp-GGUF", "tags":["gguf", "audio.cpp"]},
            {"id":"example/MLX-Diffusion", "tags":["mlx", "mflux"]},
            {"id":"example/Embedding-GGUF", "pipeline_tag":"feature-extraction", "tags":["gguf"]},
            {"id":"example/Reranker-GGUF", "pipeline_tag":"text-ranking", "tags":["gguf"]},
            {"id":"example/Classifier-GGUF", "pipeline_tag":"text-classification", "tags":["gguf"]},
            {"id":"example/Speech-Recognition-GGUF", "pipeline_tag":"automatic-speech-recognition", "tags":["gguf"]},
            {"id":"example/Video-Generation-GGUF", "pipeline_tag":"text-to-video", "tags":["gguf"]},
            {"id":"example/Qwen-Image-2.1-GGUF", "tags":["gguf"]},
            {"id":"example/Yue2-3B-GGUF", "tags":["gguf"]}
        ]);
        let all = hits_from(&items, false, false);
        assert_eq!(filter_text_hits(all.clone(), &items, None).len(), 20);
        assert_eq!(filter_text_hits(all.clone(), &items, Some("image")).len(), 20);
        let selected = filter_text_hits(all, &items, Some("text"));
        let ids: Vec<&str> = selected.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec![
            "example/Plain-Chat-GGUF", "example/Coder-GGUF",
            "example/Vision-Language-GGUF", "example/Image-Caption-GGUF",
            "example/Visual-QA-GGUF", "example/Multimodal-Without-Pipeline-GGUF",
            "example/Untagged-GGUF", "example/Conversational-MLX",
        ]);
        // Vision is an input capability, not a reason to exclude text output.
        assert!(selected[2].vision);
        assert!(selected[5].vision);
        assert!(selected.iter().all(|m| !m.image && !m.music));
    }

    #[test]
    fn text_generation_negative_metadata_matrix_and_missing_pipeline() {
        let media = [
            "text-to-image", "image-to-image", "image-generation",
            "text-to-audio", "text-to-speech", "audio-to-audio",
            "audio-generation", "text-to-video", "image-to-video",
            "video-generation", "text-to-3d",
        ];
        let nongenerative = [
            "feature-extraction", "sentence-similarity", "text-classification",
            "token-classification", "zero-shot-classification", "fill-mask",
            "text-ranking", "reranking", "question-answering",
            "table-question-answering", "automatic-speech-recognition",
            "audio-classification", "image-classification", "object-detection",
            "image-segmentation",
        ];
        for pipeline in media.into_iter().chain(nongenerative) {
            let item = serde_json::json!({"id": "sample/model", "pipeline_tag": pipeline});
            assert!(!hf_generates_text(&item), "unexpected task: {pipeline}");
            let tagged = serde_json::json!({"id": "sample/model", "tags": [pipeline]});
            assert!(!hf_generates_text(&tagged), "unexpected tag: {pipeline}");
        }
        for pipeline in [
            "text-generation", "text2text-generation", "image-text-to-text",
            "image-to-text", "visual-question-answering", "conversational",
            "video-text-to-text",
        ] {
            assert!(hf_generates_text(&serde_json::json!({
                "id":"sample/model", "pipeline_tag":pipeline
            })), "missing text task: {pipeline}");
        }
        assert!(hf_generates_text(&serde_json::json!({"id":"sample/Unknown-GGUF", "tags":["gguf"]})));
        assert!(hf_generates_text(&serde_json::json!({"id":"sample/Vision-GGUF", "tags":["vision"]})));
        assert!(!hf_generates_text(&serde_json::json!({"id":"sample/Qwen-Image-2.1-GGUF"})));
        assert!(!hf_generates_text(&serde_json::json!({"id":"sample/Yue2-3B-GGUF"})));
        assert!(hf_generates_text(&serde_json::json!({
            "id":"sample/VLM-GGUF", "pipeline_tag":"image-text-to-text",
            "tags":["gguf", "audio-generation"]
        })), "primary text-output pipeline overrides incidental tags");
        assert!(!hf_generates_text(&serde_json::json!({
            "id":"sample/Image-GGUF", "pipeline_tag":"text-to-image",
            "tags":["gguf", "text-generation"]
        })), "primary image-output pipeline overrides incidental tags");
        assert!(!hf_generates_text(&serde_json::json!({
            "id":"sample/AudioCpp-GGUF", "pipeline_tag":"text-generation",
            "tags":["audio.cpp", "gguf"]
        })), "studio framework is authoritative");
    }

    #[test]
    fn text_generation_does_not_discard_vision_when_only_pipeline_identifies_it() {
        let items = serde_json::json!([{
            "id":"example/VLM-GGUF", "pipeline_tag":"image-text-to-text",
            "tags":["gguf"], "downloads": 1
        }]);
        let models = filter_text_hits(hits_from(&items, false, false), &items, Some("text"));
        assert_eq!(models.len(), 1);
        assert!(models[0].vision);
    }

    #[tokio::test]
    async fn text_generation_search_does_not_preexclude_models_at_hf() {
        use std::io::{Read, Write};
        let items = serde_json::json!([
            {"id":"test/Chat-GGUF", "tags":["gguf"], "pipeline_tag":"text-generation"},
            {"id":"test/Vision-GGUF", "tags":["gguf"], "pipeline_tag":"image-text-to-text"},
            {"id":"test/Not-Text-GGUF", "tags":["gguf"], "pipeline_tag":"text-to-image"},
            {"id":"test/No-Pipeline-GGUF", "tags":["gguf"]},
            {"id":"test/Music-GGUF", "tags":["gguf"], "pipeline_tag":"text-to-audio"},
            {"id":"test/Extra-Chat-GGUF", "tags":["gguf"], "pipeline_tag":"text-generation"}
        ]);
        let body = items.to_string();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let received = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
        let observed = received.clone();
        std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut buf = [0u8; 8192];
            let count = socket.read(&mut buf).unwrap();
            *observed.lock().unwrap() = String::from_utf8_lossy(&buf[..count]).into_owned();
            let headers = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            socket.write_all(headers.as_bytes()).unwrap();
            socket.write_all(body.as_bytes()).unwrap();
        });
        let base = format!("http://127.0.0.1:{port}");
        let shelf = search_shelf(None, "Qwen", "gguf", "downloads", Some(3), Some(&base), Some("text"))
            .await.unwrap();
        assert_eq!(shelf.hits.iter().map(|h| h.name.as_str()).collect::<Vec<_>>(), vec![
            "Chat-GGUF", "Vision-GGUF", "No-Pipeline-GGUF",
        ]);
        let request = received.lock().unwrap().clone();
        assert!(request.contains("filter=gguf"), "{request}");
        assert!(request.contains("sort=downloads"), "{request}");
        assert!(request.contains("limit=12"), "{request}");
        assert!(request.contains("search=Qwen"), "{request}");
        assert!(!request.contains("pipeline_tag=text-generation"), "{request}");
    }

    #[tokio::test]
    async fn text_generation_mlx_search_preserves_format_and_vision() {
        let items = serde_json::json!([
            {"id":"test/Multimodal-4bit", "tags":["mlx","vision"], "pipeline_tag":"image-text-to-text"},
            {"id":"test/Plain-4bit", "tags":["mlx"]},
            {"id":"test/Studio-4bit", "tags":["mlx","mflux"], "pipeline_tag":"text-to-image"}
        ]);
        let port = serve_once("200 OK", items.to_string().into_bytes());
        let base = format!("http://127.0.0.1:{port}");
        let shelf = search_shelf(None, "4bit", "mlx", "likes", Some(5), Some(&base), Some("text"))
            .await.unwrap();
        assert_eq!(shelf.hits.iter().map(|h| h.name.as_str()).collect::<Vec<_>>(), vec![
            "Multimodal-4bit", "Plain-4bit",
        ]);
    }
    #[test]
    fn a_kept_shelf_comes_back_by_its_list() {
        let root = fresh_root("shelf");
        let path = root.join(SHELVES_FILE);
        assert!(shelf_get(&path, "a").is_none());
        shelf_put(&path, "a", &[hit("x/y")]);
        shelf_put(&path, "b", &[hit("x/z")]);
        shelf_put(&path, "c", &[]);
        let a = shelf_get(&path, "a").unwrap();
        assert_eq!(a.hits.len(), 1);
        assert_eq!(a.hits[0].id, "x/y");
        assert!(a.hits[0].vision);
        assert_eq!(a.hits[0].params_b, Some(4.0));
        assert!(a.at > 0);
        assert_eq!(shelf_get(&path, "b").unwrap().hits[0].id, "x/z");
        assert!(shelf_get(&path, "c").is_none(), "an empty list is not kept");
        // A file that is not ours to read starts over rather than failing.
        std::fs::write(&path, b"not json").unwrap();
        assert!(shelf_get(&path, "a").is_none());
        shelf_put(&path, "a", &[hit("x/y")]);
        assert!(shelf_get(&path, "a").is_some());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn the_music_shelf_keeps_to_the_engine_families() {
        let items = serde_json::json!([
            { "id": "audio-cpp/Yue2-3B-GGUF", "tags": ["audio.cpp", "text-to-audio"], "downloads": 5 },
            { "id": "someone/Kokoro-82M-GGUF", "tags": ["audio.cpp", "text-to-audio"] },
            { "id": "", "tags": [] },
        ]);
        let hits = hits_from(&items, false, true);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, "audio-cpp/Yue2-3B-GGUF");
        assert!(hits[0].music && !hits[0].image && !hits[0].vision);
        assert_eq!(hits[0].downloads, 5);
        let hits = hits_from(&items, false, false);
        assert_eq!(hits.len(), 2, "every other shelf lists what Hugging Face lists");
        assert!(hits[0].music && !hits[1].music);
        assert!(music_packages("").iter().all(|h| h.music && h.id.starts_with(AUDIOCPP_MULTI_REPO)));
        assert!(!music_packages("stable").is_empty());
        assert!(music_packages("no such family").is_empty());
    }

    #[tokio::test]
    async fn the_storefront_shows_its_last_list_when_hf_cannot_list() {
        let root = fresh_root("shelf-e2e");
        let path = root.join(SHELVES_FILE);
        let list = r#"[{"id":"Qwen/Qwen3-4B-GGUF","tags":["gguf"],"downloads":9,"lastModified":"2026-10-01T00:00:00.000Z"}]"#;
        let (port, _) = serve_seq(vec![("200 OK", list)]);
        let base = format!("http://127.0.0.1:{port}");
        let fresh = search_shelf(Some(&path), "", "gguf", "trending", None, Some(&base), None).await.unwrap();
        assert_eq!(fresh.hits.len(), 1);
        assert!(fresh.error.is_none() && fresh.cached_at.is_none());

        let (port, _) = serve_seq(vec![("504 Gateway Timeout", ""); 3]);
        let base = format!("http://127.0.0.1:{port}");
        let kept = search_shelf(Some(&path), "", "gguf", "trending", None, Some(&base), None).await.unwrap();
        assert_eq!(kept.hits[0].id, "Qwen/Qwen3-4B-GGUF");
        assert!(kept.error.as_deref().is_some_and(|e| e.contains("504")), "{:?}", kept.error);
        assert!(kept.cached_at.is_some());

        // Another list, or a search, has nothing kept: the failure is the answer.
        let (port, _) = serve_seq(vec![("504 Gateway Timeout", ""); 3]);
        let base = format!("http://127.0.0.1:{port}");
        let err = search_shelf(Some(&path), "", "gguf", "downloads", None, Some(&base), None).await.err().unwrap();
        assert!(err.contains("504"), "{err}");
        let (port, _) = serve_seq(vec![("504 Gateway Timeout", ""); 3]);
        let base = format!("http://127.0.0.1:{port}");
        assert!(search_shelf(Some(&path), "qwen", "gguf", "trending", None, Some(&base), None).await.is_err());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[tokio::test]
    async fn the_music_shelf_keeps_its_official_packages_when_hf_cannot_list() {
        let (port, _) = serve_seq(vec![("500 Internal Server Error", ""); 3]);
        let base = format!("http://127.0.0.1:{port}");
        let shelf = search_shelf(None, "", "gguf", "downloads", None, Some(&base), Some("music")).await.unwrap();
        assert_eq!(shelf.hits.len(), AUDIOCPP_MUSIC_PACKAGES.len());
        assert!(shelf.error.is_some() && shelf.cached_at.is_none());
    }

    #[tokio::test]
    async fn normal_path_streams_plain_http() {
        let payload: Vec<u8> = b"GGUF"
            .iter()
            .copied()
            .chain((0..50_000u32).flat_map(|i| i.to_le_bytes()))
            .collect();
        let port = serve_once("200 OK", payload.clone());
        let root = fresh_root("ok");
        let (ch, events) = test_channel();
        let cancel = AtomicBool::new(false);
        download_inner(&root, &root.join("models"), &format!("http://127.0.0.1:{port}/f.gguf"), "f.gguf", None, None, &ch, &cancel)
            .await
            .unwrap();
        let dest = root.join("models").join("f.gguf");
        assert_eq!(std::fs::read(&dest).unwrap(), payload);
        assert!(!dest.with_extension("gguf.part").exists());
        let evs = events.lock().unwrap();
        assert!(evs.iter().any(|e| e.contains("\"done\"")), "no Done event: {evs:?}");
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// A repo on a server that hangs up half way through `cut`, and is gone
    /// from then on. What it was asked for is kept.
    fn serve_repo(files: Vec<(&'static str, Vec<u8>)>, cut: Option<&'static str>) -> (String, Arc<Mutex<Vec<String>>>) {
        use std::io::{Read, Write};
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", l.local_addr().unwrap());
        let asked = Arc::new(Mutex::new(Vec::new()));
        let seen = asked.clone();
        std::thread::spawn(move || {
            for s in l.incoming() {
                let Ok(mut s) = s else { return };
                let mut buf = Vec::new();
                let mut b = [0u8; 2048];
                while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
                    match s.read(&mut b) {
                        Ok(n) if n > 0 => buf.extend_from_slice(&b[..n]),
                        _ => break,
                    }
                }
                let head = String::from_utf8_lossy(&buf).to_string();
                let path = head.split_whitespace().nth(1).unwrap_or("").to_string();
                let from: usize = head
                    .lines()
                    .find_map(|l| l.to_lowercase().strip_prefix("range: bytes=").and_then(|r| r.trim_end_matches('-').parse().ok()))
                    .unwrap_or(0);
                if path.contains("/tree/") {
                    let list: Vec<_> = files.iter().map(|(p, b)| serde_json::json!({"path": p, "size": b.len(), "oid": format!("id-{p}-{}", b.len())})).collect();
                    let body = serde_json::to_vec(&list).unwrap();
                    let _ = s.write_all(format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len()).as_bytes());
                    let _ = s.write_all(&body);
                    continue;
                }
                let Some((name, body)) = files.iter().find(|(p, _)| path.contains(&format!("/main/{p}?"))) else { continue };
                // Asked what the file is, as the Hub answers that.
                if head.starts_with("HEAD ") {
                    use sha2::Digest;
                    let sha = sha2::Sha256::digest(body).iter().map(|b| format!("{b:02x}")).collect::<String>();
                    let _ = s.write_all(
                        format!("HTTP/1.1 302 Found\r\nx-linked-etag: \"{sha}\"\r\nx-linked-size: {}\r\nconnection: close\r\n\r\n", body.len()).as_bytes(),
                    );
                    continue;
                }
                seen.lock().unwrap().push(format!("{name}@{from}"));
                let span = if from > 0 { format!("content-range: bytes {from}-{}/{}\r\n", body.len() - 1, body.len()) } else { String::new() };
                let status = if from > 0 { "206 Partial Content" } else { "200 OK" };
                let out = &body[from..];
                let _ = s.write_all(
                    format!("HTTP/1.1 {status}\r\n{span}etag: \"{name}\"\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", out.len()).as_bytes(),
                );
                if cut == Some(*name) {
                    let _ = s.write_all(&out[..out.len() / 2]);
                    return;
                }
                let _ = s.write_all(out);
            }
        });
        (base, asked)
    }

    /// Two builds of one vision model, downloaded at once: their encoder is
    /// one file, asked for once, and whole.
    #[tokio::test]
    async fn two_builds_share_the_encoder_they_both_need() {
        let root = fresh_root("one-encoder");
        let models = root.join("models");
        let body: Vec<u8> = (0..900_000u32).map(|i| (i * 7 % 251) as u8).collect();
        let (base, asked) = serve_repo(vec![("mmproj-F16.gguf", body.clone())], None);
        let url = format!("{base}/me/V-GGUF/resolve/main/mmproj-F16.gguf?download=true");
        let ((one, _), (two, _)) = (test_channel(), test_channel());
        let go = AtomicBool::new(false);
        let get = |ch| {
            let (root, models, url, go) = (&root, &models, &url, &go);
            async move { download_inner(root, models, url, "mmproj-F16.gguf", Some("V"), None, &ch, go).await }
        };
        let (a, b) = tokio::join!(get(one), get(two));
        a.unwrap();
        b.unwrap();
        assert_eq!(std::fs::read(models.join("V/mmproj-F16.gguf")).unwrap(), body);
        let asked = asked.lock().unwrap().clone();
        assert_eq!(asked, ["mmproj-F16.gguf@0"]);
        assert_eq!(std::fs::read_dir(models.join("V")).unwrap().count(), 1);
        std::fs::remove_dir_all(&root).ok();
    }

    #[tokio::test]
    async fn an_mlx_folder_goes_on_from_the_file_it_broke_off_in() {
        let root = fresh_root("mlx-resume");
        let models = root.join("models");
        let shard = |seed: u8| (0..300_000u32).map(|i| (i as u8).wrapping_mul(seed)).collect::<Vec<u8>>();
        let files = || {
            vec![
                ("config.json", b"{\"model_type\": \"qwen3\"}".to_vec()),
                ("tokenizer.json", b"{}".to_vec()),
                ("model-00001-of-00002.safetensors", shard(3)),
                ("model-00002-of-00002.safetensors", [shard(5), vec![1]].concat()),
            ]
        };
        // An older copy is there, and stays in use until the new one is whole.
        let dir = models.join("Tiny-4bit");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("config.json"), "old").unwrap();
        std::fs::write(dir.join("model.safetensors"), "old").unwrap();

        let (base, _) = serve_repo(files(), Some("model-00002-of-00002.safetensors"));
        let (ch, events) = test_channel();
        let err = download_mlx_repo_inner(&root, &models, "me/Tiny-4bit".into(), Some(base), None, ch).await.unwrap_err();
        assert!(err.contains("还在") || err.contains("is kept"), "{err}");
        assert!(events.lock().unwrap().iter().any(|e| e.contains("waiting")));
        assert_eq!(std::fs::read_to_string(dir.join("config.json")).unwrap(), "old");
        let listed: Vec<String> = crate::commands::list_models_in(vec![models.clone()]).into_iter().map(|m| m.name).collect();
        assert!(listed.iter().all(|n| n == "Tiny-4bit"), "{listed:?}");

        let (base, asked) = serve_repo(files(), None);
        let (ch, events) = test_channel();
        let got = download_mlx_repo_inner(&root, &models, "me/Tiny-4bit".into(), Some(base), None, ch).await.unwrap();
        assert_eq!(got, dir.to_string_lossy());
        let asked = asked.lock().unwrap();
        assert_eq!(asked.len(), 1, "only the shard it broke off in: {asked:?}");
        assert!(asked[0].starts_with("model-00002-of-00002.safetensors@") && !asked[0].ends_with("@0"), "{asked:?}");
        let first = events.lock().unwrap()[0].clone();
        assert!(first.contains("300025") || first.contains("30002"), "shows what is here from the first: {first}");
        for (name, body) in files() {
            assert_eq!(std::fs::read(dir.join(name)).unwrap(), body, "{name}");
        }
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 4, "nothing of the old copy, nothing beside the new");
        assert_eq!(std::fs::read_dir(&models).unwrap().count(), 1);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[tokio::test]
    async fn non_hf_403_reports_plain_error() {
        let port = serve_once("403 Forbidden", Vec::new());
        let root = fresh_root("403");
        let (ch, _events) = test_channel();
        let cancel = AtomicBool::new(false);
        let err = download_inner(&root, &root.join("models"), &format!("http://127.0.0.1:{port}/f.gguf"), "f.gguf", None, None, &ch, &cancel)
            .await
            .unwrap_err();
        assert!(err.contains("403"), "unexpected error: {err}");
        std::fs::remove_dir_all(&root).unwrap();
    }

    // -----------------------------------------------------------------------
    // real-network e2e (`cargo test download_e2e -- --ignored`)
    //
    // On CDN-blocked networks (cas-bridge 403) these exercise the xet
    // fallback end to end; on open networks the first one exercises the
    // plain reqwest path against real HF. Downloads ~25 MB.
    // -----------------------------------------------------------------------

    const E2E_REPO: &str = "second-state/All-MiniLM-L6-v2-Embedding-GGUF";
    const E2E_FILE: &str = "all-MiniLM-L6-v2-Q4_0.gguf";

    fn assert_gguf(path: &std::path::Path) {
        let bytes = std::fs::read(path).unwrap();
        assert!(bytes.len() > 1_000_000, "file too small: {} bytes", bytes.len());
        assert_eq!(&bytes[..4], b"GGUF", "not a GGUF file");
    }

    #[tokio::test]
    #[ignore]
    async fn download_e2e_model_command_path() {
        let root = fresh_root("e2e-cmd");
        let (ch, events) = test_channel();
        let cancel = AtomicBool::new(false);
        let url = format!("https://huggingface.co/{E2E_REPO}/resolve/main/{E2E_FILE}?download=true");
        download_inner(&root, &root.join("models"), &url, E2E_FILE, Some("MiniLM"), None, &ch, &cancel)
            .await
            .unwrap();
        assert_gguf(&root.join("models").join("MiniLM").join(E2E_FILE));
        let evs = events.lock().unwrap();
        assert!(evs.iter().any(|e| e.contains("\"progress\"")), "no progress events");
        assert!(evs.iter().any(|e| e.contains("\"done\"")), "no Done event");
        // xet tmp dir (if the fallback ran) cleaned up
        let leftovers = std::fs::read_dir(root.join("xet-tmp")).map(|d| d.count()).unwrap_or(0);
        assert_eq!(leftovers, 0, "xet-tmp not cleaned");
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// The real CDN goes on from where a download was left, and is not asked
    /// for a file that is here already.
    #[tokio::test]
    #[ignore]
    async fn download_e2e_goes_on_and_knows_what_it_has() {
        let root = fresh_root("e2e-resume");
        let models = root.join("models");
        let url = format!("https://huggingface.co/{E2E_REPO}/resolve/main/{E2E_FILE}?download=true");
        // Left at the first few hundred kilobytes, as an app that quit leaves it.
        let cancel = AtomicBool::new(false);
        let client = crate::http::download_client(UA).unwrap();
        std::fs::create_dir_all(&models).unwrap();
        let dest = models.join(E2E_FILE);
        let some = AtomicBool::new(false);
        let mut say = |s: crate::fetch::Said| {
            if let crate::fetch::Said::At { done, .. } = s {
                some.fetch_or(done > 0, Ordering::SeqCst);
            }
        };
        tokio::select! {
            r = crate::fetch::fetch(&client, &url, &dest, &cancel, &mut say) => panic!("too quick to cut short: {r:?}"),
            _ = async { while !some.load(Ordering::SeqCst) { tokio::time::sleep(std::time::Duration::from_millis(1)).await } } => {}
        }
        let had = crate::fetch::present(&dest);
        assert!(had > 0 && !dest.exists(), "{had}");

        let (ch, events) = test_channel();
        download_inner(&root, &models, &url, E2E_FILE, None, None, &ch, &cancel).await.unwrap();
        let first = events.lock().unwrap()[0].clone();
        assert!(first.contains(&format!("\"downloaded\":{had}")), "{first} from {had}");
        let whole = std::fs::read(&dest).unwrap();
        assert_gguf(&dest);

        // Here already: said to be done without a byte more. Changed on this
        // side, it comes again.
        let (ch, events) = test_channel();
        download_inner(&root, &models, &url, E2E_FILE, None, None, &ch, &cancel).await.unwrap();
        let evs = events.lock().unwrap().clone();
        assert_eq!(evs.len(), 2, "{evs:?}");
        assert!(evs[1].contains("\"fresh\":false"), "{evs:?}");
        let mut other = whole.clone();
        other[5000] ^= 1;
        std::fs::write(&dest, &other).unwrap();
        let (ch, _) = test_channel();
        download_inner(&root, &models, &url, E2E_FILE, None, None, &ch, &cancel).await.unwrap();
        assert!(std::fs::read(&dest).unwrap() == whole, "the changed copy was kept");
        assert_eq!(std::fs::read_dir(&models).unwrap().count(), 1);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[tokio::test]
    #[ignore]
    async fn download_e2e_xet_fallback_direct() {
        let root = fresh_root("e2e-xet");
        let dest = root.join(E2E_FILE);
        let seen = Arc::new(AtomicBool::new(false));
        let seen2 = seen.clone();
        xet_fallback_download(
            E2E_REPO,
            "main",
            E2E_FILE,
            &dest,
            &root,
            move |downloaded, total| {
                if downloaded > 0 && total > 0 {
                    seen2.store(true, Ordering::SeqCst);
                }
            },
            &AtomicBool::new(false),
        )
        .await
        .unwrap();
        assert_gguf(&dest);
        assert!(seen.load(Ordering::SeqCst), "no progress callbacks fired");
        // throwaway snapshot dir removed after the rename
        let leftovers = std::fs::read_dir(root.join("xet-tmp")).map(|d| d.count()).unwrap_or(0);
        assert_eq!(leftovers, 0, "xet-tmp not cleaned");
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// Mixed-path check on CDN-blocked networks: the small JSON/merges files
    /// are served by hf.co directly (plain path) while the ~76 MB safetensors
    /// shard 403s and must arrive via the per-file xet fallback.
    #[tokio::test]
    #[ignore]
    async fn download_e2e_mlx_repo_mixed_paths() {
        let root = fresh_root("e2e-mlx");
        let (ch, events) = test_channel();
        let dir = download_mlx_repo_inner(&root, &root.join("models"), "mlx-community/SmolLM-135M-Instruct-4bit".into(), None, None, ch)
            .await
            .unwrap();
        let dir = std::path::PathBuf::from(dir);
        assert!(dir.join("config.json").is_file());
        let shard = std::fs::metadata(dir.join("model.safetensors")).unwrap();
        assert!(shard.len() > 70_000_000, "shard too small: {}", shard.len());
        let evs = events.lock().unwrap();
        assert!(evs.iter().any(|e| e.contains("\"done\"")), "no Done event");
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[tokio::test]
    #[ignore]
    async fn download_e2e_xet_fallback_cancel() {
        let root = fresh_root("e2e-cancel");
        let dest = root.join(E2E_FILE);
        // Pre-set flag: the poll loop must abort the snapshot at its first tick.
        let cancel = AtomicBool::new(true);
        let err = xet_fallback_download(E2E_REPO, "main", E2E_FILE, &dest, &root, |_, _| {}, &cancel)
            .await
            .unwrap_err();
        assert_eq!(err, CANCELLED);
        assert!(!dest.exists(), "cancelled download left a file behind");
        std::fs::remove_dir_all(&root).unwrap();
    }
}

/// Live-network store e2e:
///   cargo test --lib store_e2e -- --ignored --nocapture
#[cfg(test)]
mod store_e2e {
    use super::*;

    /// The MLX image shelf lists mflux saves, and the detail pane knows
    /// before a download whether the engine runs one.
    #[tokio::test]
    #[ignore]
    async fn mlx_image_shelf_and_precheck() {
        let hits = search_shelf(None, "", "mlx", "downloads", Some(30), None, Some("image"))
            .await
            .expect("mlx image search")
            .hits;
        assert!(!hits.is_empty(), "empty mlx image shelf");
        assert!(hits.iter().all(|h| h.image));
        eprintln!("shelf: {:?}", hits.iter().map(|h| h.id.clone()).collect::<Vec<_>>());
        let q = search_shelf(None, "qwen-image", "mlx", "downloads", Some(30), None, Some("image"))
            .await
            .expect("mlx image query")
            .hits;
        assert!(q.iter().any(|h| h.id == "mlx-community/Qwen-Image-2512-4bit"), "{:?}", q.iter().map(|h| &h.id).collect::<Vec<_>>());

        let z = hf_model_detail("deepsweet/Z-Image-Turbo-6B-MLX-Q4".into(), "mlx".into(), None).await.expect("z detail");
        assert_eq!(z.format, "mlx");
        assert!(z.image && z.unsupported.is_none(), "{:?}", z.unsupported);
        let f = hf_model_detail("AITRADER/FLUX1-schnell-mlx-4bit".into(), "mlx".into(), None).await.expect("flux detail");
        assert!(f.image && f.unsupported.is_none(), "{:?}", f.unsupported);
        let old = hf_model_detail("filipstrand/FLUX.1-Krea-dev-mflux-4bit".into(), "mlx".into(), None).await.expect("early save");
        assert!(old.image && old.unsupported.is_none(), "{:?}", old.unsupported);
        let e = hf_model_detail("fcreait/Qwen-Image-Edit-mflux".into(), "mlx".into(), None).await.err().expect("per-quant subfolders");
        assert!(e.contains("mflux"), "{e}");
        let k = hf_model_detail("Runpod/FLUX.2-klein-4B-mflux-4bit".into(), "mlx".into(), None).await.expect("klein detail");
        assert!(k.image && k.unsupported.is_some(), "FLUX.2 klein passed the precheck");
        eprintln!("klein: {}", k.unsupported.unwrap());
    }

    #[tokio::test]
    #[ignore]
    async fn search_and_detail_both_formats() {
        // GGUF search
        let hits = search_shelf(None, "qwen", "gguf", "downloads", Some(10), None, None)
            .await
            .expect("gguf search")
            .hits;
        assert!(!hits.is_empty(), "no gguf hits");
        assert!(hits.iter().all(|h| h.id.contains('/')));
        eprintln!("gguf top: {} (↓{})", hits[0].id, hits[0].downloads);

        // GGUF detail on a known-stable repo
        let d = hf_model_detail("Qwen/Qwen3-0.6B-GGUF".into(), "gguf".into(), None)
            .await
            .expect("gguf detail");
        assert_eq!(d.format, "gguf");
        assert!(!d.quants.is_empty(), "no quants parsed");
        assert!(d.quants.iter().any(|q| q.label.starts_with('Q')), "no Q-quants: {:?}",
            d.quants.iter().map(|q| q.label.clone()).collect::<Vec<_>>());
        assert!(d.quants.iter().all(|q| q.size > 10_000_000), "sizes look wrong");
        assert!(!d.readme.is_empty(), "readme empty");
        eprintln!("quants: {:?}", d.quants.iter().map(|q| (q.label.clone(), q.size / 1_000_000)).collect::<Vec<_>>());

        // MLX search + detail (auto-detected as single-quant repo)
        let hits = search_shelf(None, "qwen", "mlx", "trending", Some(10), None, None)
            .await
            .expect("mlx search")
            .hits;
        assert!(!hits.is_empty(), "no mlx hits");
        let d = hf_model_detail("mlx-community/Qwen3-0.6B-4bit".into(), "mlx".into(), None)
            .await
            .expect("mlx detail");
        assert_eq!(d.format, "mlx");
        assert_eq!(d.quants.len(), 1);
        assert_eq!(d.quants[0].label, "4BIT");
        assert!(d.quants[0].size > 100_000_000);
        eprintln!("mlx quant: {} {}MB", d.quants[0].label, d.quants[0].size / 1_000_000);

        // Vision repo carries an mmproj
        let d = hf_model_detail("Qwen/Qwen3.5-35B-A3B-GGUF".into(), "gguf".into(), None).await;
        if let Ok(d) = d {
            eprintln!("vision repo: vision={} mmproj={:?}", d.vision, d.mmproj);
        }
    }

    /// The store reads the family off the file on Hugging Face, for the
    /// shelf's popular image models — fine-tunes under names of their own
    /// among them. Network: `cargo test --lib reads_the_family -- --ignored`.
    #[tokio::test]
    #[ignore]
    async fn the_store_reads_the_family_off_the_file() {
        let client = crate::http::client(UA, std::time::Duration::from_secs(30)).unwrap();
        let base = hf_base(None);
        let cases = [
            ("unsloth/Qwen-Image-2.1-Turbo-GGUF", "qwen-image-2.1-turbo-Q3_K_M.gguf", "qwen-image-2.1-turbo"),
            ("unsloth/Qwen-Image-Edit-2511-GGUF", "qwen-image-edit-2511-Q3_K_M.gguf", "qwen-image-edit"),
            ("unsloth/flux-3-image-klein-GGUF", "flux-3-image-klein-Q3_K_M.gguf", "flux3-klein"),
            ("leejet/flux-3-image-klein-GGUF", "flux3-image-klein-Q2_K.gguf", "flux3-klein"),
            ("unsloth/MiniMax-H3-Image-GGUF", "minimax_h3_image_pruned-Q2_K.gguf", "minimax-h3-image"),
            ("Abiray/MiniMax-H3-Image-GGUF", "MiniMax-H3-Image-Pruned-Q2_K.gguf", "minimax-h3-image"),
            ("AtomicChat/P-H3-Image-GGUF", "P-H3-Image-AD-Q3_K.gguf", "p-h3-image"),
            ("unsloth/MOSS-Image-SFT-GGUF", "MOSS-Image-SFT-Q4_K_M.gguf", "moss-image"),
            ("vantagewithai/Krea-2-Turbo-GGUF", "krea2_turbo-Q3_K_M.gguf", "krea2-turbo"),
            ("unsloth/ERNIE-Image-Turbo-GGUF", "ernie-image-turbo-Q3_K_M.gguf", "ernie-image-turbo"),
            ("vanes430/Anima-Turbo-V1.1-GGUF", "anima-turbo-v1.1-Q3_K_M.gguf", "anima"),
            ("unsloth/FLUX.2-dev-GGUF", "flux2-dev-Q3_K_M.gguf", "flux2-dev"),
            ("leejet/Ovis-Image-7B-GGUF", "ovis_image-Q4_0.gguf", "ovis-image"),
            ("vantagewithai/LongCat-Image-GGUF", "comfy/LongCat-Image-Q3_K_M.gguf", "longcat-image"),
            ("webmp3/Sakura-Iris-3B-Uncensored-GGUF", "Sakura-Iris-3B-Q4_K_M-3.14GiB.gguf", "iris"),
            ("silveroxides/Chroma1-Radiance-GGUF", "Chroma1-Radiance-v0.4/Chroma1-Radiance-v0.4-Q8_0.gguf", "chroma-radiance"),
            ("second-state/stable-diffusion-3.5-large-GGUF", "sd3.5_large-Q4_0.gguf", "sd3"),
            ("unsloth/Z-Image-Turbo-GGUF", "z-image-turbo-Q3_K_M.gguf", "z-image-turbo"),
            ("city96/FLUX.1-dev-gguf", "flux1-dev-Q2_K.gguf", "flux-dev"),
            ("unsloth/FLUX.2-klein-9B-GGUF", "flux-2-klein-9b-Q3_K_M.gguf", "flux2-klein-9b"),
            ("off-grid-ai/dreamshaper-xl-v2-turbo-GGUF", "dreamshaper-xl-v2-turbo-Q4_K.gguf", "sdxl"),
            ("molbal/fibo-2.0-GGUF", "fibo2-dev-Q4_K_M.gguf", "fibo2-dev"),
        ];
        let mut bad = Vec::new();
        for (repo, file, want) in cases {
            let got = remote_image_family(&client, &base, repo, file).await;
            let id = got.map(|(f, _)| f.id).unwrap_or("(unread)");
            eprintln!("{repo} :: {file} -> {id} vae_inside={:?}", got.map(|g| g.1));
            if id != want {
                bad.push(format!("{repo}: {id} != {want}"));
            }
        }
        assert!(bad.is_empty(), "{bad:#?}");
    }
}
