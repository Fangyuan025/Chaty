//! Tauri command surface exposed to the frontend.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;

use base64::Engine;
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::menu::{Menu, MenuItem};
use tauri::{Manager, State};

use crate::inference::llama_sidecar::LlamaSidecar;
use crate::inference::{GenRequest, InferenceBackend, ModelInfo, SaveTarget, StreamEvent};
use crate::state::AppState;

/// Phase + fraction streamed to the UI while a model loads.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadProgress {
    /// "eject" (freeing the old model) | "rewrite" (a GGUF put into the
    /// layout llama.cpp reads, once) | "weights" (loading) | "ready".
    pub phase: &'static str,
    pub frac: f32,
}

/// High-water mark for weight-loading progress. The fractions come from
/// memory-growth heuristics (this process for GGUF, the sidecar for MLX) and
/// RSS is not monotonic — the OS evicts clean mmap pages, staging buffers
/// free after GPU upload, and the OOM back-off reloads from scratch — so raw
/// ticks make the bar jump backwards. `permit` admits only strictly higher
/// values; `saturate` closes the door once "ready" is on the wire.
pub(crate) struct MonotonicProgress(std::sync::atomic::AtomicU32);

impl MonotonicProgress {
    pub(crate) fn new() -> Self {
        Self(std::sync::atomic::AtomicU32::new(0))
    }
    pub(crate) fn permit(&self, frac: f32) -> bool {
        let pm = (frac.clamp(0.0, 1.0) * 1000.0) as u32;
        self.0.fetch_max(pm, Ordering::Relaxed) < pm
    }
    pub(crate) fn saturate(&self) {
        self.0.store(1000, Ordering::Relaxed);
    }
}

/// One load at a time. The whole point of the eject below is that two models
/// are never resident at once, and that only holds while a second load cannot
/// start in the middle of the first: the engine lock is released as soon as
/// the old model is taken, so two calls would sail past each other and both
/// allocate — on unified memory, that is the swap-freeze this code exists to
/// avoid. A second caller is turned away rather than queued: by the time the
/// first finished, its answer would be a model nobody asked for any more.
static LOADING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
/// What a cancelled load rejects with; the app says nothing of it as an error.
const LOAD_CANCELLED: &str = "LOAD_CANCELLED";

/// Load a GGUF file and make it the active engine. Heavy and blocking, so the
/// actual load runs on a blocking thread.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // the frontend's named arguments
pub async fn load_model(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    path: String,
    gpu_layers: Option<i32>,
    n_ctx: Option<u32>,
    speculative: Option<bool>,
    // How to load an image model (companions picked by hand, GPU/CPU
    // placement). Ignored for chat models; absent = the defaults, which put
    // everything on the GPU.
    image: Option<crate::imagegen::probe::LoadOptions>,
    // How to load a music model (GPU/CPU, the engine's session options).
    // Ignored for every other kind.
    music: Option<crate::musicgen::MusicLoadOptions>,
    on_progress: Channel<LoadProgress>,
) -> Result<ModelInfo, String> {
    let _loading = LOADING.try_lock().map_err(|_| {
        crate::agent::tr(
            "正在加载另一个模型，请等它完成后再切换",
            "another model is still loading — wait for it to finish before switching",
        )
    })?;
    crate::inference::LOAD_CANCELLED.store(false, Ordering::SeqCst);
    // Whether what is kept goes to disk, as the engine is told it at load.
    let disk_at_load = crate::inference::kvkeep::disk_on();
    // Stored paths from before the folder-layout migration point at
    // `models/Foo.gguf`; the file now lives at `models/Foo/Foo.gguf`. Follow
    // it transparently — the returned ModelInfo carries the new path, which
    // the frontend persists, so this heals itself after one load.
    let path = {
        let p = std::path::Path::new(&path);
        if p.exists() {
            path
        } else {
            match (p.parent(), p.file_stem(), p.file_name()) {
                (Some(dir), Some(stem), Some(name)) => {
                    let migrated = dir.join(stem).join(name);
                    if migrated.exists() {
                        migrated.to_string_lossy().to_string()
                    } else {
                        path
                    }
                }
                _ => path,
            }
        }
    };
    // "Load from folder" is the one loading entry point for BOTH formats —
    // the canonical layout has been one-folder-per-model since the vision
    // pipeline. A GGUF folder resolves to its main weights file here; MLX
    // folders are routed to the sidecar below.
    let path = {
        let p = std::path::Path::new(&path);
        if p.is_dir() && !crate::inference::mlx::is_mlx_dir(p) {
            // An image model's folder also holds its text encoder — often
            // the largest GGUF there, and a chat model in its own right. The
            // denoiser is the model.
            // So does a music model's: its VAE, its package parts. The model
            // is the file that was picked — the smallest quantization, when
            // the folder has several.
            match crate::imagegen::probe::image_model_in_dir(p)
                .or_else(|| crate::musicgen::probe::music_model_in_dir(p))
                .or_else(|| main_gguf_in_dir(p))
            {
                Some(main) => main.to_string_lossy().to_string(),
                None => {
                    return Err(trf!(
                        "该文件夹里没有可加载的模型（需要 .gguf 权重，或 MLX 的 config.json + safetensors）",
                        "no loadable model in this folder — needs a .gguf, or an MLX config.json + safetensors"
                    ))
                }
            }
        } else {
            path
        }
    };

    // MLX models are folders (config.json + safetensors) driven by the
    // Swift sidecar; diffusion models go to the image sidecar, audio.cpp
    // models to the music sidecar; every other GGUF stays on the in-process
    // llama.cpp engine.
    let is_mlx = crate::inference::mlx::is_mlx_dir(std::path::Path::new(&path));
    let is_image = !is_mlx && {
        let p = std::path::PathBuf::from(&path);
        tokio::task::spawn_blocking(move || crate::imagegen::probe::is_image_model(&p))
            .await
            .unwrap_or(false)
    };
    let is_music = !is_mlx && !is_image && {
        let p = std::path::PathBuf::from(&path);
        tokio::task::spawn_blocking(move || crate::musicgen::probe::is_audiocpp_file(&p))
            .await
            .unwrap_or(false)
    };
    #[cfg(not(target_os = "macos"))]
    if is_mlx {
        return Err(trf!(
            "MLX 模型仅支持 macOS (Apple Silicon)，请改用 GGUF 版本",
            "MLX models run on macOS only — use a GGUF build instead"
        ));
    }

    // Decode with the model's own multi-token-prediction head when it has one.
    // `None` means no, matching the setting's default: a caller that does not
    // ask for it does not get it.
    let speculative = speculative.unwrap_or(false);

    let _ = on_progress.send(LoadProgress { phase: "eject", frac: 0.0 });

    // Eject the old model SYNCHRONOUSLY before loading the new one. Merely
    // dropping the Arc races the worker thread's teardown — both models end
    // up resident at once, which on unified memory swap-freezes the machine.
    state.cancel.store(true, Ordering::SeqCst);
    // Size of the model being ejected — used to VERIFY its memory actually
    // came back before we start the next load. Every engine but the mock now
    // lives in a sidecar process, so its exit *is* the release — nothing to
    // verify in-process.
    let (old_size_mb, old_was_mlx) = {
        let guard = state.model.read().await;
        (
            guard.as_ref().and_then(|m| m.size_mb).unwrap_or(0),
            guard.as_ref().is_some_and(|m| {
                m.backend == "mlx" || m.backend == "sd.cpp" || m.backend == "audio.cpp" || m.backend == "llama.cpp"
            }),
        )
    };
    state.stop_reading_ahead();
    let old = state.engine.write().await.take();
    *state.model.write().await = None;
    if let Some(old) = old {
        // Baseline BEFORE the unload — with the synchronous (malloc) teardown
        // most memory is already back by the time unload() returns, so a
        // post-unload baseline made the "drop by half" target unreachable and
        // every first switch raised a false alarm.
        let pre = {
            let pid = sysinfo::Pid::from_u32(std::process::id());
            let mut sys = sysinfo::System::new();
            sys.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
            sys.process(pid).map(|p| p.memory()).unwrap_or(0)
        };
        // The conversations its engine keeps go to disk first: the same
        // model loaded again, now or after others, goes on from them.
        let _ = tokio::task::spawn_blocking(move || old.unload_saving()).await;

        // Verify the eject: footprint must fall to at most `pre - old/2`
        // (or to a small absolute floor). Failing loudly here beats wiring a
        // second model on top of an unreleased one and freezing the machine.
        let verified = tokio::task::spawn_blocking(move || {
            let pid = sysinfo::Pid::from_u32(std::process::id());
            let mut sys = sysinfo::System::new();
            let probe = |sys: &mut sysinfo::System| -> u64 {
                sys.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
                sys.process(pid).map(|p| p.memory()).unwrap_or(0)
            };
            // Sidecar-hosted (MLX) models never occupied this process's
            // memory — the kill+wait in unload() already freed everything.
            if old_was_mlx {
                return Ok(());
            }
            let old_bytes = old_size_mb.saturating_mul(1024 * 1024);
            // Tiny models / unknown size: nothing meaningful to verify.
            if old_bytes < 2 * 1024 * 1024 * 1024 {
                return Ok(());
            }
            let target = pre.saturating_sub(old_bytes / 2);
            let floor = 4u64 * 1024 * 1024 * 1024; // app baseline + slack
            let mut now = probe(&mut sys);
            for _ in 0..100 {
                // up to ~20 s
                if now <= target || now <= floor {
                    eprintln!(
                        "eject ok: footprint {} -> {} MiB",
                        pre / (1024 * 1024),
                        now / (1024 * 1024)
                    );
                    return Ok(());
                }
                std::thread::sleep(std::time::Duration::from_millis(200));
                now = probe(&mut sys);
            }
            Err(trf!(
                "旧模型的内存未能释放（{} MiB → {} MiB），为避免系统卡死已中止本次加载，请重试或重启应用。",
                "The previous model's memory was not released ({} → {} MiB); load aborted to avoid freezing the system — retry or restart the app.",
                pre / (1024 * 1024),
                now / (1024 * 1024)
            ))
        })
        .await
        .map_err(|e| trf!("卸载校验任务异常:{e}", "eject check failed: {e}"))?;
        verified?;
    }
    state.cancel.store(false, Ordering::SeqCst);
    // Cancelled while the old model was let go: nothing more to do — the app
    // is left with no model, as the cancel said.
    if crate::inference::load_cancelled() {
        return Err(LOAD_CANCELLED.into());
    }
    *crate::inference::LOAD_BEFORE.lock().unwrap() = Some(crate::inference::SIDECAR_PIDS.lock().unwrap().clone());

    // Progress: every engine reports its own as it loads. Shared through one
    // gate so the bar the user sees never moves backwards (see
    // MonotonicProgress) — a llama.cpp load that backs off its GPU offload
    // starts its count again.
    let gate = Arc::new(MonotonicProgress::new());

    // A GGUF in a layout llama.cpp does not read, though the same weights in
    // the one it does would load (Unsloth's looped Inkling 2 Mini): rewritten
    // once, in place, before anything reads it.
    if !is_mlx && !is_image && !is_music {
        let p = std::path::PathBuf::from(&path);
        let rewrite = tokio::task::spawn_blocking(move || crate::inference::gguf_layout::needs_rewrite(&p))
            .await
            .unwrap_or(false);
        if rewrite {
            let (p, chan) = (std::path::PathBuf::from(&path), on_progress.clone());
            let _ = chan.send(LoadProgress { phase: "rewrite", frac: 0.0 });
            let done = tokio::task::spawn_blocking(move || {
                crate::inference::gguf_layout::rewrite(&p, move |frac| {
                    let _ = chan.send(LoadProgress { phase: "rewrite", frac });
                })
            })
            .await
            .map_err(|e| e.to_string())?;
            if crate::inference::load_cancelled() {
                return Err(LOAD_CANCELLED.into());
            }
            if let Err(e) = done {
                let msg = trf!("无法改写模型文件:{e:#}", "could not rewrite the model file: {e:#}");
                crate::errlog::append_error("model-load", &format!("path: {path}\n{msg}"));
                return Err(msg);
            }
        }
    }

    // An automatic context starts from the one this model settled on here
    // last time (see autoctx), not from measuring it again.
    let auto_ctx = if !is_image && !is_music && !matches!(n_ctx, Some(n) if n > 0) {
        let (p, engine, gpu) = (path.clone(), if is_mlx { "mlx" } else { "llama" }, if is_mlx { None } else { gpu_layers });
        tokio::task::spawn_blocking(move || crate::inference::autoctx::Key::new(&p, engine, gpu, speculative))
            .await
            .ok()
            .flatten()
    } else {
        None
    };
    let known = auto_ctx.as_ref().and_then(crate::inference::autoctx::recall);

    let path_for_log = path.clone();
    let result = if is_music {
        let chan = on_progress.clone();
        let gate = gate.clone();
        let opts = music.unwrap_or_default();
        tokio::task::spawn_blocking(move || {
            crate::musicgen::load(std::path::Path::new(&path), &opts, move |frac| {
                if gate.permit(frac) {
                    let _ = chan.send(LoadProgress { phase: "weights", frac });
                }
            })
        })
        .await
    } else if is_image {
        let chan = on_progress.clone();
        let gate = gate.clone();
        let roots = model_dirs(&app);
        let opts = image.unwrap_or_default();
        tokio::task::spawn_blocking(move || {
            crate::imagegen::load(std::path::Path::new(&path), &opts, &roots, move |frac| {
                if gate.permit(frac) {
                    let _ = chan.send(LoadProgress { phase: "weights", frac });
                }
            })
        })
        .await
    } else if is_mlx {
        let chan = on_progress.clone();
        let gate = gate.clone();
        tokio::task::spawn_blocking(move || {
            crate::inference::mlx::MlxEngine::load(&path, n_ctx, known, speculative, move |frac| {
                if gate.permit(frac) {
                    let _ = chan.send(LoadProgress { phase: "weights", frac });
                }
            })
            .map(|(engine, info)| (Arc::new(engine) as Arc<dyn InferenceBackend>, info))
        })
        .await
    } else {
        let chan = on_progress.clone();
        let gate = gate.clone();
        tokio::task::spawn_blocking(move || {
            LlamaSidecar::load(&path, gpu_layers, n_ctx, known.map(|f| f.n_ctx), speculative, move |frac| {
                if gate.permit(frac.min(0.99)) {
                    let _ = chan.send(LoadProgress { phase: "weights", frac: frac.min(0.99) });
                }
            })
            .map(|(engine, info)| (Arc::new(engine) as Arc<dyn InferenceBackend>, info))
        })
        .await
    };
    // Saturate the mark so a straggling poller tick can't undercut "ready".
    gate.saturate();
    *crate::inference::LOAD_BEFORE.lock().unwrap() = None;
    if crate::inference::load_cancelled() {
        // Ended by the user. A load that got in just as the cancel came is let
        // go too: what the user asked for is no model, not this one. The
        // engine ended inside the load leaves the llama crash marker, which
        // is not a crash.
        if let Ok(Ok((backend, _))) = result {
            let _ = tokio::task::spawn_blocking(move || backend.unload()).await;
        }
        crate::inference::llama::clear_load_marker();
        return Err(LOAD_CANCELLED.into());
    }
    let (backend, mut info) = result
        .map_err(|e| trf!("加载任务异常:{e}", "load task panicked: {e}"))
        .and_then(|r| r.map_err(|e| format!("{e:#}")))
        .inspect_err(|e| {
            // Load failures are the #1 thing users report — put the full
            // error (with the model path) in the attachable log, every OS.
            crate::errlog::append_error("model-load", &format!("path: {path_for_log}\n{e}"));
        })?;
    let _ = on_progress.send(LoadProgress { phase: "ready", frac: 1.0 });
    if let Some(key) = auto_ctx {
        let (fit, trained) = (info.ctx_fit, info.n_ctx_train);
        let _ = tokio::task::spawn_blocking(move || crate::inference::autoctx::settle(&key, fit, trained)).await;
    }

    info.backend = backend.name().to_string();
    // What the engine counts is the weights it read (llama.cpp's tensors, the
    // MLX shards); what the model takes is all its files, as the picker says.
    if !is_image && !is_music {
        let p = path_for_log.clone();
        if let Ok(Some(mb)) = tokio::task::spawn_blocking(move || model_disk_mb(Path::new(&p))).await {
            info.size_mb = Some(mb);
        }
    }
    // Switched in Settings while the model loaded: the engine goes as the
    // switch is now.
    if crate::inference::kvkeep::disk_on() != disk_at_load {
        backend.set_keep_disk(crate::inference::kvkeep::disk_on());
    }
    crate::acp::remember(&info);
    *state.engine.write().await = Some(backend);
    *state.model.write().await = Some(info.clone());
    state.went_on.lock().unwrap().clear();
    Ok(info)
}

