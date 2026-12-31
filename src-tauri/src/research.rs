//! Deep Research's sessions: what was asked in each, the reports and answers
//! written for it, and what they were written from. The reports lived on
//! screen only, minutes of work gone as the app was closed.
//!
//! What a round is made of is the page's (`data`, as JSON): only what is
//! listed or searched has a column of its own. What a round was written from
//! (`material`) is many times the size of its report and is read only to go
//! on from it, so it is kept apart from what a session is opened with.

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::store::{lock, now_ms, Db};

pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS research_sessions (
    id          TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    kind        TEXT NOT NULL DEFAULT 'web',
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    pinned      INTEGER NOT NULL DEFAULT 0,
    draft       TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS research_rounds (
    id          TEXT PRIMARY KEY,
    session_id  TEXT NOT NULL,
    topic       TEXT NOT NULL DEFAULT '',
    report      TEXT NOT NULL DEFAULT '',
    data        TEXT NOT NULL DEFAULT '{}',
    material    TEXT NOT NULL DEFAULT '[]',
    created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_research_rounds_session ON research_rounds(session_id, created_at);
";

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ResearchSession {
    pub id: String,
    pub title: String,
    /// `web`, or `kb`: a report on the knowledge base.
    pub kind: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub pinned: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ResearchRound {
    pub id: String,
    pub session_id: String,
    pub topic: String,
    pub report: String,
    /// The rest of it, as the page keeps it.
    pub data: String,
    pub created_at: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ResearchSessionData {
    pub session: ResearchSession,
    pub draft: String,
    pub rounds: Vec<ResearchRound>,
}

fn sessions(conn: &Connection, id: Option<&str>) -> rusqlite::Result<Vec<ResearchSession>> {
    let sql = format!(
        "SELECT id, title, kind, created_at, updated_at, pinned FROM research_sessions {}
         ORDER BY pinned DESC, updated_at DESC",
        if id.is_some() { "WHERE id = ?1" } else { "" }
    );
    let mut stmt = conn.prepare(&sql)?;
    let map = |r: &rusqlite::Row| {
        Ok(ResearchSession {
            id: r.get(0)?,
            title: r.get(1)?,
            kind: r.get(2)?,
            created_at: r.get(3)?,
            updated_at: r.get(4)?,
            pinned: r.get(5)?,
        })
    };
    let rows = match id {
        Some(id) => stmt.query_map(params![id], map)?.collect(),
        None => stmt.query_map([], map)?.collect(),
    };
    rows
}

/// A session as its first round begins. One that is there keeps its title,
/// which may have been changed by hand.
fn session_save(conn: &Connection, id: &str, title: &str, kind: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO research_sessions (id, title, kind, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)
         ON CONFLICT(id) DO UPDATE SET updated_at = ?4",
        params![id, title, kind, now_ms()],
    )
    .map(|_| ())
}

fn session_get(conn: &Connection, id: &str) -> rusqlite::Result<Option<ResearchSessionData>> {
    let Some(session) = sessions(conn, Some(id))?.into_iter().next() else {
        return Ok(None);
    };
    let draft = conn.query_row("SELECT draft FROM research_sessions WHERE id = ?1", params![id], |r| r.get(0))?;
    let mut stmt = conn.prepare(
        "SELECT id, session_id, topic, report, data, created_at FROM research_rounds
         WHERE session_id = ?1 ORDER BY created_at, rowid",
    )?;
    let rounds = stmt
        .query_map(params![id], |r| {
            Ok(ResearchRound {
                id: r.get(0)?,
                session_id: r.get(1)?,
                topic: r.get(2)?,
                report: r.get(3)?,
                data: r.get(4)?,
                created_at: r.get(5)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(Some(ResearchSessionData { session, draft, rounds }))
}

/// Keep a round as it stands. Without `material`, what is kept of that stays.
/// Says whether its session is still there: one deleted while it was being
/// written into is not brought back.
fn round_save(conn: &Connection, r: &ResearchRound, material: Option<&str>) -> rusqlite::Result<bool> {
    let there = conn.execute(
        "UPDATE research_sessions SET updated_at = ?1 WHERE id = ?2",
        params![now_ms(), r.session_id],
    )?;
    if there == 0 {
        return Ok(false);
    }
    conn.execute(
        "INSERT INTO research_rounds (id, session_id, topic, report, data, material, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, COALESCE(?6, '[]'), ?7)
         ON CONFLICT(id) DO UPDATE SET topic = ?3, report = ?4, data = ?5, material = COALESCE(?6, material)",
        params![r.id, r.session_id, r.topic, r.report, r.data, material, r.created_at],
    )?;
    Ok(true)
}

fn session_delete(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM research_rounds WHERE session_id = ?1", params![id])?;
    conn.execute("DELETE FROM research_sessions WHERE id = ?1", params![id])?;
    Ok(())
}

/// Sessions found by what was asked and what was written in them (titles are
/// matched in the sidebar), most recent first.
fn session_search(conn: &Connection, query: &str) -> rusqlite::Result<Vec<String>> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let pattern = format!("%{}%", q.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
    let mut stmt = conn.prepare(
        "SELECT DISTINCT r.session_id FROM research_rounds r
         JOIN research_sessions s ON s.id = r.session_id
         WHERE r.topic LIKE ?1 ESCAPE '\\' OR r.report LIKE ?1 ESCAPE '\\'
         ORDER BY s.updated_at DESC",
    )?;
    let ids = stmt.query_map(params![pattern], |r| r.get::<_, String>(0))?.collect();
    ids
}

/// What a round was written from.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct RoundMaterial {
    pub id: String,
    pub material: String,
}

/// What each round of a session was written from, oldest first.
fn material(conn: &Connection, session_id: &str) -> rusqlite::Result<Vec<RoundMaterial>> {
    let mut stmt =
        conn.prepare("SELECT id, material FROM research_rounds WHERE session_id = ?1 ORDER BY created_at, rowid")?;
    let rows = stmt
        .query_map(params![session_id], |r| Ok(RoundMaterial { id: r.get(0)?, material: r.get(1)? }))?
        .collect();
    rows
}

pub(crate) fn count(conn: &Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM research_sessions", [], |r| r.get(0)).unwrap_or(0)
}

fn said<T>(r: rusqlite::Result<T>) -> Result<T, String> {
    r.map_err(|e| e.to_string())
}

#[tauri::command]
pub fn research_session_save(db: State<'_, Db>, id: String, title: String, kind: String) -> Result<(), String> {
    said(session_save(&*lock(&db)?, &id, &title, &kind))
}

#[tauri::command]
pub fn research_session_list(db: State<'_, Db>) -> Result<Vec<ResearchSession>, String> {
    said(sessions(&*lock(&db)?, None))
}

#[tauri::command(async)]
pub fn research_session_get(db: State<'_, Db>, id: String) -> Result<Option<ResearchSessionData>, String> {
    said(session_get(&*lock(&db)?, &id))
}

#[tauri::command]
pub fn research_session_draft(db: State<'_, Db>, id: String, draft: String) -> Result<(), String> {
    said(lock(&db)?.execute("UPDATE research_sessions SET draft = ?1 WHERE id = ?2", params![draft, id])).map(|_| ())
}

#[tauri::command]
pub fn research_session_rename(db: State<'_, Db>, id: String, title: String) -> Result<(), String> {
    said(lock(&db)?.execute("UPDATE research_sessions SET title = ?1 WHERE id = ?2", params![title, id])).map(|_| ())
}

#[tauri::command]
pub fn research_session_set_pinned(db: State<'_, Db>, id: String, pinned: bool) -> Result<(), String> {
    said(lock(&db)?.execute("UPDATE research_sessions SET pinned = ?1 WHERE id = ?2", params![pinned as i64, id]))
        .map(|_| ())
}

#[tauri::command]
pub fn research_session_delete(db: State<'_, Db>, id: String) -> Result<(), String> {
    said(session_delete(&*lock(&db)?, &id))
}

#[tauri::command(async)]
pub fn research_session_search(db: State<'_, Db>, query: String) -> Result<Vec<String>, String> {
    said(session_search(&*lock(&db)?, &query))
}

#[tauri::command(async)]
pub fn research_round_save(db: State<'_, Db>, round: ResearchRound, material: Option<String>) -> Result<bool, String> {
    said(round_save(&*lock(&db)?, &round, material.as_deref()))
}

#[tauri::command]
pub fn research_round_delete(db: State<'_, Db>, id: String) -> Result<(), String> {
    said(lock(&db)?.execute("DELETE FROM research_rounds WHERE id = ?1", params![id])).map(|_| ())
}

#[tauri::command(async)]
pub fn research_material(db: State<'_, Db>, session_id: String) -> Result<Vec<RoundMaterial>, String> {
    said(material(&*lock(&db)?, &session_id))
}

/// Delete every session of it.
#[tauri::command]
pub fn research_history_clear(db: State<'_, Db>) -> Result<(), String> {
    said(lock(&db)?.execute_batch("DELETE FROM research_rounds; DELETE FROM research_sessions;"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(SCHEMA).unwrap();
        c
    }

    fn round(id: &str, session: &str, topic: &str, report: &str, at: i64) -> ResearchRound {
        ResearchRound {
            id: id.into(),
            session_id: session.into(),
            topic: topic.into(),
            report: report.into(),
            data: r#"{"state":"done"}"#.into(),
            created_at: at,
        }
    }

    #[test]
    fn a_session_comes_back_with_its_rounds_in_order() {
        let c = db();
        session_save(&c, "s", "固态电池", "web").unwrap();
        assert!(round_save(&c, &round("b", "s", "那成本呢", "答", 2), None).unwrap());
        assert!(round_save(&c, &round("a", "s", "固态电池", "报告", 1), Some(r#"[{"url":"u"}]"#)).unwrap());
        let got = session_get(&c, "s").unwrap().unwrap();
        assert_eq!(got.rounds.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), ["a", "b"]);
        assert_eq!(got.session.kind, "web");
        let kept = |c: &Connection| material(c, "s").unwrap().into_iter().map(|m| (m.id, m.material)).collect::<Vec<_>>();
        assert_eq!(kept(&c), [("a".into(), r#"[{"url":"u"}]"#.into()), ("b".into(), String::from("[]"))]);
        assert!(session_get(&c, "nope").unwrap().is_none());
    }

    #[test]
    fn a_round_written_again_keeps_what_it_was_written_from() {
        let c = db();
        session_save(&c, "s", "t", "web").unwrap();
        round_save(&c, &round("a", "s", "t", "", 1), Some("[1]")).unwrap();
        round_save(&c, &round("a", "s", "t", "done", 1), None).unwrap();
        assert_eq!(material(&c, "s").unwrap()[0].material, "[1]");
        assert_eq!(session_get(&c, "s").unwrap().unwrap().rounds[0].report, "done");
    }

    #[test]
    fn a_name_given_by_hand_stays_as_the_session_goes_on() {
        let c = db();
        session_save(&c, "s", "first words", "web").unwrap();
        c.execute("UPDATE research_sessions SET title = 'mine' WHERE id = 's'", []).unwrap();
        session_save(&c, "s", "second words", "web").unwrap();
        assert_eq!(sessions(&c, None).unwrap()[0].title, "mine");
    }

    #[test]
    fn a_session_deleted_while_it_was_written_into_is_not_brought_back() {
        let c = db();
        session_save(&c, "s", "t", "web").unwrap();
        round_save(&c, &round("a", "s", "t", "r", 1), None).unwrap();
        session_delete(&c, "s").unwrap();
        assert!(!round_save(&c, &round("a", "s", "t", "r", 1), None).unwrap());
        assert!(material(&c, "s").unwrap().is_empty());
        assert!(sessions(&c, None).unwrap().is_empty());
    }

    #[test]
    fn found_by_what_was_asked_and_what_was_written() {
        let c = db();
        for (id, topic, report) in [("a", "caffeine", "it halves 100% of _x_"), ("b", "sleep", "melatonin")] {
            session_save(&c, id, id, "web").unwrap();
            round_save(&c, &round(id, id, topic, report, 1), None).unwrap();
        }
        assert_eq!(session_search(&c, "MELATONIN").unwrap(), ["b"]);
        assert_eq!(session_search(&c, "caff").unwrap(), ["a"]);
        assert_eq!(session_search(&c, "100%").unwrap(), ["a"]);
        assert_eq!(session_search(&c, "_x_").unwrap(), ["a"]);
        assert!(session_search(&c, "%").unwrap() == ["a"], "a percent sign is itself, not anything");
        assert!(session_search(&c, "  ").unwrap().is_empty());
    }

    #[test]
    fn pinned_first_then_the_latest() {
        let c = db();
        for id in ["old", "mid", "new"] {
            session_save(&c, id, id, "web").unwrap();
        }
        c.execute_batch(
            "UPDATE research_sessions SET updated_at = 1 WHERE id = 'old';
             UPDATE research_sessions SET updated_at = 2 WHERE id = 'mid';
             UPDATE research_sessions SET updated_at = 3 WHERE id = 'new';
             UPDATE research_sessions SET pinned = 1 WHERE id = 'old';",
        )
        .unwrap();
        assert_eq!(sessions(&c, None).unwrap().iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["old", "new", "mid"]);
        assert_eq!(count(&c), 3);
    }
}
