//! Shared application state held by Tauri's `.manage()`.

use std::sync::atomic::AtomicBool;
use std::sync::Mutex;
use std::sync::Arc;

use tokio::sync::RwLock;

use tauri::ipc::Channel;
use crate::inference::{InferenceBackend, ModelInfo, StreamEvent};

#[derive(Default)]
pub struct AppState {
    /// The active engine, if a model has been loaded.
    pub engine: RwLock<Option<Arc<dyn InferenceBackend>>>,
    /// Metadata about the loaded model for display.
    pub model: RwLock<Option<ModelInfo>>,
    /// Set to `true` to ask the in-flight generation to stop early.
    pub cancel: Arc<AtomicBool>,
    /// The turn currently being generated, if any.
    ///
    /// A turn outlives the page that asked for it: the webview can be replaced
    /// mid-generation, taking the JS context — and with it the only copy of a
    /// long answer — away with it. Keeping the turn here means the work is not
    /// bound to that page. A page that arrives afterwards asks for this, is
    /// handed everything generated so far, and takes over receiving the rest.
    pub live: Mutex<Option<LiveTurn>>,
    /// The conversations and Code sessions the model loaded now has run a
    /// turn of, whose caches other models kept are gone: a conversation keeps
    /// the cache of the model it was last run on only. Emptied by each load.
    pub went_on: Mutex<std::collections::HashSet<String>>,
    /// Stops the engine reading ahead (`commands::prime_opening`), while it
    /// does: anything else asked of it goes first.
    prime: Mutex<Option<Arc<AtomicBool>>>,
}

/// A generation in progress, held by the app rather than by a page.
pub struct LiveTurn {
    /// Which turn this is. A turn must only ever read and clear its OWN entry:
    /// turns overlap, and one that finishes after another has started would
    /// otherwise read the newcomer's (empty) text and then wipe its slot.
    pub id: u64,
    /// Where the reply belongs, so it can be written down and found again.
    pub conversation_id: String,
    pub message_id: String,
    /// Everything generated so far.
    pub text: Arc<Mutex<String>>,
    /// Whoever is currently receiving events — swapped when a page takes over,
    /// `None` while nobody is listening, which is not a reason to stop.
    pub listener: Arc<Mutex<Option<Channel<StreamEvent>>>>,
}

impl AppState {
    /// Clone out the active backend without holding the lock during generation.
    /// Whoever asks for it is about to use it: what it was reading ahead stops.
    pub async fn backend(&self) -> Option<Arc<dyn InferenceBackend>> {
        self.stop_reading_ahead();
        self.engine.read().await.clone()
    }

    /// The engine, to read ahead with, and what stops it.
    pub async fn read_ahead(&self) -> Option<(Arc<dyn InferenceBackend>, Arc<AtomicBool>)> {
        let backend = self.backend().await?;
        let stop = Arc::new(AtomicBool::new(false));
        *self.prime.lock().ok()? = Some(stop.clone());
        Some((backend, stop))
    }

    /// Whatever the engine is reading ahead is let go: it is wanted, or to be
    /// unloaded. What it had read stays with it.
    pub fn stop_reading_ahead(&self) {
        if let Ok(mut p) = self.prime.lock() {
            if let Some(stop) = p.take() {
                stop.store(true, std::sync::atomic::Ordering::SeqCst);
            }
        }
    }
}