/// Stop the model load in progress, whatever stage it is at: the engine it
/// started is ended (its memory with it), and the load rejects with
/// `LOAD_CANCELLED`. The old model went before the load began, so the app is
/// left with none. Nothing loading: nothing to do.
#[tauri::command]
pub async fn cancel_load() -> Result<(), String> {
    if LOADING.try_lock().is_ok() {
        return Ok(());
    }
    crate::inference::LOAD_CANCELLED.store(true, Ordering::SeqCst);
    let before = crate::inference::LOAD_BEFORE.lock().unwrap().clone();
    if let Some(before) = before {
        let _ = tokio::task::spawn_blocking(move || crate::inference::kill_sidecars_except(&before)).await;
    }
    Ok(())
}

/// Eject the active model and return to the empty state, freeing its memory.
/// Same synchronous teardown as a model switch, minus the next load — there is
/// no second model going resident, so the post-eject memory verification (which
/// only guards against stacking two models) isn't needed here.
/// A conversation's cache a model's engine saved (see `kept_caches`).
#[derive(Serialize)]
pub struct KeptCache {
    model: String,
    tag: String,
    at: u64,
}

/// Which model's engine saved the cache of which conversation or Code session
/// — for the model menu, to say where the conversation in view goes on
/// without being read again. Only what the engines there are now would read
/// back: another build's caches are not.
#[tauri::command]
pub async fn kept_caches() -> Vec<KeptCache> {
    let Some(root) = crate::inference::kvkeep::store_dir() else { return Vec::new() };
    tokio::task::spawn_blocking(move || {
        use crate::inference::kvkeep::engine_id;
        use crate::runtimes::{active_binary, Engine};
        let mut engines = Vec::new();
        for exe in [active_binary(Engine::Llama), crate::inference::llama_sidecar::find_sidecar(), std::env::current_exe().ok()]
            .into_iter()
            .flatten()
        {
            engines.push(engine_id("llama", &exe));
        }
        for exe in [active_binary(Engine::Mlx), crate::inference::mlx::find_sidecar()].into_iter().flatten() {
            engines.push(engine_id("mlx", &exe));
        }
        crate::inference::kvkeep::kept_tags(&root, &engines)
            .into_iter()
            .flat_map(|(model, tags)| tags.into_iter().map(move |(tag, at)| KeptCache { model: model.clone(), tag, at }))
            .collect()
    })
    .await
    .unwrap_or_default()
}

/// A turn of a conversation or Code session goes on with the model loaded
/// now: what other models kept of it goes from the store, and the model menu
/// says *cached* beside the model it was last run on only. Once a load, a
/// conversation; does not wait.
async fn drop_other_models_caches(state: &AppState, request: &GenRequest) {
    let Some(tag) = request.params.keep_tag.clone().filter(|t| !t.is_empty() && !request.params.scratch) else { return };
    let Some(root) = crate::inference::kvkeep::store_dir() else { return };
    // The loaded model's own folder is left be, so an engine that does not
    // say which it is (one older than this) leaves every folder be.
    let Some(own) = state.model.read().await.as_ref().and_then(|m| m.keep_dir.clone()).map(PathBuf::from) else { return };
    if !state.went_on.lock().unwrap().insert(tag.clone()) {
        return;
    }
    tauri::async_runtime::spawn_blocking(move || {
        let went = crate::inference::kvkeep::forget_on_disk_except(&root, std::slice::from_ref(&tag), Some(&own));
        if went > 0 {
            eprintln!("keep: {went} kept by another model for this conversation gone");
        }
    });
}

/// Settings → Model → Cache: whether what is kept of conversations and Code
/// sessions goes to disk, and what it takes there, the threads in other apps
/// counted in.
#[derive(Serialize)]
pub struct KeepDiskState {
    on: bool,
    bytes: u64,
}

fn keep_disk_file() -> PathBuf {
    crate::errlog::chaty_data_dir().join("keep-disk")
}

/// When the switch was last set, or what is kept cleared: the engine host of
/// the threads in other apps looks at this to follow the window.
pub(crate) fn keep_disk_changed() -> Option<std::time::SystemTime> {
    std::fs::metadata(keep_disk_file()).and_then(|m| m.modified()).ok()
}

fn write_keep_disk(on: bool) -> Result<(), String> {
    let file = keep_disk_file();
    if let Some(dir) = file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    std::fs::write(&file, if on { "1" } else { "0" }).map_err(crate::agent::io_said)
}

/// At launch, before a model loads: the switch as it was last set (on, if it
/// never was).
pub fn load_keep_disk() {
    let off = std::fs::read_to_string(keep_disk_file()).is_ok_and(|s| s.trim() == "0");
    crate::inference::kvkeep::set_disk_on(!off);
}

#[tauri::command]
pub async fn keep_disk_get() -> KeepDiskState {
    let on = crate::inference::kvkeep::disk_on();
    let bytes = match crate::inference::kvkeep::store_root() {
        Some(root) => tokio::task::spawn_blocking(move || {
            use crate::inference::kvkeep::{other_store, usage};
            usage(&root) + other_store(&root).map_or(0, |o| usage(&o))
        })
        .await
        .unwrap_or(0),
        None => 0,
    };
    KeepDiskState { on, bytes }
}

/// Keep on disk or not. Off, what is there goes: the loaded engine stops
/// writing there and deletes its own folder, the app every other model's.
#[tauri::command]
pub async fn keep_disk_set(state: State<'_, AppState>, on: bool) -> Result<(), String> {
    crate::inference::kvkeep::set_disk_on(on);
    write_keep_disk(on)?;
    if let Some(e) = state.backend().await {
        e.set_keep_disk(on);
    }
    if !on {
        clear_kept_on_disk(&state).await;
    }
    Ok(())
}

/// What is kept on disk goes, every model's; what the loaded model holds in
/// memory stays, and goes to disk again when it unloads.
#[tauri::command]
pub async fn keep_disk_clear(state: State<'_, AppState>) -> Result<(), String> {
    write_keep_disk(crate::inference::kvkeep::disk_on())?;
    if let Some(e) = state.backend().await {
        e.set_keep_disk(crate::inference::kvkeep::disk_on());
    }
    clear_kept_on_disk(&state).await;
    Ok(())
}

/// Every model's folder but the loaded one's, which its engine deletes in
/// turn with what it writes there (`set_keep_disk`).
async fn clear_kept_on_disk(state: &AppState) {
    let Some(root) = crate::inference::kvkeep::store_root() else { return };
    let own = match state.backend().await {
        Some(_) => state.model.read().await.as_ref().and_then(|m| m.keep_dir.clone()).map(PathBuf::from),
        None => None,
    };
    let _ = tokio::task::spawn_blocking(move || {
        crate::inference::kvkeep::clear_except(&root, own.as_deref());
        crate::acp::clear_kept();
    })
    .await;
}

/// Conversations or Code sessions were deleted: what the loaded engine keeps
/// of them goes, and what every model's folder of the store keeps. Does not
/// wait.
pub fn forget_kept(app: &tauri::AppHandle, tags: Vec<String>) {
    use tauri::Manager;
    if tags.is_empty() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let engine = app.state::<AppState>().engine.read().await.clone();
        if let Some(e) = engine {
            e.forget_kept(&tags);
        }
        if let Some(root) = crate::inference::kvkeep::store_dir() {
            let _ = tokio::task::spawn_blocking(move || crate::inference::kvkeep::forget_on_disk(&root, &tags)).await;
        }
    });
}

#[tauri::command]
pub async fn eject_model(state: State<'_, AppState>) -> Result<(), String> {
    // Ask any in-flight generation to stop, then drop the engine.
    state.cancel.store(true, Ordering::SeqCst);
    state.stop_reading_ahead();
    let old = state.engine.write().await.take();
    *state.model.write().await = None;
    if let Some(old) = old {
        // Block until the worker's memory is actually released (synchronous
        // teardown), mirroring the eject path in `load_model`. What it kept
        // goes to disk, for the next load of the same model.
        let _ = tokio::task::spawn_blocking(move || old.unload_saving()).await;
    }
    // A full eject means "free everything" — also drop the cached embedding
    // model (bge-m3, ~730 MB) so the knowledge base doesn't keep it resident.
    let _ = tokio::task::spawn_blocking(crate::rag::embed_unload).await;
    state.cancel.store(false, Ordering::SeqCst);
    Ok(())
}

/// Current model metadata, or `null` if nothing is loaded.
/// Development builds only: the message `CHATY_AUTORUN` asks the page to send
/// once it is up, so a rendering problem can be reproduced — and measured,
/// see `debug_report` — in the real webview with no one at the keyboard.
/// Release builds answer nothing.
#[tauri::command]
pub fn debug_autorun() -> Option<String> {
    #[cfg(debug_assertions)]
    {
        std::env::var("CHATY_AUTORUN").ok()
    }
    #[cfg(not(debug_assertions))]
    {
        None
    }
}

/// Development builds only: the page's measurements of an autorun, written to
/// `CHATY_REPORT`.
#[tauri::command]
pub fn debug_report(text: String) {
    #[cfg(debug_assertions)]
    if let Ok(path) = std::env::var("CHATY_REPORT") {
        let _ = std::fs::write(path, text);
    }
    #[cfg(not(debug_assertions))]
    let _ = text;
}

#[tauri::command]
pub async fn get_model(state: State<'_, AppState>) -> Result<Option<ModelInfo>, String> {
    Ok(state.model.read().await.clone())
}

/// CPU / RAM / GPU info + the compiled GPU backend, for the hardware panel.
#[tauri::command(async)]
pub fn get_hardware_info() -> crate::gpu::HardwareInfo {
    crate::gpu::hardware()
}

/// Live VRAM usage of the primary GPU (polled by the hardware panel).
#[tauri::command(async)]
pub fn get_gpu_usage() -> Option<crate::gpu::GpuUsage> {
    crate::gpu::gpu_usage()
}

/// How long a page must have been up for its replacement to mean something.
///
/// Startup is not one page load. The macOS setup above flips
/// `mediaDevicesEnabled` and reloads so the page re-evaluates its bindings, and
/// what arrives after that is a burst — the owner's log shows the extra loads
/// landing in the SAME second as the process starting, every launch since the
/// counter existed. A renderer that WebKit killed for growing too large is the
/// opposite shape: the page it replaces has been up for as long as the session.
/// Twenty seconds is far above the burst and far below any session worth
/// interrupting.
const RELOAD_MIN_UPTIME: std::time::Duration = std::time::Duration::from_secs(20);

/// Was this page load a reload worth reporting, given how long the previous
/// page had been up? `None` is the first load of the process.
fn reload_is_notable(previous_page_uptime: Option<std::time::Duration>) -> bool {
    previous_page_uptime.is_some_and(|d| d >= RELOAD_MIN_UPTIME)
}

/// The frontend reporting that it has just booted.
///
/// Called once per page load. A call that REPLACES a page which had been up a
/// while means the webview reloaded underneath us, and whatever the interface
/// was running died with the JS context, silently, because there is no JS left
/// to notice. That is the only evidence such a thing happened, so it goes in
/// the error log where a report can quote it.
///
/// What causes it is not settled. One occurrence was traced through the system
/// log: the Mac was locked, the system was trying to suspend the web process,
/// and a streaming reply — one JavaScript evaluation per token — took a
/// foreground assertion each time and cancelled the suspension, around thirty
/// times in the four seconds before the page was replaced. The replacement
/// itself came from the native side (`WebPageProxy::reload`, a new web process
/// launched for it) and NOT from the renderer dying: the old one exited
/// eighteen milliseconds AFTER the reload, as its consequence. It was not the
/// page's own JavaScript either — the reload this app issues at startup shows
/// a different signature entirely, keeping the same process. Whatever issues
/// it, the loss is real and worth recording; guessing at the cause in this
/// message is not.
///
/// The reloads Chaty causes itself at startup are not that, and logging them
/// buried the signal under two false entries per launch.
#[tauri::command]
pub fn note_frontend_ready() {
    use std::sync::Mutex;
    use std::time::Instant;
    static LAST: Mutex<Option<(usize, Instant)>> = Mutex::new(None);
    let now = Instant::now();
    let (n, previous_uptime) = {
        let mut g = LAST.lock().unwrap_or_else(|e| e.into_inner());
        let (n, prev) = match *g {
            Some((n, at)) => (n + 1, Some(now.duration_since(at))),
            None => (1, None),
        };
        *g = Some((n, now));
        (n, prev)
    };
    if reload_is_notable(previous_uptime) {
        let up = previous_uptime.unwrap_or_default().as_secs();
        crate::errlog::append_error(
            "webview-reload",
            &trf!(
                "界面在 app 未重启的情况下自行重载(第 {} 次加载,上一个页面存活 {}s)。\
                 聊天回复不受影响:生成由 app 持有,页面回来后会自动接上继续。\
                 但 code 模式的运行跑在页面里,会随之中断。",
                "the interface reloaded without the app restarting (page load #{}, \
                 after {}s on the previous one). A chat reply is unaffected — the app \
                 owns the generation and the page picks it back up — but a code-mode \
                 run lives in the page and was interrupted",
                n,
                up
            ),
        );
    }
}

/// How many GPU layers the engine is currently allowed after a crash, if any.
/// `Some(0)` means CPU-only; `None` means no cap at all.
#[tauri::command]
pub fn get_gpu_layer_cap() -> Option<i32> {
    crate::inference::llama::gpu_layer_cap()
}

/// Forget that cap. Offered in Settings because the machine that crashed is not
/// necessarily the machine you have now — a driver update, a closed game, or a
/// smaller model all make the GPU worth another try, and before this the only
/// way back was deleting a file by hand.
#[tauri::command]
pub fn reset_gpu_layer_cap() {
    crate::inference::llama::clear_gpu_cap();
}

/// Write `content` to `path` (used by conversation export after a save dialog).
#[tauri::command(async)]
pub fn write_text_file(path: String, content: String) -> Result<(), String> {
    std::fs::write(&path, content).map_err(crate::agent::io_said).map_err(|e| trf!("写入文件失败:{e}", "failed to write file: {e}"))
}

/// Write base64 bytes to `path` (a diagram exported as a PNG).
#[tauri::command(async)]
pub fn write_base64_file(path: String, data: String) -> Result<(), String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|e| trf!("数据解码失败:{e}", "could not decode the data: {e}"))?;
    std::fs::write(&path, bytes).map_err(crate::agent::io_said).map_err(|e| trf!("写入文件失败:{e}", "failed to write file: {e}"))
}

