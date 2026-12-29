//! Runtime packs: the engines models run on, updated apart from the app.
//!
//! A new model architecture lands in llama.cpp, stable-diffusion.cpp or
//! audio.cpp weeks before a Chaty release carries it (issue #27: LFM3 would
//! not load until one did). The engines that run as their own processes —
//! chaty-sd, chaty-audio, chaty-mlx — speak a small JSON protocol, so a newer
//! build of one can stand in for the bundled one with nothing else changed.
//!
//! Packs are published by CI as a rolling `runtimes` release on GitHub: a
//! signed index (`runtimes.json` + `runtimes.json.sig`, Ed25519, the public
//! key below) naming one zip per engine and platform with its SHA-256. A pack
//! is used only when its protocol is the one this app speaks; the bundled
//! engine is always kept, a pack that fails to start is set aside and the
//! bundled one takes over, and the user can go back to it at any time.
//! Updates are by hand (a button) or, when the user turns it on, automatic.
//!
//! llama.cpp is in-process and is updated with the app until it, too, runs as
//! its own process.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use tauri::ipc::Channel;
use tauri::Emitter;

const UA: &str = "Chaty-Runtimes";
const INDEX_URL: &str = "https://github.com/Fangyuan025/Chaty/releases/download/runtimes/runtimes.json";
/// The key CI signs the index with (`tools/runtime-sign`), raw Ed25519, base64.
const INDEX_PUBKEY: &str = "d+GUC9VDQCppjsa+H+bE+r7Aq4d78w5nsHNfP4QSJI4=";
/// How often automatic updates look for newer engines while the app runs.
const AUTO_EVERY_SECS: u64 = 3600;

#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Engine {
    Llama,
    Sd,
    Audio,
    Mlx,
}

/// What the app was built with, kept equal to the build pins by a test.
pub struct Bundled {
    pub upstream: &'static str,
    pub rev: &'static str,
    /// The upstream commit's date — what "newer" is measured by.
    pub date: &'static str,
}

impl Engine {
    pub const ALL: [Engine; 4] = [Engine::Llama, Engine::Sd, Engine::Audio, Engine::Mlx];

    pub fn id(self) -> &'static str {
        match self {
            Engine::Llama => "llama",
            Engine::Sd => "sd",
            Engine::Audio => "audio",
            Engine::Mlx => "mlx",
        }
    }

    fn from_id(id: &str) -> Option<Engine> {
        Engine::ALL.into_iter().find(|e| e.id() == id)
    }

    /// Runs as its own process, so a pack can stand in for the bundled one.
    /// Every engine does now (llama.cpp since it moved into chaty-llama); kept
    /// for an engine that some day cannot.
    pub fn swappable(self) -> bool {
        true
    }

    /// The sidecar protocol this app speaks with the engine. A pack built for
    /// another is never used; bump with any change an older binary would
    /// misread.
    pub fn protocol(self) -> &'static str {
        "1"
    }

    fn exe(self) -> &'static str {
        match (self, cfg!(windows)) {
            (Engine::Sd, true) => "chaty-sd.exe",
            (Engine::Sd, false) => "chaty-sd",
            (Engine::Audio, true) => "chaty-audio.exe",
            (Engine::Audio, false) => "chaty-audio",
            (Engine::Mlx, _) => "chaty-mlx",
            (Engine::Llama, true) => "chaty-llama.exe",
            (Engine::Llama, false) => "chaty-llama",
        }
    }

    /// Present on this machine at all (MLX is Apple Silicon only).
    fn here(self) -> bool {
        !matches!(self, Engine::Mlx) || cfg!(all(target_os = "macos", target_arch = "aarch64"))
    }

    pub fn bundled(self) -> Bundled {
        match self {
            Engine::Llama => Bundled { upstream: "ggml-org/llama.cpp", rev: "a902b6a890a9cbbe706046171c6a4c495ee26b84", date: "2026-12-19T17:11:14Z" },
            Engine::Sd => Bundled { upstream: "leejet/stable-diffusion.cpp", rev: "532d2c15c430a785a712b2d94281f04e733008a4", date: "2026-11-15T10:33:53Z" },
            Engine::Audio => Bundled { upstream: "0xShug0/audio.cpp", rev: "853657577f91bbee946dce8b5111be0ddd8cbe66", date: "2026-11-28T23:15:49Z" },
            Engine::Mlx => Bundled { upstream: "ml-explore/mlx-swift-lm", rev: "6759555f2bd8f18c242102d73d149efde9f2f2e0", date: "2026-11-20T03:26:22Z" },
        }
    }
}

/// This build's platform, as packs are named for it.
fn platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos-arm64"
    } else if cfg!(windows) {
        "windows-x64"
    } else {
        "linux-x64"
    }
}

/// One pack in the index.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Pack {
    pub engine: Engine,
    pub version: String,
    pub platform: String,
    pub protocol: String,
    /// The app version whose wrapper the pack carries (the release it was
    /// built from).
    #[serde(default)]
    pub min_app: String,
    /// The commit of Chaty that wrapper was built from: the release tag's.
    /// Absent in packs from before v2.4.0.
    #[serde(default)]
    pub source: String,
    pub upstream: String,
    pub rev: String,
    pub date: String,
    pub url: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Index {
    #[serde(default)]
    packs: Vec<Pack>,
}

/// What the user chose, kept beside the packs.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct State {
    #[serde(default)]
    auto_update: bool,
    /// engine id → the pack version in use (absent: the bundled engine).
    #[serde(default)]
    active: BTreeMap<String, String>,
    /// Packs that failed to start, never offered again: `engine:version@source`
    /// (see `broken_key`), or `engine:version` as kept before a pack's source
    /// was part of it.
    #[serde(default)]
    broken: BTreeSet<String>,
    /// `engine:version` of packs the user went back from: offered by hand
    /// still, but never put back by an automatic update.
    #[serde(default)]
    declined: BTreeSet<String>,
    #[serde(default)]
    last_check: u64,
}

