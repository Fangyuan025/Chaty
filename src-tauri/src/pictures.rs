//! The pictures a conversation keeps by path: a Code session's screenshots and
//! the images taken out of its documents and a chat's.
//!
//! A transcript holds the path, and each later turn sends the picture again
//! from it. They were written to the system's temp folder, which macOS empties
//! when it restarts: a session with a screenshot in it was then answered with
//! "cannot read the picture" at every message. So they are kept with the
//! conversations, and go when the last conversation that names them does.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OpenFlags};

const SHOT: &str = "chaty-shot-";
const DOC: &str = "chaty-doc-";

/// What the folder may come to. Past it the oldest go, a conversation's or
/// not: the turns after go on without them (`missing`).
const MOST_BYTES: u64 = 1 << 30;

/// A picture no conversation names yet may belong to a turn still running, or
/// to an attachment not sent.
const SETTLED: Duration = Duration::from_secs(24 * 3600);

static DIR: Mutex<Option<PathBuf>> = Mutex::new(None);

/// Where they are kept from here on. Unset (tests, the bench), a folder in the
/// temp one.
pub fn set_dir(dir: PathBuf) {
    *DIR.lock().unwrap_or_else(|e| e.into_inner()) = Some(dir);
}

pub fn dir() -> PathBuf {
    let set = DIR.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let dir = set.unwrap_or_else(|| std::env::temp_dir().join("chaty-pictures"));
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// A name for a new screenshot, or for one part of it.
pub fn shot_path(part: Option<usize>) -> PathBuf {
    static LAST: AtomicU64 = AtomicU64::new(0);
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0);
    // The clock does not move between two parts of one page.
    let at = match LAST.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |last| Some(now.max(last + 1))) {
        Ok(last) | Err(last) => now.max(last + 1),
    };
    let part = part.map(|i| format!("-t{i}")).unwrap_or_default();
    dir().join(format!("{SHOT}{at}{part}.png"))
}

/// A document's image, named after its content: the same one is kept once.
pub fn doc_name(hash: u64, ext: &str) -> String {
    format!("{DOC}{hash:016x}.{ext}")
}

/// A document's image taken out again: in use, for `tidy`, which would find it
/// old and not named by any conversation yet. Said by the time it was last
/// read, never the time it was written: the engines know a picture by its path,
/// size and that time, and a conversation that has it already would be read
/// again from there.
pub fn wanted_again(path: &Path) {
    if let Ok(f) = std::fs::OpenOptions::new().write(true).open(path) {
        let _ = f.set_times(std::fs::FileTimes::new().set_accessed(SystemTime::now()));
    }
}

/// One of the app's own, which a tool may open without a folder being granted.
/// `path` is canonical. Documents' images were in the temp folder before, and
/// a session may still name one there.
pub fn is_ours(path: &Path) -> bool {
    [dir(), std::env::temp_dir().join("chaty-doc-imgs")]
        .iter()
        .filter_map(|d| std::fs::canonicalize(d).ok())
        .any(|d| path.starts_with(d))
}

/// Of these pictures, the ones that are no longer there: moved, deleted, or on
/// a disk that is not connected.
pub fn missing(paths: Vec<String>) -> Vec<String> {
    paths
        .into_iter()
        .filter(|p| !std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.len() > 0))
        .collect()
}

#[tauri::command(async)]
pub fn missing_pictures(paths: Vec<String>) -> Vec<String> {
    missing(paths)
}

/// The kept pictures `text` names. By name, not path: a path in JSON is
/// escaped on Windows.
pub fn named_in(text: &str, out: &mut HashSet<String>) {
    for prefix in [SHOT, DOC] {
        for (at, _) in text.match_indices(prefix) {
            let rest = &text[at..];
            let end = rest
                .find(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '.'))
                .unwrap_or(rest.len());
            out.insert(rest[..end].trim_end_matches('.').to_string());
        }
    }
}

/// The kept pictures the rows of `sql`'s first column name.
pub fn named_by(conn: &Connection, sql: &str, params: impl rusqlite::Params) -> rusqlite::Result<HashSet<String>> {
    let mut out = HashSet::new();
    let mut q = conn.prepare(sql)?;
    let mut rows = q.query(params)?;
    while let Some(row) = rows.next()? {
        if let Some(text) = row.get_ref(0)?.as_str_or_null()? {
            named_in(text, &mut out);
        }
    }
    Ok(out)
}

/// Every kept picture a conversation names, the versions set aside included.
fn all_named(conn: &Connection) -> rusqlite::Result<HashSet<String>> {
    let mut out = HashSet::new();
    for sql in [
        "SELECT data FROM code_sessions",
        "SELECT images FROM messages WHERE images <> '[]'",
        "SELECT branches FROM conversations WHERE branches <> ''",
    ] {
        out.extend(named_by(conn, sql, [])?);
    }
    Ok(out)
}