/// Write base64 little-endian f32 mono PCM to `path` as a 16-bit PCM WAV file
/// (used to export the generated deep-dive podcast audio).
#[tauri::command(async)]
pub fn write_wav_file(path: String, audio: String, sample_rate: u32) -> Result<(), String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(audio.as_bytes())
        .map_err(|e| trf!("音频解码失败:{e}", "audio decode failed: {e}"))?;
    let samples: Vec<f32> = bytes
        .chunks_exact(4)
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect();

    let num_samples = samples.len() as u32;
    let byte_rate = sample_rate * 2; // mono, 16-bit
    let data_len = num_samples * 2;
    let mut out: Vec<u8> = Vec::with_capacity(44 + data_len as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes()); // fmt chunk size
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes()); // block align
    out.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    for s in &samples {
        let v = (s.clamp(-1.0, 1.0) * 32767.0) as i16;
        out.extend_from_slice(&v.to_le_bytes());
    }
    std::fs::write(&path, out).map_err(crate::agent::io_said).map_err(|e| trf!("写入文件失败:{e}", "failed to write file: {e}"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelEntry {
    pub name: String,
    pub path: String,
    /// On-disk size in MiB (for display + a hint at delete time).
    pub size_mb: Option<u64>,
    /// Paired vision encoder (mmproj) path — present for folder-layout vision
    /// models, so the picker can badge them before loading.
    pub mmproj: Option<String>,
    /// Weight format: "gguf" (llama.cpp) or "mlx" (Apple-Silicon sidecar).
    pub format: &'static str,
    /// Vision-capable once loaded (GGUF: paired mmproj; MLX: built-in tower).
    pub vision: bool,
    /// "chat", "image" (a diffusion model — loading it opens the image
    /// studio) or "music" (loading it opens the music studio).
    pub kind: &'static str,
    /// An image or music model's family ("Qwen-Image 2.1", "YuE2"), for the
    /// picker's badge.
    pub family: Option<String>,
    /// What an image model still lacks (role keys, before any hand-picked
    /// ones from Settings are counted), or a music model (its files).
    pub missing: Vec<String>,
}

/// The main weights inside a folder-layout GGUF model: the largest non-mmproj
/// `.gguf` (folders normally hold exactly one, plus an optional encoder).
fn main_gguf_in_dir(dir: &std::path::Path) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("gguf")))
        .filter(|p| {
            !p.file_name()
                .and_then(|s| s.to_str())
                .is_some_and(|n| n.to_lowercase().contains("mmproj"))
        })
        .collect();
    candidates.sort_by_key(|p| std::fs::metadata(p).map(|m| m.len()).unwrap_or(0));
    candidates.pop()
}

/// Where a chosen models folder is remembered. A plain path in a text file,
/// next to the other markers this app keeps — nothing here is worth a schema.
const MODELS_ROOT_FILE: &str = "models-root.txt";

/// The models folder the user chose, if one is set and still reachable.
///
/// Weights are the largest thing this app touches by two orders of magnitude,
/// and on Windows both default locations sit on the system drive, so "only C:"
/// is a real corner to be stuck in (issue #12).
///
/// An unreachable path — an external disk not plugged in, a share not mounted —
/// reads as "not set" rather than as an error. The models kept there are
/// missing from the list for that run, which is true and self-explaining; the
/// setting is still on disk and starts working again when the disk comes back.
/// Pure over a base dir so the resolution is testable without an app handle.
fn models_root_at(base: &Path) -> Option<PathBuf> {
    let raw = std::fs::read_to_string(base.join(MODELS_ROOT_FILE)).ok()?;
    let p = PathBuf::from(raw.trim());
    (!raw.trim().is_empty() && p.is_dir()).then_some(p)
}

/// The chosen models folder for this app, when set and reachable.
pub(crate) fn models_root(app: &tauri::AppHandle) -> Option<PathBuf> {
    models_root_at(&app.path().app_data_dir().ok()?)
}

/// Where new models are written — downloaded, imported, or created: the
/// folder Settings shows as the models folder.
///
/// That is the chosen folder when there is one. Without a choice, Settings
/// shows — and "Open models folder" opens — the first default root that has
/// models in it, which on Windows is the `models` folder beside the program
/// (an install on D: keeps its models on D:); downloads went to app-data
/// `models/` on C: all the same, into a folder Settings never named. They go
/// where Settings points now, when that folder takes a file; app-data
/// otherwise, as before.
pub(crate) fn models_write_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if let Some(root) = models_root(app) {
        return Ok(root);
    }
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?.join("models");
    Ok(write_dir_for(model_dirs(app), data))
}

/// Without a chosen folder: the first default root holding models, when it can
/// be written to, else `data`. Not on macOS, whose other roots are inside the
/// app bundle (writing there breaks its signature).
fn write_dir_for(roots: Vec<PathBuf>, data: PathBuf) -> PathBuf {
    #[cfg(not(target_os = "macos"))]
    if let Some(shown) = roots.into_iter().find(|d| dir_has_models(d)) {
        if shown == data || check_models_root(&shown).is_ok() {
            return shown;
        }
    }
    #[cfg(target_os = "macos")]
    let _ = roots;
    data
}

/// Where a download goes: `models_write_dir`, but never instead of a chosen
/// folder that is not there right now (a disk not plugged in) — the weights
/// would land on the system drive, in a folder the user never picked.
pub(crate) fn models_download_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    if let Some(chosen) = std::fs::read_to_string(base.join(MODELS_ROOT_FILE))
        .ok()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
    {
        if !Path::new(&chosen).is_dir() {
            return Err(trf!(
                "模型文件夹 {chosen} 现在不可用(磁盘未连接?),没有下载。连上后再试,或在设置里换一个文件夹。",
                "the models folder {chosen} is not available right now (a disk not connected?), so nothing was downloaded. Try again once it is, or choose another folder in Settings."
            ));
        }
    }
    models_write_dir(app)
}

/// Which roots are scanned, given a choice and the defaults.
///
/// A chosen folder REPLACES them rather than joining them. "Change location"
/// has to mean what it says: scanning the old places as well leaves the picker
/// showing exactly what it showed before, so the setting reads as broken —
/// which is how it was first reported. Nothing is deleted by this; the models
/// in the old locations are still on disk, and Reset lists them again.
fn roots_for(chosen: Option<PathBuf>, defaults: Vec<PathBuf>) -> Vec<PathBuf> {
    match chosen {
        Some(root) => vec![root],
        None => defaults,
    }
}

/// Directories scanned for models: the folder the user chose, or — when none
/// has been — a `models/` folder next to the executable (the install dir),
/// one under app-data (always writable), and one in the app's resources.
pub(crate) fn model_dirs(app: &tauri::AppHandle) -> Vec<PathBuf> {
    let mut defaults = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            defaults.push(parent.join("models"));
        }
    }
    if let Ok(data) = app.path().app_data_dir() {
        defaults.push(data.join("models"));
    }
    if let Ok(res) = app.path().resource_dir() {
        defaults.push(res.join("models"));
    }
    defaults.dedup();
    roots_for(models_root(app), defaults)
}

/// One-time layout migration: every loose `*.gguf` sitting directly in a
/// models root moves into its own folder (`models/Foo.gguf` →
/// `models/Foo/Foo.gguf`). The folder layout is the only one `list_models`
/// recognizes — one folder per model, with an optional `mmproj*.gguf` beside
/// the weights for vision models. Best-effort and idempotent; a same-volume
/// rename is instant even for 20 GB files.
pub fn migrate_models_layout(app: &tauri::AppHandle) {
    for dir in model_dirs(app) {
        migrate_models_dir(&dir);
    }
}

/// Loose MAIN model files sitting directly in a models root — the pre-folder
/// layout that `list_models` no longer shows. mmproj-only leftovers don't
/// count: they were never listed as models, so there's nothing user-visible
/// to organize.
fn loose_main_ggufs(dir: &std::path::Path) -> Vec<PathBuf> {
    let Ok(rd) = std::fs::read_dir(dir) else { return Vec::new() };
    rd.flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.is_file()
                && p.extension().is_some_and(|x| x.eq_ignore_ascii_case("gguf"))
                && !p
                    .file_name()
                    .and_then(|s| s.to_str())
                    .is_some_and(|n| n.to_lowercase().contains("mmproj"))
        })
        .collect()
}

/// Startup entry point for the models-folder migration.
///
/// Normal operation is unchanged: loose GGUFs are silently organized into the
/// folder layout on every launch (drop-in convenience). The ONE addition is a
/// friendly heads-up for users updating from an old version: on the FIRST
/// launch of a build that has this feature, if models are still sitting loose
/// in a models root, ask once with a native dialog and organize on click.
///
/// A marker file in app-data (survives updates) makes it strictly one-time.
/// Fresh installs and users with no loose files never see the dialog — the
/// marker is written silently on their first launch, and silent migration
/// takes over from then on.
pub fn migrate_or_prompt_models(app: &tauri::AppHandle) {
    let marker = app
        .path()
        .app_data_dir()
        .ok()
        .map(|d| d.join("models-migrate-prompted"));

    // Already past the one-time gate (or no app-data dir) → keep the existing
    // silent behavior.
    if marker.as_ref().is_none_or(|m| m.exists()) {
        migrate_models_layout(app);
        return;
    }
    let marker = marker.unwrap();

    let loose: usize = model_dirs(app).iter().map(|d| loose_main_ggufs(d).len()).sum();
    // Record that this build has done its one-time check, whatever happens next
    // (so a later drop-in on a fresh install never triggers the update dialog).
    let _ = std::fs::write(&marker, "1");

    if loose == 0 {
        // Fresh install / already organized — no dialog, just the usual silent
        // pass (also pairs any stray mmproj).
        migrate_models_layout(app);
        return;
    }

    prompt_models_migration(app, loose);
}

/// Show the one-time native dialog and organize loose models on confirmation.
fn prompt_models_migration(app: &tauri::AppHandle, n: usize) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

    let title = trf!("整理模型文件", "Organize models");
    let msg = trf!(
        "检测到 {n} 个旧版本散放的模型文件。新版本按「一个模型一个文件夹」管理 —— 点击「立即整理」自动归位（只移动文件位置，不删除任何内容，20GB 大模型也是秒级完成）。\n选择「以后再说」则暂不整理。",
        "Found {n} loose model file(s) from an older version. This version keeps one folder per model — click Organize to move them into place (files are only relocated, never deleted; instant even for 20 GB models). Or choose Later to skip for now."
    );
    let handle = app.clone();
    app.dialog()
        .message(msg)
        .title(title.clone())
        .buttons(MessageDialogButtons::OkCancelCustom(
            trf!("立即整理", "Organize").into(),
            trf!("以后再说", "Later").into(),
        ))
        .show(move |organize| {
            if !organize {
                return;
            }
            migrate_models_layout(&handle);
            handle
                .dialog()
                .message(trf!(
                    "已整理好 {n} 个模型，现在可以在模型列表里直接选用。",
                    "Organized {n} model(s) — they now appear in the model list."
                ))
                .title(title)
                .show(|_| {});
        });
}

fn migrate_models_dir(dir: &std::path::Path) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let entries: Vec<PathBuf> = rd.flatten().map(|e| e.path()).collect();
    let is_gguf =
        |p: &PathBuf| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("gguf"));
    let is_mmproj = |p: &PathBuf| {
        p.file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|n| n.to_lowercase().contains("mmproj"))
    };

    // Pass 1: loose main GGUFs → their own folders.
    for p in &entries {
        if !p.is_file() || !is_gguf(p) || is_mmproj(p) {
            continue;
        }
        let (Some(stem), Some(name)) = (p.file_stem().and_then(|s| s.to_str()), p.file_name())
        else {
            continue;
        };
        let dest = dir.join(stem).join(name);
        if dest.exists() {
            eprintln!(
                "models migration: {} already exists; leaving {} in place",
                dest.display(),
                p.display()
            );
            continue;
        }
        if std::fs::create_dir_all(dir.join(stem)).is_err() {
            continue; // read-only dir (install/resource) — nothing to do
        }
        match std::fs::rename(p, &dest) {
            Ok(()) => eprintln!("models migration: {} -> {}", p.display(), dest.display()),
            Err(e) => eprintln!("models migration failed for {}: {e}", p.display()),
        }
    }

    // Pass 2: a loose mmproj joins the single name-affine model folder, if
    // exactly one matches. Ambiguous or unmatched ones stay in the root
    // (harmless — mmproj files are never listed as models).
    for p in &entries {
        if !p.is_file() || !is_gguf(p) || !is_mmproj(p) {
            continue;
        }
        let Some(name) = p.file_name().and_then(|s| s.to_str()) else { continue };
        let lower = name.to_lowercase();
        let mut hits: Vec<PathBuf> = Vec::new();
        if let Ok(rd) = std::fs::read_dir(dir) {
            for f in rd.flatten() {
                let fp = f.path();
                let Some(fstem) = fp.file_name().and_then(|s| s.to_str()) else { continue };
                if !fp.is_dir() {
                    continue;
                }
                let token = fstem
                    .to_lowercase()
                    .split(['-', '_', '.'])
                    .next()
                    .unwrap_or_default()
                    .to_string();
                if token.len() >= 3 && lower.contains(&token) {
                    hits.push(fp);
                }
            }
        }
        if let [folder] = hits.as_slice() {
            let dest = folder.join(name);
            if !dest.exists() && std::fs::rename(p, &dest).is_ok() {
                eprintln!("models migration: {} -> {}", p.display(), dest.display());
            }
        }
    }
}

/// Make sure at least one `models/` folder exists so users have a place to
/// drop GGUF files. Best-effort.
pub fn ensure_models_dir(app: &tauri::AppHandle) {
    // Wherever models are written — the chosen folder, or app-data. This one
    // matters most: it is the download target.
    if let Ok(dir) = models_write_dir(app) {
        let _ = std::fs::create_dir_all(&dir);
    }
    // macOS: nothing else. Creating a folder next to the executable would put
    // it *inside* the .app bundle (Contents/MacOS/models) — invisible to the
    // user, and it breaks the code-signature seal.
    #[cfg(not(target_os = "macos"))]
    for dir in model_dirs(app) {
        if std::fs::create_dir_all(&dir).is_ok() {
            // The install-dir one may be read-only; app-data one always works.
        }
    }
}

/// Open a file path or URL in the OS default app WITHOUT forking.
///
/// The `open` crate (which `tauri_plugin_opener` uses for its detached variant)
/// does a manual `fork()` to detach the child. In this process — a multithreaded
/// WebKit host — a `fork()` followed by any allocation in the child trips the
/// libmalloc fork-child assertion on macOS, crashing the whole app
/// (non-deterministically, hence "sometimes slow, often crashes"). A plain
/// `Command::spawn` goes through `posix_spawn`, which is atomic and fork-free, so
/// it's both safe and fast. A short reaper thread `wait()`s the launcher child
/// (which exits in milliseconds) so we don't leak zombies.
pub(crate) fn open_default(target: &str) -> Result<(), String> {
    #[allow(unused_mut)]
    let mut cmd;
    #[cfg(target_os = "macos")]
    {
        cmd = std::process::Command::new("/usr/bin/open");
        cmd.arg(target);
    }
    #[cfg(target_os = "windows")]
    {
        // NOT `cmd /C start`: cmd flashes a console window, and its parser
        // splits an unquoted URL at `&` (links with query strings opened
        // truncated). Both replacements are GUI processes — no console:
        //  • URLs → rundll32 FileProtocolHandler (explorer silently DROPS a
        //    URL's query string — verified with a local listener).
        //  • files/folders → explorer (its native job).
        if target.starts_with("http://") || target.starts_with("https://") {
            cmd = std::process::Command::new("rundll32");
            cmd.arg("url.dll,FileProtocolHandler").arg(target);
        } else {
            cmd = std::process::Command::new("explorer");
            cmd.arg(target);
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        use crate::hostenv::HostEnv;
        cmd = std::process::Command::new("xdg-open");
        cmd.arg(target).host_env();
    }
    match cmd.spawn() {
        Ok(mut child) => {
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            Ok(())
        }
        Err(e) => Err(trf!("无法打开:{e}", "failed to open: {e}")),
    }
}

/// A file pasted into an input — a screenshot, a picture copied from a page, a
/// file copied in Finder or Explorer — written where an attachment can point
/// at it for good: a message keeps the path of its picture. Returns the path.
#[tauri::command]
pub fn save_pasted_file(app: tauri::AppHandle, name: String, data: String) -> Result<String, String> {
    use tauri::Manager;
    const MAX: usize = 100 * 1024 * 1024;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|e| trf!("粘贴的文件无法读取:{e}", "the pasted file could not be read: {e}"))?;
    if bytes.is_empty() || bytes.len() > MAX {
        return Err(trf!("粘贴的文件为空或超过 100 MB", "the pasted file is empty or over 100 MB"));
    }
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("attachments");
    std::fs::create_dir_all(&dir).map_err(crate::agent::io_said)?;
    let path = dir.join(pasted_name(&name, &bytes, chrono::Local::now()));
    std::fs::write(&path, &bytes).map_err(crate::agent::io_said).map_err(|e| trf!("无法保存粘贴的文件:{e}", "could not save the pasted file: {e}"))?;
    Ok(path.to_string_lossy().into_owned())
}