fn root() -> PathBuf {
    crate::errlog::chaty_data_dir().join("runtimes")
}

/// How a pack that failed is remembered: its engine, its version and the build
/// of Chaty it was made from. The version names the engine's upstream only, so
/// a release re-cut whose fix is in Chaty's own code builds a pack of the same
/// name — a different program, perhaps without the fault the first one had
/// (2.4.7's llama.cpp pack aborted on letting go of an MTP head, and so did the
/// bundled engine the app went back to; the re-cut's pack has the fix and the
/// same name). Remembered by name alone, it would never be offered.
fn broken_key(e: Engine, version: &str, source: &str) -> String {
    if source.is_empty() {
        format!("{}:{version}", e.id())
    } else {
        format!("{}:{version}@{source}", e.id())
    }
}

/// Was this pack set aside? A name kept without a source matches only a pack
/// without one: a pack from another build was not the one that failed.
fn is_broken(broken: &BTreeSet<String>, e: Engine, version: &str, source: &str) -> bool {
    broken.contains(&broken_key(e, version, source))
}

fn pack_dir(e: Engine, version: &str) -> PathBuf {
    root().join(e.id()).join(version)
}

fn load_state() -> State {
    std::fs::read_to_string(root().join("state.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_state(s: &State) {
    let _ = std::fs::create_dir_all(root());
    if let Ok(j) = serde_json::to_string_pretty(s) {
        let _ = std::fs::write(root().join("state.json"), j);
    }
}

fn cached_index() -> Index {
    std::fs::read_to_string(root().join("index.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// This app's version and, in a release build, the commit it was built from.
const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
const APP_BUILD: Option<&str> = option_env!("CHATY_BUILD");

/// Was this pack built for this app — its wrapper this release's own?
///
/// A pack is the engine *and* Chaty's code around it; for llama.cpp that is
/// all of chaty-llama — loading a model, the context it opens with,
/// generating. One built from an older release swaps that code back for the
/// older one, every fix since gone, and nothing in the protocol shows it: a
/// fix does not change the protocol. v2.4.0's automatic context never ran for
/// anyone with automatic updates on — their llama.cpp pack was built from
/// v2.3.9, which opened every model at 8192. So a pack is used only when it
/// was built from this release, and in a release build from this very build
/// of it (a release re-cut moves its tag); otherwise the bundled engine runs,
/// which is always this build's own.
fn built_for_this_app(p: &Pack) -> bool {
    built_for(p, APP_VERSION, APP_BUILD)
}

fn built_for(p: &Pack, version: &str, build: Option<&str>) -> bool {
    p.min_app == version && build.is_none_or(|b| p.source == b)
}

/// Is version `a` newer than `b` ("2.4.10" > "2.4.9")?
fn version_newer(a: &str, b: &str) -> bool {
    let key = |v: &str| -> Vec<u64> {
        v.split(|c: char| !c.is_ascii_digit()).filter(|s| !s.is_empty()).map(|s| s.parse().unwrap_or(0)).collect()
    };
    key(a) > key(b)
}

/// The engine binary to start: the pack in use when there is a sound one,
/// else None — the bundled engine.
pub fn active_binary(e: Engine) -> Option<PathBuf> {
    active_pack(e).map(|(dir, _)| dir.join(e.exe()))
}

/// The pack in use and its manifest, when it can run here: not set aside,
/// speaking this app's protocol, built for this app (see
/// `built_for_this_app`), and newer than the engine the app came with (an app
/// update can bring a newer one than the pack chosen before it).
fn active_pack(e: Engine) -> Option<(PathBuf, Pack)> {
    if !e.swappable() {
        return None;
    }
    let state = load_state();
    let version = state.active.get(e.id())?;
    let dir = pack_dir(e, version);
    let manifest: Pack = serde_json::from_str(&std::fs::read_to_string(dir.join("manifest.json")).ok()?).ok()?;
    if is_broken(&state.broken, e, version, &manifest.source) {
        return None;
    }
    if manifest.protocol != e.protocol() || manifest.date.as_str() <= e.bundled().date || !built_for_this_app(&manifest) {
        return None;
    }
    dir.join(e.exe()).is_file().then_some((dir, manifest))
}

/// A pack that would not start: set aside for good, and the bundled engine
/// used from now on. The caller tries again with it.
pub fn set_aside(e: Engine, why: &str) {
    let mut state = load_state();
    if let Some(version) = state.active.remove(e.id()) {
        crate::errlog::append_error(
            "runtime-pack",
            &trf!(
                "{} 运行时包 {version} 启动失败,已改回自带版本:{why}",
                "the {} runtime pack {version} failed to start; back on the bundled engine: {why}",
                e.id()
            ),
        );
        let source = std::fs::read_to_string(pack_dir(e, &version).join("manifest.json"))
            .ok()
            .and_then(|j| serde_json::from_str::<Pack>(&j).ok())
            .map(|m| m.source)
            .unwrap_or_default();
        state.broken.insert(broken_key(e, &version, &source));
        save_state(&state);
    }
}

/// The test override a sidecar honours (`CHATY_SD_SIDECAR` …); with it set, no
/// pack is used.
fn override_var(e: Engine) -> &'static str {
    match e {
        Engine::Sd => "CHATY_SD_SIDECAR",
        Engine::Audio => "CHATY_AUDIO_SIDECAR",
        Engine::Mlx => "CHATY_MLX_SIDECAR",
        Engine::Llama => "CHATY_LLAMA_SIDECAR",
    }
}

/// An engine that started, read the model and does not know its architecture.
/// From a pack that is no fault of the pack: one built on a newer upstream
/// leaves out a carried architecture that no longer applies to it, and the
/// bundled engine, which carries it, runs that model.
#[derive(Debug)]
pub struct UnknownArchitecture {
    pub arch: String,
    pub message: String,
}

impl std::fmt::Display for UnknownArchitecture {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for UnknownArchitecture {}

/// Whether a pack's failed start, which the bundled engine then managed, puts
/// the pack at fault. A model whose architecture the pack does not know is
/// the bundled engine's to run, this time; the pack stays for the rest.
fn pack_at_fault(with_pack: &anyhow::Error) -> bool {
    !with_pack.chain().any(|c| c.is::<UnknownArchitecture>())
}

/// Start engine `e` with its pack when one is in use, else with `bundled`.
/// When the pack's start fails and the bundled engine's then succeeds, the
/// pack was at fault: it is set aside for good — unless it only did not know
/// the model's architecture (`UnknownArchitecture`), which the bundled engine
/// carries. When both fail, the model was — the pack stays, and its error is
/// the one returned: it is the newer engine's word on the model. The older
/// one's said "this llama.cpp does not know the architecture" of a model the
/// pack knew and could not yet load (an Inkling 2 Mini in a layout llama.cpp
/// had not settled on).
pub fn start_with<T>(
    e: Engine,
    bundled: Option<PathBuf>,
    missing: impl Fn() -> anyhow::Error,
    start: impl Fn(&Path) -> anyhow::Result<T>,
) -> anyhow::Result<T> {
    let pack = if std::env::var_os(override_var(e)).is_some() { None } else { active_binary(e) };
    let Some(pack) = pack else {
        return start(&bundled.ok_or_else(&missing)?);
    };
    match start(&pack) {
        Ok(t) => Ok(t),
        // Cancelled by the user: the pack is not at fault, and nothing else
        // is to be tried.
        Err(with_pack) if crate::inference::load_cancelled() => Err(with_pack),
        Err(with_pack) => {
            let Some(bundled) = bundled else { return Err(with_pack) };
            match start(&bundled) {
                Ok(t) => {
                    if pack_at_fault(&with_pack) {
                        set_aside(e, &format!("{with_pack:#}"));
                    } else {
                        eprintln!("[runtimes] the {} pack does not know this model; the bundled engine runs it: {with_pack:#}", e.id());
                    }
                    Ok(t)
                }
                Err(_) => Err(with_pack),
            }
        }
    }
}

/// The newest pack in `index` this app can use for `e` on this platform, when
/// it is newer than the engine the app came with.
fn best_pack<'a>(index: &'a Index, e: Engine, broken: &BTreeSet<String>) -> Option<&'a Pack> {
    index
        .packs
        .iter()
        .filter(|p| p.engine == e && p.platform == platform() && p.protocol == e.protocol())
        .filter(|p| built_for_this_app(p))
        .filter(|p| p.date.as_str() > e.bundled().date)
        .filter(|p| !is_broken(broken, e, &p.version, &p.source))
        .max_by(|a, b| (a.date.as_str(), a.version.as_str()).cmp(&(b.date.as_str(), b.version.as_str())))
}

/// A newer pack exists, but for a protocol this app does not speak or built
/// for a newer release: the user needs a newer Chaty to use it.
fn newer_needs_app(index: &Index, e: Engine, current_date: &str) -> Option<String> {
    index
        .packs
        .iter()
        .filter(|p| p.engine == e && p.platform == platform())
        .filter(|p| p.protocol != e.protocol() || version_newer(&p.min_app, APP_VERSION))
        .filter(|p| p.date.as_str() > current_date)
        .map(|p| p.min_app.clone())
        .max()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStatus {
    pub engine: Engine,
    pub swappable: bool,
    /// The engine in use: "bundled", or a pack's version.
    pub active: String,
    pub upstream: String,
    pub rev: String,
    pub date: String,
    /// A newer pack this app can use, when there is one.
    pub update: Option<Pack>,
    /// A newer engine that needs a newer Chaty (its version), when there is one.
    pub needs_app: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimesInfo {
    pub auto_update: bool,
    /// Unix seconds of the last check, 0 when never.
    pub last_check: u64,
    pub runtimes: Vec<RuntimeStatus>,
}

fn info() -> RuntimesInfo {
    let state = load_state();
    let index = cached_index();
    let runtimes = Engine::ALL
        .into_iter()
        .filter(|e| e.here())
        .map(|e| {
            let b = e.bundled();
            let pack = active_pack(e).map(|(_, p)| p);
            let (active, upstream, rev, date) = match &pack {
                Some(p) => (p.version.clone(), p.upstream.clone(), p.rev.clone(), p.date.clone()),
                None => ("bundled".to_string(), b.upstream.to_string(), b.rev.to_string(), b.date.to_string()),
            };
            let update = e
                .swappable()
                .then(|| best_pack(&index, e, &state.broken))
                .flatten()
                .filter(|p| p.date.as_str() > date.as_str())
                .cloned();
            let needs_app = newer_needs_app(&index, e, &date);
            RuntimeStatus { engine: e, swappable: e.swappable(), active, upstream, rev, date, update, needs_app }
        })
        .collect();
    RuntimesInfo { auto_update: state.auto_update, last_check: state.last_check, runtimes }
}

/// Is `sig` (base64) a signature of `body` by `pubkey` (base64)?
fn signed_by(pubkey: &str, body: &[u8], sig: &str) -> bool {
    use base64::Engine as _;
    let b64 = base64::engine::general_purpose::STANDARD;
    let (Ok(key), Ok(sig)) = (b64.decode(pubkey.trim()), b64.decode(sig.trim())) else {
        return false;
    };
    ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, key).verify(body, &sig).is_ok()
}

/// Fetch the index and keep it if its signature holds.
async fn fetch_index() -> Result<(), String> {
    let client = crate::http::client_secs(UA, 20)?;
    let get = |url: String| {
        let client = client.clone();
        async move {
            client
                .get(url)
                .send()
                .await
                .and_then(|r| r.error_for_status())
                .map_err(|e| trf!("无法获取运行时列表:{e}", "could not fetch the runtime list: {e}"))?
                .bytes()
                .await
                .map_err(|e| trf!("无法获取运行时列表:{e}", "could not fetch the runtime list: {e}"))
        }
    };
    // CHATY_RUNTIMES_INDEX: another index, signed by the same key (testing a
    // pack before it is published).
    let url = std::env::var("CHATY_RUNTIMES_INDEX").unwrap_or_else(|_| INDEX_URL.to_string());
    let body = get(url.clone()).await?;
    let sig = get(format!("{url}.sig")).await?;
    if !signed_by(INDEX_PUBKEY, &body, &String::from_utf8_lossy(&sig)) {
        return Err(trf!(
            "运行时列表的签名对不上,已忽略这次获取的内容",
            "the runtime list's signature does not match — what was fetched was ignored"
        ));
    }
    let _: Index = serde_json::from_slice(&body).map_err(|e| trf!("运行时列表格式不对:{e}", "the runtime list is malformed: {e}"))?;
    std::fs::create_dir_all(root()).map_err(crate::agent::io_said)?;
    std::fs::write(root().join("index.json"), &body).map_err(crate::agent::io_said)?;
    let mut state = load_state();
    state.last_check = now();
    save_state(&state);
    Ok(())
}

/// Hex SHA-256 of a file.
pub(crate) fn sha256_of(path: &Path) -> Result<String, String> {
    use sha2::Digest;
    let mut f = std::fs::File::open(path).map_err(crate::agent::io_said)?;
    let mut h = sha2::Sha256::new();
    std::io::copy(&mut f, &mut h).map_err(|e| e.to_string())?;
    Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// Start `exe` and wait for its `ready` line: the pack runs here, and speaks
/// the protocol it says it does.
fn probe(e: Engine, exe: &Path) -> Result<(), String> {
    use std::io::BufRead;
    let mut cmd = std::process::Command::new(exe);
    cmd.stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null());
    crate::agent::hide_console(&mut cmd);
    let mut child = cmd.spawn().map_err(|err| trf!("新引擎无法启动:{err}", "the new engine would not start: {err}"))?;
    let stdout = child.stdout.take().ok_or("no stdout")?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for line in std::io::BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) {
                if v.get("event").is_some() {
                    let _ = tx.send(v);
                    return;
                }
            }
        }
    });
    let first = rx.recv_timeout(std::time::Duration::from_secs(20));
    let _ = child.kill();
    let _ = child.wait();
    let ev = first.map_err(|_| trf!("新引擎启动后没有应答", "the new engine started but did not answer"))?;
    if ev["event"] != "ready" {
        return Err(trf!("新引擎的应答不对:{ev}", "the new engine answered something else: {ev}"));
    }
    let spoke = ev["protocol"].as_str().unwrap_or("1");
    if spoke != e.protocol() {
        return Err(trf!(
            "新引擎的协议版本是 {spoke},这个 Chaty 需要 {}",
            "the new engine speaks protocol {spoke}; this Chaty needs {}",
            e.protocol()
        ));
    }
    Ok(())
}

