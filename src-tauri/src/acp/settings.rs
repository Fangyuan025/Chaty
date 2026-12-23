//! What the user chose in Chaty's window, for a session an editor runs.
//!
//! The window keeps its settings in the web view's own storage, which no
//! other process can read. It hands the few a Code session goes by to this
//! file each time they change, as they are stored there: the session's code
//! reads them back under the same names. Chaty never opened, the defaults
//! hold.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

const FILE: &str = "acp-settings.json";

/// The names the window may hand over. None of them holds a secret: MCP
/// servers, whose settings can carry tokens, are not among them.
const NAMES: [&str; 7] = [
    "chaty.settings",
    "chaty.lang",
    "chaty.lastModel",
    "chaty.effortPick",
    "chaty.skillsDisabled",
    "chaty.code.think",
    "chaty.code.effort",
];

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Shared {
    pub values: BTreeMap<String, String>,
    /// The models folders as the window finds them: on Windows one of them is
    /// beside the program, which only the window knows.
    pub model_roots: Vec<PathBuf>,
}

/// Keep what a Code session goes by, for the editors' sessions.
#[tauri::command(async)]
pub fn acp_share_settings(app: tauri::AppHandle, values: BTreeMap<String, String>) -> Result<(), String> {
    let shared = Shared { values, model_roots: crate::commands::model_dirs(&app) };
    write(&crate::errlog::chaty_data_dir(), shared).map_err(|e| e.to_string())
}

fn write(base: &Path, mut shared: Shared) -> std::io::Result<()> {
    shared.values.retain(|k, _| NAMES.contains(&k.as_str()));
    let text = serde_json::to_vec_pretty(&shared)?;
    let path = base.join(FILE);
    if std::fs::read(&path).is_ok_and(|old| old == text) {
        return Ok(());
    }
    super::write_private(&path, &text)
}

pub fn read() -> Shared {
    read_in(&crate::errlog::chaty_data_dir())
}

fn read_in(base: &Path) -> Shared {
    std::fs::read(base.join(FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

impl Shared {
    /// The models folders to look in: the window's, and those this program
    /// finds by itself while the window has not said.
    pub fn roots(&self) -> Vec<PathBuf> {
        let told: Vec<PathBuf> = self.model_roots.iter().filter(|d| d.is_dir()).cloned().collect();
        if told.is_empty() {
            crate::commands::model_dirs_standalone()
        } else {
            told
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_named_settings_are_kept() {
        let base = std::env::temp_dir().join(format!("chaty-acp-settings-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let values = [("chaty.lang", "zh"), ("chaty.mcpServers", "[{\"env\":{\"TOKEN\":\"x\"}}]")];
        let values = values.into_iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        write(&base, Shared { values, model_roots: vec![base.clone()] }).unwrap();
        let got = read_in(&base);
        assert_eq!(got.values.keys().collect::<Vec<_>>(), ["chaty.lang"]);
        assert_eq!(got.roots(), vec![base.clone()]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = std::fs::metadata(base.join(FILE)).unwrap().permissions().mode();
            assert_eq!(mode & 0o077, 0, "only the user can read it");
        }
        let _ = std::fs::remove_dir_all(&base);
    }
}
