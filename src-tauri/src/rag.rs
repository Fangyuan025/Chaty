//! Local RAG (retrieval-augmented generation) — hushdoc-style, fully offline.
//!
//! Pipeline (mirrors hushdoc's recipe, adapted to the Rust/llama.cpp stack):
//!   ingest:  extract text (pdf/txt/md/code) → paragraph-aware chunking
//!            (~800 chars, 120 overlap) → bge-m3 embeddings (llama.cpp,
//!            GPU-accelerated, L2-normalized) → SQLite (vectors as f32 blobs)
//!   search:  dense cosine top-N  +  BM25 top-N (ASCII words + CJK bigrams)
//!            → reciprocal-rank fusion → MMR diversification → neighbor-chunk
//!            expansion → top-k passages with provenance.
//!
//! bge-m3 is multilingual (zh+en), 1024-d, ~730 MB at Q8_0 — downloaded once
//! into app-data/rag/. The embedder runs in a chaty-llama sidecar of its own
//! (inference/llama_embed.rs), independent of the chat model.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use crate::inference::llama_sidecar::EmbedClient;
use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::Manager;

const EMBED_FILE: &str = "bge-m3-Q8_0.gguf";
const EMBED_URLS: &[&str] = &[
    "https://huggingface.co/gpustack/bge-m3-GGUF/resolve/main/bge-m3-Q8_0.gguf",
    "https://huggingface.co/lm-kit/bge-m3-gguf/resolve/main/bge-m3-Q8_0.gguf",
];
/// Refuse to index more text than this rather than dying halfway through it.
/// Roughly ten thousand chunks — an hour of embedding on its own, and the point
/// at which the memory the ingest needs stops being predictable. A clear message
/// naming the size beats a process that disappears.
const MAX_INDEX_CHARS: usize = 8_000_000;
const CHUNK_CHARS: usize = 800;
const CHUNK_OVERLAP: usize = 120;
/// Candidates pulled per retriever before fusion.
const RETRIEVE_N: usize = 24;
/// Survivors after RRF, before MMR.
const FUSED_N: usize = 12;

// ---------------------------------------------------------------------------
// Embedder: bge-m3 in a chaty-llama sidecar
// ---------------------------------------------------------------------------

static EMBEDDER: Mutex<Option<EmbedClient>> = Mutex::new(None);

/// Unload the cached embedding model (bge-m3, ~730 MB), freeing its memory: its
/// sidecar is gone by the time this returns. Re-loads lazily on next use.
pub fn embed_unload() {
    drop(EMBEDDER.lock().unwrap().take());
}

fn embed_model_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("rag")
        .join(EMBED_FILE))
}

/// Embed a batch of texts, lazily starting the embedder on first use. One
/// that died (a crash takes only its sidecar) is started again next time.
fn embed(app: &tauri::AppHandle, texts: Vec<String>) -> Result<Vec<Vec<f32>>, String> {
    let model_path = embed_model_path(app)?;
    if !model_path.exists() {
        return Err("RAG_MODEL_MISSING".into());
    }
    let mut guard = EMBEDDER.lock().unwrap();
    if guard.is_none() {
        *guard = Some(EmbedClient::start(&model_path)?);
    }
    let got = guard.as_ref().unwrap().embed(texts);
    if got.is_err() {
        *guard = None;
    }
    got
}

// ---------------------------------------------------------------------------
// Storage (SQLite): documents + chunks with embedded vectors
// ---------------------------------------------------------------------------

static DB: Mutex<Option<Connection>> = Mutex::new(None);

/// The knowledge base's file, as `store::tidy` leaves one, if it was opened.
pub fn tidy_now() {
    let Ok(guard) = DB.try_lock() else { return };
    if let Some(Err(e)) = guard.as_ref().map(crate::store::tidy) {
        eprintln!("rag: not tidied: {e}");
    }
}

fn with_db<T>(
    app: &tauri::AppHandle,
    f: impl FnOnce(&Connection) -> Result<T, String>,
) -> Result<T, String> {
    let mut guard = DB.lock().unwrap();
    if guard.is_none() {
        let dir = app
            .path()
            .app_data_dir()
            .map_err(|e| e.to_string())?
            .join("rag");
        std::fs::create_dir_all(&dir).map_err(crate::agent::io_said)?;
        let conn = Connection::open(dir.join("rag.db")).map_err(|e| e.to_string())?;
        conn.execute_batch(
            "PRAGMA journal_mode=WAL;
             PRAGMA secure_delete=ON;
             CREATE TABLE IF NOT EXISTS docs(
               id INTEGER PRIMARY KEY,
               name TEXT NOT NULL,
               path TEXT,
               chunks INTEGER NOT NULL DEFAULT 0,
               created_at INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS chunks(
               id INTEGER PRIMARY KEY,
               doc_id INTEGER NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
               seq INTEGER NOT NULL,
               text TEXT NOT NULL,
               embedding BLOB NOT NULL
             );
             CREATE INDEX IF NOT EXISTS idx_chunks_doc ON chunks(doc_id, seq);",
        )
        .map_err(|e| e.to_string())?;
        // Migration: per-doc search scope (errors = column already exists).
        let _ = conn.execute(
            "ALTER TABLE docs ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1",
            [],
        );
        // What the file was when it was read (see `mark_of`).
        let _ = conn.execute("ALTER TABLE docs ADD COLUMN mark TEXT", []);
        let dropped = repair_incomplete_docs(&conn);
        if dropped > 0 {
            crate::errlog::append_error(
                "kb-repair",
                &trf!(
                    "移除了 {dropped} 个索引未完成的文档(需要重新导入)",
                    "Removed {dropped} document(s) whose indexing never finished — re-import them"
                ),
            );
        }
        *guard = Some(conn);
    }
    f(guard.as_ref().unwrap())
}

/// Take out documents whose indexing never finished, and report how many.
///
/// A document is complete only when its recorded count matches the chunks
/// actually stored for it; anything else is wreckage — the process died
/// mid-embed, or an error left the row behind. Such a document is worse than
/// a missing one: it sits in the list looking ready, gets ticked, and then
/// contributes nothing to the answer, which is how issue #13 read from the
/// user's side ("已经添加进去,但…模型不用知识库回答"). Run on open, so a
/// machine that already carries one is repaired by updating rather than by
/// being told to go and delete it by hand.
fn repair_incomplete_docs(conn: &Connection) -> usize {
    let dropped = conn
        .execute(
            // `chunks = 0` is the ingest's own "still indexing" state, so a
            // row still wearing it belongs to a run that is no longer here —
            // a document with nothing in it is never a legitimate result
            // (an empty extraction is refused long before any row is written).
            "DELETE FROM docs WHERE chunks < 1 OR chunks <> (
               SELECT COUNT(*) FROM chunks WHERE chunks.doc_id = docs.id
             )",
            [],
        )
        .unwrap_or(0);
    // Foreign keys are not enforced on this connection, so the cascade is done
    // by hand — the same sweep the ingest path already does before an insert.
    let _ = conn.execute("DELETE FROM chunks WHERE doc_id NOT IN (SELECT id FROM docs)", []);
    dropped
}

// ── Taking a document in ──
// The copy that is there stays until the new one is whole: it was deleted
// first, and a document read again and stopped, or failing half way, was gone.

/// What a document read from `path` is called: `wanted`, or, for one picked
/// by itself, the name it has already. Two different files of one name (the
/// README of two projects) are two documents, the second with its folder; it
/// used to take the place of the first without a word.
fn doc_name(conn: &Connection, path: &str, wanted: &str, picked: bool) -> String {
    let had: Option<String> = conn
        .query_row("SELECT name FROM docs WHERE path = ?1 AND chunks > 0", params![path], |r| r.get(0))
        .ok();
    if let (true, Some(had)) = (picked, had) {
        return had;
    }
    let taken = |name: &str| {
        conn.query_row("SELECT path FROM docs WHERE name = ?1 AND chunks > 0", params![name], |r| {
            r.get::<_, Option<String>>(0)
        })
        .ok()
        .flatten()
        // One whose file has gone was this one before it was moved.
        .is_some_and(|other| other != path && std::path::Path::new(&other).exists())
    };
    if !taken(wanted) {
        return wanted.to_string();
    }
    let parts: Vec<&str> = path.split(['/', '\\']).filter(|p| !p.is_empty()).collect();
    let own = wanted.split('/').count();
    (own + 1..=parts.len())
        .map(|n| parts[parts.len() - n..].join("/"))
        .find(|name| !taken(name))
        .unwrap_or_else(|| path.to_string())
}