/// Unpack `zip` into `dir`, every entry kept inside it.
fn unpack(zip: &Path, dir: &Path) -> Result<(), String> {
    let f = std::fs::File::open(zip).map_err(crate::agent::io_said)?;
    let mut archive = zip::ZipArchive::new(f).map_err(|e| trf!("运行时包无法解压:{e}", "the runtime pack does not unpack: {e}"))?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let Some(rel) = entry.enclosed_name() else {
            return Err(trf!("运行时包里有越界的路径", "the runtime pack holds a path outside itself"));
        };
        let out = dir.join(rel);
        if entry.is_dir() {
            std::fs::create_dir_all(&out).map_err(crate::agent::io_said)?;
            continue;
        }
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent).map_err(crate::agent::io_said)?;
        }
        let mut w = std::fs::File::create(&out).map_err(crate::agent::io_said)?;
        std::io::copy(&mut entry, &mut w).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        if let Some(mode) = entry.unix_mode() {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&out, std::fs::Permissions::from_mode(mode & 0o777));
        }
    }
    Ok(())
}

/// How far an install has got, for its row.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallProgress {
    pub downloaded: u64,
    pub total: Option<u64>,
    /// "download" | "verify" | "start"
    pub stage: &'static str,
}

/// Download, check and switch to the newest usable pack for `e`. Takes effect
/// the next time the engine starts; a running one is left alone.
async fn install(e: Engine, progress: impl Fn(InstallProgress) + Send + Sync + 'static) -> Result<Pack, String> {
    if !e.swappable() {
        return Err(trf!("这个引擎随应用一起更新", "this engine is updated with the app"));
    }
    // One install of an engine at a time — a click and an automatic pass
    // would otherwise write the same files.
    let _busy = Installing::claim(e).ok_or_else(|| trf!("这个引擎正在更新", "this engine is being updated already"))?;
    let state = load_state();
    let index = cached_index();
    let pack = best_pack(&index, e, &state.broken)
        .cloned()
        .ok_or_else(|| trf!("没有可用的新版本", "there is no newer version to install"))?;
    let dir = pack_dir(e, &pack.version);
    // Already here — the same build of it. A pack rebuilt for a newer release
    // keeps its engine's version name, so the name alone does not say so.
    let installed: Option<Pack> =
        std::fs::read_to_string(dir.join("manifest.json")).ok().and_then(|j| serde_json::from_str(&j).ok());
    if installed.is_some_and(|m| m.sha256.eq_ignore_ascii_case(&pack.sha256)) {
        let mut state = load_state();
        state.active.insert(e.id().to_string(), pack.version.clone());
        save_state(&state);
        return Ok(pack);
    }
    std::fs::create_dir_all(root().join(e.id())).map_err(|err| err.to_string())?;
    let zip = root().join(e.id()).join(format!("{}.zip.part", pack.version));
    let progress = std::sync::Arc::new(progress);
    let p = progress.clone();
    crate::http::download_to(UA, &pack.url, &zip, move |downloaded, total| {
        p(InstallProgress { downloaded, total, stage: "download" })
    })
    .await?;
    progress(InstallProgress { downloaded: pack.size, total: Some(pack.size), stage: "verify" });
    let staged = root().join(e.id()).join(format!("{}.partial", pack.version));
    let result = (|| {
        let got = sha256_of(&zip)?;
        if !got.eq_ignore_ascii_case(&pack.sha256) {
            return Err(trf!(
                "运行时包校验不通过(SHA-256 对不上),已丢弃",
                "the runtime pack failed its check (SHA-256 mismatch) and was discarded"
            ));
        }
        let _ = std::fs::remove_dir_all(&staged);
        std::fs::create_dir_all(&staged).map_err(|err| err.to_string())?;
        unpack(&zip, &staged)?;
        std::fs::write(staged.join("manifest.json"), serde_json::to_string_pretty(&pack).unwrap_or_default())
            .map_err(|err| err.to_string())?;
        Ok(())
    })();
    let _ = std::fs::remove_file(&zip);
    if let Err(err) = result {
        let _ = std::fs::remove_dir_all(&staged);
        return Err(err);
    }
    progress(InstallProgress { downloaded: pack.size, total: Some(pack.size), stage: "start" });
    let exe = staged.join(e.exe());
    let probed = tauri::async_runtime::spawn_blocking(move || probe(e, &exe))
        .await
        .map_err(|err| err.to_string())?;
    if let Err(err) = probed {
        let _ = std::fs::remove_dir_all(&staged);
        let mut state = load_state();
        state.broken.insert(broken_key(e, &pack.version, &pack.source));
        save_state(&state);
        return Err(err);
    }
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::rename(&staged, &dir).map_err(|err| err.to_string())?;
    let mut state = load_state();
    let previous = state.active.insert(e.id().to_string(), pack.version.clone());
    save_state(&state);
    prune(e, &pack.version, previous.as_deref());
    Ok(pack)
}