/// The name a pasted file is saved under: its own, made safe, after the time
/// it was pasted — a screenshot's own name is the same every time
/// ("image.png"), and two must not take each other's place.
fn pasted_name(name: &str, bytes: &[u8], now: chrono::DateTime<chrono::Local>) -> String {
    let own = std::path::Path::new(name)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let mut safe: String = own
        .chars()
        .map(|c| if c.is_alphanumeric() || matches!(c, '.' | '-' | '_') { c } else { '_' })
        .collect();
    if safe.trim_matches(|c| c == '.' || c == '_').is_empty() {
        // A picture with no name of its own: named for what it is.
        let ext = if bytes.starts_with(b"\x89PNG") {
            "png"
        } else if bytes.starts_with(&[0xFF, 0xD8]) {
            "jpg"
        } else if bytes.len() > 12 && &bytes[8..12] == b"WEBP" {
            "webp"
        } else {
            "bin"
        };
        safe = format!("pasted.{ext}");
    }
    let tail: String = safe.chars().rev().take(80).collect::<Vec<_>>().into_iter().rev().collect();
    format!("{}-{}", now.format("%Y%m%d-%H%M%S%3f"), tail)
}

/// Open a URL (or local file) in the user's default browser/app. Used by the
/// frontend for source links and previews; fork-free (see `open_default`).
#[tauri::command]
pub fn open_external(target: String) -> Result<(), String> {
    open_default(&target)
}

/// Native webview page zoom (Settings → UI scale). CSS `zoom` reflows the
/// document but not the viewport, so fixed/vw elements overflow and the
/// backdrop shows through when shrinking; the platform zoom (WKWebView
/// pageZoom / WebView2 zoom factor) scales everything coherently instead.
#[tauri::command]
pub fn set_ui_zoom(window: tauri::WebviewWindow, factor: f64) -> Result<(), String> {
    window
        .set_zoom(factor.clamp(0.5, 2.0))
        .map_err(|e| e.to_string())
}

/// Lightweight "does this models root hold at least one model?" probe — a
/// subfolder with a GGUF inside (or an MLX folder on macOS). Mirrors the
/// canonical layout `list_models` scans, without the full metadata pass.
fn dir_has_models(dir: &std::path::Path) -> bool {
    let Ok(rd) = std::fs::read_dir(dir) else { return false };
    for entry in rd.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        #[cfg(target_os = "macos")]
        if crate::inference::mlx::is_mlx_dir(&path) || crate::imagegen::probe::is_mlx_image_dir(&path) {
            return true;
        }
        if let Ok(sub) = std::fs::read_dir(&path) {
            for e in sub.flatten() {
                let p = e.path();
                if p.is_file()
                    && p.extension().is_some_and(|x| x.eq_ignore_ascii_case("gguf"))
                {
                    return true;
                }
            }
        }
    }
    false
}

/// Reveal the models folder in the file manager (Finder/Explorer).
///
/// Several roots are scanned for models (`model_dirs`) but downloads land in
/// app-data — for users upgrading from an old install the models often live in
/// a DIFFERENT root (e.g. next to the exe on Windows). Opening a hardcoded
/// app-data folder then shows them an empty directory. So: open the first root
/// that actually contains models; only when none does, fall back to the
/// writable app-data root (the download target), creating it if needed.
#[tauri::command]
pub fn open_models_dir(app: tauri::AppHandle) -> Result<String, String> {
    // Organize any freshly dropped-in loose GGUFs first, so what the user sees
    // in the opened folder matches what the picker lists.
    migrate_models_layout(&app);

    // An explicit choice wins outright, empty or not. Falling through to
    // "the first root that has models in it" is right when nobody has chosen
    // anything — an upgrader's models often sit next to the exe — but once a
    // folder has been picked, opening a different one makes the setting look
    // like it did nothing (and the newly chosen folder is empty precisely
    // when the user most wants it opened, to put something in it).
    let dir = folder_to_reveal(
        models_root(&app),
        model_dirs(&app).into_iter().find(|d| dir_has_models(d)),
        models_write_dir(&app)?,
    );
    std::fs::create_dir_all(&dir).map_err(crate::agent::io_said)?;
    let path = dir.to_string_lossy().to_string();
    open_default(&path)?;
    Ok(path)
}

/// Which folder "open models folder" should reveal.
///
/// An explicit choice wins outright, empty or not. Preferring "the first root
/// that actually has models in it" is right when nobody has chosen anything —
/// an upgrader's models often sit next to the exe, and opening an empty
/// app-data folder would show them nothing they recognise. But once a folder
/// has been picked, opening a different one makes the setting look like it did
/// nothing; and a chosen folder is emptiest exactly when the user most wants
/// it opened, which is to put the first model into it.
fn folder_to_reveal(
    chosen: Option<PathBuf>,
    first_with_models: Option<PathBuf>,
    write_dir: PathBuf,
) -> PathBuf {
    chosen.or(first_with_models).unwrap_or(write_dir)
}

/// What Settings shows for the models folder.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelsRootInfo {
    /// The folder the user chose, exactly as they chose it — present even when
    /// it is currently unreachable, so the setting can say so instead of
    /// silently reverting to the default behind their back.
    pub custom: Option<String>,
    /// Where models are actually being read from and written to right now.
    pub effective: String,
    /// False when a chosen folder is not there (disk unplugged, share down).
    pub available: bool,
}

#[tauri::command(async)]
pub fn get_models_root(app: tauri::AppHandle) -> Result<ModelsRootInfo, String> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let custom = std::fs::read_to_string(base.join(MODELS_ROOT_FILE))
        .ok()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty());
    let available = custom.as_deref().is_none_or(|p| Path::new(p).is_dir());
    // The folder "Open models folder" reveals, from the same choice it makes.
    // Settings showed the download folder here while the button could open
    // another — the old `models` folder next to the executable, which is where
    // an upgrader's models are — so the path read as one place and the button
    // went to another (issue #18).
    let shown = folder_to_reveal(
        models_root(&app),
        model_dirs(&app).into_iter().find(|d| dir_has_models(d)),
        models_write_dir(&app)?,
    );
    Ok(ModelsRootInfo {
        effective: shown.to_string_lossy().to_string(),
        custom,
        available,
    })
}

/// Does `parent` name one of the models roots?
///
/// The answer decides whether deleting a model removes THE FILE or THE FOLDER
/// AROUND IT, so a root that is not in the list is not a cosmetic omission: a
/// loose `.gguf` sitting directly in an unrecognised root would take every
/// other model in that folder with it. This is why a chosen models folder
/// (issue #12) has to be in `model_dirs`, and why that is worth a test.
fn is_models_root(dirs: &[PathBuf], parent: Option<&Path>) -> bool {
    let Some(p) = parent else { return true };
    dirs.iter().any(|d| d.canonicalize().is_ok_and(|dc| dc == *p))
}

/// Is this folder fit to keep models in? Existing, a directory, and provably
/// writable.
///
/// Writability is settled by writing, not by reading permissions: a read-only
/// mount, a full disk, a folder someone else owns and a Windows path the
/// installer never granted all fail for different reasons and mean the same
/// thing here. Checking now is the point — the alternative is a setting that
/// looks accepted and then breaks every download that follows it, far from
/// anything that would explain why.
fn check_models_root(dir: &Path) -> Result<(), String> {
    if !dir.is_dir() {
        return Err(trf!("找不到这个文件夹:{}", "no such folder: {}", dir.display()));
    }
    let probe = dir.join(".chaty-write-test");
    std::fs::write(&probe, b"ok")
        .map_err(|e| trf!("这个文件夹不可写:{}", "this folder is not writable: {}", e))?;
    let _ = std::fs::remove_file(&probe);
    Ok(())
}

/// Choose where models live, or pass `None` to go back to the default.
///
/// Checked before it is accepted, because the failure this prevents is
/// invisible: a folder that cannot be written to takes every later download
/// down with it, one at a time, far from here. A directory that exists and
/// accepts a file is the whole contract.
/// What changed, so the UI can say it out loud.
#[derive(serde::Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ModelsRootChange {
    /// Models that were listed before and are not any more — they live in the
    /// locations this choice replaced. Nothing was moved or deleted; they come
    /// back on Reset. Reported because a list quietly getting shorter is the
    /// kind of thing a user discovers much later and mistrusts.
    pub hidden: usize,
}

#[tauri::command]
pub fn set_models_root(
    app: tauri::AppHandle,
    path: Option<String>,
) -> Result<ModelsRootChange, String> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&base).map_err(crate::agent::io_said)?;
    let marker = base.join(MODELS_ROOT_FILE);
    // Counted through the real listing rather than guessed at, before and
    // after, so the number means "models that disappeared from your picker"
    // however the roots are resolved.
    let before = list_models(app.clone()).map(|m| m.len()).unwrap_or(0);
    match path.map(|p| p.trim().to_string()).filter(|p| !p.is_empty()) {
        None => {
            let _ = std::fs::remove_file(&marker);
        }
        Some(raw) => {
            let dir = PathBuf::from(&raw);
            check_models_root(&dir)?;
            std::fs::write(&marker, &raw).map_err(crate::agent::io_said)?;
            // Loose GGUFs dropped into the new folder get the same
            // one-folder-per-model tidy-up the default roots receive, so the
            // picker lists them immediately.
            migrate_models_dir(&dir);
        }
    }
    let after = list_models(app).map(|m| m.len()).unwrap_or(0);
    Ok(ModelsRootChange { hidden: before.saturating_sub(after) })
}

/// Reveal the app's data folder (conversation DB, models, KB indexes) in the
/// file manager so users can back it up or inspect what's stored on disk.
#[tauri::command]
pub fn open_data_dir(app: tauri::AppHandle) -> Result<String, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(crate::agent::io_said)?;
    let path = dir.to_string_lossy().to_string();
    open_default(&path)?;
    Ok(path)
}

/// Write an HTML document to app-data and open it in the default browser. Used
/// by Deep Research to export a report as PDF: WKWebView's own `window.print()`
/// is a no-op, but the system browser prints (and saves as PDF, CJK included)
/// reliably. Returns the file path.
#[tauri::command(async)]
pub fn open_html_report(
    app: tauri::AppHandle,
    html: String,
    name: Option<String>,
) -> Result<String, String> {
    let stem = name.unwrap_or_else(|| "page".into());
    // Keep Canvas pages out of the deep-research `reports` folder — they're a
    // different thing, so they get their own folder.
    let subdir = match stem.as_str() {
        "canvas" => "canvas",
        _ => "reports",
    };
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join(subdir);
    std::fs::create_dir_all(&dir).map_err(crate::agent::io_said)?;
    // Name the file after its content, not the clock: opening the same canvas
    // twice used to leave a second timestamped copy in the folder every time.
    // A different variant still hashes differently and gets its own file.
    let path = dir.join(format!("{stem}-{}.html", content_name(html.as_bytes())));
    if !path.exists() {
        std::fs::write(&path, html)
            .map_err(|e| trf!("写入文件失败:{e}", "failed to write file: {e}"))?;
        // Distinct variants still accumulate — keep the folder from growing
        // without bound, newest first. Only on a fresh write, so reopening an
        // existing page never disturbs the directory.
        prune_exports(&dir, "html", 60);
    }
    let p = path.to_string_lossy().to_string();
    open_default(&p)?;
    Ok(p)
}

/// Canvas sessions (version history per opened document) live as one JSON
/// file per session under app-data/canvas-sessions/. The in-memory map alone
/// meant every iteration was gone after an app restart (owner report) — the
/// chat message only carries v1.
fn canvas_sessions_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("canvas-sessions");
    std::fs::create_dir_all(&dir).map_err(crate::agent::io_said)?;
    Ok(dir)
}

/// Keep the newest `keep` session files; delete the rest. Sorted by mtime.
/// Stable file name for a document's content, so the same page always maps to
/// the same file. Not cryptographic and not stable across toolchains — the
/// worst a changed hash can do is write one extra copy.
fn content_name(bytes: &[u8]) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    bytes.hash(&mut h);
    format!("{:016x}", h.finish())
}

fn prune_canvas_sessions(dir: &Path, keep: usize) {
    prune_exports(dir, "json", keep)
}

/// Keep the newest `keep` files of one extension, delete the rest.
fn prune_exports(dir: &Path, ext: &str, keep: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<(std::time::SystemTime, std::path::PathBuf)> = entries
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == ext))
        .filter_map(|e| {
            let m = e.metadata().ok()?.modified().ok()?;
            Some((m, e.path()))
        })
        .collect();
    if files.len() <= keep {
        return;
    }
    files.sort_by(|a, b| b.0.cmp(&a.0)); // newest first
    for (_, p) in files.into_iter().skip(keep) {
        let _ = std::fs::remove_file(p);
    }
}

/// Persist one canvas session (key = content hash chosen by the frontend).
// Synchronous on purpose: the canvas saves on every version change without
// waiting, and saves run in call order only while they run on one thread —
// off it, an older save could land after a newer one and drop a version.
#[tauri::command]
pub fn canvas_session_save(app: tauri::AppHandle, key: String, data: String) -> Result<(), String> {
    // The key is a frontend-computed hex hash — refuse anything path-like.
    if key.is_empty() || key.len() > 64 || !key.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(trf!("画布会话标识无效", "bad canvas session key"));
    }
    let dir = canvas_sessions_dir(&app)?;
    std::fs::write(dir.join(format!("{key}.json")), data).map_err(crate::agent::io_said)?;
    prune_canvas_sessions(&dir, 100);
    Ok(())
}

/// Load one canvas session; Ok(None) when there is none.
#[tauri::command(async)]
pub fn canvas_session_load(app: tauri::AppHandle, key: String) -> Result<Option<String>, String> {
    if key.is_empty() || key.len() > 64 || !key.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(trf!("画布会话标识无效", "bad canvas session key"));
    }
    let dir = canvas_sessions_dir(&app)?;
    match std::fs::read_to_string(dir.join(format!("{key}.json"))) {
        Ok(s) => Ok(Some(s)),
        Err(_) => Ok(None),
    }
}

/// Multi-part GGUFs: only the first shard is loadable (llama.cpp pulls in the
/// rest), so later shards must not show up as their own models. Returns the
/// shard number of a `…-00002-of-00003.gguf` name.
pub(crate) fn gguf_shard_index(name: &str) -> Option<u32> {
    let stem = name.strip_suffix(".gguf").unwrap_or(name);
    // The cut is a BYTE offset, and a name outside ASCII can put it inside a
    // character — slicing there panics (中aaaaaaaaaaaaa.gguf lands on byte 1
    // of a three-byte character). The pattern is ASCII, so a cut that is not
    // a character boundary cannot be one.
    if stem.len() > 15 && stem.is_char_boundary(stem.len() - 15) {
        let tail = &stem[stem.len() - 15..];
        let tb = tail.as_bytes();
        if tb[0] == b'-'
            && tb[1..6].iter().all(|c| c.is_ascii_digit())
            && &tail[6..10] == "-of-"
            && tb[10..15].iter().all(|c| c.is_ascii_digit())
        {
            return tail[1..6].parse().ok();
        }
    }
    None
}