/// A row for the document being read, not in use until `finish_doc`.
fn begin_doc(conn: &Connection, name: &str, path: &str) -> Result<i64, String> {
    // chunks = 0 means "indexing, not usable yet". Recording the final count
    // here was issue #13's second symptom: a run that died mid-embed left a
    // document that claimed 1500 chunks, held a handful, and answered nothing,
    // while looking perfectly indexed.
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    conn.execute(
        "INSERT INTO docs(name, path, chunks, created_at) VALUES(?1, ?2, 0, ?3)",
        params![name, path, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

/// Every chunk is in: the document is in use, and what it takes the place of
/// goes. Whether it is ticked stays as it was.
fn finish_doc(conn: &Connection, id: i64, total: usize, mark: &str) -> Result<(), String> {
    let old = "SELECT o.id FROM docs o, docs n WHERE n.id = ?1 AND o.id <> n.id AND (o.path = n.path OR o.name = n.name)";
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let run = |sql: &str| tx.execute(sql, params![id]).map_err(|e| e.to_string());
    run(&format!("UPDATE docs SET enabled = COALESCE((SELECT MAX(enabled) FROM docs WHERE id IN ({old})), 1) WHERE id = ?1"))?;
    run(&format!("DELETE FROM chunks WHERE doc_id IN ({old})"))?;
    run(&format!("DELETE FROM docs WHERE id IN ({old})"))?;
    tx.execute("UPDATE docs SET chunks = ?2, mark = ?3 WHERE id = ?1", params![id, total as i64, mark])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}

/// A document that did not come to its end leaves nothing.
fn drop_doc(conn: &Connection, id: i64) -> Result<(), String> {
    conn.execute("DELETE FROM chunks WHERE doc_id = ?1", params![id]).map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM docs WHERE id = ?1", params![id]).map_err(|e| e.to_string())?;
    Ok(())
}

/// What a file was when it was read: its size and time, whether its pictures
/// were looked at, and which Chaty read it (a later one may read more out of
/// the same file). A folder brought in again takes in what has changed.
fn mark_of(path: &str, eyes: bool) -> Option<String> {
    let m = std::fs::metadata(path).ok()?;
    let at = m.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_nanos();
    Some(format!("{}:{}:{at}:{}", env!("CARGO_PKG_VERSION"), m.len(), u8::from(eyes)))
}

fn is_unchanged(conn: &Connection, path: &str, name: &str, mark: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM docs WHERE path = ?1 AND name = ?2 AND mark = ?3 AND chunks > 0",
        params![path, name, mark],
        |_| Ok(()),
    )
    .is_ok()
}

fn vec_to_blob(v: &[f32]) -> Vec<u8> {
    let mut b = Vec::with_capacity(v.len() * 4);
    for x in v {
        b.extend_from_slice(&x.to_le_bytes());
    }
    b
}

fn blob_to_vec(b: &[u8]) -> Vec<f32> {
    b.chunks_exact(4)
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect()
}

// ---------------------------------------------------------------------------
// Text extraction + chunking
// ---------------------------------------------------------------------------

fn extract_text(path: &str) -> Result<String, String> {
    let ext = std::path::Path::new(path)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    match ext.as_str() {
        "pdf" => extract_pdf(path),
        "docx" => extract_docx(path),
        "xlsx" => extract_xlsx(path),
        "pptx" => extract_pptx(path),
        // A web page is indexed as it reads: its markup, scripts and styles
        // came through as passages of source before.
        "html" | "htm" | "xhtml" => {
            let bytes = std::fs::read(path).map_err(crate::agent::io_said)?;
            Ok(crate::textenc::html_text(&crate::textenc::decode_page(&bytes, None)))
        }
        _ => {
            // Text-ish files (code, markup, config, …), in the encoding they
            // are in: UTF-16 from Notepad, Big5 and Shift_JIS read as GBK
            // before. Any text-based extension just works here.
            let bytes = std::fs::read(path).map_err(crate::agent::io_said)?;
            Ok(crate::textenc::decode_unlabeled(&bytes))
        }
    }
}

/// Extract visible text from a .pptx: each slide's text, and its speaker
/// notes, one block per slide in the order the deck shows them.
pub(crate) fn extract_pptx(path: &str) -> Result<String, String> {
    use std::io::Read;
    let file = std::fs::File::open(path).map_err(crate::agent::io_said)?;
    let mut zip = zip::ZipArchive::new(file)
        .map_err(|e| trf!("PPTX 解析失败:{e}", "not a valid .pptx: {e}"))?;
    let mut budget = crate::zipguard::Budget::default();
    // A small part (the deck's list, a slide's relations, its notes), read
    // whole up to 4 MB.
    fn small(zip: &mut zip::ZipArchive<std::fs::File>, name: &str) -> Option<String> {
        let mut s = String::new();
        zip.by_name(name).ok()?.take(4 << 20).read_to_string(&mut s).ok()?;
        Some(s)
    }
    // The order the deck shows its slides in: presentation.xml lists them,
    // by relation id, and a slide's file number is only the order it was
    // made in. A deck whose slides were moved read in the wrong order.
    let order: std::collections::HashMap<String, usize> = (|| {
        let pres = small(&mut zip, "ppt/presentation.xml")?;
        let rels = small(&mut zip, "ppt/_rels/presentation.xml.rels")?;
        let target: std::collections::HashMap<String, String> = xml_elements(&rels, "Relationship")
            .filter_map(|r| Some((xml_attr(r, "Id")?, xml_attr(r, "Target")?)))
            .collect();
        let list = &pres[pres.find("<p:sldIdLst")?..];
        let list = &list[..list.find("</p:sldIdLst>").unwrap_or(list.len())];
        Some(
            xml_elements(list, "p:sldId")
                .filter_map(|e| target.get(&xml_attr(e, "r:id")?))
                .filter_map(|t| t.rsplit('/').next().map(str::to_string))
                .enumerate()
                .map(|(i, f)| (f, i))
                .collect(),
        )
    })()
    .unwrap_or_default();

    let names: Vec<String> = zip.file_names().filter_map(|n| n.ok().map(|n| n.to_string())).collect();
    let mut slides: Vec<(usize, usize, String)> = Vec::new();
    for name in names {
        let Some(num) = name
            .strip_prefix("ppt/slides/slide")
            .and_then(|r| r.strip_suffix(".xml"))
            .and_then(|n| n.parse::<usize>().ok())
        else {
            continue;
        };
        let file = format!("slide{num}.xml");
        // A slide the deck no longer lists (left behind in the file) is not
        // shown, so not read; a deck with no readable list goes by number.
        let at = match order.get(&file) {
            Some(&i) => i,
            None if order.is_empty() => num,
            None => continue,
        };
        let Ok(entry) = zip.by_name(&name) else { continue };
        // A slide past the caps is a built archive, not a deck: refused
        // whole, not skipped (see `zipguard`).
        let xml = match crate::zipguard::read_part_string(entry, crate::zipguard::PART_MAX) {
            Ok(xml) => xml,
            Err(e) if crate::zipguard::is_too_big(&e) => return Err(e),
            Err(_) => continue,
        };
        budget.spend(xml.len())?;
        let mut text = office_text(&xml, "a");
        // The speaker's notes: the body of the notes page the slide points
        // to (its other shapes are the slide's picture and its number).
        let notes = small(&mut zip, &format!("ppt/slides/_rels/{file}.rels"))
            .and_then(|rels| {
                xml_elements(&rels, "Relationship")
                    .find(|r| xml_attr(r, "Type").is_some_and(|t| t.ends_with("/notesSlide")))
                    .and_then(|r| xml_attr(r, "Target"))
            })
            .and_then(|t| t.rsplit('/').next().map(|f| format!("ppt/notesSlides/{f}")))
            .and_then(|n| small(&mut zip, &n))
            .map(|xml| {
                xml.split("<p:sp>")
                    .skip(1)
                    .filter_map(|sp| sp.split("</p:sp>").next())
                    .filter(|sp| sp.contains("type=\"body\""))
                    .map(|sp| office_text(sp, "a"))
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .unwrap_or_default();
        let notes = notes.trim();
        if !notes.is_empty() {
            budget.spend(notes.len())?;
            text = format!("{}\n{}{notes}", text.trim_end(), trf!("备注:", "Notes: "));
        }
        if !text.trim().is_empty() {
            slides.push((at, num, text.trim().to_string()));
        }
    }
    slides.sort_by_key(|(at, num, _)| (*at, *num));
    let out = slides
        .into_iter()
        .enumerate()
        .map(|(i, (_, _, t))| format!("{}\n{t}", trf!("[幻灯片 {}]", "[Slide {}]", i + 1)))
        .collect::<Vec<_>>()
        .join("\n\n");
    if out.is_empty() {
        return Err(trf!("没有从演示文稿中解析到文本", "no text found in the deck").into());
    }
    Ok(out)
}

/// Every `<name …>` start tag (or empty element) in `xml`, as its inside.
fn xml_elements<'a>(xml: &'a str, name: &'a str) -> impl Iterator<Item = &'a str> + 'a {
    let open = format!("<{name}");
    let mut rest = xml;
    std::iter::from_fn(move || loop {
        let at = rest.find(&open)?;
        let after = &rest[at + open.len()..];
        let end = after.find('>')?;
        rest = &after[end..];
        // `<p:sldIdLst` is not `<p:sldId`.
        if after.starts_with(|c: char| c.is_whitespace() || c == '/' || c == '>') {
            return Some(&after[..end]);
        }
    })
}

/// The value of `attr="…"` in a tag's inside, its entities decoded.
fn xml_attr(tag: &str, attr: &str) -> Option<String> {
    let mut rest = tag;
    loop {
        let at = rest.find(attr)?;
        let before_ok = at == 0 || rest[..at].ends_with(|c: char| c.is_whitespace());
        let after = rest[at + attr.len()..].trim_start();
        if before_ok {
            if let Some(v) = after.strip_prefix('=') {
                let v = v.trim_start();
                let q = v.chars().next()?;
                if q == '"' || q == '\'' {
                    let v = &v[1..];
                    return Some(xml_unescape(&v[..v.find(q)?]));
                }
            }
        }
        rest = &rest[at + attr.len()..];
    }
}

/// XML text with its entities read: the five named ones and numeric
/// references, in one pass (a document's own "&amp;lt;" stays "&lt;").
pub(crate) fn xml_unescape(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let semi = rest[..rest.len().min(12)].find(';');
        let got = semi.and_then(|e| {
            let name = &rest[1..e];
            let c = match name {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                _ => name
                    .strip_prefix("#x")
                    .or_else(|| name.strip_prefix("#X"))
                    .map(|h| u32::from_str_radix(h, 16))
                    .or_else(|| name.strip_prefix('#').map(|d| d.parse::<u32>()))
                    .and_then(|n| n.ok())
                    .and_then(char::from_u32),
            }?;
            Some((c, e + 1))
        });
        match got {
            Some((c, len)) => {
                out.push(c);
                rest = &rest[len..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// The text of an Office part, as it reads: what its text elements hold
/// (`w:t` in a Word body, `a:t` in a slide — `ns` is the prefix — and `m:t`
/// in an equation), never a
/// field's code or text a tracked change deleted, and a text box once (its
/// fallback copy for old readers is passed over). A paragraph ends a line, a
/// table's cells are tab-separated with a row to a line, and runs of one
/// paragraph join as they are: a word set in two styles is two runs.
pub(crate) fn office_text(xml: &str, ns: &str) -> String {
    let (t, p, br, cr, tab, tabs, tbl, tr, tc) = (
        format!("{ns}:t"),
        format!("/{ns}:p"),
        format!("{ns}:br"),
        format!("{ns}:cr"),
        format!("{ns}:tab"),
        format!("{ns}:tabs"),
        format!("{ns}:tbl"),
        format!("/{ns}:tr"),
        format!("/{ns}:tc"),
    );
    let para_end = if ns == "w" { "\n\n" } else { "\n" };
    let mut out = String::with_capacity(xml.len() / 4);
    let (mut in_t, mut fallback, mut in_tabs, mut table) = (false, 0usize, 0usize, 0usize);
    let mut rest = xml;
    while let Some(lt) = rest.find('<') {
        if in_t && fallback == 0 {
            out.push_str(&xml_unescape(&rest[..lt]));
        }
        let Some(gt) = rest[lt..].find('>') else { break };
        let tag = &rest[lt + 1..lt + gt];
        rest = &rest[lt + gt + 1..];
        let empty = tag.ends_with('/');
        let name = tag.trim_end_matches('/').split(char::is_whitespace).next().unwrap_or("");
        if name == "mc:Fallback" && !empty {
            fallback += 1;
        } else if name == "/mc:Fallback" {
            fallback = fallback.saturating_sub(1);
        } else if fallback > 0 {
        } else if name == t || name == "m:t" {
            in_t = !empty;
        } else if name.strip_prefix('/').is_some_and(|n| n == t || n == "m:t") {
            in_t = false;
        } else if name == tabs && !empty {
            in_tabs += 1;
        } else if name.strip_prefix('/') == Some(tabs.as_str()) {
            in_tabs = in_tabs.saturating_sub(1);
        } else if ns == "w" && (name == tab && in_tabs == 0 || name == "w:ptab") {
            out.push('\t');
        } else if ns == "w" && name == "w:noBreakHyphen" {
            out.push('-');
        } else if name == br || name == cr {
            out.push('\n');
        } else if name == p {
            out.push_str(if table > 0 { " " } else { para_end });
        } else if name == tbl && !empty {
            table += 1;
        } else if name.strip_prefix('/') == Some(tbl.as_str()) {
            table = table.saturating_sub(1);
            out.push_str(para_end);
        } else if name == tc {
            out.truncate(out.trim_end_matches(' ').len());
            out.push('\t');
        } else if name == tr {
            out.truncate(out.trim_end_matches([' ', '\t']).len());
            out.push('\n');
        }
    }
    // Lines without trailing blanks, and no more than one empty line in a row
    // — none in a slide, whose blocks are kept whole by the blank line
    // between slides.
    let most = if ns == "w" { 1 } else { 0 };
    let mut tidy = String::with_capacity(out.len());
    let mut blank = 0;
    for line in out.lines() {
        let line = line.trim_end();
        if line.is_empty() {
            blank += 1;
            if blank > most || tidy.is_empty() {
                continue;
            }
        } else {
            blank = 0;
        }
        tidy.push_str(line);
        tidy.push('\n');
    }
    tidy.truncate(tidy.trim_end().len());
    tidy
}

/// Run a parser that may assert instead of erroring. `None` on panic.
fn caught<T>(f: impl FnOnce() -> T) -> Option<T> {
    crate::errlog::handled_panic(|| {
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)).ok()
    })
}

/// Extract text from a PDF, surviving a parser that panics on it.
///
/// `pdf-extract` asserts rather than errors on encodings it has not
/// implemented — `assert!(name == "Identity-H")` fires on the CMap most
/// CJK-authored PDFs use, and it took down two of the owner's own textbooks.
/// A panic there is not a fault to report; it is a file we cannot fully read.
///
/// So it is caught, twice over. First the whole document, which is the fast
/// path, byte-for-byte what this used to do, and the one that knows how to
/// decrypt. If that asserts, the pages are read one at a time and every page
/// that parses is kept: a textbook whose front matter uses an exotic font
/// still gives up its lessons, and the reader is told how much was skipped
/// rather than left to wonder.
pub(crate) fn extract_pdf(path: &str) -> Result<String, String> {
    let p = path.to_string();
    if let Some(whole) = caught(move || pdf_extract::extract_text(&p)) {
        return whole
            .map_err(|e| trf!("PDF 解析失败:{e}", "PDF extraction failed: {e}"))
            .and_then(has_text);
    }
    let p = path.to_string();
    let doc = caught(move || pdf_extract::Document::load(&p))
        .and_then(|r| r.ok())
        .ok_or_else(pdf_unreadable)?;
    pdf_by_page(&doc)
}

/// The same, for a PDF already in memory (a download).
pub(crate) fn extract_pdf_bytes(bytes: &[u8]) -> Result<String, String> {
    if let Some(whole) = caught(|| pdf_extract::extract_text_from_mem(bytes)) {
        return whole
            .map_err(|e| trf!("PDF 解析失败:{e}", "PDF extraction failed: {e}"))
            .and_then(has_text);
    }
    let doc = caught(|| pdf_extract::Document::load_mem(bytes))
        .and_then(|r| r.ok())
        .ok_or_else(pdf_unreadable)?;
    pdf_by_page(&doc)
}

/// A PDF that parses fine and says nothing is a scan: pages of pictures with
/// no text layer under them. Silently handing back an empty string left the
/// model staring at a blank document with no idea why — 199 of the 200 pages
/// in the owner's grammar manual are exactly this.
fn has_text(t: String) -> Result<String, String> {
    // A text layer in a font with no Unicode map extracts as U+FFFD and
    // private-use code points: as good as none — read like a scan instead
    // of indexed as noise.
    let seen = t.chars().filter(|c| !c.is_whitespace());
    let (all, junk) = seen.fold((0usize, 0usize), |(all, junk), c| {
        let bad = c == '\u{FFFD}' || ('\u{E000}'..='\u{F8FF}').contains(&c) || c as u32 >= 0xF0000 || c.is_control();
        (all + 1, junk + usize::from(bad))
    });
    if all - junk >= 16 && junk * 10 < all * 3 {
        return Ok(t);
    }
    Err(no_text_layer())
}

/// What a PDF with no text layer is reported as — also how the knowledge base
/// recognises one, to read its pages instead.
fn no_text_layer() -> String {
    trf!(
        "PDF 里没有可提取的文字,多半是扫描件(整页都是图,没有文本层)",
        "No extractable text in this PDF — it is almost certainly a scan: pages of images with no text layer"
    )
}

/// Whether an error of `extract_pdf` says that: pages of pictures.
pub(crate) fn is_scan(e: &str) -> bool {
    e == no_text_layer()
}

fn pdf_unreadable() -> String {
    trf!("PDF 解析失败:这个文件用了解析器不支持的字体编码", "PDF extraction failed: this file uses a font encoding the extractor does not support")
        .to_string()
}

/// Page by page, keeping what parses.
fn pdf_by_page(doc: &pdf_extract::Document) -> Result<String, String> {
    let pages: Vec<u32> = doc.get_pages().keys().copied().collect();
    let total = pages.len();
    let mut out = String::new();
    let mut skipped = 0usize;
    for n in pages {
        let page = caught(|| {
            let mut s = String::new();
            {
                let mut dev = pdf_extract::PlainTextOutput::new(&mut s);
                pdf_extract::output_doc_page(doc, &mut dev, n).ok()?;
            }
            Some(s)
        })
        .flatten();
        match page {
            Some(s) => out.push_str(&s),
            None => skipped += 1,
        }
    }
    if total == 0 || skipped == total {
        return Err(pdf_unreadable());
    }
    // Judged on what the pages actually yielded, before the note about the
    // ones that failed is added to it.
    out = has_text(out)?;
    if skipped > 0 {
        let note = format!(
            "[已跳过 {skipped}/{total} 页:字体编码不受支持 \
             — skipped {skipped} of {total} pages: unsupported font encoding]"
        );
        // In front when most of the book did not come through, so a reader
        // cannot mistake a scrap for the whole thing.
        out = if skipped * 2 > total {
            format!("{note}\n\n{out}")
        } else {
            format!("{out}\n\n{note}\n")
        };
    }
    Ok(out)
}

/// Extract visible text from a .docx (OOXML: a zip whose `word/document.xml`
/// holds the body), as `office_text` reads it.
pub(crate) fn extract_docx(path: &str) -> Result<String, String> {
    let file = std::fs::File::open(path).map_err(crate::agent::io_said)?;
    let mut zip = zip::ZipArchive::new(file)
        .map_err(|e| trf!("DOCX 解析失败:{e}", "not a valid .docx: {e}"))?;
    let body = zip
        .by_name("word/document.xml")
        .map_err(|_| trf!("DOCX 缺少 word/document.xml,文件可能已损坏", "the .docx has no word/document.xml — the file may be damaged"))?;
    let xml = crate::zipguard::read_part_string(body, crate::zipguard::PART_MAX)?;
    Ok(office_text(&xml, "w"))
}

/// Extract a .xlsx workbook as tab-separated rows (one block per sheet). calamine
/// resolves shared strings, numbers and dates, so the result reads like a CSV.
pub(crate) fn extract_xlsx(path: &str) -> Result<String, String> {
    use calamine::{open_workbook, Reader, Xlsx};
    // calamine unpacks the sheets itself, with no cap: measured first.
    crate::zipguard::check_unpacked(path)?;
    let mut wb: Xlsx<_> =
        open_workbook(path).map_err(|e| trf!("XLSX 解析失败:{e}", "failed to read .xlsx: {e}"))?;
    let mut out = String::new();
    for name in wb.sheet_names() {
        let range = match wb.worksheet_range(&name) {
            Ok(r) => r,
            Err(_) => continue,
        };
        if range.is_empty() {
            continue;
        }
        out.push_str(&format!("# {name}\n"));
        for row in range.rows() {
            let cells: Vec<String> = row.iter().map(cell_text).collect();
            if cells.iter().all(|s| s.trim().is_empty()) {
                continue; // skip blank rows
            }
            out.push_str(&cells.join("\t"));
            out.push('\n');
        }
        out.push('\n');
    }
    Ok(out)
}

/// A cell as it reads in the sheet. A date is a number of days to calamine,
/// and its plain text was that number: 2026-01-01 came out as 46023, which is
/// what the model was given to read.
fn cell_text(c: &calamine::Data) -> String {
    use calamine::Data;
    match c {
        Data::DateTime(dt) if dt.is_duration() => {
            let secs = (dt.as_f64() * 86_400.0).round() as i64;
            let sign = if secs < 0 { "-" } else { "" };
            let s = secs.abs();
            format!("{sign}{}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60)
        }
        Data::DateTime(dt) => {
            let (y, mo, d, h, mi, s, _) = dt.to_ymd_hms_milli();
            let time = match (h, mi, s) {
                (0, 0, 0) => String::new(),
                (_, _, 0) => format!("{h:02}:{mi:02}"),
                _ => format!("{h:02}:{mi:02}:{s:02}"),
            };
            if dt.as_f64().abs() < 1.0 && !time.is_empty() {
                // A time of day with no date.
                time
            } else if time.is_empty() {
                format!("{y:04}-{mo:02}-{d:02}")
            } else {
                format!("{y:04}-{mo:02}-{d:02} {time}")
            }
        }
        other => other.to_string(),
    }
}

/// Paragraph-aware sliding-window chunking: split on blank lines, pack
/// paragraphs into ~CHUNK_CHARS windows, carry CHUNK_OVERLAP tail context.
fn chunk_text(text: &str) -> Vec<String> {
    let mut paragraphs: Vec<&str> = text
        .split("\n\n")
        .map(|p| p.trim())
        .filter(|p| !p.is_empty())
        .collect();
    if paragraphs.is_empty() {
        paragraphs = vec![text.trim()];
    }

    let mut chunks: Vec<String> = Vec::new();
    let mut cur = String::new();
    for p in paragraphs {
        // Oversized single paragraph: hard-split by chars.
        if p.chars().count() > CHUNK_CHARS {
            if !cur.trim().is_empty() {
                chunks.push(cur.trim().to_string());
                cur.clear();
            }
            // Walk the paragraph by character boundaries rather than
            // collecting it. `Vec<char>` is FOUR bytes per character, so a file
            // with no blank line in it — minified JS, one-line JSON, a log —
            // arrives as a single paragraph and quadruples in memory before a
            // single chunk exists. That is what took the app down on a large
            // import; the slicing below allocates one chunk at a time.
            let idx: Vec<usize> = p.char_indices().map(|(i, _)| i).collect();
            let n = idx.len();
            let mut i = 0usize;
            while i < n {
                let end = (i + CHUNK_CHARS).min(n);
                let from = idx[i];
                let to = if end < n { idx[end] } else { p.len() };
                chunks.push(p[from..to].trim().to_string());
                if end == n {
                    break;
                }
                i = end.saturating_sub(CHUNK_OVERLAP);
            }
            continue;
        }
        if cur.chars().count() + p.chars().count() + 1 > CHUNK_CHARS && !cur.trim().is_empty() {
            chunks.push(cur.trim().to_string());
            // Overlap: carry the tail of the previous chunk forward.
            let tail: String = cur
                .chars()
                .rev()
                .take(CHUNK_OVERLAP)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect();
            cur = tail;
        }
        if !cur.is_empty() {
            cur.push('\n');
        }
        cur.push_str(p);
    }
    if !cur.trim().is_empty() {
        chunks.push(cur.trim().to_string());
    }
    chunks.retain(|c| c.chars().count() >= 20);
    chunks
}

// ---------------------------------------------------------------------------
// BM25 (ASCII words + CJK bigrams)
// ---------------------------------------------------------------------------

/// Scripts written without spaces between words. They are indexed as single
/// characters and pairs of them, so a short query still meets a phrase.
fn unspaced(c: char) -> bool {
    matches!(c as u32,
        0x3040..=0x30FF        // Hiragana, Katakana
        | 0x31F0..=0x31FF      // Katakana extensions
        | 0x3400..=0x4DBF      // CJK extension A
        | 0x4E00..=0x9FFF      // CJK unified ideographs
        | 0xF900..=0xFAFF      // CJK compatibility ideographs
        | 0x20000..=0x3134F    // CJK extensions B–G
        | 0xAC00..=0xD7AF      // Hangul syllables
        | 0x0E00..=0x0EFF      // Thai, Lao
        | 0x1000..=0x109F      // Myanmar
        | 0x1780..=0x17FF      // Khmer
    )
}

/// Part of a word in a script that spaces its words: a letter or digit of
/// ANY script, or a combining mark that lives inside words (an Indic virama
/// is neither letter nor digit, but the word breaks without it).
fn word_char(c: char) -> bool {
    c.is_alphanumeric() || matches!(c as u32, 0x0300..=0x036F | 0x0900..=0x0DFF | 0x200C | 0x200D)
}

/// Keyword tokens for BM25.
///
/// This kept ASCII words and treated everything from U+3400 up as Chinese.
/// Japanese kana sits below that and was never indexed; Cyrillic, Greek,
/// Arabic and the rest were dropped outright; an accented letter split its
/// word (Portuguese `manutenção` became `manuten`); and full-width
/// punctuation — `，` `！` — came out as tokens of its own.
fn bm25_tokens(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    each_bm25_token(s, |t| out.push(t.to_string()));
    out
}

/// `bm25_tokens`, one at a time and without keeping them: a search goes
/// through every word of the knowledge base to count a handful.
fn each_bm25_token(s: &str, mut token: impl FnMut(&str)) {
    // Full-width letters and digits are the ASCII ones in another width:
    // `ＧＰＵ` should find `gpu`.
    let fold = |c: char| -> char {
        let u = c as u32;
        if (0xFF10..=0xFF19).contains(&u) || (0xFF21..=0xFF3A).contains(&u) || (0xFF41..=0xFF5A).contains(&u) {
            char::from_u32(u - 0xFEE0).unwrap_or(c)
        } else {
            c
        }
    };
    fn flush(word: &mut String, token: &mut impl FnMut(&str)) {
        if word.chars().nth(1).is_some() {
            token(word);
        }
        word.clear();
    }
    let mut chars = s.chars().map(fold).peekable();
    let mut word = String::new();
    let mut buf = [0u8; 8];
    while let Some(c) = chars.next() {
        if unspaced(c) {
            flush(&mut word, &mut token);
            let one = c.encode_utf8(&mut buf).len();
            token(std::str::from_utf8(&buf[..one]).unwrap_or(""));
            if let Some(&next) = chars.peek() {
                if unspaced(next) {
                    let two = one + next.encode_utf8(&mut buf[one..]).len();
                    token(std::str::from_utf8(&buf[..two]).unwrap_or(""));
                }
            }
        } else if word_char(c) {
            word.extend(c.to_lowercase());
        } else {
            flush(&mut word, &mut token);
        }
    }
    flush(&mut word, &mut token);
}

/// BM25 of every text for `query`, over a corpus held in memory (gone through
/// again for each search, on every core).
fn bm25_scores<T: AsRef<str> + Sync>(corpus: &[T], query: &str) -> Vec<f32> {
    use rayon::prelude::*;
    let n = corpus.len();
    if n == 0 {
        return Vec::new();
    }
    let q_tokens = bm25_tokens(query);
    let mut index: HashMap<&str, usize> = HashMap::new();
    for q in &q_tokens {
        let next = index.len();
        index.entry(q.as_str()).or_insert(next);
    }
    // Each text's length in tokens, and how often each query token is in it.
    let counts: Vec<(usize, Vec<u32>)> = corpus
        .par_iter()
        .map(|text| {
            let mut len = 0;
            let mut tf = vec![0u32; index.len()];
            each_bm25_token(text.as_ref(), |t| {
                len += 1;
                if let Some(&i) = index.get(t) {
                    tf[i] += 1;
                }
            });
            (len, tf)
        })
        .collect();
    let mut df = vec![0u32; index.len()];
    for (_, tf) in &counts {
        for (d, f) in df.iter_mut().zip(tf) {
            *d += (*f > 0) as u32;
        }
    }
    let avgdl = counts.iter().map(|(len, _)| *len as f32).sum::<f32>() / n as f32;
    let (k1, b) = (1.5f32, 0.75f32);
    counts
        .iter()
        .map(|(len, tf)| {
            let dl = *len as f32;
            q_tokens
                .iter()
                .map(|q| {
                    let i = index[q.as_str()];
                    let f = tf[i] as f32;
                    if f == 0.0 {
                        return 0.0;
                    }
                    let dfq = df[i] as f32;
                    let idf = ((n as f32 - dfq + 0.5) / (dfq + 0.5) + 1.0).ln();
                    idf * (f * (k1 + 1.0)) / (f + k1 * (1.0 - b + b * dl / avgdl.max(1.0)))
                })
                .sum::<f32>()
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Search: dense + BM25 → RRF → MMR → neighbor expansion
// ---------------------------------------------------------------------------

struct ChunkRow {
    id: i64,
    doc_id: i64,
    doc_name: String,
    seq: i64,
    text: String,
    emb: Vec<f32>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RagHit {
    pub doc_name: String,
    pub seq: i64,
    pub text: String,
    pub score: f32,
}

/// On a thread that may wait: the embedding model is waited for, and started
/// where it is not running. (On one of the runtime's own the wait panicked,
/// the command never answered, and the question stood at "searching" for good.)
#[tauri::command]
pub async fn rag_search(app: tauri::AppHandle, query: String, k: Option<usize>) -> Result<Vec<RagHit>, String> {
    tauri::async_runtime::spawn_blocking(move || search(&app, query, k)).await.map_err(|e| e.to_string())?
}

fn search(app: &tauri::AppHandle, query: String, k: Option<usize>) -> Result<Vec<RagHit>, String> {
    // How many chunks a question may cite. The old ceiling was 12 with a
    // default of 6, both written here — so a knowledge base of two hundred
    // documents answered out of six chunks no matter how much of it was
    // relevant, and nothing in the app could raise that. The caller decides
    // now; the clamp only keeps a runaway value from reading the whole table
    // into one prompt.
    let k = k.unwrap_or(6).clamp(1, 64);
    let rows: Vec<ChunkRow> = with_db(app, |conn| {
        let mut stmt = conn
            .prepare(
                "SELECT c.id, c.doc_id, d.name, c.seq, c.text, c.embedding
                 FROM chunks c JOIN docs d ON d.id = c.doc_id
                 WHERE d.enabled = 1 AND d.chunks > 0",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(ChunkRow {
                    id: r.get(0)?,
                    doc_id: r.get(1)?,
                    doc_name: r.get(2)?,
                    seq: r.get(3)?,
                    text: r.get(4)?,
                    emb: blob_to_vec(&r.get::<_, Vec<u8>>(5)?),
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    })?;
    if rows.is_empty() {
        return Ok(Vec::new());
    }

    // Dense retrieval (vectors are L2-normalized → dot = cosine).
    let qv = embed(app, vec![query.clone()])?
        .pop()
        .ok_or("empty embedding")?;
    let mut dense: Vec<(usize, f32)> = rows
        .iter()
        .enumerate()
        .map(|(i, r)| (i, dot(&qv, &r.emb)))
        .collect();
    dense.sort_by(|a, b| b.1.total_cmp(&a.1));
    dense.truncate(RETRIEVE_N);

    // Sparse retrieval.
    let texts: Vec<&str> = rows.iter().map(|r| r.text.as_str()).collect();
    let bm = bm25_scores(&texts, &query);
    let mut sparse: Vec<(usize, f32)> = bm.iter().copied().enumerate().collect();
    sparse.sort_by(|a, b| b.1.total_cmp(&a.1));
    sparse.truncate(RETRIEVE_N);

    // Reciprocal-rank fusion (k=60).
    let mut fused: HashMap<usize, f32> = HashMap::new();
    for (rank, (i, _)) in dense.iter().enumerate() {
        *fused.entry(*i).or_insert(0.0) += 1.0 / (60.0 + rank as f32 + 1.0);
    }
    for (rank, (i, s)) in sparse.iter().enumerate() {
        if *s > 0.0 {
            *fused.entry(*i).or_insert(0.0) += 1.0 / (60.0 + rank as f32 + 1.0);
        }
    }
    let mut fused: Vec<(usize, f32)> = fused.into_iter().collect();
    fused.sort_by(|a, b| b.1.total_cmp(&a.1));
    fused.truncate(FUSED_N);

    // MMR diversification (λ = 0.72) down to k.
    let mut selected: Vec<usize> = Vec::new();
    let mut remaining: Vec<(usize, f32)> = fused.clone();
    while selected.len() < k && !remaining.is_empty() {
        let mut best = 0usize;
        let mut best_score = f32::MIN;
        for (pos, (i, rel)) in remaining.iter().enumerate() {
            let max_sim = selected
                .iter()
                .map(|s| dot(&rows[*i].emb, &rows[*s].emb))
                .fold(0.0f32, f32::max);
            let score = 0.72 * rel - 0.28 * max_sim;
            if score > best_score {
                best_score = score;
                best = pos;
            }
        }
        selected.push(remaining.remove(best).0);
    }

    // Neighbor expansion: pull seq±1 of the same doc for coherent context.
    let by_key: HashMap<(i64, i64), &ChunkRow> =
        rows.iter().map(|r| ((r.doc_id, r.seq), r)).collect();
    let mut seen: HashSet<i64> = HashSet::new();
    let mut hits = Vec::new();
    for i in selected {
        let r = &rows[i];
        let mut text = String::new();
        for s in [r.seq - 1, r.seq, r.seq + 1] {
            if let Some(n) = by_key.get(&(r.doc_id, s)) {
                if seen.insert(n.id) {
                    if !text.is_empty() {
                        text.push('\n');
                    }
                    text.push_str(&n.text);
                }
            }
        }
        if text.is_empty() {
            continue; // fully covered by an earlier hit's expansion
        }
        hits.push(RagHit {
            doc_name: r.doc_name.clone(),
            seq: r.seq,
            text,
            score: dot(&qv, &r.emb),
        });
    }
    Ok(hits)
}

fn dot(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

// ---------------------------------------------------------------------------
// Ingestion + management commands
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RagProgress {
    /// "extract" | "wait" (for the model, which is answering) | "vision" |
    /// "embed" | "done"
    pub phase: &'static str,
    pub frac: f32,
}

const CAPTION_PROMPT: &str = "Describe this image thoroughly for search and retrieval. Cover: the main subject and scene, any people/objects, colors and layout, and — if it's a chart, diagram, screenshot or document — what it conveys and any labels. Be factual and specific. Do not add commentary.";

/// A scanned page is read, not described: what it says is what questions
/// will be about.
const TRANSCRIBE_PROMPT: &str = "This is one page of a scanned document. Transcribe all of the text on it exactly as written, in reading order and in its original language (Chinese stays Chinese) — no translation, no summary, no commentary. If the page has no text, briefly describe what it shows.";

/// Pages of a scan read into the knowledge base, at most.
const MAX_SCAN_PAGES: usize = 500;

async fn vision_ready(app: &tauri::AppHandle) -> bool {
    use tauri::Manager;
    let state = app.state::<crate::state::AppState>();
    let ready = state.model.read().await.as_ref().map(|m| m.vision_ready).unwrap_or(false);
    ready
}

/// Set while the indexing in hand is to stop.
static STOP: AtomicBool = AtomicBool::new(false);
/// What the command says where it was stopped; the panel says nothing then.
const STOPPED: &str = "KB_STOPPED";

fn stopped() -> bool {
    STOP.load(Ordering::SeqCst)
}

/// Stop taking documents in. What is whole stays; the one in hand is dropped.
#[tauri::command]
pub fn rag_stop_indexing(state: tauri::State<'_, crate::state::AppState>) {
    STOP.store(true, Ordering::SeqCst);
    state.stop_reading_ahead();
}

/// What came of looking at a picture.
enum Look {
    Said(String),
    /// It was looked at, and nothing was said of it.
    Nothing,
    /// No model that sees is loaded.
    Blind,
    Stopped,
}

/// Ask the loaded vision model about an image — `prompt` says what for. The
/// model is somebody's: a message sent meanwhile goes first, and the picture is
/// looked at again after it. A page of a scan takes half a minute, and a
/// message sent while one was read waited for all of it.
async fn look_at(
    app: &tauri::AppHandle,
    path: &str,
    on_progress: &Channel<RagProgress>,
    prompt: &str,
    max_tokens: u32,
    frac: f32,
) -> Look {
    use tauri::Manager;
    let state = app.state::<crate::state::AppState>();
    let mut said_wait = false;
    loop {
        while !stopped() && !state.quiet() {
            if !said_wait {
                said_wait = true;
                let _ = on_progress.send(RagProgress { phase: "wait", frac });
            }
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        }
        if stopped() {
            return Look::Stopped;
        }
        if !vision_ready(app).await {
            return Look::Blind;
        }
        let Some((backend, stop)) = state.read_ahead().await else { return Look::Blind };
        said_wait = false;
        let _ = on_progress.send(RagProgress { phase: "vision", frac });
        let req = crate::inference::GenRequest {
            messages: vec![crate::inference::ChatMessage {
                role: crate::inference::Role::User,
                content: prompt.to_string(),
                reasoning_content: None,
                images: vec![path.to_string()],
            }],
            params: crate::inference::GenParams {
                temperature: 0.3,
                max_tokens,
                think: Some(false),
                ..Default::default()
            },
        };
        let got = backend.generate_collect(req, stop.clone()).await;
        if stop.load(Ordering::SeqCst) {
            // Something else was asked, or the model is being let go.
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            continue;
        }
        return match got {
            Ok(t) => match crate::commands::strip_think_blocks(&t).trim() {
                "" => Look::Nothing,
                t => Look::Said(t.to_string()),
            },
            Err(e) => {
                eprintln!("vision caption failed (indexing OCR only): {e:#}");
                Look::Nothing
            }
        };
    }
}

/// Read a PDF that has no text layer from its page images, one page at a
/// time, with the loaded vision model. The docs said a scan "gets in, read by
/// the vision model"; in fact it described at most six of the file's images,
/// and without a vision model refused it with "almost certainly a scan" and
/// no way forward (issue #15). OCR is no substitute here: it reads Latin
/// script only, and would index a Chinese page as noise.
async fn read_scanned_pdf(
    app: &tauri::AppHandle,
    path: &str,
    on_progress: &Channel<RagProgress>,
) -> Result<String, String> {
    if !vision_ready(app).await {
        return Err(trf!(
            "这个 PDF 没有文字层,是扫描件(每一页都是图片)。要导入它,需要先加载一个能看图的模型——\
             模型选择器里带视觉(Vision)标记的——Chaty 会用它逐页读出上面的文字。",
            "This PDF has no text layer — it is a scan, every page a picture. To import it, load a \
             model that can see images — marked Vision in the model picker — and Chaty will read \
             each page with it."
        ));
    }
    let p = path.to_string();
    let pages = tokio::task::spawn_blocking(move || crate::docimg::pdf_page_images(&p, MAX_SCAN_PAGES, &crate::docimg::passing_dir()))
        .await
        .unwrap_or_default();
    if pages.is_empty() {
        return Err(trf!(
            "这个 PDF 没有文字层,而它的页面图片用了暂不支持的编码(如 JBIG2、CCITT),读不出来。\
             可以先用别的工具把它转成带文字层的 PDF,或把页面导出成图片再导入。",
            "This PDF has no text layer, and its page images use an encoding Chaty cannot read yet, \
             such as JBIG2 or CCITT. Convert it to a PDF with a text layer, or export the pages as \
             images and import those."
        ));
    }
    let mut texts = Vec::with_capacity(pages.len());
    for (i, img) in pages.iter().enumerate() {
        let frac = i as f32 / pages.len() as f32;
        texts.push(match look_at(app, img, on_progress, TRANSCRIBE_PROMPT, 1500, frac).await {
            Look::Said(t) => Some(t),
            Look::Nothing => None,
            Look::Stopped => return Err(STOPPED.into()),
            // Half of a document that says it is the whole is no use.
            Look::Blind => {
                return Err(trf!(
                    "读到第 {} 页(共 {} 页)时,能看图的模型被换掉或弹出了,所以这份扫描件没有加入。加载回来后再导入一次。",
                    "The model that sees images was switched or ejected at page {} of {}, so this scan was not added. Load it again and import the scan once more.",
                    i + 1,
                    pages.len()
                ))
            }
        });
    }
    scan_document(&texts).ok_or_else(|| {
        trf!(
            "这个 PDF 没有文字层,视觉模型也没能从页面图片里读出内容。",
            "This PDF has no text layer, and the vision model could not read anything from its pages."
        )
    })
}

/// A scan's page readings as one document: each under its page number, pages
/// that yielded nothing left out. `None` when no page did.
fn scan_document(pages: &[Option<String>]) -> Option<String> {
    let read: Vec<String> = pages
        .iter()
        .enumerate()
        .filter_map(|(i, t)| {
            let t = t.as_deref().map(str::trim).filter(|t| !t.is_empty())?;
            Some(format!("[第 {n} 页 / page {n}]\n{t}", n = i + 1))
        })
        .collect();
    (!read.is_empty()).then(|| {
        format!(
            "[本文档没有文字层,以下内容来自对页面图像的识别 \
             (no text layer in this document — what follows is read from its page images)]\n\n{}",
            read.join("\n\n")
        )
    })
}

#[tauri::command]
pub async fn rag_add_document(
    app: tauri::AppHandle,
    path: String,
    // When ingesting from a folder, the selected folder's path. The document is
    // then named by its path relative to that folder's parent (e.g.
    // `myproject/src/lib/ipc.ts`) so the knowledge base preserves — and the model
    // can see — the project's file structure, not just bare file names.
    root: Option<String>,
    // Whether a document's embedded images may be sent to the vision model.
    // Defaults to on when the caller says nothing, which is what every caller
    // did before there was a switch.
    caption_images: Option<bool>,
    on_progress: Channel<RagProgress>,
) -> Result<bool, String> {
    STOP.store(false, Ordering::SeqCst);
    // Images are indexed two ways, both async so they run before the blocking
    // section: (1) a vision-model description of what the image SHOWS (objects,
    // scene, any chart/diagram meaning) when a vision model is loaded, and
    // (2) OCR of any embedded text (ocrs, Latin). Either alone is enough to
    // index; together they make an image findable by content, not just its
    // literal text.
    let ext = std::path::Path::new(&path)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    let is_image = matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "bmp" | "gif");
    let caption_images = caption_images.unwrap_or(true);
    let has_pictures = is_image || matches!(ext.as_str(), "pdf" | "docx" | "xlsx" | "pptx");

    // Folder import → name by path relative to the root folder's parent, so
    // the project folder name and subdirectory layout are kept (and shown to
    // the model). Single-file add (no root) keeps the bare file name.
    let wanted = root
        .as_deref()
        .map(std::path::Path::new)
        .map(|r| r.parent().unwrap_or(r))
        .and_then(|base| std::path::Path::new(&path).strip_prefix(base).ok())
        .and_then(|rel| rel.to_str())
        .map(|s| s.replace('\\', "/"))
        .unwrap_or_else(|| {
            std::path::Path::new(&path).file_name().and_then(|s| s.to_str()).unwrap_or("document").to_string()
        });
    let eyes = has_pictures && (is_image || caption_images) && vision_ready(&app).await;
    let mut mark = mark_of(&path, eyes).unwrap_or_default();
    // Taken in from a folder before, and the same since: nothing to read. One
    // picked by itself is read again, as asked.
    let (name, same) = with_db(&app, |conn| {
        let name = doc_name(conn, &path, &wanted, root.is_none());
        let same = root.is_some() && !mark.is_empty() && is_unchanged(conn, &path, &name, &mark);
        Ok((name, same))
    })?;
    if same {
        return Ok(false);
    }
    // Say what is being indexed BEFORE indexing it. Everything below can end
    // the process outright rather than returning an error — the vision model
    // captioning a PDF's embedded figures and the embedder both allocate on
    // top of a chat model that is already resident — and on Windows such a
    // death leaves no crash report to sweep. The marker is what turns "it just
    // closes, the log is empty" (issue #13) into a file name and a phase.
    //
    // The NAME only, never the full path: this log exists to be pasted into a
    // public issue, and a directory tree is somebody's home folder.
    let crumb = crate::errlog::Inflight::begin(
        "kb-index",
        &format!(
            "{} ({ext}, {})",
            std::path::Path::new(&path)
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "document".into()),
            std::fs::metadata(&path)
                .map(|m| format!("{:.1} MB", m.len() as f64 / 1_048_576.0))
                .unwrap_or_else(|_| "size unknown".into()),
        ),
    );
    let (ocr_text, vision_text) = if is_image {
        // (1) Vision caption — best-effort; skipped when no vision model is loaded.
        let vision_text = match look_at(&app, &path, &on_progress, CAPTION_PROMPT, 480, 0.0).await {
            Look::Said(t) => Some(t),
            Look::Stopped => return Err(STOPPED.into()),
            Look::Nothing => None,
            Look::Blind => {
                mark = mark_of(&path, false).unwrap_or_default();
                None
            }
        };
        // (2) OCR text.
        let _ = on_progress.send(RagProgress { phase: "extract", frac: 0.0 });
        let dir = app
            .path()
            .app_data_dir()
            .map_err(|e| e.to_string())?
            .join("ocr-models");
        let ocr = crate::ocr::ocr_image(dir, path.clone())
            .await
            .map(|t| t.trim().to_string())
            .unwrap_or_default();
        // An image with neither a caption nor OCR text has nothing to index.
        if vision_text.is_none() && ocr.is_empty() {
            return Err(
                trf!("无法从图片中提取内容：未加载视觉模型且未识别到文字", "Nothing to index from the image — no vision model loaded and no OCR text found.")
                    .into(),
            );
        }
        (Some(ocr), vision_text)
    } else {
        (None, None)
    };

    // Documents with EMBEDDED images (docx/xlsx/pptx/pdf): caption each one
    // with the vision model so charts/photos inside the document are findable
    // by what they show — appended to the text before chunking. Best-effort:
    // skipped without a vision model.
    // Off, and the document is indexed from its text alone. This step runs the
    // vision model several times ON TOP of whatever chat model is already
    // resident, which is the least predictable memory cost in the whole
    // pipeline and the first thing to try turning off when indexing takes the
    // app down with it (issue #13).

    // A PDF's text is read first: whether it has any decides what its
    // pictures are — figures beside the text, or the pages themselves.
    let pdf_text = if ext == "pdf" {
        let p = path.clone();
        Some(tokio::task::spawn_blocking(move || extract_text(&p)).await.map_err(|e| e.to_string())?)
    } else {
        None
    };
    let scanned = matches!(&pdf_text, Some(Err(e)) if is_scan(e));
    let scan_text = if scanned {
        Some(read_scanned_pdf(&app, &path, &on_progress).await?)
    } else {
        None
    };

    let embedded_captions: Vec<String> = if caption_images
        && !scanned
        && matches!(ext.as_str(), "pdf" | "docx" | "xlsx" | "pptx")
    {
        let p2 = path.clone();
        let imgs = tokio::task::spawn_blocking(move || crate::docimg::extract_embedded_images(&p2, 6, &crate::docimg::passing_dir()))
            .await
            .unwrap_or_default();
        let mut caps = Vec::new();
        for (i, img) in imgs.iter().enumerate() {
            match look_at(&app, img, &on_progress, CAPTION_PROMPT, 480, 0.0).await {
                Look::Said(c) => caps.push(format!("[文档内嵌图片 {} (embedded image)] {c}", i + 1)),
                Look::Nothing => {}
                Look::Blind => {
                    mark = mark_of(&path, false).unwrap_or_default();
                    break;
                }
                Look::Stopped => return Err(STOPPED.into()),
            }
        }
        caps
    } else {
        Vec::new()
    };

    tokio::task::spawn_blocking(move || {
        let _ = on_progress.send(RagProgress { phase: "extract", frac: 0.0 });
        crumb.update(&format!("{name}: extracting text"));
        let text = match ocr_text {
            // Image: combine the vision description with any OCR'd text so the
            // chunk is retrievable by visual content AND literal text.
            Some(ocr) => {
                let mut parts: Vec<String> = Vec::new();
                if let Some(v) = &vision_text {
                    if !v.trim().is_empty() {
                        parts.push(format!("[图像内容 / Image description]\n{}", v.trim()));
                    }
                }
                if !ocr.trim().is_empty() {
                    parts.push(format!("[图中文字 / Text in image]\n{}", ocr.trim()));
                }
                parts.join("\n\n")
            }
            None => {
                // Vision captions of the document's embedded images are indexed
                // alongside the text so figures are findable by what they show —
                // and when there is no text to stand beside, they ARE the
                // document. A scan is pages of pictures; having just described
                // those pictures and then reporting "no extractable text" threw
                // away the one reading of the file we had.
                let extracted = match scan_text {
                    Some(pages) => Ok(pages),
                    None => pdf_text.unwrap_or_else(|| extract_text(&path)),
                };
                match (extracted, embedded_captions.is_empty()) {
                    (Ok(mut t), false) => {
                        t.push_str("\n\n");
                        t.push_str(&embedded_captions.join("\n\n"));
                        t
                    }
                    (Ok(t), true) => t,
                    // Nothing described and nothing extracted: the extraction
                    // error is the honest thing to report.
                    (Err(e), true) => return Err(e),
                    (Err(_), false) => format!(
                        "[本文档没有文字层,以下内容来自对页面图像的识别 \
                         (no text layer in this document — what follows is read \
                         from its images)]\n\n{}",
                        embedded_captions.join("\n\n")
                    ),
                }
            }
        };
        let chars = text.chars().count();
        if chars > MAX_INDEX_CHARS {
            return Err(trf!(
                "文档过大,无法索引:{chars} 字符,上限 {MAX_INDEX_CHARS}。请拆分后再导入。",
                "Document too large to index: {chars} characters, limit {MAX_INDEX_CHARS}. Split it and import the parts."
            ));
        }
        let chunks = chunk_text(&text);
        if chunks.is_empty() {
            return Err(trf!("文档中没有可索引的文本", "no indexable text in document").into());
        }

        if stopped() {
            return Err(STOPPED.into());
        }
        let doc_id = with_db(&app, |conn| begin_doc(conn, &name, &path))?;

        // Embed in small batches, streaming progress. Anything that goes
        // wrong from here on has a half-written document to answer for, so it
        // leaves through `fail`, which takes it back out.
        let total = chunks.len();
        let fail = |e: String| -> String {
            let _ = with_db(&app, |conn| drop_doc(conn, doc_id));
            e
        };
        for (i, batch) in chunks.chunks(8).enumerate() {
            if stopped() {
                return Err(fail(STOPPED.into()));
            }
            crumb.update(&format!(
                "{name}: embedding chunk {}/{total}",
                (i * 8 + batch.len()).min(total)
            ));
            let embs = embed(&app, batch.to_vec()).map_err(&fail)?;
            with_db(&app, |conn| {
                for (j, (text, emb)) in batch.iter().zip(&embs).enumerate() {
                    conn.execute(
                        "INSERT INTO chunks(doc_id, seq, text, embedding) VALUES(?1, ?2, ?3, ?4)",
                        params![doc_id, (i * 8 + j) as i64, text, vec_to_blob(emb)],
                    )
                    .map_err(|e| e.to_string())?;
                }
                Ok(())
            })
            .map_err(&fail)?;
            let done = ((i * 8 + batch.len()) as f32 / total as f32).min(1.0);
            let _ = on_progress.send(RagProgress { phase: "embed", frac: done });
        }
        with_db(&app, |conn| finish_doc(conn, doc_id, total, &mark)).map_err(&fail)?;
        let _ = on_progress.send(RagProgress { phase: "done", frac: 1.0 });
        Ok(true)
    })
    .await
    .map_err(|e| trf!("索引任务异常:{e}", "indexing task panicked: {e}"))?
}

/// File extensions the knowledge base can ingest: documents (PDF/DOCX),
/// OCR-able images, and a broad set of text/code/markup/config files (each
/// read in its own encoding, see `textenc`). Kept in sync with the
/// file-picker filter in KnowledgePanel.tsx.
/// What a folder brings into the knowledge base; the same list the file
/// pickers offer (src/lib/docTypes.ts — a test holds the two together).
const SUPPORTED_EXTS: &[&str] = &[
    // documents + images
    "pdf", "docx", "xlsx", "pptx", "png", "jpg", "jpeg", "webp", "bmp", "gif",
    // plain docs / data
    "txt", "md", "markdown", "mdx", "rst", "org", "tex", "log", "csv", "tsv", "json", "jsonl",
    "ndjson", "yaml", "yml", "toml", "ini", "cfg", "conf", "properties", "env",
    // markup / web
    "html", "htm", "xml", "css", "scss", "sass", "less", "vue", "svelte", "astro",
    // code
    "js", "mjs", "cjs", "jsx", "ts", "tsx", "py", "pyi", "rs", "go", "java", "kt", "kts", "c", "h",
    "cpp", "cc", "cxx", "hpp", "hh", "cs", "rb", "php", "swift", "scala", "sh", "bash", "zsh",
    "fish", "ps1", "bat", "sql", "lua", "r", "jl", "pl", "pm", "dart", "ex", "exs", "erl", "hs",
    "clj", "cljs", "elm", "ml", "fs", "vb", "gradle", "groovy", "m", "mm",
];

/// Recursively collect ingestable files under `dir` (walks subdirectories).
/// Skips hidden entries (dotfiles/dot-dirs) and symlinks (avoids cycles), and
/// caps the result so an accidental huge folder can't run away.
#[tauri::command(async)]
pub fn rag_list_supported_files(dir: String) -> Result<Vec<String>, String> {
    const MAX_FILES: usize = 5000;
    let root = std::path::PathBuf::from(&dir);
    if !root.is_dir() {
        return Err(trf!("不是有效的文件夹", "not a directory").into());
    }
    let mut out: Vec<String> = Vec::new();
    let mut stack = vec![root];
    while let Some(p) = stack.pop() {
        let rd = match std::fs::read_dir(&p) {
            Ok(rd) => rd,
            Err(_) => continue, // unreadable dir → skip silently
        };
        for entry in rd.flatten() {
            if entry
                .file_name()
                .to_str()
                .map(|s| s.starts_with('.'))
                .unwrap_or(false)
            {
                continue; // hidden entry
            }
            let ft = match entry.file_type() {
                Ok(ft) => ft,
                Err(_) => continue,
            };
            if ft.is_symlink() {
                continue;
            }
            let path = entry.path();
            if ft.is_dir() {
                stack.push(path);
            } else if ft.is_file()
                && path
                    .extension()
                    .and_then(|s| s.to_str())
                    .map(|e| SUPPORTED_EXTS.contains(&e.to_lowercase().as_str()))
                    .unwrap_or(false)
            {
                if let Some(s) = path.to_str() {
                    out.push(s.to_string());
                    if out.len() >= MAX_FILES {
                        out.sort();
                        return Ok(out);
                    }
                }
            }
        }
    }
    out.sort();
    Ok(out)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RagDoc {
    pub id: i64,
    pub name: String,
    pub chunks: i64,
    pub enabled: bool,
}

#[tauri::command(async)]
pub fn rag_list_documents(app: tauri::AppHandle) -> Result<Vec<RagDoc>, String> {
    with_db(&app, |conn| {
        let mut stmt = conn
            .prepare("SELECT id, name, chunks, enabled FROM docs WHERE chunks > 0 ORDER BY created_at DESC, id DESC")
            .map_err(|e| e.to_string())?;
        let docs = stmt
            .query_map([], |r| {
                Ok(RagDoc {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    chunks: r.get(2)?,
                    enabled: r.get::<_, i64>(3)? != 0,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(docs)
    })
}

/// Concatenated text from the enabled documents, capped at `max_chars`.
/// Used to feed the deep-dive podcast transcript generator. Chunks are pulled
/// in document/sequence order and de-duplicated by their (doc, seq) overlap.
#[tauri::command(async)]
pub fn rag_corpus(app: tauri::AppHandle, max_chars: Option<usize>) -> Result<String, String> {
    let cap = max_chars.unwrap_or(12000).clamp(1000, 40000);
    with_db(&app, |conn| {
        let mut stmt = conn
            .prepare(
                "SELECT d.name, c.text
                 FROM chunks c JOIN docs d ON d.id = c.doc_id
                 WHERE d.enabled = 1 AND d.chunks > 0
                 ORDER BY c.doc_id, c.seq",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        let mut out = String::new();
        let mut last_doc = String::new();
        for (name, text) in rows {
            if out.chars().count() >= cap {
                break;
            }
            if name != last_doc {
                out.push_str(&format!("\n\n# {name}\n\n"));
                last_doc = name;
            }
            out.push_str(&text);
            out.push_str("\n\n");
        }
        let trimmed: String = out.trim().chars().take(cap).collect();
        if trimmed.is_empty() {
            return Err(trf!("知识库为空或全部文档已禁用", "knowledge base is empty or all documents are disabled").into());
        }
        Ok(trimmed)
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RagDocText {
    pub name: String,
    pub text: String,
}

/// Per-document text from the enabled knowledge base, for grounding an overview
/// report with one citation per file. Each document's text is capped to a fair
/// share of `max_chars` (so a single big file can't crowd the others out), and
/// the overall total is capped too.
#[tauri::command(async)]
pub fn rag_corpus_docs(
    app: tauri::AppHandle,
    max_chars: Option<usize>,
) -> Result<Vec<RagDocText>, String> {
    let cap = max_chars.unwrap_or(16000).clamp(2000, 60000);
    with_db(&app, |conn| {
        let n_docs: i64 = conn
            .query_row("SELECT COUNT(*) FROM docs WHERE enabled = 1 AND chunks > 0", [], |r| r.get(0))
            .unwrap_or(0);
        if n_docs == 0 {
            return Err(trf!("知识库为空或全部文档已禁用", "knowledge base is empty or all documents are disabled").into());
        }
        let per_doc = (cap / n_docs as usize).clamp(800, 8000);

        let mut stmt = conn
            .prepare(
                "SELECT d.name, c.text
                 FROM chunks c JOIN docs d ON d.id = c.doc_id
                 WHERE d.enabled = 1 AND d.chunks > 0
                 ORDER BY c.doc_id, c.seq",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        let mut out: Vec<RagDocText> = Vec::new();
        let mut total = 0usize;
        for (name, text) in rows {
            if total >= cap {
                break;
            }
            match out.last_mut() {
                Some(last) if last.name == name => {
                    if last.text.chars().count() < per_doc {
                        last.text.push('\n');
                        last.text.push_str(&text);
                        total += text.chars().count();
                    }
                }
                _ => {
                    let t: String = text.chars().take(per_doc).collect();
                    total += t.chars().count();
                    out.push(RagDocText { name, text: t });
                }
            }
        }
        // Trim each doc to its fair share for a clean, predictable budget.
        for d in &mut out {
            if d.text.chars().count() > per_doc {
                d.text = d.text.chars().take(per_doc).collect();
            }
            d.text = d.text.trim().to_string();
        }
        Ok(out)
    })
}

/// Toggle whether a document participates in retrieval (custom query scope).
#[tauri::command]
pub fn rag_set_doc_enabled(app: tauri::AppHandle, id: i64, enabled: bool) -> Result<(), String> {
    with_db(&app, |conn| {
        conn.execute(
            "UPDATE docs SET enabled = ?2 WHERE id = ?1",
            params![id, enabled as i64],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

#[tauri::command(async)]
pub fn rag_remove_document(app: tauri::AppHandle, id: i64) -> Result<(), String> {
    with_db(&app, |conn| drop_doc(conn, id))
}

/// Empty the whole knowledge base — drop every document and its chunks. The
/// embedding model is left as-is (downloaded once); only indexed content goes.
#[tauri::command(async)]
pub fn rag_clear_all(app: tauri::AppHandle) -> Result<(), String> {
    with_db(&app, |conn| {
        conn.execute("DELETE FROM chunks", [])
            .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM docs", [])
            .map_err(|e| e.to_string())?;
        Ok(())
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RagStatus {
    pub model_ready: bool,
    pub docs: i64,
    pub chunks: i64,
}

#[tauri::command(async)]
pub fn rag_status(app: tauri::AppHandle) -> Result<RagStatus, String> {
    let model_ready = embed_model_path(&app).map(|p| p.exists()).unwrap_or(false);
    let (docs, chunks) = with_db(&app, |conn| {
        let docs: i64 = conn
            .query_row("SELECT COUNT(*) FROM docs WHERE chunks > 0", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        let chunks: i64 = conn
            .query_row("SELECT COALESCE(SUM(chunks), 0) FROM docs", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        Ok((docs, chunks))
    })?;
    Ok(RagStatus { model_ready, docs, chunks })
}

#[derive(Serialize, Clone)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum RagDlProgress {
    Progress { downloaded: u64, total: u64 },
    Waiting,
    Done,
    Error { message: String },
}

/// Download the bge-m3 embedding model (~730 MB, one-time).
#[tauri::command]
pub async fn rag_download_model(
    app: tauri::AppHandle,
    endpoint: Option<String>,
    on_progress: Channel<RagDlProgress>,
) -> Result<(), String> {
    let dest = embed_model_path(&app)?;
    if dest.exists() {
        let _ = on_progress.send(RagDlProgress::Done);
        return Ok(());
    }
    std::fs::create_dir_all(dest.parent().unwrap()).map_err(crate::agent::io_said)?;
    let cancel = crate::download::register_cancel("rag-embed");
    let result = fetch_embed_model(&app, &dest, endpoint, &cancel, &on_progress).await;
    crate::download::clear_cancel("rag-embed");
    let _ = on_progress.send(match &result {
        Ok(()) => RagDlProgress::Done,
        Err(message) => RagDlProgress::Error { message: message.clone() },
    });
    result
}

async fn fetch_embed_model(
    app: &tauri::AppHandle,
    dest: &std::path::Path,
    endpoint: Option<String>,
    cancel: &std::sync::atomic::AtomicBool,
    on_progress: &tauri::ipc::Channel<RagDlProgress>,
) -> Result<(), String> {
    use crate::fetch::{Halt, Said};
    // Honour the HF endpoint setting: rewrite the official host to the chosen
    // base. On a mirror, `parse_hf_resolve_url` won't match the rewritten URL,
    // so the xet fallback (official-only protocol) is skipped naturally.
    let base = crate::download::hf_base(endpoint.as_deref());
    let client = crate::http::download_client("Chaty-RAG")?;
    let mut last_err = String::new();
    for url in EMBED_URLS {
        let url = url.replace(crate::download::HF_OFFICIAL, &base);
        let got = crate::fetch::fetch(&client, &url, dest, cancel, &mut |s| {
            let _ = on_progress.send(match s {
                Said::At { done, total } => RagDlProgress::Progress { downloaded: done, total },
                Said::Waiting => RagDlProgress::Waiting,
            });
        })
        .await;
        last_err = match got {
            Ok(_) => return Ok(()),
            Err(h @ Halt::Cancelled) => return Err(h.words()),
            Err(h) => {
                // CDN-blocked network (cas-bridge 403): this URL over xet.
                let xet = crate::download::parse_hf_resolve_url(&url).filter(|_| matches!(h, Halt::Status(reqwest::StatusCode::FORBIDDEN)));
                if let Some((repo, revision, path)) = xet {
                    let tmp_root = app.path().app_data_dir().map_err(|e| e.to_string())?;
                    let progress = on_progress.clone();
                    let over = crate::download::xet_fallback_download(
                        &repo,
                        &revision,
                        &path,
                        dest,
                        &tmp_root,
                        move |downloaded, total| {
                            let _ = progress.send(RagDlProgress::Progress { downloaded, total });
                        },
                        cancel,
                    )
                    .await;
                    match over {
                        Ok(()) => return Ok(()),
                        Err(m) if m == crate::download::CANCELLED => return Err(m),
                        Err(m) => crate::download::cdn_blocked_message(&m),
                    }
                } else {
                    h.words()
                }
            }
        };
    }
    Err(last_err)
}

#[cfg(test)]
mod tests {
    fn temp_file(name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("chaty-kb-text-{nanos}"));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        std::fs::write(&path, bytes).unwrap();
        path
    }

    /// A web page in the knowledge base is indexed as it reads — in the
    /// charset its <meta> names, without markup, scripts or styles.
    #[test]
    fn an_html_file_is_indexed_as_it_reads() {
        let html = "<html><head><meta charset=\"gbk\"><style>p{color:red}</style></head><body>\
            <h1>农历</h1><p>今天是二零二六年九月初五。<script>var _hmt = _hmt || [];</script></p></body></html>";
        let path = temp_file("page.html", &encoding_rs::GBK.encode(html).0);
        let text = super::extract_text(path.to_str().unwrap()).unwrap();
        assert_eq!(text, "农历\n今天是二零二六年九月初五。");
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    /// A text file is read in its own encoding: Notepad's "Unicode" is UTF-16.
    #[test]
    fn a_utf16_text_file_is_read() {
        let mut bytes = vec![0xFF, 0xFE];
        for u in "知识库里的一份笔记".encode_utf16() {
            bytes.extend_from_slice(&u.to_le_bytes());
        }
        let path = temp_file("note.txt", &bytes);
        assert_eq!(super::extract_text(path.to_str().unwrap()).unwrap(), "知识库里的一份笔记");
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    /// A PDF text layer in a font with no Unicode map comes out as U+FFFD and
    /// private-use code points: read as a scan, not indexed as noise. A few
    /// icon glyphs in real text do not count against it.
    #[test]
    fn a_text_layer_of_junk_is_no_text_layer() {
        assert!(super::has_text("\u{FFFD}".repeat(40)).is_err());
        assert!(super::has_text("\u{E01A}\u{E0B3}\u{F012} ".repeat(20)).is_err());
        assert!(super::has_text(format!("{}\u{FFFD}\u{FFFD}", "x".repeat(10))).is_err(), "too little that reads");
        let real = format!("The borrow checker proves every reference valid. \u{F0E0} {}", "More text. ".repeat(5));
        assert!(super::has_text(real).is_ok());
    }

    /// A half-indexed document is taken back out on open, and a whole one is
    /// left alone. This is issue #13's second symptom: the crash left a doc
    /// row claiming every chunk while holding a few, so the document looked
    /// ready, could be ticked, and answered nothing.
    #[test]
    fn a_document_that_never_finished_indexing_is_removed_on_open() {
        use rusqlite::params;
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE docs(id INTEGER PRIMARY KEY, name TEXT NOT NULL, path TEXT,
               chunks INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
             CREATE TABLE chunks(id INTEGER PRIMARY KEY, doc_id INTEGER NOT NULL,
               seq INTEGER NOT NULL, text TEXT NOT NULL, embedding BLOB NOT NULL);",
        )
        .unwrap();
        let add = |id: i64, name: &str, claimed: i64, actual: i64| {
            conn.execute(
                "INSERT INTO docs(id, name, chunks, created_at) VALUES(?1, ?2, ?3, 0)",
                params![id, name, claimed],
            )
            .unwrap();
            for seq in 0..actual {
                conn.execute(
                    "INSERT INTO chunks(doc_id, seq, text, embedding) VALUES(?1, ?2, 'x', X'00')",
                    params![id, seq],
                )
                .unwrap();
            }
        };
        add(1, "whole.pdf", 3, 3); // finished
        add(2, "crashed.pdf", 1500, 4); // died mid-embed — the reported shape
        add(3, "started.pdf", 0, 0); // died before the first batch landed
        // A doc claiming 0 and holding 0 is only "complete" if nothing was
        // ever meant to be there, which the ingest refuses to create — so it
        // goes too, and the counts below say which survived.
        assert_eq!(super::repair_incomplete_docs(&conn), 2);

        let names: Vec<String> = conn
            .prepare("SELECT name FROM docs ORDER BY id")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(names, vec!["whole.pdf".to_string()], "only the finished one stays");
        let orphans: i64 = conn
            .query_row("SELECT COUNT(*) FROM chunks WHERE doc_id <> 1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(orphans, 0, "their chunks go with them");
        // Idempotent: a second open finds nothing left to repair.
        assert_eq!(super::repair_incomplete_docs(&conn), 0);
    }

    fn kb() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE docs(id INTEGER PRIMARY KEY, name TEXT NOT NULL, path TEXT, chunks INTEGER NOT NULL DEFAULT 0,
               created_at INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, mark TEXT);
             CREATE TABLE chunks(id INTEGER PRIMARY KEY, doc_id INTEGER NOT NULL, seq INTEGER NOT NULL,
               text TEXT NOT NULL, embedding BLOB NOT NULL);",
        )
        .unwrap();
        conn
    }
    fn take_in(conn: &rusqlite::Connection, path: &str, name: &str, texts: &[&str], mark: &str) -> i64 {
        let id = super::begin_doc(conn, name, path).unwrap();
        for (i, t) in texts.iter().enumerate() {
            conn.execute("INSERT INTO chunks(doc_id, seq, text, embedding) VALUES(?1, ?2, ?3, x'')", rusqlite::params![id, i as i64, t])
                .unwrap();
        }
        super::finish_doc(conn, id, texts.len(), mark).unwrap();
        id
    }
    fn listed(conn: &rusqlite::Connection) -> Vec<(String, i64, i64, i64)> {
        conn.prepare("SELECT name, chunks, enabled, (SELECT COUNT(*) FROM chunks WHERE doc_id = docs.id) FROM docs ORDER BY id")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap()
            .flatten()
            .collect()
    }

    /// Read again, a document stays in use until the new copy is whole, keeps
    /// its tick, and a copy that did not come to its end leaves it as it was.
    #[test]
    fn a_document_read_again_is_there_all_the_while() {
        let conn = kb();
        take_in(&conn, "/p/a.md", "a.md", &["one", "two"], "m1");
        conn.execute("UPDATE docs SET enabled = 0", []).unwrap();
        let half = super::begin_doc(&conn, "a.md", "/p/a.md").unwrap();
        assert_eq!(listed(&conn)[0], ("a.md".into(), 2, 0, 2));
        super::drop_doc(&conn, half).unwrap();
        assert_eq!(listed(&conn), [("a.md".into(), 2, 0, 2)]);
        take_in(&conn, "/p/a.md", "a.md", &["three"], "m2");
        assert_eq!(listed(&conn), [("a.md".into(), 1, 0, 1)]);
        // And the same file, come with its folder, is not there twice.
        take_in(&conn, "/p/a.md", "p/a.md", &["three"], "m2");
        assert_eq!(listed(&conn), [("p/a.md".into(), 1, 0, 1)]);
        assert!(super::is_unchanged(&conn, "/p/a.md", "p/a.md", "m2"));
        assert!(!super::is_unchanged(&conn, "/p/a.md", "p/a.md", "m3"));
        assert!(!super::is_unchanged(&conn, "/p/a.md", "a.md", "m2"));
        // Picked by itself after that, it keeps the name its folder gave it.
        assert_eq!(super::doc_name(&conn, "/p/a.md", "a.md", true), "p/a.md");
    }

    /// The README of a second project took the place of the first's.
    #[test]
    fn two_files_of_one_name_are_two_documents() {
        let conn = kb();
        let one = temp_file("README.md", b"one");
        let two = temp_file("README.md", b"two");
        let (one, two) = (one.to_str().unwrap(), two.to_str().unwrap());
        take_in(&conn, one, "README.md", &["one"], "m");
        let name = super::doc_name(&conn, two, "README.md", true);
        let folder = std::path::Path::new(two).parent().unwrap().file_name().unwrap().to_str().unwrap();
        assert_eq!(name, format!("{folder}/README.md"));
        take_in(&conn, two, &name, &["two"], "m");
        assert_eq!(listed(&conn).len(), 2);
        assert_eq!(super::doc_name(&conn, two, "README.md", true), name);
        // A file that was moved is the same document still.
        std::fs::remove_file(one).unwrap();
        assert_eq!(super::doc_name(&conn, "/elsewhere/README.md", "README.md", true), "README.md");
        let m = super::mark_of(two, false).unwrap();
        assert_ne!(super::mark_of(two, true).unwrap(), m);
        std::fs::write(two, b"three").unwrap();
        assert_ne!(super::mark_of(two, false).unwrap(), m);
    }

    /// A parser that asserts must reach the caller as an error, never as a
    /// panic — `pdf-extract` asserts on font encodings it has not implemented
    /// (`assert!(name == "Identity-H")`), which is most CJK-authored PDFs.
    #[test]
    fn a_pdf_that_makes_the_parser_assert_comes_back_as_an_error() {
        // Not a PDF at all: the parser fails on it one way or another, and
        // either way this must return rather than unwind past us.
        let junk = vec![b'%'; 4096];
        assert!(super::extract_pdf_bytes(&junk).is_err());

        let dir = std::env::temp_dir().join("chaty-pdf-panic-test");
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("broken.pdf");
        std::fs::write(&f, b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n").unwrap();
        assert!(super::extract_pdf(&f.to_string_lossy()).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The flag that keeps a caught panic out of the error log must come back
    /// down when the closure unwinds — otherwise the NEXT real panic in this
    /// thread goes unreported.
    #[test]
    fn a_handled_panic_does_not_silence_the_one_after_it() {
        let out = std::panic::catch_unwind(|| {
            crate::errlog::handled_panic(|| panic!("expected"));
        });
        assert!(out.is_err());
        // Back to normal: a panic here would be logged again. Observable only
        // through the flag, which `handled_panic` owns, so run it once more
        // and check it still returns the closure's value.
        assert_eq!(crate::errlog::handled_panic(|| 7), 7);
    }

    // Issue #15: a scan becomes a document of its pages' readings, each under
    // its page number; a page that read as nothing is left out, not numbered
    // as empty — and a scan nothing could be read from is no document at all.
    #[test]
    fn a_scan_is_indexed_page_by_page() {
        let doc = super::scan_document(&[
            Some("2007年3月20日 官方站上线".into()),
            None,
            Some("  \n".into()),
            Some("第四页的文字".into()),
        ])
        .unwrap();
        assert!(doc.contains("no text layer"));
        assert!(doc.contains("[第 1 页 / page 1]\n2007年3月20日 官方站上线"));
        assert!(doc.contains("[第 4 页 / page 4]\n第四页的文字"));
        assert!(!doc.contains("page 2") && !doc.contains("page 3"));
        assert!(super::scan_document(&[None, Some(" ".into())]).is_none());
    }

    /// A PDF whose pages parse but carry no text is a scan, and saying so is
    /// the difference between "empty document" and "I cannot read this".
    #[test]
    fn a_pdf_with_no_text_layer_says_it_is_a_scan() {
        let err = super::has_text("  \n \t ".to_string()).unwrap_err();
        // In the UI language: Chinese unless English was chosen.
        assert!(err.contains("扫描件") || err.contains("scan"));
        // …and it is how the knowledge base knows to read the pages instead.
        assert_eq!(err, super::no_text_layer());
        // A page number and a stray mark are not a text layer either.
        assert!(super::has_text("1\n\n2".to_string()).is_err());
        // Anything with real content through, untouched.
        let real = "Leçon 7 — le conditionnel présent et ses emplois".to_string();
        assert_eq!(super::has_text(real.clone()).unwrap(), real);
    }

    /// Point this at a real file to check extraction end to end. Skipped
    /// unless CHATY_PDF_PROBE names one — the interesting PDFs are the
    /// owner's, not the repo's.
    #[test]
    fn pdf_probe() {
        let Ok(path) = std::env::var("CHATY_PDF_PROBE") else { return };
        match super::extract_pdf(&path) {
            Ok(t) => println!("PROBE ok: {} chars\n{}", t.len(), &t[..t.len().min(300)]),
            Err(e) => println!("PROBE err: {e}"),
        }
    }

    use super::*;

    /// Real-embedder semantic probe (the knowledge base's core signal path,
    /// which nothing else on a CI runner can exercise), through the sidecar
    /// as the app runs it — build it first:
    ///   cargo build --bin chaty-llama && CHATY_TEST_EMBED_GGUF=<bge-m3 .gguf> \
    ///   cargo test --lib rag_embedder_semantic_probe -- --ignored
    #[test]
    #[ignore]
    fn rag_embedder_semantic_probe() {
        let model = std::env::var("CHATY_TEST_EMBED_GGUF").expect("set CHATY_TEST_EMBED_GGUF");
        let emb = EmbedClient::start(&PathBuf::from(model)).expect("embedder start");
        let vs = emb
            .embed(vec![
                "a small kitten playing".into(),
                "a young cat".into(),
                "a carburetor engine part".into(),
            ])
            .expect("embed batch");
        assert_eq!(vs.len(), 3, "one vector per text");
        assert!(vs[0].len() >= 256, "real embedding dims, got {}", vs[0].len());
        let dot = |a: &[f32], b: &[f32]| a.iter().zip(b).map(|(x, y)| x * y).sum::<f32>();
        let kitten_cat = dot(&vs[0], &vs[1]);
        let kitten_carb = dot(&vs[0], &vs[2]);
        assert!(
            kitten_cat > kitten_carb + 0.05,
            "semantic order broken: kitten~cat {kitten_cat} vs kitten~carburetor {kitten_carb}"
        );
        drop(emb); // exercises the sidecar's shutdown
    }

    /// How many tokens each chunk of a real document becomes under bge-m3's own
    /// tokenizer. Characters are a poor proxy: 800 characters of English is
    /// about 200 tokens, 800 of Chinese several times that, and the embedder's
    /// limits are in tokens. Vocabulary only — nothing is embedded.
    ///   CHATY_TEST_EMBED_GGUF=<bge-m3 .gguf> CHATY_TEST_EMBED_PDF=<a pdf> \
    ///   cargo test --release --lib rag_chunk_token_probe -- --ignored --nocapture
    #[test]
    #[ignore]
    fn rag_chunk_token_probe() {
        let model_path = std::env::var("CHATY_TEST_EMBED_GGUF").expect("set CHATY_TEST_EMBED_GGUF");
        let pdf = std::env::var("CHATY_TEST_EMBED_PDF").expect("set CHATY_TEST_EMBED_PDF");
        let text = extract_pdf(&pdf).expect("extract");
        let chunks = chunk_text(&text);
        use llama_cpp_2::model::{params::LlamaModelParams, LlamaModel};
        let backend = crate::inference::llama_backend_pub().expect("backend");
        let params = LlamaModelParams::default().with_vocab_only(true);
        let model = LlamaModel::load_from_file(backend, &model_path, &params).expect("vocab");
        let mut lens: Vec<usize> = chunks
            .iter()
            .map(|c| crate::inference::llama::tokenize(&model, c, true).len())
            .collect();
        let first_batch_max = lens.iter().take(8).cloned().max().unwrap_or(0);
        lens.sort_unstable();
        let pct = |p: f64| lens[((lens.len() - 1) as f64 * p) as usize];
        println!(
            "\nPROBE {} chunks: tokens min {} median {} p95 {} max {}",
            lens.len(), lens[0], pct(0.5), pct(0.95), lens[lens.len() - 1]
        );
        println!(
            "PROBE over 512 (the default micro-batch): {}   over 1020 (our truncation): {}   largest in the first batch of 8: {}",
            lens.iter().filter(|&&n| n > 512).count(),
            lens.iter().filter(|&&n| n > 1020).count(),
            first_batch_max
        );
    }

    /// CPU against GPU on a real document — speed, whether the vectors agree,
    /// and whether the GPU gives its memory back. The embedder was held on the
    /// CPU on macOS because a Metal load was seen to leave its pages wired after
    /// unload; moving it is only safe if that no longer happens, so this
    /// measures it instead of assuming. Run alone, nothing else on the GPU:
    ///   CHATY_TEST_EMBED_GGUF=<bge-m3 .gguf> CHATY_TEST_EMBED_PDF=<a pdf> \
    ///   cargo test --release --lib rag_embed_gpu_probe -- --ignored --nocapture --test-threads=1
    #[test]
    #[ignore]
    fn rag_embed_gpu_probe() {
        // As the app does, before the first Metal initialisation.
        #[cfg(target_os = "macos")]
        std::env::set_var("GGML_METAL_NO_RESIDENCY", "1");
        let model = PathBuf::from(std::env::var("CHATY_TEST_EMBED_GGUF").expect("set CHATY_TEST_EMBED_GGUF"));
        let pdf = std::env::var("CHATY_TEST_EMBED_PDF").expect("set CHATY_TEST_EMBED_PDF");
        let text = extract_pdf(&pdf).expect("extract");
        let chunks = chunk_text(&text);
        println!("PROBE {} chars -> {} chunks", text.chars().count(), chunks.len());

        let wired_mb = || -> f64 {
            let out = std::process::Command::new("vm_stat").output().map(|o| o.stdout).unwrap_or_default();
            let out = String::from_utf8_lossy(&out);
            let page = out
                .lines()
                .next()
                .and_then(|l| l.split("page size of ").nth(1))
                .and_then(|r| r.split_whitespace().next())
                .and_then(|n| n.parse::<f64>().ok())
                .unwrap_or(16384.0);
            let pages = out
                .lines()
                .find(|l| l.starts_with("Pages wired down"))
                .and_then(|l| l.split(':').nth(1))
                .and_then(|n| n.trim().trim_end_matches('.').parse::<f64>().ok())
                .unwrap_or(0.0);
            pages * page / 1_048_576.0
        };
        use crate::inference::llama_embed::{embedder_gpu_layers, LocalEmbedder};
        let backend = crate::inference::llama_backend_pub().expect("backend");
        let auto = embedder_gpu_layers(backend, &model.to_string_lossy());
        println!("PROBE the app would offload {auto} layer(s) on this machine right now");

        let run = |label: &str, layers: i32| -> Vec<Vec<f32>> {
            let w0 = wired_mb();
            let t0 = std::time::Instant::now();
            let emb = LocalEmbedder::start(&model, Some(layers)).expect("embedder start");
            let load = t0.elapsed().as_secs_f64();
            let w1 = wired_mb();
            let t1 = std::time::Instant::now();
            let mut out = Vec::with_capacity(chunks.len());
            for batch in chunks.chunks(8) {
                out.extend(emb.embed(batch.to_vec()).expect("embed batch"));
            }
            let secs = t1.elapsed().as_secs_f64();
            drop(emb); // closes the channel and joins: the model is dropped here
            std::thread::sleep(std::time::Duration::from_millis(1500));
            let w2 = wired_mb();
            println!(
                "PROBE {label:<4} layers={layers:<3} load {load:.1}s  embed {n} chunks {secs:.1}s ({rate:.1}/s)  wired {w0:.0} MB -> loaded {d1:+.0} -> after unload {d2:+.0}",
                n = out.len(),
                rate = out.len() as f64 / secs,
                d1 = w1 - w0,
                d2 = w2 - w0,
            );
            out
        };
        let cpu = run("cpu", 0);
        let gpu = run("gpu", auto.max(1));
        let dot = |a: &[f32], b: &[f32]| a.iter().zip(b).map(|(x, y)| x * y).sum::<f32>();
        let cos: Vec<f32> = cpu.iter().zip(&gpu).map(|(a, b)| dot(a, b)).collect();
        let min = cos.iter().cloned().fold(1.0f32, f32::min);
        let mean = cos.iter().sum::<f32>() / cos.len() as f32;
        println!("PROBE cpu vs gpu vectors: cosine min {min:.5}, mean {mean:.5}");
        assert!(min > 0.99, "the GPU must embed the same text to the same place (min cosine {min})");
    }

    /// A file with no blank line in it is ONE paragraph. The old splitter
    /// collected it into a `Vec<char>` first — four bytes a character — and a
    /// large import took the app with it. Chunks must come out the same, and
    /// multi-byte text must not be sliced through a character.
    #[test]
    fn splits_a_single_huge_paragraph_without_collecting_it() {
        let para = "字符".repeat(5_000); // 10k chars, 30k bytes, no blank lines
        let chunks = chunk_text(&para);
        assert!(chunks.len() > 10, "one long paragraph must still split");
        assert!(chunks.iter().all(|c| c.chars().count() <= CHUNK_CHARS + 1));
        // Every chunk is valid text that came out of the original.
        assert!(chunks.iter().all(|c| para.contains(c.as_str())));
        // And the whole paragraph is covered, overlaps aside.
        let joined: String = chunks.concat();
        assert!(joined.chars().count() >= para.chars().count());
    }

    #[test]
    fn chunking_overlaps_and_respects_min_len() {
        let text = "第一段。\n\n第二段内容比较短。\n\n".to_string()
            + &"很长的段落".repeat(400); // forces hard splits
        let chunks = chunk_text(&text);
        assert!(chunks.len() >= 2);
        assert!(chunks.iter().all(|c| c.chars().count() >= 20));
        assert!(chunks.iter().all(|c| c.chars().count() <= CHUNK_CHARS + 1));
    }

    #[test]
    fn tokenizer_handles_mixed_cjk_ascii() {
        let toks = bm25_tokens("Metal 后端 GPU 加速");
        assert!(toks.contains(&"metal".to_string()));
        assert!(toks.contains(&"后端".to_string())); // CJK bigram
        assert!(toks.contains(&"gpu".to_string()));
    }

    /// Every script a knowledge base might be written in, not just ASCII and
    /// Chinese.
    #[test]
    fn tokenizer_indexes_every_script() {
        let has = |text: &str, tok: &str| bm25_tokens(text).contains(&tok.to_string());
        // Japanese kana was below the old cut-off and never indexed.
        assert!(has("キャッシュの再利用", "キャ"));
        assert!(has("キャッシュの再利用", "再利"));
        // Cyrillic and Greek were dropped entirely.
        assert!(has("Привет, мир", "привет"));
        assert!(has("Καλημέρα κόσμε", "καλημέρα"));
        // An accented letter no longer splits its word.
        assert!(has("A manutenção preventiva", "manutenção"));
        // Combining marks stay inside the word.
        assert!(has("हिन्दी भाषा", "हिन्दी"));
        // Full-width letters meet their ASCII spelling.
        assert!(has("ＧＰＵ加速", "gpu"));
        // Full-width punctuation is punctuation.
        assert!(!bm25_tokens("你好，世界！").iter().any(|t| t.contains('，') || t.contains('！')));
    }

    #[test]
    fn bm25_ranks_relevant_doc_higher() {
        let corpus = vec![
            "苹果公司发布了新的统一内存架构芯片",
            "今天天气很好，适合户外散步",
            "统一内存让 GPU 与 CPU 共享同一块物理内存",
        ];
        let scores = bm25_scores(&corpus, "统一内存 GPU");
        assert!(scores[2] > scores[1]);
        assert!(scores[0] > scores[1]);
    }

    fn office_zip(name: &str, parts: &[(&str, &str)]) -> String {
        use std::io::Write;
        let path = temp_file(name, b"");
        let mut z = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        for (part, body) in parts {
            z.start_file(*part, zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(body.as_bytes()).unwrap();
        }
        z.finish().unwrap();
        path.to_string_lossy().to_string()
    }

    #[test]
    fn xml_entities_are_read_once() {
        use super::xml_unescape as u;
        assert_eq!(u("R&amp;D &lt;b&gt; &quot;x&quot; it&apos;s"), "R&D <b> \"x\" it's");
        // A document that says "&lt;" in words keeps it.
        assert_eq!(u("&amp;lt;"), "&lt;");
        assert_eq!(u("&#20013;&#x6587; &#xA9;"), "中文 ©");
        assert_eq!(u("a & b &nope; &#xZZ; &"), "a & b &nope; &#xZZ; &");
    }

    /// A Word body reads as it shows: runs of a word joined, a field's code
    /// and deleted text left out, a text box once, a table by rows.
    #[test]
    fn a_word_body_reads_as_it_shows() {
        let body = r#"<?xml version="1.0"?><w:document><w:body>
<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t>Hel</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>lo</w:t></w:r><w:r><w:tab/><w:t xml:space="preserve"> R&amp;D &amp;lt;x&amp;gt; &#x2014; &#169;</w:t></w:r></w:p>
<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> HYPERLINK "https://x.y" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>链接</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:del><w:r><w:delText>删掉的</w:delText></w:r></w:del><w:ins><w:r><w:t>新加的</w:t></w:r></w:ins></w:p>
<w:p/><w:p></w:p><w:p/>
<w:tbl><w:tblPr/><w:tr><w:tc><w:p><w:r><w:t>姓名</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>年龄</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>张三</w:t></w:r></w:p><w:p><w:r><w:t>(经理)</w:t></w:r></w:p></w:tc><w:tc><w:p><m:oMathPara><m:oMath><m:r><m:t>x²</m:t></m:r></m:oMath></m:oMathPara><w:r><w:t>30</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wps:txbx><w:txbxContent><w:p><w:r><w:t>文本框</w:t></w:r></w:p></w:txbxContent></wps:txbx></w:drawing></mc:Choice><mc:Fallback><w:pict><v:textbox><w:txbxContent><w:p><w:r><w:t>文本框</w:t></w:r></w:p></w:txbxContent></v:textbox></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>
<w:p><w:r><w:t>行一</w:t><w:br/><w:t>行二</w:t></w:r></w:p>
</w:body></w:document>"#;
        let path = office_zip("body.docx", &[("word/document.xml", body)]);
        assert_eq!(
            super::extract_docx(&path).unwrap(),
            "Hello\t R&D &lt;x&gt; — ©\n\n链接新加的\n\n姓名\t年龄\n张三 (经理)\tx²30\n\n文本框\n\n行一\n行二"
        );
    }

    /// A deck reads in the order it shows its slides, not the order they
    /// were made in; a slide it no longer lists is left out; a slide's
    /// speaker notes come with it, without the notes page's slide number.
    #[test]
    fn a_deck_reads_in_its_own_order_with_its_notes() {
        let sp = |t: &str| format!(r#"<p:sp><p:txBody><a:bodyPr/><a:p><a:r><a:t>{t}</a:t></a:r></a:p></p:txBody></p:sp>"#);
        let slide = |inner: String| format!(r#"<p:sld><p:cSld><p:spTree>{inner}</p:spTree></p:cSld></p:sld>"#);
        let s1 = slide(r#"<p:sp><p:txBody><a:p><a:r><a:t>第一</a:t></a:r><a:r><a:rPr b="1"/><a:t>张</a:t></a:r></a:p><a:p><a:r><a:t>R&amp;D</a:t></a:r><a:br/><a:r><a:t>下一行</a:t></a:r></a:p></p:txBody></p:sp>"#.to_string());
        let s2 = slide(sp("Opening"));
        let s3 = slide(sp("left behind"));
        let pres = r#"<p:presentation><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="257" r:id="rId3"/><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>"#;
        let rels = r#"<Relationships><Relationship Id="rId1" Type="http://x/slideMaster" Target="slideMasters/slideMaster1.xml"/><Relationship Id="rId2" Type="http://x/slide" Target="slides/slide1.xml"/><Relationship Id="rId3" Type="http://x/slide" Target="slides/slide2.xml"/></Relationships>"#;
        let s1rels = r#"<Relationships><Relationship Id="rId1" Type="http://x/slideLayout" Target="../slideLayouts/slideLayout2.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide7.xml"/></Relationships>"#;
        let notes = r#"<p:notes><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr></p:sp><p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>讲稿</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum" sz="quarter" idx="5"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:fld type="slidenum"><a:t>1</a:t></a:fld></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>"#;
        let path = office_zip(
            "deck.pptx",
            &[
                ("ppt/presentation.xml", pres),
                ("ppt/_rels/presentation.xml.rels", rels),
                ("ppt/slides/slide1.xml", &s1),
                ("ppt/slides/slide2.xml", &s2),
                ("ppt/slides/slide3.xml", &s3),
                ("ppt/slides/_rels/slide1.xml.rels", s1rels),
                ("ppt/notesSlides/notesSlide7.xml", notes),
            ],
        );
        let (slide_n, note) = if crate::agent::lang_is_en() { ("Slide", "Notes: ") } else { ("幻灯片", "备注:") };
        assert_eq!(
            super::extract_pptx(&path).unwrap(),
            format!("[{slide_n} 1]\nOpening\n\n[{slide_n} 2]\n第一张\nR&D\n下一行\n{note}讲稿")
        );
        // A deck without its list goes by the slides' numbers.
        let bare = office_zip("bare.pptx", &[("ppt/slides/slide10.xml", &s3), ("ppt/slides/slide2.xml", &s2)]);
        assert_eq!(super::extract_pptx(&bare).unwrap(), format!("[{slide_n} 1]\nOpening\n\n[{slide_n} 2]\nleft behind"));
    }

    /// A folder brings in what the pickers offer. Slides were offered by the
    /// chat's picker and read, but a folder passed them over and the
    /// knowledge base's own picker did not offer them.
    #[test]
    fn a_folder_brings_in_what_the_pickers_offer() {
        let ts = include_str!("../../src/lib/docTypes.ts");
        let list = &ts[ts.find("DOC_EXTS = [").unwrap()..];
        let list = &list[..list.find("];").unwrap()];
        let mut offered: Vec<&str> = list.split('"').skip(1).step_by(2).collect();
        let mut read: Vec<&str> = super::SUPPORTED_EXTS.to_vec();
        offered.sort_unstable();
        read.sort_unstable();
        assert_eq!(offered, read);
        assert!(read.contains(&"pptx"));
    }

    /// A spreadsheet's dates read as dates: they came out as days since 1900.
    #[test]
    fn a_sheet_date_reads_as_a_date() {
        use calamine::{Data, ExcelDateTime, ExcelDateTimeType::*};
        let at = |v: f64, t| super::cell_text(&Data::DateTime(ExcelDateTime::new(v, t, false)));
        assert_eq!(at(46023.0, DateTime), "2026-01-01");
        assert_eq!(at(46365.5729166667, DateTime), "2026-12-09 13:45");
        assert_eq!(at(46365.57292824074, DateTime), "2026-12-09 13:45:01");
        assert_eq!(at(0.75, DateTime), "18:00");
        assert_eq!(at(1.5, TimeDelta), "36:00:00");
        // In the 1904 system the same day is 1462 fewer.
        let mac = Data::DateTime(ExcelDateTime::new(44561.0, DateTime, true));
        assert_eq!(super::cell_text(&mac), "2026-01-01");
        assert_eq!(super::cell_text(&Data::Float(3.5)), "3.5");
        assert_eq!(super::cell_text(&Data::String("促销 ✓".into())), "促销 ✓");
        assert_eq!(super::cell_text(&Data::DateTimeIso("2026-01-01T00:00:00".into())), "2026-01-01T00:00:00");
    }
}