/// Engines with an install under way.
static INSTALLING: std::sync::Mutex<BTreeSet<Engine>> = std::sync::Mutex::new(BTreeSet::new());

struct Installing(Engine);

impl Installing {
    fn claim(e: Engine) -> Option<Self> {
        // `then`, not `then_some`: a guard made and dropped on a refused
        // claim would release the one that holds it (and lock this mutex
        // again from inside its own lock).
        let fresh = INSTALLING.lock().unwrap().insert(e);
        fresh.then(|| Self(e))
    }
}

impl Drop for Installing {
    fn drop(&mut self) {
        INSTALLING.lock().unwrap().remove(&self.0);
    }
}

/// Keep the pack in use and the one before it (a running engine may still be
/// it); remove the rest.
fn prune(e: Engine, keep: &str, previous: Option<&str>) {
    let Ok(rd) = std::fs::read_dir(root().join(e.id())) else { return };
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name != keep && Some(name.as_str()) != previous {
            let _ = std::fs::remove_dir_all(entry.path());
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

// ---- commands ------------------------------------------------------------

#[tauri::command(async)]
pub fn runtimes_info() -> RuntimesInfo {
    info()
}

/// Ask for the newest list, then say where every engine stands.
#[tauri::command]
pub async fn runtimes_check() -> Result<RuntimesInfo, String> {
    fetch_index().await?;
    Ok(info())
}

#[tauri::command]
pub async fn runtimes_update(engine: String, on_progress: Channel<InstallProgress>) -> Result<RuntimesInfo, String> {
    let e = Engine::from_id(&engine).ok_or_else(|| format!("unknown engine {engine}"))?;
    install(e, move |p| {
        let _ = on_progress.send(p);
    })
    .await?;
    Ok(info())
}

/// Back to the engine the app came with.
#[tauri::command]
pub fn runtimes_use_bundled(engine: String) -> RuntimesInfo {
    if let Some(e) = Engine::from_id(&engine) {
        let mut state = load_state();
        // Automatic updates would put this same pack back at their next
        // pass; a newer one they still bring.
        if let Some(version) = state.active.remove(e.id()) {
            state.declined.insert(format!("{}:{version}", e.id()));
        }
        save_state(&state);
    }
    info()
}

/// Turned on, it starts at once: an update already known is installed now,
/// not at the next hourly tick.
#[tauri::command]
pub fn runtimes_set_auto(app: tauri::AppHandle, on: bool) -> RuntimesInfo {
    let mut state = load_state();
    state.auto_update = on;
    save_state(&state);
    if on {
        tauri::async_runtime::spawn(async move { auto_pass(&tauri_emitter(app)).await });
    }
    info()
}

/// What an automatic pass tells the UI: an event name and its payload.
type Emit = dyn Fn(&str, serde_json::Value) + Send + Sync;

fn tauri_emitter(app: tauri::AppHandle) -> std::sync::Arc<Emit> {
    std::sync::Arc::new(move |name: &str, payload: serde_json::Value| {
        let _ = app.emit(name, payload);
    })
}

/// One pass of automatic updates, when they are on: the list is fetched (a
/// few KB, signed), and every engine with a newer usable pack is installed for
/// the next time its engine starts — so every engine stays on its newest
/// without a click. Its row shows the progress (`runtime-progress`), then
/// `runtime-updated` or `runtime-failed`; `runtime-checked` once the list is in.
async fn auto_pass(emit: &std::sync::Arc<Emit>) {
    static PASS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _one = PASS.lock().await;
    if !load_state().auto_update {
        return;
    }
    // Offline is no reason to skip what the last list already offers.
    match fetch_index().await {
        Ok(()) => emit("runtime-checked", serde_json::json!({})),
        Err(err) => crate::errlog::append_error("runtime-auto-update", &err),
    }
    let declined = load_state().declined;
    for e in Engine::ALL.into_iter().filter(|e| e.swappable() && e.here()) {
        let offered = info().runtimes.into_iter().find(|r| r.engine == e).and_then(|r| r.update);
        match offered {
            Some(p) if !declined.contains(&format!("{}:{}", e.id(), p.version)) => {}
            _ => continue,
        }
        let tick = emit.clone();
        let progress = move |p: InstallProgress| tick("runtime-progress", serde_json::json!({ "engine": e, "progress": p }));
        match install(e, progress).await {
            Ok(pack) => emit("runtime-updated", serde_json::json!({ "engine": e, "version": pack.version })),
            Err(err) => {
                crate::errlog::append_error("runtime-auto-update", &format!("{}: {err}", e.id()));
                emit("runtime-failed", serde_json::json!({ "engine": e, "message": err }));
            }
        }
    }
}

/// Automatic updates: a pass shortly after launch and every hour after that,
/// one at once whenever they are turned on, and one when the Runtimes page
/// opens (`runtimes_auto_pass`).
pub fn start_auto_updates(app: tauri::AppHandle) {
    let emit = tauri_emitter(app);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(20)).await;
        loop {
            auto_pass(&emit).await;
            tokio::time::sleep(std::time::Duration::from_secs(AUTO_EVERY_SECS)).await;
        }
    });
}