/// Every file of a GGUF that llama.cpp splits across several (…-00001-of-00002
/// and its siblings), or the one file when it is not split.
pub(crate) fn gguf_parts(path: &Path) -> Vec<PathBuf> {
    let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
        return vec![path.to_path_buf()];
    };
    let lower = name.to_lowercase();
    if gguf_shard_index(&lower).is_none() {
        return vec![path.to_path_buf()];
    }
    // "<stem>-00001-of-00002.gguf": the parts share "<stem>-" and "-of-00002.gguf".
    let stem = lower.strip_suffix(".gguf").unwrap_or(&lower);
    let (head, tail) = (&stem[..stem.len() - 15], &stem[stem.len() - 9..]);
    let mut parts: Vec<PathBuf> = path
        .parent()
        .and_then(|d| std::fs::read_dir(d).ok())
        .map(|rd| {
            rd.flatten()
                .map(|e| e.path())
                .filter(|p| {
                    p.file_name().and_then(|s| s.to_str()).is_some_and(|n| {
                        let n = n.to_lowercase();
                        let s = n.strip_suffix(".gguf").unwrap_or(&n);
                        n.ends_with(".gguf")
                            && gguf_shard_index(&n).is_some()
                            && s.len() == stem.len()
                            && s.starts_with(head)
                            && s.ends_with(tail)
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    if parts.is_empty() {
        parts.push(path.to_path_buf());
    }
    parts.sort();
    parts
}

/// What a model takes on disk, all of it, in MiB: a GGUF's every part and the
/// vision encoder paired with it; a model that is a folder (MLX), everything
/// in the folder — weights, tokenizer, configs.
pub(crate) fn model_disk_mb(path: &Path) -> Option<u64> {
    fn tree(p: &Path, depth: u32) -> u64 {
        std::fs::read_dir(p)
            .map(|rd| {
                rd.flatten()
                    .map(|e| match e.file_type() {
                        // A linked folder could lead back up: not followed.
                        Ok(t) if t.is_dir() => if depth < 8 { tree(&e.path(), depth + 1) } else { 0 },
                        _ => std::fs::metadata(e.path()).map(|m| m.len()).unwrap_or(0),
                    })
                    .sum()
            })
            .unwrap_or(0)
    }
    let meta = std::fs::metadata(path).ok()?;
    let bytes = if meta.is_dir() {
        tree(path, 0)
    } else if path.extension().is_some_and(|x| x.eq_ignore_ascii_case("gguf")) {
        let parts: u64 = gguf_parts(path).iter().filter_map(|p| std::fs::metadata(p).ok()).map(|m| m.len()).sum();
        let mmproj = crate::inference::llama::find_mmproj(&path.to_string_lossy())
            .and_then(|p| std::fs::metadata(p).ok())
            .map(|m| m.len())
            .unwrap_or(0);
        parts + mmproj
    } else {
        meta.len()
    };
    Some(bytes / (1024 * 1024))
}

/// List `.gguf` models discovered in the scanned directories, for the in-app
/// hot-swap picker.
#[tauri::command(async)]
pub fn list_models(app: tauri::AppHandle) -> Result<Vec<ModelEntry>, String> {
    // Loose GGUFs dropped into a models root WHILE the app runs get organized
    // right here, so reopening the picker is enough — no restart. Idempotent
    // and cheap (one read_dir per root; a same-volume rename is instant).
    migrate_models_layout(&app);
    Ok(list_models_in(model_dirs(&app)))
}

/// The models folders as they are found without the app's window (acp): the
/// chosen folder, or the defaults beside this program and in the app's data.
pub(crate) fn model_dirs_standalone() -> Vec<PathBuf> {
    let data = crate::errlog::chaty_data_dir();
    let mut defaults = Vec::new();
    if let Some(dir) = std::env::current_exe().ok().as_deref().and_then(Path::parent) {
        defaults.push(dir.join("models"));
    }
    defaults.push(data.join("models"));
    roots_for(models_root_at(&data), defaults)
}

/// Where a model downloaded without the app's window goes: where the app would
/// put it.
pub(crate) fn models_download_dir_standalone() -> Result<PathBuf, String> {
    let base = crate::errlog::chaty_data_dir();
    match models_root_at(&base) {
        Some(chosen) => Ok(chosen),
        None => {
            let data = base.join("models");
            std::fs::create_dir_all(&data).map_err(crate::agent::io_said)?;
            Ok(write_dir_for(model_dirs_standalone(), data))
        }
    }
}

/// Every model in these models folders, by name.
pub(crate) fn list_models_in(roots: Vec<PathBuf>) -> Vec<ModelEntry> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    // A GGUF whose name mentions "mmproj" is a vision encoder, not a chat
    // model — paired via `find_mmproj`, never listed as its own entry.
    let is_mmproj = |p: &PathBuf| {
        p.file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|n| n.to_lowercase().contains("mmproj"))
    };
    let shard_of = gguf_shard_index;
    let push = |path: PathBuf, out: &mut Vec<ModelEntry>, seen: &mut HashSet<PathBuf>| {
        if !path
            .extension()
            .is_some_and(|x| x.eq_ignore_ascii_case("gguf"))
            || is_mmproj(&path)
            // A part of a music model (a VAE, a package component) is no
            // chat model; the music model itself is listed by push_music.
            || crate::musicgen::probe::is_audiocpp_file(&path)
        {
            return;
        }
        if let Some(n) = path
            .file_name()
            .and_then(|s| s.to_str())
            .and_then(|n| shard_of(&n.to_lowercase()))
        {
            if n != 1 {
                return;
            }
            // The first part of a split model whose others are still coming,
            // or whose download failed: it does not load, and going on with
            // the download makes a model of it.
            let of = path.file_stem().and_then(|s| s.to_str()).and_then(|s| s.rsplit('-').next()).and_then(|s| s.parse().ok());
            if of.is_some_and(|of: usize| gguf_parts(&path).len() < of)
                && path.parent().and_then(|d| std::fs::read_dir(d).ok()).is_some_and(|rd| {
                    rd.flatten().any(|e| e.path().extension().is_some_and(|x| x == "part"))
                })
            {
                return;
            }
        }
        let canon = path.canonicalize().unwrap_or_else(|_| path.clone());
        if seen.insert(canon) {
            let name = path
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default();
            let mmproj = crate::inference::llama::find_mmproj(&path.to_string_lossy())
                .map(|p| p.to_string_lossy().to_string());
            // Honest on-disk footprint: every part of the weights + the
            // paired vision encoder.
            let size_mb = model_disk_mb(&path);
            out.push(ModelEntry {
                name,
                path: path.to_string_lossy().to_string(),
                size_mb,
                vision: mmproj.is_some(),
                mmproj,
                format: "gguf",
                kind: "chat",
                family: None,
                missing: Vec::new(),
            });
        }
    };
    // MLX model folders (config.json + safetensors) sit directly under a
    // models root, same one-folder-per-model layout as GGUF. macOS only —
    // the sidecar is Apple-Silicon-specific, so don't tease them elsewhere.
    #[cfg(target_os = "macos")]
    let push_mlx = |path: &PathBuf, out: &mut Vec<ModelEntry>, seen: &mut HashSet<PathBuf>| {
        if !crate::inference::mlx::is_mlx_dir(path) {
            return;
        }
        let canon = path.canonicalize().unwrap_or_else(|_| path.clone());
        if seen.insert(canon) {
            out.push(ModelEntry {
                name: path
                    .file_name()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_default(),
                path: path.to_string_lossy().to_string(),
                size_mb: model_disk_mb(path),
                mmproj: None,
                format: "mlx",
                vision: crate::inference::mlx::mlx_dir_has_vision(path),
                kind: "chat",
                family: None,
                missing: Vec::new(),
            });
        }
    };
    // An image model's folder holds its companions too — a VAE, a text
    // encoder that is itself a chat model GGUF. The denoiser is the model the
    // user picks; the rest belongs to it and is not listed on its own.
    let push_image = |path: PathBuf, out: &mut Vec<ModelEntry>, seen: &mut HashSet<PathBuf>| {
        let canon = path.canonicalize().unwrap_or_else(|_| path.clone());
        if !seen.insert(canon) {
            return;
        }
        let probe = crate::imagegen::probe::probe_image_model(&path, &Default::default(), &roots);
        let mlx = probe.as_ref().is_some_and(|p| p.engine == "mlx");
        out.push(ModelEntry {
            // An MLX image model is a folder: its name is the folder's.
            name: if mlx { path.file_name() } else { path.file_stem() }
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default(),
            path: path.to_string_lossy().to_string(),
            size_mb: probe.as_ref().map(|p| p.size_mb),
            mmproj: None,
            format: if mlx {
                "mlx"
            } else if path.extension().is_some_and(|x| x.eq_ignore_ascii_case("gguf")) {
                "gguf"
            } else {
                "safetensors"
            },
            vision: false,
            kind: "image",
            family: probe.as_ref().map(|p| p.family_name.clone()),
            missing: probe
                .map(|p| p.missing.iter().map(|r| r.key().to_string()).collect())
                .unwrap_or_default(),
        });
    };
    // A music model's folder holds its parts too (a VAE, configs, the other
    // components of a package): each quantization that can be picked is
    // listed, nothing else.
    let push_music = |path: PathBuf, out: &mut Vec<ModelEntry>, seen: &mut HashSet<PathBuf>| {
        let canon = path.canonicalize().unwrap_or_else(|_| path.clone());
        if !seen.insert(canon) {
            return;
        }
        let probe = crate::musicgen::probe::probe_music_model(&path);
        let name = match (&probe, path.parent().and_then(|d| d.file_name()).and_then(|n| n.to_str())) {
            // A package pick is a generically named part: its folder names it.
            (Some(p), Some(folder)) if p.layout == Some(crate::musicgen::family::Layout::MiniMax) => {
                format!("{folder} ({})", p.quant.clone().unwrap_or_default())
            }
            _ => path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default(),
        };
        out.push(ModelEntry {
            name,
            path: path.to_string_lossy().to_string(),
            size_mb: probe.as_ref().map(|p| p.size_mb),
            mmproj: None,
            format: "gguf",
            vision: false,
            kind: "music",
            family: probe.as_ref().map(|p| p.family_name.clone()),
            missing: probe.map(|p| p.missing).unwrap_or_default(),
        });
    };
    // Folder layout ONLY: models/<Name>/{model.gguf[, mmproj-*.gguf]} — one
    // folder per model. Loose GGUFs directly in a models root are migrated
    // into folders at startup (`migrate_models_layout`) and are deliberately
    // not listed, so the picker always reflects the canonical layout.
    for dir in roots.clone() {
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in rd.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            #[cfg(target_os = "macos")]
            push_mlx(&path, &mut out, &mut seen);
            if crate::inference::mlx::is_mlx_dir(&path) {
                continue;
            }
            // An MLX image model: the folder is the model.
            if crate::imagegen::probe::is_mlx_image_dir(&path) {
                push_image(path.clone(), &mut out, &mut seen);
                continue;
            }
            if let Ok(sub) = std::fs::read_dir(&path) {
                let files: Vec<PathBuf> = sub.flatten().map(|e| e.path()).collect();
                let denoisers: Vec<PathBuf> =
                    files.iter().filter(|p| crate::imagegen::probe::is_image_model(p)).cloned().collect();
                let music: Vec<PathBuf> =
                    files.iter().filter(|p| crate::musicgen::probe::is_music_model(p)).cloned().collect();
                if !music.is_empty() {
                    for m in music {
                        push_music(m, &mut out, &mut seen);
                    }
                } else if denoisers.is_empty() {
                    for f in files {
                        push(f, &mut out, &mut seen);
                    }
                } else {
                    for d in denoisers {
                        push_image(d, &mut out, &mut seen);
                    }
                }
            }
        }
    }
    out.sort_by_key(|a| a.name.to_lowercase());
    out
}

/// Permanently delete a GGUF file from the models folder. Guarded three ways:
/// the path must end in `.gguf`, must resolve to a location inside a known
/// models directory (no arbitrary file deletion), and must not be the model
/// currently loaded (eject it first).
#[tauri::command]
pub async fn delete_model_file(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<(), String> {
    let target = PathBuf::from(&path);
    // MLX models are folders — remove the whole folder, behind the same
    // guards (must be a real MLX model, inside a models dir, not loaded).
    if target.is_dir() {
        if !crate::inference::mlx::is_mlx_dir(&target) && !crate::imagegen::probe::is_mlx_image_dir(&target) {
            return Err(
                trf!("只能删除模型文件夹", "only model folders can be deleted this way").into()
            );
        }
        let canon = target
            .canonicalize()
            .map_err(|e| trf!("文件夹不存在:{e}", "folder not found: {e}"))?;
        let in_models = model_dirs(&app)
            .iter()
            .any(|d| d.canonicalize().is_ok_and(|dc| canon.starts_with(&dc)));
        if !in_models {
            return Err(
                trf!("该文件夹不在模型文件夹内，已拒绝删除", "folder is outside the models folder; refusing to delete")
                    .into(),
            );
        }
        if let Some(m) = state.model.read().await.as_ref() {
            let loaded = PathBuf::from(&m.path)
                .canonicalize()
                .unwrap_or_else(|_| PathBuf::from(&m.path));
            if loaded == canon {
                return Err(
                    trf!("无法删除正在使用的模型，请先卸载", "can't delete the model in use — eject it first")
                        .into(),
                );
            }
        }
        return std::fs::remove_dir_all(&canon)
            .map_err(|e| trf!("删除失败:{e}", "delete failed: {e}"));
    }
    if !target
        .extension()
        .is_some_and(|x| x.eq_ignore_ascii_case("gguf"))
        && !crate::imagegen::probe::is_image_model(&target)
    {
        return Err(trf!("只能删除 .gguf 模型文件", "only .gguf model files can be deleted").into());
    }
    let canon = target
        .canonicalize()
        .map_err(|e| trf!("文件不存在:{e}", "file not found: {e}"))?;
    let in_models = model_dirs(&app)
        .iter()
        .any(|d| d.canonicalize().is_ok_and(|dc| canon.starts_with(&dc)));
    if !in_models {
        return Err(
            trf!("该文件不在模型文件夹内，已拒绝删除", "file is outside the models folder; refusing to delete")
                .into(),
        );
    }
    if let Some(m) = state.model.read().await.as_ref() {
        let loaded = PathBuf::from(&m.path)
            .canonicalize()
            .unwrap_or_else(|_| PathBuf::from(&m.path));
        if loaded == canon {
            return Err(
                trf!("无法删除正在使用的模型，请先卸载", "can't delete the model in use — eject it first")
                    .into(),
            );
        }
    }
    // Folder-layout vision models live in a dedicated subfolder together with
    // their mmproj — deleting the model removes the whole folder. A model
    // sitting directly in a models root is deleted alone (plus its paired
    // mmproj when nothing else would use it).
    let parent = canon.parent().map(PathBuf::from);
    let parent_is_models_root = is_models_root(&model_dirs(&app), parent.as_deref());
    if parent_is_models_root {
        let mmproj = crate::inference::llama::find_mmproj(&canon.to_string_lossy());
        std::fs::remove_file(&canon).map_err(crate::agent::io_said).map_err(|e| trf!("删除失败:{e}", "delete failed: {e}"))?;
        // The rest of a split model goes with its first part.
        for part in gguf_parts(&canon) {
            if part != canon {
                let _ = std::fs::remove_file(part);
            }
        }
        // Remove a flat-dir mmproj orphaned by this delete (it only paired
        // because this was the folder's single main model).
        if let Some(p) = mmproj {
            if p.parent() == canon.parent() {
                let _ = std::fs::remove_file(p);
            }
        }
    } else {
        let dir = parent.expect("non-root parent");
        std::fs::remove_dir_all(&dir).map_err(crate::agent::io_said).map_err(|e| trf!("删除失败:{e}", "delete failed: {e}"))?;
    }
    Ok(())
}

/// Copy a file from `src` to `dest` (used by "save screenshot to local…").
/// `dest` comes from the native save dialog, so it's a user-chosen location.
#[tauri::command]
pub async fn save_file(src: String, dest: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || std::fs::copy(&src, &dest).map(|_| ()))
        .await
        .map_err(|e| trf!("保存任务异常:{e}", "save task failed: {e}"))?
        .map_err(|e| trf!("保存失败:{e}", "save failed: {e}"))
}

/// Full-resolution image as a data URL (no downscaling) — for the crisp
/// screenshot preview modal. Only re-encodes if the file is huge.
#[tauri::command]
pub async fn image_data_url(path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let bytes = std::fs::read(&path).map_err(crate::agent::io_said).map_err(|e| trf!("读取失败:{e}", "read failed: {e}"))?;
        use base64::Engine as _;
        let lower = path.to_lowercase();
        // Serve PNG/JPEG/etc. verbatim so the preview is pixel-exact; downscale
        // only if the file is very large (> ~12 MB).
        if bytes.len() <= 12 * 1024 * 1024 {
            let mime = if lower.ends_with(".png") {
                "image/png"
            } else if lower.ends_with(".webp") {
                "image/webp"
            } else if lower.ends_with(".gif") {
                "image/gif"
            } else {
                "image/jpeg"
            };
            let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
            return Ok(format!("data:{mime};base64,{b64}"));
        }
        let img = image::load_from_memory(&bytes).map_err(|e| trf!("解码失败:{e}", "decode failed: {e}"))?;
        let scaled = img.thumbnail(2400, 2400);
        let mut buf = std::io::Cursor::new(Vec::new());
        scaled
            .to_rgb8()
            .write_to(&mut buf, image::ImageFormat::Jpeg)
            .map_err(|e| trf!("编码失败:{e}", "encode failed: {e}"))?;
        let b64 = base64::engine::general_purpose::STANDARD.encode(buf.into_inner());
        Ok(format!("data:image/jpeg;base64,{b64}"))
    })
    .await
    .map_err(|e| trf!("图片任务异常:{e}", "image task failed: {e}"))?
}

