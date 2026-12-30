//! Which of a model's files are not there, or not all there.
//!
//! The models list asks about every file each time it is drawn up. A file is
//! read again only when its size or its time has changed.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

type Stamp = (u64, Option<SystemTime>);
static READ: Mutex<Option<HashMap<PathBuf, (Stamp, bool)>>> = Mutex::new(None);

/// The names of those of `files` that are missing, or of which `is_whole`
/// says that they were cut short.
pub fn lacking(files: Vec<PathBuf>, is_whole: fn(&Path) -> bool) -> Vec<String> {
    files
        .into_iter()
        .filter(|f| !there(f, is_whole))
        .map(|f| f.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default())
        .collect()
}

fn there(path: &Path, is_whole: fn(&Path) -> bool) -> bool {
    // Follows a link: one to a file that was deleted is no file.
    let Ok(meta) = std::fs::metadata(path) else { return false };
    if !meta.is_file() {
        return false;
    }
    let stamp = (meta.len(), meta.modified().ok());
    let known = READ.lock().ok().and_then(|c| c.as_ref()?.get(path).filter(|(s, _)| *s == stamp).map(|(_, w)| *w));
    known.unwrap_or_else(|| {
        let whole = is_whole(path);
        if let Ok(mut c) = READ.lock() {
            c.get_or_insert_with(HashMap::new).insert(path.to_path_buf(), (stamp, whole));
        }
        whole
    })
}