/// A pass now, when automatic updates are on — the Runtimes page asks as it
/// opens, so what it shows is current.
#[tauri::command]
pub fn runtimes_auto_pass(app: tauri::AppHandle) {
    if load_state().auto_update {
        tauri::async_runtime::spawn(async move { auto_pass(&tauri_emitter(app)).await });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pack(engine: Engine, version: &str, protocol: &str, date: &str) -> Pack {
        Pack {
            engine,
            version: version.into(),
            platform: platform().into(),
            protocol: protocol.into(),
            min_app: APP_VERSION.into(),
            source: APP_BUILD.unwrap_or("").into(),
            upstream: "x/y".into(),
            rev: "abc".into(),
            date: date.into(),
            url: "https://example.invalid/p.zip".into(),
            size: 1,
            sha256: "00".into(),
        }
    }

    /// The newest pack for this app's protocol and platform, never one set
    /// aside; a newer engine for another protocol says a newer Chaty is needed.
    /// Dated far ahead: newer than whatever engine the app comes with, which
    /// moves with every pin (dated in 2026, this broke when the pin did).
    #[test]
    fn the_newest_usable_pack_is_chosen() {
        let index = Index {
            packs: vec![
                pack(Engine::Sd, "2099.10.01", "1", "2099-10-01T00:00:00Z"),
                pack(Engine::Sd, "2099.10.20", "1", "2099-10-20T00:00:00Z"),
                pack(Engine::Sd, "2099.10.25", "2", "2099-10-25T00:00:00Z"),
                pack(Engine::Audio, "2099.10.22", "1", "2099-10-22T00:00:00Z"),
            ],
        };
        let none = BTreeSet::new();
        assert_eq!(best_pack(&index, Engine::Sd, &none).unwrap().version, "2099.10.20");
        let broken: BTreeSet<String> = [broken_key(Engine::Sd, "2099.10.20", APP_BUILD.unwrap_or(""))].into();
        assert_eq!(best_pack(&index, Engine::Sd, &broken).unwrap().version, "2099.10.01");
        assert_eq!(newer_needs_app(&index, Engine::Sd, "2099-10-20T00:00:00Z").as_deref(), Some(APP_VERSION));
        assert!(best_pack(&index, Engine::Mlx, &none).is_none());
        // Nothing older than the engine the app came with.
        let old = Index { packs: vec![pack(Engine::Sd, "2020.01.01", "1", "2020-01-01T00:00:00Z")] };
        assert!(best_pack(&old, Engine::Sd, &none).is_none());
    }

    /// A pack is this app's only when built from its release — this build of
    /// it, when the app knows its build. One from an older release is not
    /// offered (its wrapper would undo the fixes since); one for a newer
    /// release says a newer Chaty is needed.
    #[test]
    fn only_a_pack_built_for_this_app_is_used() {
        let mut p = pack(Engine::Llama, "2026.11.04-abc1234", "1", "2099-01-01T00:00:00Z");
        p.min_app = "2.4.0".into();
        p.source = "d7e1871".into();
        assert!(built_for(&p, "2.4.0", Some("d7e1871")));
        assert!(built_for(&p, "2.4.0", None), "a local build knows only its version");
        assert!(!built_for(&p, "2.4.0", Some("503690e")), "the same release, re-cut");
        assert!(!built_for(&p, "2.4.1", Some("d7e1871")));
        let mut old = p.clone();
        old.min_app = "2.3.9".into();
        old.source = String::new();
        assert!(!built_for(&old, "2.4.0", None), "v2.3.9's wrapper");
        // In the index: the older release's pack is passed over; a newer
        // release's says what Chaty it needs.
        let mut newer = p.clone();
        newer.min_app = "9.9.9".into();
        let index = Index { packs: vec![old, newer] };
        assert!(best_pack(&index, Engine::Llama, &BTreeSet::new()).is_none());
        assert_eq!(newer_needs_app(&index, Engine::Llama, "2026-01-01T00:00:00Z").as_deref(), Some("9.9.9"));
        assert!(version_newer("2.4.10", "2.4.9") && !version_newer("2.4.0", "2.4.0") && !version_newer("2.3.9", "2.4.0"));
    }

    /// A pack set aside stays aside, and a pack of the same name built from
    /// another build of Chaty — a re-cut with a fix in Chaty's own code, the
    /// upstream unchanged — is a different program and is offered. A name kept
    /// before sources were part of it still sets aside a pack without one.
    #[test]
    fn a_broken_pack_rebuilt_from_another_build_is_offered() {
        let mut failed = pack(Engine::Llama, "2099.12.19-d2413ce", "1", "2099-12-19T00:00:00Z");
        failed.source = "d802387".into();
        let broken: BTreeSet<String> = [broken_key(Engine::Llama, &failed.version, &failed.source)].into();
        let mut rebuilt = failed.clone();
        rebuilt.source = "e1f2a3b".into();
        assert!(is_broken(&broken, Engine::Llama, &failed.version, &failed.source));
        assert!(!is_broken(&broken, Engine::Llama, &rebuilt.version, &rebuilt.source));
        let legacy: BTreeSet<String> = ["llama:2099.12.19-d2413ce".to_string()].into();
        assert!(is_broken(&legacy, Engine::Llama, &failed.version, ""));
        assert!(!is_broken(&legacy, Engine::Llama, &rebuilt.version, &rebuilt.source));
    }

    /// A signature over the exact bytes, by the right key, and nothing else.
    #[test]
    fn the_index_is_taken_only_with_a_good_signature() {
        use base64::Engine as _;
        let rng = ring::rand::SystemRandom::new();
        let pkcs8 = ring::signature::Ed25519KeyPair::generate_pkcs8(&rng).unwrap();
        let pair = ring::signature::Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap();
        use ring::signature::KeyPair;
        let b64 = base64::engine::general_purpose::STANDARD;
        let public = b64.encode(pair.public_key().as_ref());
        let body = br#"{"packs":[]}"#;
        let sig = b64.encode(pair.sign(body).as_ref());
        assert!(signed_by(&public, body, &sig));
        assert!(!signed_by(&public, br#"{"packs":[1]}"#, &sig));
        assert!(!signed_by(&public, body, "AAAA"));
        assert!(!signed_by("not a key", body, &sig));
    }

    /// The bundled engines named here are the ones the build pins.
    #[test]
    fn bundled_versions_match_the_build_pins() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let read = |p: &str| std::fs::read_to_string(root.join(p)).unwrap();
        assert!(read("sd-sidecar/CMakeLists.txt").contains(Engine::Sd.bundled().rev));
        assert!(read("audio-sidecar/CMakeLists.txt").contains(Engine::Audio.bundled().rev));
        assert!(read("mlx-sidecar/Package.swift").contains(Engine::Mlx.bundled().rev));
        assert!(read("Cargo.toml").contains(Engine::Llama.bundled().rev));
    }

    /// A pack that does not know a model's architecture is not set aside for it;
    /// any other failure the bundled engine gets past still is.
    #[test]
    fn a_pack_that_does_not_know_an_architecture_is_not_at_fault() {
        let unknown = anyhow::Error::new(UnknownArchitecture { arch: "olala".into(), message: "cannot load".into() });
        assert!(!pack_at_fault(&unknown));
        assert!(!pack_at_fault(&unknown.context("loading the model")));
        assert!(pack_at_fault(&anyhow::anyhow!("the engine exited")));
    }

    /// A pack's archive cannot write outside its folder.
    #[test]
    fn an_archive_path_outside_the_pack_is_refused() {
        use std::io::Write;
        let dir = std::env::temp_dir().join(format!("chaty-rt-zip-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let zip_path = dir.join("p.zip");
        {
            let mut z = zip::ZipWriter::new(std::fs::File::create(&zip_path).unwrap());
            z.start_file::<_, ()>("../escape.txt", zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(b"x").unwrap();
            z.finish().unwrap();
        }
        let out = dir.join("out");
        std::fs::create_dir_all(&out).unwrap();
        assert!(unpack(&zip_path, &out).is_err());
        assert!(!dir.join("escape.txt").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Two installs of one engine never run at once; the second is told why.
    #[test]
    fn an_engine_installs_one_at_a_time() {
        let first = Installing::claim(Engine::Sd).expect("free");
        assert!(Installing::claim(Engine::Sd).is_none());
        assert!(Installing::claim(Engine::Audio).is_some(), "another engine is not held up");
        drop(first);
        assert!(Installing::claim(Engine::Sd).is_some());
    }

    /// The owner's case: an update found by a check a moment ago, then
    /// automatic updates turned on — it is installed by that pass, with
    /// progress along the way, not a day later.
    /// `HOME=/tmp/x CHATY_RUNTIMES_INDEX=http://…/runtimes.json CHATY_TEST_RUNTIME=sd cargo test … -- --ignored`
    #[test]
    #[ignore]
    fn turning_on_automatic_updates_installs_what_a_check_found() {
        let e = Engine::from_id(&std::env::var("CHATY_TEST_RUNTIME").expect("set CHATY_TEST_RUNTIME")).unwrap();
        tauri::async_runtime::block_on(fetch_index()).expect("fetch");
        assert!(info().runtimes.into_iter().any(|r| r.engine == e && r.update.is_some()), "an update on offer");
        let mut state = load_state();
        assert!(now() - state.last_check < 60, "just checked");
        state.auto_update = true;
        save_state(&state);
        let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let into = seen.clone();
        let emit: std::sync::Arc<Emit> = std::sync::Arc::new(move |name: &str, _: serde_json::Value| into.lock().unwrap().push(name.to_string()));
        tauri::async_runtime::block_on(auto_pass(&emit));
        let seen = seen.lock().unwrap().clone();
        assert!(seen.iter().any(|n| n == "runtime-progress"), "{seen:?}");
        assert!(seen.iter().any(|n| n == "runtime-updated"), "{seen:?}");
        assert!(active_binary(e).is_some());
        assert!(info().runtimes.into_iter().all(|r| r.engine != e || r.update.is_none()));
    }

    /// The owner's case: automatic updates on and a check just made, then a
    /// newer pack is published. The next pass — hourly, or the Runtimes page
    /// opening — finds it and installs it, without a click and without the
    /// switch turned off and on. Two signed indexes stand for before and after.
    /// `HOME=/tmp/x CHATY_TEST_INDEX_BEFORE=http://…/a.json CHATY_TEST_INDEX_AFTER=http://…/b.json CHATY_TEST_RUNTIME=sd cargo test … -- --ignored`
    #[test]
    #[ignore]
    fn a_newer_pack_is_installed_without_a_click() {
        let e = Engine::from_id(&std::env::var("CHATY_TEST_RUNTIME").expect("set CHATY_TEST_RUNTIME")).unwrap();
        let mut state = load_state();
        state.auto_update = true;
        save_state(&state);
        let emit: std::sync::Arc<Emit> = std::sync::Arc::new(|_: &str, _: serde_json::Value| {});
        let pass_with = |url: String| {
            std::env::set_var("CHATY_RUNTIMES_INDEX", url);
            tauri::async_runtime::block_on(auto_pass(&emit));
            load_state().active.get(e.id()).cloned()
        };
        let before = pass_with(std::env::var("CHATY_TEST_INDEX_BEFORE").expect("set CHATY_TEST_INDEX_BEFORE"));
        assert!(now() - load_state().last_check < 60, "the pass checked");
        let after = pass_with(std::env::var("CHATY_TEST_INDEX_AFTER").expect("set CHATY_TEST_INDEX_AFTER"));
        eprintln!("{}: {before:?} -> {after:?}", e.id());
        assert!(before.is_some() && after.is_some() && before != after, "{before:?} -> {after:?}");
        assert!(info().runtimes.into_iter().all(|r| r.engine != e || r.update.is_none()));
    }

    /// Gone back from with automatic updates on: that pack stays out of the
    /// automatic pass (a newer one would not). Same indexes as above.
    #[test]
    #[ignore]
    fn a_pack_gone_back_from_is_not_put_back() {
        let e = Engine::from_id(&std::env::var("CHATY_TEST_RUNTIME").expect("set CHATY_TEST_RUNTIME")).unwrap();
        let mut state = load_state();
        state.auto_update = true;
        save_state(&state);
        let emit: std::sync::Arc<Emit> = std::sync::Arc::new(|_: &str, _: serde_json::Value| {});
        std::env::set_var("CHATY_RUNTIMES_INDEX", std::env::var("CHATY_TEST_INDEX_AFTER").expect("set CHATY_TEST_INDEX_AFTER"));
        tauri::async_runtime::block_on(auto_pass(&emit));
        assert!(load_state().active.contains_key(e.id()), "installed");
        runtimes_use_bundled(e.id().to_string());
        tauri::async_runtime::block_on(auto_pass(&emit));
        assert!(!load_state().active.contains_key(e.id()), "the bundled engine stays");
        assert!(info().runtimes.into_iter().any(|r| r.engine == e && r.update.is_some()), "still offered by hand");
    }

    /// End to end against a real signed index: fetch it, install the newest
    /// pack for the engine, and that pack is the engine started from now on.
    /// Use a scratch HOME — the packs and the choice land in the data folder.
    /// `HOME=/tmp/x CHATY_RUNTIMES_INDEX=http://…/runtimes.json CHATY_TEST_RUNTIME=sd cargo test … -- --ignored`
    #[test]
    #[ignore]
    fn a_pack_installs_from_the_index_and_is_used() {
        let e = Engine::from_id(&std::env::var("CHATY_TEST_RUNTIME").expect("set CHATY_TEST_RUNTIME")).unwrap();
        tauri::async_runtime::block_on(fetch_index()).expect("fetch");
        let offered = info().runtimes.into_iter().find(|r| r.engine == e).and_then(|r| r.update).expect("an update on offer");
        let stages = std::sync::Mutex::new(Vec::new());
        let stages = std::sync::Arc::new(stages);
        let s = stages.clone();
        let pack = tauri::async_runtime::block_on(install(e, move |p| s.lock().unwrap().push(p.stage))).expect("install");
        assert_eq!(pack, offered);
        let mut seen = stages.lock().unwrap().clone();
        seen.dedup();
        assert_eq!(seen, ["download", "verify", "start"]);
        assert_eq!(active_binary(e), Some(pack_dir(e, &pack.version).join(e.exe())));
        let now = info().runtimes.into_iter().find(|r| r.engine == e).unwrap();
        assert_eq!((now.active.as_str(), now.rev.as_str()), (pack.version.as_str(), pack.rev.as_str()));
        assert!(now.update.is_none());
        eprintln!("{} now runs {} ({})", e.id(), pack.version, pack.rev);
    }
}