/// Downscaled data-URL thumbnail of a local image, for chat-bubble previews.
/// (WKWebView can't load arbitrary file paths without the asset protocol; a
/// small JPEG data URL sidesteps that and keeps the DOM light.)
#[tauri::command]
pub async fn image_thumb(path: String, max_dim: Option<u32>) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let img = image::open(&path).map_err(|e| trf!("无法读取图片:{e}", "failed to read image: {e}"))?;
        let max = max_dim.unwrap_or(512).clamp(64, 1024);
        let thumb = img.thumbnail(max, max);
        let mut buf = std::io::Cursor::new(Vec::new());
        // JPEG keeps photo thumbnails tiny; alpha is dropped (fine for previews).
        thumb
            .to_rgb8()
            .write_to(&mut buf, image::ImageFormat::Jpeg)
            .map_err(|e| trf!("缩略图编码失败:{e}", "thumbnail encode failed: {e}"))?;
        use base64::Engine as _;
        let b64 = base64::engine::general_purpose::STANDARD.encode(buf.into_inner());
        Ok(format!("data:image/jpeg;base64,{b64}"))
    })
    .await
    .map_err(|e| trf!("缩略图任务异常:{e}", "thumbnail task failed: {e}"))?
}

/// Rebuild the system-tray menu in the given UI language (`"zh"` | `"en"`).
#[tauri::command]
pub fn set_tray_language(app: tauri::AppHandle, lang: String) -> Result<(), String> {
    let (show, quit) = if lang == "zh" {
        ("显示 Chaty", "退出")
    } else {
        ("Show Chaty", "Quit")
    };
    let show_i = MenuItem::with_id(&app, "show", show, true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let quit_i = MenuItem::with_id(&app, "quit", quit, true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let menu = Menu::with_items(&app, &[&show_i, &quit_i]).map_err(|e| e.to_string())?;
    if let Some(tray) = app.tray_by_id("main-tray") {
        tray.set_menu(Some(menu)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Is the reply this request asks for already being generated?
///
/// The same turn can arrive twice: a page reload replays the request that was
/// in flight when the page went away, so the interface issues one call and the
/// command runs a second time for the same message.
fn turn_already_running(state: &AppState, to: &SaveTarget) -> bool {
    state.live.lock().ok().is_some_and(|l| {
        l.as_ref()
            .is_some_and(|t| t.to.conversation_id == to.conversation_id && t.to.message_id == to.message_id)
    })
}

/// Hold a streaming reply in the app instead of in the page that asked for it.
///
/// A turn can outlive its window: the webview is replaced mid-generation and
/// every send after that goes nowhere. Three things follow, and this handles
/// all three. The send failure is dropped rather than returned, so generation
/// is never stopped by the absence of a listener. The text is accumulated in
/// the app, so the answer exists somewhere other than a page that may be gone.
/// And the listener is a slot rather than a fixed channel, so a page that
/// arrives later can take over and watch the rest of the reply arrive live.
fn live_sink(
    state: &AppState,
    to: SaveTarget,
    onward: Channel<StreamEvent>,
) -> (Channel<StreamEvent>, std::sync::Arc<std::sync::Mutex<String>>, u64) {
    static TURN_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let id = TURN_SEQ.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    let text = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
    let listener = std::sync::Arc::new(std::sync::Mutex::new(Some(onward)));
    if let Ok(mut live) = state.live.lock() {
        *live = Some(crate::state::LiveTurn {
            id,
            to,
            text: text.clone(),
            listener: listener.clone(),
        });
    }
    let kept = text.clone();
    let sink = Channel::new(move |body: tauri::ipc::InvokeResponseBody| {
        let tauri::ipc::InvokeResponseBody::Json(raw) = &body else { return Ok(()) };
        let Ok(ev) = serde_json::from_str::<StreamEvent>(raw) else { return Ok(()) };
        if let StreamEvent::Token { text: piece } = &ev {
            if let Ok(mut acc) = text.lock() {
                acc.push_str(piece);
            }
        }
        // Onward to whoever is listening now. Nobody may be, and that is not
        // this function's problem.
        if let Ok(l) = listener.lock() {
            if let Some(ch) = l.as_ref() {
                let _ = ch.send(ev);
            }
        }
        Ok(())
    });
    (sink, kept, id)
}

/// How often a reply being written goes to disk.
const WRITE_DOWN: std::time::Duration = std::time::Duration::from_secs(5);

/// Whether there is anything in a reply yet: a thought that was opened and has
/// no word in it is not.
fn says_something(text: &str) -> bool {
    !text.replace("<think>", "").replace("</think>", "").trim().is_empty()
}

/// Put a reply, as far as it has come, into its conversation.
fn write_down(app: &tauri::AppHandle, to: &SaveTarget, text: String) {
    if !says_something(&text) {
        return;
    }
    let _ = crate::store::save_message(
        app.state(),
        to.message_id.clone(),
        to.conversation_id.clone(),
        "assistant".into(),
        text,
        None,
        to.sources.clone(),
        to.model.clone(),
    );
}

/// The app is closing: the reply being written is kept as far as it has come.
pub fn write_down_live(app: &tauri::AppHandle) {
    let turn = app
        .state::<AppState>()
        .live
        .lock()
        .ok()
        .and_then(|l| l.as_ref().map(|t| (t.to.clone(), t.text.lock().map(|x| x.clone()).unwrap_or_default())));
    if let Some((to, text)) = turn {
        write_down(app, &to, text);
    }
}

/// What a page that has just loaded needs in order to rejoin a turn already
/// in flight: where it belongs, and everything generated so far.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveTurnInfo {
    pub conversation_id: String,
    pub message_id: String,
    /// The reply as it stands. The page renders this, then receives the rest.
    pub text: String,
}

/// Take over receiving an in-flight turn.
///
/// Called by every page as it comes up. Normally there is nothing in flight
/// and this answers `None`. After the webview was replaced mid-generation
/// there is: the app kept generating, and the new page is handed the text so
/// far and becomes the listener for the rest — so the answer keeps streaming
/// into the conversation it belongs to instead of the user losing it.
#[tauri::command]
pub fn attach_generation(
    state: State<'_, AppState>,
    on_event: Channel<StreamEvent>,
) -> Option<LiveTurnInfo> {
    attach_to_live(&state, on_event)
}

/// The body of [`attach_generation`], reachable without a Tauri app.
fn attach_to_live(state: &AppState, on_event: Channel<StreamEvent>) -> Option<LiveTurnInfo> {
    let live = state.live.lock().ok()?;
    let turn = live.as_ref()?;
    let text = turn.text.lock().map(|t| t.clone()).unwrap_or_default();
    if let Ok(mut l) = turn.listener.lock() {
        *l = Some(on_event);
    }
    Some(LiveTurnInfo {
        conversation_id: turn.to.conversation_id.clone(),
        message_id: turn.to.message_id.clone(),
        text,
    })
}

/// Stream a completion. Tokens arrive on `on_event` as [`StreamEvent`]s.
#[tauri::command]
pub async fn generate(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    request: GenRequest,
    // `save` says where the reply belongs. Given it, the app owns the turn: it
    // survives the page, and a page that comes back picks the stream up again.
    save: Option<SaveTarget>,
    on_event: Channel<StreamEvent>,
) -> Result<(), String> {
    let Some(backend) = state.backend().await else {
        let _ = on_event.send(StreamEvent::Error {
            message: trf!("尚未加载模型", "no model loaded"),
        });
        return Err(trf!("尚未加载模型", "no model loaded"));
    };

    // Clear any stale cancel request from a previous run, then hand a fresh
    // handle to the engine.
    state.cancel.store(false, Ordering::SeqCst);
    let cancel = state.cancel.clone();
    crate::inference::THINK_SKIP.store(false, Ordering::SeqCst);

    // When the caller says where the reply belongs, the app holds on to it —
    // so a turn that finishes after its page is gone is not lost with it.
    // The same turn can arrive twice. A page reload replays the request that
    // was in flight when the page went away — the interface issued ONE call and
    // this command runs a second time for the same message — and starting a
    // second generation for one reply is not a duplicate that cancels out: two
    // generations run at once on one model, the newcomer takes the slot with
    // nothing in it, and the answer the user was watching is replaced by one
    // starting over from the beginning. The turn already running IS this turn.
    if save.as_ref().is_some_and(|to| turn_already_running(&state, to)) {
        return Ok(());
    }

    // `mine` is this turn's own copy of the text. Reading it back out of the
    // shared slot would be wrong: turns overlap, and one that finishes after
    // another has started would find the newcomer's empty text there.
    let (sink, mine, turn_id) = match save.clone() {
        Some(to) => {
            let (s, t, id) = live_sink(&state, to, on_event.clone());
            (s, Some(t), Some(id))
        }
        None => (on_event.clone(), None, None),
    };

    // Failures below go back the same way the tokens did. Sent on the
    // caller's own channel instead, an error reached a page that may not be
    // there any more, while the page that took the turn over waited on a
    // reply that had already failed.
    let ending = sink.clone();
    drop_other_models_caches(&state, &request).await;
    // Written down as it comes, too: a crash, a forced quit or a power cut in
    // the middle of a reply of some minutes left the question with nothing
    // under it.
    let outcome = {
        let run = backend.generate(request, sink, cancel);
        tokio::pin!(run);
        let mut every = tokio::time::interval_at(tokio::time::Instant::now() + WRITE_DOWN, WRITE_DOWN);
        every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut written = 0;
        loop {
            tokio::select! {
                out = &mut run => break out,
                _ = every.tick(), if mine.is_some() => {
                    if let (Some(to), Some(mine)) = (&save, &mine) {
                        let text = mine.lock().map(|t| t.clone()).unwrap_or_default();
                        if text.len() != written {
                            written = text.len();
                            write_down(&app, to, text);
                        }
                    }
                }
            }
        }
    };

    // The turn is over, however it ended. Write the reply down and let go of
    // it — a page that was replaced mid-generation finds it in the
    // conversation, complete, instead of finding nothing.
    if let (Some(to), Some(mine)) = (save, mine) {
        let text = mine.lock().map(|t| t.clone()).unwrap_or_default();
        write_down(&app, &to, text);
        // Let go of the slot only if it is still this turn's.
        if let Ok(mut l) = state.live.lock() {
            if l.as_ref().is_some_and(|t| Some(t.id) == turn_id) {
                *l = None;
            }
        }
    }

    outcome
        .map_err(|e| {
            let msg = format!("{e:#}");
            let _ = ending.send(StreamEvent::Error {
                message: msg.clone(),
            });
            msg
        })
}

/// Read what the next new conversation begins with — the start of its system
/// message, the same for every one — while nothing else is asked of the
/// engine: its first word then waits only for what the user wrote. Anything
/// asked meanwhile goes first, and goes on from what was read. Says nothing.
#[tauri::command]
pub async fn prime_opening(state: State<'_, AppState>, request: GenRequest) -> Result<(), String> {
    if !request.params.prime {
        return Ok(());
    }
    let Some((backend, stop)) = state.read_ahead().await else {
        return Ok(());
    };
    backend.generate(request, Channel::new(|_| Ok(())), stop).await.map_err(|e| format!("{e:#}"))
}

/// Ask the in-flight generation (if any) to stop early.
#[tauri::command]
pub fn cancel_generation(state: State<'_, AppState>) {
    state.cancel.store(true, Ordering::SeqCst);
}

/// End the thought the reply being written is in and have it answer from
/// there (the chat's Skip). What was thought is kept as thought.
#[tauri::command]
pub fn skip_thinking() {
    crate::inference::THINK_SKIP.store(true, Ordering::SeqCst);
}

/// One-shot vision analysis: run the loaded vision model on `images` + `prompt`
/// and return the full text (no streaming). Shared by Code mode (view_image /
/// browser screenshots), the knowledge base (image captions) and Canvas
/// (screenshot review). Errors clearly when the active model can't see images.
#[tauri::command]
pub async fn vision_query(
    state: State<'_, AppState>,
    images: Vec<String>,
    prompt: String,
    max_tokens: Option<u32>,
) -> Result<String, String> {
    let vision_ready = state
        .model
        .read()
        .await
        .as_ref()
        .map(|m| m.vision_ready)
        .unwrap_or(false);
    if !vision_ready {
        return Err(trf!(
            "当前模型不支持图像识别（未加载视觉编码器 mmproj）。",
            "The active model can't see images — no vision encoder loaded."
        ));
    }
    let Some(backend) = state.backend().await else {
        return Err(trf!("尚未加载模型", "no model loaded").into());
    };
    for p in &images {
        if !std::path::Path::new(p).exists() {
            return Err(trf!("图片不存在:{p}", "image not found: {p}"));
        }
    }
    state.cancel.store(false, Ordering::SeqCst);
    let req = crate::inference::GenRequest {
        messages: vec![crate::inference::ChatMessage {
            role: crate::inference::Role::User,
            content: prompt,
            reasoning_content: None,
            images,
        }],
        params: crate::inference::GenParams {
            temperature: 0.3,
            max_tokens: max_tokens.unwrap_or(640),
            think: Some(false),
            ..Default::default()
        },
    };
    let text = backend
        .generate_collect(req, state.cancel.clone())
        .await
        .map_err(|e| format!("{e:#}"))?;
    // These callers want the answer, not any stray reasoning block.
    Ok(strip_think_blocks(&text).trim().to_string())
}

/// Remove `<think>…</think>` spans (and a dangling opener) from model output.
pub fn strip_think_blocks(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find("<think>") {
        out.push_str(&rest[..i]);
        match rest[i..].find("</think>") {
            Some(j) => rest = &rest[i + j + "</think>".len()..],
            None => {
                rest = "";
                break;
            }
        }
    }
    out.push_str(rest);
    out
}

// ---------- Voice (STT / TTS via sherpa-onnx, CPU) ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SynthAudio {
    /// base64 of little-endian f32 PCM samples.
    pub audio: String,
    pub sample_rate: u32,
}

fn voice_models_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("voice-models"))
}

/// Stop a voice model download (the × on its progress bar).
#[tauri::command]
pub fn cancel_voice_download() {
    crate::voice::cancel_download();
}

/// Reveal the voice-models folder — where a model goes by hand when its
/// download can't get through.
#[tauri::command]
pub fn open_voice_models_dir(app: tauri::AppHandle) -> Result<String, String> {
    let dir = voice_models_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(crate::agent::io_said)?;
    let path = dir.to_string_lossy().to_string();
    open_default(&path)?;
    Ok(path)
}

/// Transcribe base64-encoded f32 PCM audio to text (Whisper). `endpoint` is
/// the Settings HF endpoint the voice models download through.
#[tauri::command]
pub async fn transcribe(
    app: tauri::AppHandle,
    audio: String,
    sample_rate: u32,
    multilingual: Option<bool>,
    endpoint: Option<String>,
    on_progress: Channel<crate::voice::VoiceDownload>,
) -> Result<String, String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(audio.as_bytes())
        .map_err(|e| e.to_string())?;
    let samples: Vec<f32> = bytes
        .chunks_exact(4)
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect();
    let dir = voice_models_dir(&app)?;
    let base = crate::download::hf_base(endpoint.as_deref());
    let report = move |d: crate::voice::VoiceDownload| {
        let _ = on_progress.send(d);
    };
    crate::voice::transcribe(dir, samples, sample_rate, multilingual.unwrap_or(false), &base, &report)
        .await
        .map_err(|e| format!("{e:#}"))
}