fn reader(db: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    conn.busy_timeout(Duration::from_secs(5))?;
    Ok(conn)
}

/// The conversations that named these are deleted: so are the pictures, but
/// for the ones another conversation (a copy of it) names too. In the
/// background, as every session is read for that.
pub fn forget(db: PathBuf, names: HashSet<String>) {
    if names.is_empty() {
        return;
    }
    let dir = dir();
    std::thread::spawn(move || forget_in(&dir, &db, &names));
}

fn forget_in(dir: &Path, db: &Path, names: &HashSet<String>) {
    let Ok(kept) = reader(db).and_then(|c| all_named(&c)) else { return };
    for name in names.difference(&kept) {
        let _ = std::fs::remove_file(dir.join(name));
    }
}

/// At launch: what no conversation names any more — a turn edited away, an
/// attachment never sent — goes, and past `MOST_BYTES` the oldest.
pub fn tidy(db: &Path) {
    tidy_in(&dir(), db, SETTLED, MOST_BYTES);
}

fn tidy_in(dir: &Path, db: &Path, settled: Duration, most: u64) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<(SystemTime, u64, String)> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            if !name.starts_with(SHOT) && !name.starts_with(DOC) {
                return None;
            }
            let m = e.metadata().ok().filter(|m| m.is_file())?;
            let written = m.modified().ok()?;
            Some((m.accessed().map_or(written, |read| read.max(written)), m.len(), name))
        })
        .collect();
    if files.is_empty() {
        return;
    }
    // Without the conversations read, nothing is known to be unused.
    let Ok(kept) = reader(db).and_then(|c| all_named(&c)) else { return };
    files.retain(|(at, _, name)| {
        let unused = !kept.contains(name) && at.elapsed().is_ok_and(|age| age >= settled);
        !(unused && std::fs::remove_file(dir.join(name)).is_ok())
    });
    let mut total: u64 = files.iter().map(|f| f.1).sum();
    files.sort();
    for (_, len, name) in files {
        if total <= most {
            break;
        }
        if std::fs::remove_file(dir.join(name)).is_ok() {
            total -= len;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place(tag: &str) -> (PathBuf, PathBuf) {
        let base = std::env::temp_dir().join(format!("chaty-pictures-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("pictures")).unwrap();
        let db = base.join("t.db");
        drop(crate::store::init_db(&db).unwrap());
        (base.join("pictures"), db)
    }

    fn put(dir: &Path, name: &str, len: usize, age: u64) {
        let p = dir.join(name);
        std::fs::write(&p, vec![1u8; len]).unwrap();
        let f = std::fs::OpenOptions::new().write(true).open(&p).unwrap();
        let at = SystemTime::now() - Duration::from_secs(age);
        f.set_times(std::fs::FileTimes::new().set_modified(at).set_accessed(at)).unwrap();
    }

    fn left(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> =
            std::fs::read_dir(dir).unwrap().flatten().map(|e| e.file_name().into_string().unwrap()).collect();
        v.sort();
        v
    }

    const DAY: u64 = 24 * 3600;

    #[test]
    fn names_are_found_in_a_transcript_on_either_system() {
        let mut out = HashSet::new();
        named_in(r#"{"images":["C:\\Users\\a\\pictures\\chaty-shot-12-t0.png","/x/chaty-doc-00ff.jpg"]} saved chaty-shot-13.png."#, &mut out);
        let mut v: Vec<_> = out.into_iter().collect();
        v.sort();
        assert_eq!(v, ["chaty-doc-00ff.jpg", "chaty-shot-12-t0.png", "chaty-shot-13.png"]);
    }

    #[test]
    fn no_two_screenshots_take_one_name() {
        let names: HashSet<PathBuf> = (0..500).map(|_| shot_path(None)).collect();
        assert_eq!(names.len(), 500);
    }

    #[test]
    fn a_picture_that_is_gone_is_told_from_one_that_is_there() {
        let (dir, _) = place("missing");
        put(&dir, "a.png", 3, 0);
        put(&dir, "empty.png", 0, 0);
        let p = |n: &str| dir.join(n).to_string_lossy().into_owned();
        assert_eq!(missing(vec![p("a.png"), p("b.png"), p("empty.png")]), [p("b.png"), p("empty.png")]);
        std::fs::remove_dir_all(dir.parent().unwrap()).ok();
    }

    #[test]
    fn what_no_conversation_names_goes_at_launch() {
        let (dir, db) = place("tidy");
        let conn = Connection::open(&db).unwrap();
        conn.execute(
            "INSERT INTO code_sessions (id, title, data, created_at, updated_at) VALUES ('s', '', ?1, 0, 0)",
            [r#"[{"prompt":[{"images":["/p/chaty-shot-1.png"]}]}]"#],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO messages (id, conversation_id, role, content, created_at, images) VALUES ('m', 'c', 'user', '', 0, ?1)",
            [r#"["/p/chaty-doc-aa.png"]"#],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO conversations (id, title, created_at, updated_at, branches) VALUES ('c', '', 0, 0, ?1)",
            [r#"{"images":["/p/chaty-doc-bb.png"]}"#],
        )
        .unwrap();
        for n in ["chaty-shot-1.png", "chaty-doc-aa.png", "chaty-doc-bb.png", "chaty-shot-2.png", "someone-elses.png"] {
            put(&dir, n, 10, 2 * DAY);
        }
        // Of a turn still running.
        put(&dir, "chaty-shot-3.png", 10, 60);
        tidy_in(&dir, &db, SETTLED, MOST_BYTES);
        assert_eq!(
            left(&dir),
            ["chaty-doc-aa.png", "chaty-doc-bb.png", "chaty-shot-1.png", "chaty-shot-3.png", "someone-elses.png"]
        );
        // Past what the folder may come to, the oldest.
        put(&dir, "chaty-shot-1.png", 10, 3 * DAY);
        tidy_in(&dir, &db, SETTLED, 30);
        assert_eq!(left(&dir), ["chaty-doc-aa.png", "chaty-doc-bb.png", "chaty-shot-3.png", "someone-elses.png"]);
        std::fs::remove_dir_all(dir.parent().unwrap()).ok();
    }

    /// The engines know a picture by the time it was written: a document
    /// attached again must not change it, or every conversation that has the
    /// image is read again from it.
    #[test]
    fn a_document_read_again_leaves_its_images_as_they_were() {
        let (dir, db) = place("again");
        let docx = dir.parent().unwrap().join("d.docx");
        let img = image::RgbImage::from_fn(200, 160, |x, y| {
            image::Rgb([(x * 7 + y * 13) as u8, (x * y) as u8, (x ^ y) as u8])
        });
        let mut png = std::io::Cursor::new(Vec::new());
        img.write_to(&mut png, image::ImageFormat::Png).unwrap();
        let mut zip = zip::ZipWriter::new(std::fs::File::create(&docx).unwrap());
        zip.start_file("word/media/image1.png", zip::write::SimpleFileOptions::default()).unwrap();
        std::io::Write::write_all(&mut zip, png.get_ref()).unwrap();
        zip.finish().unwrap();
        let take = || crate::docimg::extract_embedded_images(&docx.to_string_lossy(), 6, &dir);
        let first = take();
        assert_eq!(first.len(), 1);
        let old = SystemTime::now() - Duration::from_secs(3 * DAY);
        let f = std::fs::OpenOptions::new().write(true).open(&first[0]).unwrap();
        f.set_times(std::fs::FileTimes::new().set_modified(old).set_accessed(old)).unwrap();
        drop(f);
        let written = || std::fs::metadata(&first[0]).unwrap().modified().unwrap();
        let before = written();
        assert_eq!(take(), first);
        assert_eq!(written(), before, "the same picture, to the engines");
        // Not named by a conversation yet, but just asked for.
        tidy_in(&dir, &db, SETTLED, MOST_BYTES);
        assert!(Path::new(&first[0]).is_file());
        std::fs::remove_dir_all(dir.parent().unwrap()).ok();
    }

    #[test]
    fn a_database_that_cannot_be_read_costs_no_picture() {
        let (dir, db) = place("unread");
        put(&dir, "chaty-shot-1.png", 10, 9 * DAY);
        std::fs::write(&db, b"not a database, and long enough to be looked at as one").unwrap();
        tidy_in(&dir, &db, SETTLED, 0);
        forget_in(&dir, &db, &HashSet::from(["chaty-shot-1.png".to_string()]));
        assert_eq!(left(&dir), ["chaty-shot-1.png"]);
        std::fs::remove_dir_all(dir.parent().unwrap()).ok();
    }

    #[test]
    fn a_deleted_sessions_pictures_go_but_not_a_copys() {
        let (dir, db) = place("forget");
        let conn = Connection::open(&db).unwrap();
        let add = |id: &str, data: &str| {
            conn.execute(
                "INSERT INTO code_sessions (id, title, data, created_at, updated_at) VALUES (?1, '', ?2, 0, 0)",
                [id, data],
            )
            .unwrap();
        };
        add("a", r#"["/p/chaty-shot-1.png","/p/chaty-shot-2.png"]"#);
        add("b", r#"["/p/chaty-shot-2.png"]"#);
        put(&dir, "chaty-shot-1.png", 1, 0);
        put(&dir, "chaty-shot-2.png", 1, 0);
        let names = named_by(&conn, "SELECT data FROM code_sessions WHERE id = ?1", ["a"]).unwrap();
        conn.execute("DELETE FROM code_sessions WHERE id = 'a'", []).unwrap();
        forget_in(&dir, &db, &names);
        assert_eq!(left(&dir), ["chaty-shot-2.png"]);
        std::fs::remove_dir_all(dir.parent().unwrap()).ok();
    }
}
