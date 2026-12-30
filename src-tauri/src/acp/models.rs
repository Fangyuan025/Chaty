//! The chat models installed here, and what each can do, without loading one.
//!
//! An editor asks for the models and their reasoning levels when it opens a
//! thread — before any is loaded, and within seconds. A model loaded once is
//! known exactly: what the engine reported is kept in a small file. One never
//! loaded is read from its own chat template, which is where the engines read
//! most of it too.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::inference::{jinja, llama, mlx, ModelInfo};

const FILE: &str = "acp-models.json";

/// What an editor is told of a model before it is loaded.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Abilities {
    pub supports_thinking: bool,
    pub think_switch: bool,
    pub think_only: bool,
    pub effort_levels: Vec<String>,
    pub effort_default: Option<String>,
    pub vision: bool,
    /// The context it was loaded with last; `None` until it has been.
    pub n_ctx: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatModel {
    pub name: String,
    pub path: String,
    pub size_mb: Option<u64>,
    pub format: &'static str,
    #[serde(flatten)]
    pub abilities: Abilities,
}

/// Every chat model in the models folders that is all there, with what each
/// can do.
pub fn installed(roots: Vec<PathBuf>) -> Vec<ChatModel> {
    let kept = read(&crate::errlog::chaty_data_dir());
    crate::commands::list_models_in(roots)
        .into_iter()
        .filter(|m| m.kind == "chat" && m.missing.is_empty())
        .map(|m| {
            let known = stamp(Path::new(&m.path)).and_then(|s| kept.get(&m.path).filter(|k| k.stamp == s).map(|k| k.abilities.clone()));
            let mut abilities = known.unwrap_or_else(|| read_template(Path::new(&m.path), m.format == "mlx"));
            abilities.vision = m.vision;
            ChatModel { name: m.name, path: m.path, size_mb: m.size_mb, format: m.format, abilities }
        })
        .collect()
}

/// What a model's own chat template says it can do.
fn read_template(path: &Path, is_mlx: bool) -> Abilities {
    let (template, arch, name) = if is_mlx {
        (mlx::mlx_chat_template(path), None, None)
    } else {
        match crate::inference::gguf::read_header_file(path, false, false) {
            Ok(h) => (h.chat_template, h.arch, h.name),
            Err(_) => (None, None, None),
        }
    };
    let file = path.file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default();
    let names = format!("{} {file}", name.unwrap_or_default()).to_lowercase();
    from_template(template.as_deref().unwrap_or(""), &arch.unwrap_or_default().to_lowercase(), &names)
}

fn from_template(template: &str, arch: &str, names: &str) -> Abilities {
    let bare = llama::without_jinja_comments(template).to_lowercase();
    let supports_thinking = llama::says_it_thinks(&bare, arch, names);
    let (effort_levels, effort_default) = jinja::effort_ladder(template, llama::effort_levels_of(template));
    Abilities {
        supports_thinking,
        // The engine says whether the soft switch is needed once it is
        // loaded; thinking can be turned off either way.
        think_switch: false,
        think_only: supports_thinking && jinja::thinks_regardless(template),
        effort_levels,
        effort_default,
        vision: false,
        n_ctx: None,
    }
}

/// One entry of the file: what the engine reported, for the file it read.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Kept {
    stamp: String,
    #[serde(flatten)]
    abilities: Abilities,
}

static WRITING: Mutex<()> = Mutex::new(());

/// Keep what the engine reported of a chat model as it was loaded.
pub fn remember(info: &ModelInfo) {
    if info.kind == "chat" || info.kind.is_empty() {
        remember_in(&crate::errlog::chaty_data_dir(), info);
    }
}

fn remember_in(base: &Path, info: &ModelInfo) {
    let Some(stamp) = stamp(Path::new(&info.path)) else { return };
    let entry = Kept {
        stamp,
        abilities: Abilities {
            supports_thinking: info.supports_thinking,
            think_switch: info.think_switch,
            think_only: info.think_only,
            effort_levels: info.effort_levels.clone(),
            effort_default: info.effort_default.clone(),
            vision: info.vision_ready,
            n_ctx: info.n_ctx,
        },
    };
    let _one = WRITING.lock().unwrap_or_else(|p| p.into_inner());
    let mut all = read(base);
    if all.get(&info.path) == Some(&entry) {
        return;
    }
    all.insert(info.path.clone(), entry);
    all.retain(|path, _| Path::new(path).exists());
    let Ok(text) = serde_json::to_vec_pretty(&all) else { return };
    let tmp = base.join(format!("{FILE}.{}.tmp", std::process::id()));
    if std::fs::write(&tmp, text).is_ok() {
        let _ = std::fs::rename(&tmp, base.join(FILE));
    }
}

fn read(base: &Path) -> BTreeMap<String, Kept> {
    std::fs::read(base.join(FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

/// Which file this is: another put in its place is another model. Led by the
/// number of the rules it was read by: what was kept under others is read anew.
fn stamp(path: &Path) -> Option<String> {
    let file = if path.is_dir() { path.join("config.json") } else { path.to_path_buf() };
    let m = std::fs::metadata(file).ok()?;
    let at = m.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs();
    Some(format!("2:{}-{at}", m.len()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_template_says_whether_it_thinks_and_how_hard() {
        let plain = from_template("{% for m in messages %}{{ m.content }}{% endfor %}", "llama", "llama 3 8b");
        assert!(!plain.supports_thinking && plain.effort_levels.is_empty());
        let thinks = from_template("{% for m in messages %}{{ m.content }}{% endfor %}<think>", "llama", "");
        assert!(thinks.supports_thinking);
        // A comment that mentions reasoning is not a model that reasons.
        assert!(!from_template("{# for the reasoning build #}{{ messages[0].content }}", "llama", "").supports_thinking);
        // Qwen3 thinks whatever template a finetune gave it.
        assert!(from_template("", "qwen35moe", "").supports_thinking);
        // ATEM takes how hard to think, and never whether.
        let atem = from_template(include_str!("../inference/testdata/museglimmer15.jinja"), "muse-glimmer", "");
        assert!(atem.think_only && atem.effort_levels.len() == 4);
    }

    #[test]
    fn what_the_engine_said_is_kept_for_the_same_file_only() {
        let base = std::env::temp_dir().join(format!("chaty-acp-models-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let file = base.join("m.gguf");
        std::fs::write(&file, b"one").unwrap();
        let info = ModelInfo {
            path: file.to_string_lossy().into_owned(),
            supports_thinking: true,
            effort_levels: vec!["low".into(), "high".into()],
            n_ctx: Some(65536),
            ..Default::default()
        };
        remember_in(&base, &info);
        let kept = read(&base);
        let entry = kept.get(&info.path).expect("kept");
        assert_eq!(entry.abilities.effort_levels, ["low", "high"]);
        assert_eq!(Some(entry.stamp.clone()), stamp(&file));
        std::fs::write(&file, b"another model").unwrap();
        assert_ne!(Some(entry.stamp.clone()), stamp(&file));
        let _ = std::fs::remove_dir_all(&base);
    }
}