/// Synthesize speech for `text` (Kokoro). Returns base64 f32 PCM + sample rate.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // the frontend's named arguments
pub async fn synthesize(
    app: tauri::AppHandle,
    text: String,
    speed: Option<f32>,
    sid: Option<i32>,
    sid_zh: Option<i32>,
    chinese_enabled: Option<bool>,
    // The reply this utterance belongs to is Chinese (a Han character in it).
    reply_is_chinese: Option<bool>,
    endpoint: Option<String>,
    on_progress: Channel<crate::voice::VoiceDownload>,
) -> Result<SynthAudio, String> {
    let dir = voice_models_dir(&app)?;
    let base = crate::download::hf_base(endpoint.as_deref());
    let report = move |d: crate::voice::VoiceDownload| {
        let _ = on_progress.send(d);
    };
    let (samples, sample_rate) = crate::voice::synthesize(
        dir,
        text,
        speed.unwrap_or(1.0),
        sid.unwrap_or(0),
        sid_zh.unwrap_or(0),
        chinese_enabled.unwrap_or(false),
        reply_is_chinese.unwrap_or(false),
        &base,
        &report,
    )
    .await
    .map_err(|e| format!("{e:#}"))?;

    let mut bytes = Vec::with_capacity(samples.len() * 4);
    for s in &samples {
        bytes.extend_from_slice(&s.to_le_bytes());
    }
    let audio = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(SynthAudio { audio, sample_rate })
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    /// A model file named outside ASCII used to panic the listing: the shard
    /// suffix is measured in bytes, and the cut can land inside a character.
    #[test]
    fn a_model_name_outside_ascii_is_listed_not_sliced() {
        use super::gguf_shard_index;
        assert_eq!(gguf_shard_index("中aaaaaaaaaaaaa.gguf"), None);
        assert_eq!(gguf_shard_index("模型-00002-of-00003.gguf"), Some(2));
        assert_eq!(gguf_shard_index("qwen-00001-of-00004.gguf"), Some(1));
        assert_eq!(gguf_shard_index("qwen-q4.gguf"), None);
    }

    /// A model's size is all of it: Qwen4 35B-A3B comes in two parts and a
    /// vision encoder, and the picker said 23.9 GB — the first part and the
    /// encoder — for 34.6 GB on disk. Another quant's parts in the same folder
    /// are not this model's.
    #[test]
    fn a_split_model_counts_every_part() {
        use super::{gguf_parts, model_disk_mb};
        let dir = std::env::temp_dir().join(format!("chaty-parts-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        for d in ["qwen4", "mixed", "mlx/sub"] {
            std::fs::create_dir_all(dir.join(d)).unwrap();
        }
        let mb = |n: usize| vec![0u8; n * 1024 * 1024];
        let put = |f: &str, n: usize| std::fs::write(dir.join(f), mb(n)).unwrap();
        // As the store lays out Qwen4: two parts and the encoder.
        put("qwen4/Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf", 3);
        put("qwen4/Qwen4-35B-A3B-UD-Q4_K_XL-00002-of-00002.gguf", 2);
        put("qwen4/mmproj-F16.gguf", 1);
        assert_eq!(model_disk_mb(&dir.join("qwen4/Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf")), Some(6));
        // Two quants' parts side by side: each its own.
        put("mixed/Qwen4-Q4_K_XL-00001-of-00002.gguf", 1);
        put("mixed/Qwen4-Q4_K_XL-00002-of-00002.gguf", 1);
        put("mixed/Qwen4-Q8_0-00001-of-00003.gguf", 1);
        put("mixed/Qwen4-Q8_0-00002-of-00003.gguf", 1);
        put("mixed/Other.gguf", 1);
        let names = |f: &str| -> Vec<String> {
            gguf_parts(&dir.join(f)).iter().map(|p| p.file_name().unwrap().to_string_lossy().into()).collect()
        };
        assert_eq!(names("mixed/Qwen4-Q4_K_XL-00001-of-00002.gguf"), ["Qwen4-Q4_K_XL-00001-of-00002.gguf", "Qwen4-Q4_K_XL-00002-of-00002.gguf"]);
        assert_eq!(names("mixed/Qwen4-Q8_0-00001-of-00003.gguf"), ["Qwen4-Q8_0-00001-of-00003.gguf", "Qwen4-Q8_0-00002-of-00003.gguf"]);
        assert_eq!(names("mixed/Other.gguf"), ["Other.gguf"]);
        // A folder model: everything in it, however deep.
        put("mlx/model.safetensors", 2);
        put("mlx/tokenizer.json", 1);
        put("mlx/sub/extra.bin", 1);
        assert_eq!(model_disk_mb(&dir.join("mlx")), Some(4));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The chosen models folder, and the three ways it can be absent. This is
    /// the one piece of issue #12 that can be checked without a Windows box,
    /// so it is checked properly: the setting is only ever honoured when the
    /// folder is actually there.
    #[test]
    fn a_chosen_models_folder_is_honoured_only_while_it_exists() {
        use super::{models_root_at, MODELS_ROOT_FILE};
        let base = std::env::temp_dir().join(format!("chaty-mroot-{}", std::process::id()));
        let models = base.join("elsewhere");
        std::fs::create_dir_all(&models).unwrap();

        // Nothing set: the default behaviour, untouched.
        assert_eq!(models_root_at(&base), None, "no marker = no override");

        // Set and present.
        std::fs::write(base.join(MODELS_ROOT_FILE), models.to_string_lossy().as_bytes()).unwrap();
        assert_eq!(models_root_at(&base), Some(models.clone()));

        // Trailing whitespace/newline is what a hand-edited file looks like.
        std::fs::write(
            base.join(MODELS_ROOT_FILE),
            format!("{}\n", models.to_string_lossy()).as_bytes(),
        )
        .unwrap();
        assert_eq!(models_root_at(&base), Some(models.clone()), "the path is trimmed");

        // The disk goes away: this must read as "not set", never as an error
        // and never as a path the rest of the app then tries to write into.
        std::fs::remove_dir_all(&models).unwrap();
        assert_eq!(models_root_at(&base), None, "an unreachable folder is ignored");

        // A file where a folder should be is not a models folder either.
        std::fs::write(&models, b"not a directory").unwrap();
        assert_eq!(models_root_at(&base), None, "a file is not a folder");

        // Blank marker = cleared.
        std::fs::write(base.join(MODELS_ROOT_FILE), b"   \n").unwrap();
        assert_eq!(models_root_at(&base), None, "a blank marker means default");
        std::fs::remove_dir_all(&base).ok();
    }

    /// Deleting a model that sits loose in a models root removes THE FILE.
    /// Deleting one inside a model's own folder removes THAT FOLDER. So a
    /// chosen models folder that the roots list did not know about would have
    /// the second rule applied to it — `remove_dir_all` on the user's entire
    /// models library, from a single delete. This is the guard for that.
    #[test]
    fn deleting_a_loose_model_never_takes_the_folder_it_sits_in() {
        use super::is_models_root;
        let base = std::env::temp_dir().join(format!("chaty-mdel-{}", std::process::id()));
        let chosen = base.join("D_ChatyModels");
        let per_model = chosen.join("Qwen3.5-9B");
        std::fs::create_dir_all(&per_model).unwrap();
        let roots = vec![chosen.clone()];
        // The caller compares against a path that has already been through
        // `canonicalize` (it comes from the model file's own resolved path),
        // so the test has to hand over the same shape — on macOS the temp dir
        // is a symlink, and comparing the two forms is how this silently
        // stops matching.
        let chosen = chosen.canonicalize().unwrap();
        let per_model = per_model.canonicalize().unwrap();

        assert!(
            is_models_root(&roots, Some(&chosen)),
            "the chosen folder IS a root — a loose model in it is deleted alone"
        );
        assert!(
            !is_models_root(&roots, Some(&per_model)),
            "a model's own folder is not a root — deleting it removes the folder"
        );
        assert!(
            !is_models_root(&[], Some(&chosen)),
            "a root missing from the list is what would wipe the library"
        );
        assert!(is_models_root(&roots, None), "no parent at all is treated as a root");
        std::fs::remove_dir_all(&base).ok();
    }

    /// A chosen folder REPLACES the default locations. Adding to them instead
    /// was the first attempt, and it made the setting look inert: point it at
    /// a fresh folder and the picker lists exactly what it listed before.
    #[test]
    fn a_chosen_folder_replaces_the_default_locations() {
        use super::roots_for;
        let chosen = PathBuf::from("/Volumes/Big/Models");
        let defaults = vec![
            PathBuf::from("/Applications/Chaty.app/models"),
            PathBuf::from("/Users/me/Library/App/models"),
        ];
        assert_eq!(
            roots_for(Some(chosen.clone()), defaults.clone()),
            vec![chosen],
            "the chosen folder is the only one scanned"
        );
        assert_eq!(
            roots_for(None, defaults.clone()),
            defaults,
            "with no choice, every default location is scanned"
        );
    }

    /// "Open models folder" must reveal the folder the user chose, even when
    /// it is still empty. Falling through to "the first root that has models
    /// in it" sent them back to the old directory — which is what the setting
    /// was supposed to move them away from, and made it look inert.
    #[test]
    fn open_models_folder_reveals_the_chosen_one_even_when_empty() {
        use super::folder_to_reveal;
        let chosen = PathBuf::from("/Volumes/Big/Models");
        let old_root = PathBuf::from("/Users/me/Library/App/models");
        let write = PathBuf::from("/Users/me/Library/App/models");

        assert_eq!(
            folder_to_reveal(Some(chosen.clone()), Some(old_root.clone()), write.clone()),
            chosen,
            "an empty chosen folder still wins over a full default one"
        );
        assert_eq!(
            folder_to_reveal(None, Some(old_root.clone()), write.clone()),
            old_root,
            "with no choice made, the root that actually holds models"
        );
        assert_eq!(
            folder_to_reveal(None, None, write.clone()),
            write,
            "and with nothing anywhere, the folder downloads go to"
        );
    }

    /// A folder is only accepted once it has actually taken a file. Getting
    /// this wrong is expensive and quiet: the setting looks saved, and every
    /// download after it fails somewhere else entirely.
    #[test]
    fn a_models_folder_must_exist_and_take_a_file() {
        use super::check_models_root;
        let base = std::env::temp_dir().join(format!("chaty-mcheck-{}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();

        assert!(check_models_root(&base).is_ok(), "a normal folder is fine");
        assert!(
            !base.join(".chaty-write-test").exists(),
            "the probe file must not be left behind"
        );

        let missing = base.join("gone");
        let err = check_models_root(&missing).unwrap_err();
        assert!(!err.is_empty(), "a missing folder is refused with a reason");

        let file = base.join("a-file");
        std::fs::write(&file, b"x").unwrap();
        assert!(check_models_root(&file).is_err(), "a file is not a folder");

        // Read-only: the write probe is the only thing that catches this, and
        // on a unix box we can actually produce one.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let ro = base.join("readonly");
            std::fs::create_dir_all(&ro).unwrap();
            std::fs::set_permissions(&ro, std::fs::Permissions::from_mode(0o500)).unwrap();
            // Root ignores the mode bits, so only assert where it means something.
            if std::fs::write(ro.join(".probe"), b"x").is_err() {
                assert!(check_models_root(&ro).is_err(), "an unwritable folder is refused");
            }
            std::fs::set_permissions(&ro, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        std::fs::remove_dir_all(&base).ok();
    }

    /// The startup reload the macOS setup issues (and the burst around it)
    /// must not be reported: it lands in the same second the process starts,
    /// and reporting it put two false entries in the log on every launch —
    /// which is exactly the noise that makes a real one unreadable.
    /// Nobody listening is not a reason to stop generating.
    ///
    /// The llama.cpp sink returned the send failure, so the first token after
    /// the page went away ended the turn. A reply the user was waiting for
    /// died because the window it was headed for had been replaced.
    #[test]
    fn a_dead_listener_does_not_stop_generation() {
        use crate::inference::llama::EventSink;
        use super::{Channel, StreamEvent};
        let dead: Channel<StreamEvent> = Channel::new(|_| Err(tauri::Error::WebviewNotFound));
        dead.emit(StreamEvent::Token { text: "x".into() })
            .expect("a send to a page that is gone must not end the turn");
    }

    /// One reply, one generation — however many times the request arrives.
    ///
    /// The regression, caught on a live run: a page reload replays the request
    /// that was in flight when the page went away. The interface had issued a
    /// single call; the command ran twice for the same message. Two
    /// generations then ran at once on one model, and the second — with
    /// nothing in it yet — took the slot, so the page that came back attached
    /// to the empty one and watched a reply start over from the beginning
    /// while the real one carried on unseen.
    #[test]
    fn a_thought_with_no_word_in_it_is_not_written_down() {
        for empty in ["", " \n", "<think>", "<think>\n", "<think>\n\n</think>\n\n"] {
            assert!(!super::says_something(empty), "{empty:?}");
        }
        for said in ["Yes", "<think>\nThe user", "<think></think>\n\n4"] {
            assert!(super::says_something(said), "{said:?}");
        }
    }

    #[test]
    fn the_same_turn_arriving_twice_starts_one_generation() {
        use super::{AppState, Channel, SaveTarget, StreamEvent};
        let state = AppState::default();
        let to = SaveTarget {
            conversation_id: "c1".into(),
            message_id: "m1".into(),
            model: None,
            sources: None,
        };
        assert!(!super::turn_already_running(&state, &to), "nothing is running yet");

        let dead: Channel<StreamEvent> = Channel::new(|_| Ok(()));
        let (sink, _text, _id) = super::live_sink(&state, to.clone(), dead);
        sink.send(StreamEvent::Token { text: "1\n2\n".into() }).unwrap();

        // The replay: same conversation, same message.
        assert!(
            super::turn_already_running(&state, &to),
            "a second call for the same reply must not start a second generation"
        );
        // A different reply in the same conversation is a real turn of its own.
        assert!(
            !super::turn_already_running(
                &state,
                &SaveTarget { conversation_id: "c1".into(), message_id: "m2".into(), model: None, sources: None }
            ),
            "a different message is a different turn"
        );
    }

    /// A turn belongs to the app, not to the page that asked for it.
    ///
    /// The regression: the webview can be replaced mid-generation. Every send
    /// after that fails; the first failure used to abort the turn, and the
    /// answer — minutes of it — existed nowhere but the page that had just
    /// been thrown away. Now generation carries on with nobody listening, and
    /// the page that comes up next is handed what it missed and receives the
    /// rest live.
    /// A turn that FAILS has to reach the page that took it over, the same as
    /// its tokens did. Sent on the original caller's channel, the error went
    /// to a page that was gone and the new one waited forever.
    #[test]
    fn a_turn_that_fails_tells_the_page_that_took_it_over() {
        use super::{AppState, Channel, SaveTarget, StreamEvent};
        use std::sync::{Arc, Mutex};
        let state = AppState::default();

        let dead: Channel<StreamEvent> = Channel::new(|_| Err(tauri::Error::WebviewNotFound));
        let (sink, _text, _id) = super::live_sink(
            &state,
            SaveTarget {
                conversation_id: "c1".into(),
                message_id: "m1".into(),
                model: None,
                sources: None,
            },
            dead,
        );
        sink.send(StreamEvent::Token { text: "half ".into() }).unwrap();

        let heard: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let ear = heard.clone();
        let fresh: Channel<StreamEvent> = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(raw) = body {
                if let Ok(StreamEvent::Error { message }) = serde_json::from_str::<StreamEvent>(&raw) {
                    ear.lock().unwrap().push(message);
                }
            }
            Ok(())
        });
        super::attach_to_live(&state, fresh).expect("a turn was in flight");

        // What `generate` does when the engine returns an error: report it the
        // way the tokens went, not down the channel the call came in on.
        sink.send(StreamEvent::Error { message: "engine gave up".into() }).unwrap();
        assert_eq!(&*heard.lock().unwrap(), &["engine gave up".to_string()]);
    }

    #[test]
    fn a_turn_survives_its_page_and_is_handed_to_the_next_one() {
        use super::{AppState, Channel, SaveTarget, StreamEvent};
        use std::sync::{Arc, Mutex};
        let state = AppState::default();

        // The page that asked is already gone: every forward fails.
        let dead: Channel<StreamEvent> = Channel::new(|_| Err(tauri::Error::WebviewNotFound));
        let (sink, _text, _id) = super::live_sink(
            &state,
            SaveTarget {
                conversation_id: "c1".into(),
                message_id: "m1".into(),
                model: None,
                sources: None,
            },
            dead,
        );

        for piece in ["海边", "的"] {
            sink.send(StreamEvent::Token { text: piece.into() })
                .expect("a listener that has gone away must not fail the send");
        }

        // A new page comes up and takes over.
        let heard: Arc<Mutex<String>> = Arc::new(Mutex::new(String::new()));
        let ear = heard.clone();
        let fresh: Channel<StreamEvent> = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(raw) = body {
                if let Ok(StreamEvent::Token { text }) = serde_json::from_str::<StreamEvent>(&raw) {
                    ear.lock().unwrap().push_str(&text);
                }
            }
            Ok(())
        });
        let info = super::attach_to_live(&state, fresh).expect("a turn was in flight");
        assert_eq!(info.conversation_id, "c1");
        assert_eq!(info.message_id, "m1");
        assert_eq!(info.text, "海边的", "handed everything generated before it arrived");

        // ...and receives the rest as it is produced.
        sink.send(StreamEvent::Token { text: "清晨".into() }).unwrap();
        assert_eq!(&*heard.lock().unwrap(), "清晨", "the rest streams to the new page");

        // The whole reply is there to be written down when the turn ends.
        let all = state
            .live
            .lock()
            .unwrap()
            .as_ref()
            .map(|t| t.text.lock().unwrap().clone())
            .unwrap_or_default();
        assert_eq!(all, "海边的清晨");
    }

    #[test]
    fn a_reload_is_reported_only_when_it_replaced_a_live_page() {
        // First load of the process — nothing was replaced.
        assert!(!super::reload_is_notable(None));
        // The startup burst: the owner's log shows these in the same second.
        assert!(!super::reload_is_notable(Some(Duration::from_millis(0))));
        assert!(!super::reload_is_notable(Some(Duration::from_secs(1))));
        assert!(!super::reload_is_notable(Some(Duration::from_secs(19))));
        // A renderer killed under a running session: the page it replaced had
        // been up for as long as the work was.
        assert!(super::reload_is_notable(Some(Duration::from_secs(20))));
        assert!(super::reload_is_notable(Some(Duration::from_secs(45 * 60))));
    }

    /// The same document always names the same file, a different one does not:
    /// this is what stops "open in browser" from dropping another copy in the
    /// folder on every click.
    #[test]
    fn export_name_follows_content_not_the_clock() {
        let a = super::content_name(b"<html>one</html>");
        let b = super::content_name(b"<html>one</html>");
        let c = super::content_name(b"<html>two</html>");
        assert_eq!(a, b, "same content must reuse the same file name");
        assert_ne!(a, c, "a different variant needs its own file");
        assert_eq!(a.len(), 16, "name is a fixed-width hex digest");
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()), "name must be path-safe: {a}");
    }

    /// Session pruning keeps the NEWEST files and never deletes below the cap.
    #[test]
    fn canvas_session_prune_keeps_newest() {
        let tmp = std::env::temp_dir().join(format!("chaty-cv-prune-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        for i in 0..5 {
            std::fs::write(tmp.join(format!("{i:02x}.json")), "{}").unwrap();
            // Distinct mtimes, oldest first (APFS keeps sub-second precision).
            std::thread::sleep(std::time::Duration::from_millis(15));
        }
        super::prune_canvas_sessions(&tmp, 3);
        let mut left: Vec<String> = std::fs::read_dir(&tmp)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        left.sort();
        assert_eq!(left, vec!["02.json", "03.json", "04.json"], "newest three survive");
        // Below the cap: untouched.
        super::prune_canvas_sessions(&tmp, 10);
        assert_eq!(std::fs::read_dir(&tmp).unwrap().count(), 3);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn folder_resolves_to_main_gguf() {
        let tmp = std::env::temp_dir().join(format!("chaty-folder-load-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        // Empty folder → nothing to load.
        assert!(super::main_gguf_in_dir(&tmp).is_none());
        // mmproj alone is an encoder, not a model.
        std::fs::write(tmp.join("mmproj-F16.gguf"), [0u8; 4]).unwrap();
        assert!(super::main_gguf_in_dir(&tmp).is_none());
        // The largest non-mmproj gguf wins.
        std::fs::write(tmp.join("tiny-draft.gguf"), [0u8; 8]).unwrap();
        std::fs::write(tmp.join("model-Q4_K_M.gguf"), [0u8; 64]).unwrap();
        let main = super::main_gguf_in_dir(&tmp).expect("main gguf");
        assert_eq!(main.file_name().unwrap(), "model-Q4_K_M.gguf");
        let _ = std::fs::remove_dir_all(&tmp);
    }


    /// The load bar must never move backwards: memory-based fractions dip
    /// (mmap eviction, staging frees, OOM back-off reload) and a straggling
    /// poller tick can race the final "ready".
    #[test]
    fn load_progress_is_monotonic() {
        let gate = super::MonotonicProgress::new();
        let ticks = [0.10, 0.30, 0.20, 0.30, 0.55, 0.40, 0.99];
        let sent: Vec<bool> = ticks.iter().map(|&f| gate.permit(f)).collect();
        assert_eq!(sent, [true, true, false, false, true, false, true]);
        // After "ready" saturates the mark, no weight tick gets through.
        gate.saturate();
        assert!(!gate.permit(0.95));
        assert!(!gate.permit(1.0));
        // Out-of-range input is clamped, not wrapped.
        let g2 = super::MonotonicProgress::new();
        assert!(g2.permit(7.0));
        assert!(!g2.permit(0.99));
    }

    use super::{loose_main_ggufs, migrate_models_dir};
    use std::path::PathBuf;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("chaty-migrate-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }
    fn mk(dir: &PathBuf, name: &str) {
        std::fs::write(dir.join(name), b"x").unwrap();
    }

    #[test]
    fn migrates_loose_ggufs_into_folders() {
        let d = tmp("loose");
        mk(&d, "Qwen-7B-Chat.Q4_K_M.gguf");
        mk(&d, "notes.txt"); // non-gguf untouched
        mk(&d, "download.gguf.part"); // partial download untouched
        migrate_models_dir(&d);
        assert!(d.join("Qwen-7B-Chat.Q4_K_M/Qwen-7B-Chat.Q4_K_M.gguf").is_file());
        assert!(!d.join("Qwen-7B-Chat.Q4_K_M.gguf").exists());
        assert!(d.join("notes.txt").is_file());
        assert!(d.join("download.gguf.part").is_file());
        // idempotent: a second run changes nothing
        migrate_models_dir(&d);
        assert!(d.join("Qwen-7B-Chat.Q4_K_M/Qwen-7B-Chat.Q4_K_M.gguf").is_file());
    }

    #[test]
    fn loose_main_ggufs_counts_only_loose_main_files() {
        let d = tmp("loose-count");
        mk(&d, "Qwen-7B.Q4_K_M.gguf"); // loose main → counts
        mk(&d, "Gemma-4-E4B.gguf"); // loose main → counts
        mk(&d, "mmproj-Gemma-4-E4B.gguf"); // mmproj → never counts
        mk(&d, "readme.txt"); // non-gguf → never counts
        std::fs::create_dir_all(d.join("Already-Organized")).unwrap();
        std::fs::write(d.join("Already-Organized/model.gguf"), b"x").unwrap(); // in a folder → not loose
        assert_eq!(loose_main_ggufs(&d).len(), 2);
        // After migration nothing is loose → the dialog would not fire.
        migrate_models_dir(&d);
        assert_eq!(loose_main_ggufs(&d).len(), 0);
    }

    #[test]
    fn loose_mmproj_joins_unique_affine_folder() {
        let d = tmp("mmproj");
        mk(&d, "SmolVLM-500M-Instruct-Q8_0.gguf");
        mk(&d, "mmproj-SmolVLM-500M-Instruct-Q8_0.gguf");
        migrate_models_dir(&d);
        let folder = d.join("SmolVLM-500M-Instruct-Q8_0");
        assert!(folder.join("SmolVLM-500M-Instruct-Q8_0.gguf").is_file());
        assert!(
            folder.join("mmproj-SmolVLM-500M-Instruct-Q8_0.gguf").is_file(),
            "affine mmproj should join the model's folder"
        );
    }

    #[test]
    fn unmatched_mmproj_stays_in_root() {
        let d = tmp("orphan");
        mk(&d, "SomeModel-Q4.gguf");
        mk(&d, "mmproj-F16.gguf"); // no shared stem token
        migrate_models_dir(&d);
        assert!(d.join("mmproj-F16.gguf").is_file(), "unmatched mmproj must not move");
    }

    #[test]
    fn collision_leaves_source_in_place() {
        let d = tmp("collide");
        std::fs::create_dir_all(d.join("model")).unwrap();
        std::fs::write(d.join("model/model.gguf"), b"existing").unwrap();
        std::fs::write(d.join("model.gguf"), b"loose").unwrap();
        migrate_models_dir(&d);
        assert_eq!(std::fs::read(d.join("model/model.gguf")).unwrap(), b"existing");
        assert!(d.join("model.gguf").is_file(), "loose file must survive a collision");
    }

    /// The mid-session drop-in flow (issue #1): a loose GGUF appearing AFTER
    /// the startup migration is organized by the next `migrate_models_dir`
    /// call (which `list_models` now performs on every invocation) — without
    /// disturbing already-organized models.
    #[test]
    fn runtime_dropin_is_migrated_on_next_pass() {
        let d = tmp("runtime-dropin");
        // startup: one model migrated into its folder
        mk(&d, "First-Q4_K_M.gguf");
        migrate_models_dir(&d);
        assert!(d.join("First-Q4_K_M/First-Q4_K_M.gguf").is_file());
        // mid-session: the user drops another loose gguf into the root
        mk(&d, "Second-Q8_0.gguf");
        assert_eq!(loose_main_ggufs(&d).len(), 1);
        // the next pass (list_models / open_models_dir) picks it up
        migrate_models_dir(&d);
        assert!(d.join("Second-Q8_0/Second-Q8_0.gguf").is_file());
        assert!(d.join("First-Q4_K_M/First-Q4_K_M.gguf").is_file(), "existing folder untouched");
        assert_eq!(loose_main_ggufs(&d).len(), 0);
    }

    /// `open_models_dir` root selection: a root counts as "has models" only
    /// with the canonical folder layout; loose files or empty dirs don't.
    #[test]
    fn dir_has_models_detects_folder_layout_only() {
        let d = tmp("has-models");
        assert!(!super::dir_has_models(&d), "empty root has no models");
        mk(&d, "Loose-Q4.gguf"); // loose file — not the canonical layout
        assert!(!super::dir_has_models(&d), "loose gguf alone doesn't count");
        migrate_models_dir(&d); // → folder layout
        assert!(super::dir_has_models(&d), "a model folder counts");
        std::fs::create_dir_all(d.join("empty-folder")).unwrap();
        assert!(super::dir_has_models(&d), "unrelated empty folders don't break it");
    }

    /// With no folder chosen, downloads go to the folder Settings shows: the
    /// first default root that has models — the one beside the program on
    /// Windows — not app-data on the system drive. An empty one, or one that
    /// cannot be written to, leaves app-data. macOS keeps app-data: its other
    /// roots are inside the app bundle.
    #[test]
    fn downloads_go_to_the_models_folder_settings_shows() {
        let beside = tmp("beside-exe");
        let data = tmp("app-data");
        let roots = vec![beside.clone(), data.clone()];
        assert_eq!(super::write_dir_for(roots.clone(), data.clone()), data, "no models anywhere yet");
        mk(&beside, "Qwen3.5-2B-F16.gguf");
        migrate_models_dir(&beside);
        let expected = if cfg!(target_os = "macos") { data.clone() } else { beside.clone() };
        assert_eq!(super::write_dir_for(roots.clone(), data.clone()), expected);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&beside, std::fs::Permissions::from_mode(0o555)).unwrap();
            let unwritable = std::fs::write(beside.join(".probe"), b"x").is_err();
            if unwritable {
                assert_eq!(super::write_dir_for(roots, data.clone()), data, "a folder that takes no file");
            }
            std::fs::set_permissions(&beside, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
    }
}

#[cfg(test)]
mod pasted_tests {
    use super::pasted_name;
    use chrono::TimeZone;

    #[test]
    fn a_pasted_file_keeps_its_name_after_the_time_it_came() {
        let at = chrono::Local.with_ymd_and_hms(2026, 11, 4, 9, 30, 5).unwrap();
        assert_eq!(pasted_name("report Q3.pdf", b"%PDF", at), "20261104-093005000-report_Q3.pdf");
        // A path is never a place: only its last part is a name.
        assert_eq!(pasted_name("../../etc/passwd", b"x", at), "20261104-093005000-passwd");
        // A screenshot comes with no name: one for what it is.
        assert_eq!(pasted_name("", b"\x89PNG\r\n", at), "20261104-093005000-pasted.png");
        assert_eq!(pasted_name("", &[0xFF, 0xD8, 0xFF], at), "20261104-093005000-pasted.jpg");
        let long = "a".repeat(200) + ".png";
        assert!(pasted_name(&long, b"x", at).ends_with(".png"));
        assert!(pasted_name(&long, b"x", at).len() <= 19 + 80);
    }
}
