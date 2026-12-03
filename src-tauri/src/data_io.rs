//! JSON export / import of everything a user owns (Settings → Data).
//!
//! Export: all non-deleted goals, milestones, schedule blocks, block links and
//! recurring templates in one object. Import: validates each row with the same
//! rules as the CRUD commands and inserts it unless a row with that id already
//! exists (duplicates are skipped, never overwritten). Inserted rows are logged
//! to changes_log so they sync like any other new row.

use std::collections::BTreeMap;
use std::path::PathBuf;

use rusqlite::{params, Connection, Transaction};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::State;

use crate::crud::{
    attach_tags, fetch_live, insert_block, insert_goal, insert_template, non_empty, query_all,
    validate_block, validate_goal, validate_link, validate_template, write_tags,
};
use crate::db::{err, log_change, now_iso, CmdResult, Db, Op};
use crate::models::*;

pub const EXPORT_FORMAT: &str = "palace-export";
pub const EXPORT_VERSION: i64 = 1;
const MAX_IMPORT_BYTES: u64 = 64 * 1024 * 1024;

/// Import order: parents before children.
const TABLES: &[&str] = &["goals", "milestones", "block_templates", "schedule_blocks", "block_links"];

#[derive(Debug, Clone, Serialize, Default)]
pub struct ImportResult {
    /// table -> rows inserted
    pub inserted: BTreeMap<String, usize>,
    /// table -> rows skipped because the id already exists
    pub skipped: BTreeMap<String, usize>,
    /// References to rows that are neither in the file nor in the database were cleared.
    pub detached: usize,
    /// Rows rejected by validation, with the reason.
    pub errors: Vec<String>,
}

pub fn build_export(conn: &Connection) -> CmdResult<Value> {
    let goals = query_all(
        conn,
        &format!("SELECT {GOAL_COLS} FROM goals WHERE deleted_at IS NULL ORDER BY created_at"),
        [],
        Goal::from_row,
    )?;
    let milestones = query_all(
        conn,
        &format!("SELECT {MILESTONE_COLS} FROM milestones WHERE deleted_at IS NULL ORDER BY goal_id, sort_order"),
        [],
        Milestone::from_row,
    )?;
    let templates = query_all(
        conn,
        &format!("SELECT {TEMPLATE_COLS} FROM block_templates WHERE deleted_at IS NULL ORDER BY created_at"),
        [],
        BlockTemplate::from_row,
    )?;
    // Tags ride along inside each block (`tags`), not as a table of their own.
    let mut blocks = query_all(
        conn,
        &format!("SELECT {BLOCK_COLS} FROM schedule_blocks WHERE deleted_at IS NULL ORDER BY date, start_time"),
        [],
        ScheduleBlock::from_row,
    )?;
    attach_tags(conn, &mut blocks)?;
    let link_cols = LINK_COLS.split(", ").map(|c| format!("l.{c}")).collect::<Vec<_>>().join(", ");
    let links = query_all(
        conn,
        &format!(
            "SELECT {link_cols} FROM block_links l
             JOIN schedule_blocks b ON b.id = l.block_id AND b.deleted_at IS NULL
             WHERE l.deleted_at IS NULL ORDER BY l.created_at"
        ),
        [],
        BlockLink::from_row,
    )?;
    Ok(json!({
        "format": EXPORT_FORMAT,
        "version": EXPORT_VERSION,
        "exported_at": now_iso(),
        "goals": goals,
        "milestones": milestones,
        "block_templates": templates,
        "schedule_blocks": blocks,
        "block_links": links,
    }))
}

fn exists(conn: &Connection, table: &str, id: &str) -> CmdResult<bool> {
    Ok(conn.query_row(
        &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE id = ?1)"),
        params![id],
        |r| r.get(0),
    )?)
}

/// Clears an optional reference whose target row does not exist.
fn detach(conn: &Connection, table: &str, r: &mut Option<String>, detached: &mut usize) -> CmdResult<()> {
    if let Some(id) = r.as_deref() {
        if !exists(conn, table, id)? {
            *r = None;
            *detached += 1;
        }
    }
    Ok(())
}

fn rows<T: DeserializeOwned>(doc: &Value, table: &str, errors: &mut Vec<String>) -> Vec<T> {
    let Some(arr) = doc.get(table).and_then(Value::as_array) else {
        return vec![];
    };
    arr.iter()
        .enumerate()
        .filter_map(|(i, v)| match serde_json::from_value::<T>(v.clone()) {
            Ok(r) => Some(r),
            Err(e) => {
                errors.push(format!("{table}[{i}]: {e}"));
                None
            }
        })
        .collect()
}

/// Inserts one row unless its id exists; validation errors are collected, not fatal.
fn import_row<T: Serialize>(
    tx: &Transaction<'_>,
    client_id: &str,
    table: &str,
    id: &str,
    row: &T,
    res: &mut ImportResult,
    insert: impl FnOnce() -> CmdResult<()>,
) -> CmdResult<()> {
    if exists(tx, table, id)? {
        *res.skipped.entry(table.into()).or_default() += 1;
        return Ok(());
    }
    match insert() {
        Ok(()) => {
            log_change(tx, client_id, table, id, Op::Insert, row)?;
            *res.inserted.entry(table.into()).or_default() += 1;
        }
        Err(e) => res.errors.push(format!("{table} {id}: {}", e.0)),
    }
    Ok(())
}

pub fn apply_import(tx: &Transaction<'_>, client_id: &str, doc: &Value) -> CmdResult<ImportResult> {
    let obj = match doc.as_object() {
        Some(o) => o,
        None => return err("import file must contain a JSON object"),
    };
    if let Some(f) = obj.get("format").and_then(Value::as_str) {
        if f != EXPORT_FORMAT {
            return err(format!("not a Palace export (format '{f}')"));
        }
    }
    if let Some(v) = obj.get("version").and_then(Value::as_i64) {
        if v > EXPORT_VERSION {
            return err(format!("export version {v} is newer than this app supports ({EXPORT_VERSION})"));
        }
    }
    if !TABLES.iter().any(|t| obj.get(*t).is_some_and(Value::is_array)) {
        return err("import file has none of: goals, milestones, block_templates, schedule_blocks, block_links");
    }
    for t in TABLES {
        if obj.get(*t).is_some_and(|v| !v.is_array()) {
            return err(format!("'{t}' must be an array"));
        }
    }

    let mut res = ImportResult::default();
    let mut errors = Vec::new();

    for g in rows::<Goal>(doc, "goals", &mut errors) {
        import_row(tx, client_id, "goals", &g.id.clone(), &g, &mut res, || {
            validate_goal(&g)?;
            insert_goal(tx, &g)
        })?;
    }

    for m in rows::<Milestone>(doc, "milestones", &mut errors) {
        import_row(tx, client_id, "milestones", &m.id.clone(), &m, &mut res, || {
            non_empty("title", &m.title)?;
            fetch_live(tx, "goals", GOAL_COLS, &m.goal_id, Goal::from_row)?;
            tx.execute(
                "INSERT INTO milestones (id, goal_id, title, completed, sort_order, created_at, updated_at, deleted_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![m.id, m.goal_id, m.title, m.completed as i64, m.sort_order, m.created_at, m.updated_at, m.deleted_at],
            )?;
            Ok(())
        })?;
    }

    for mut t in rows::<BlockTemplate>(doc, "block_templates", &mut errors) {
        detach(tx, "goals", &mut t.goal_id, &mut res.detached)?;
        detach(tx, "milestones", &mut t.milestone_id, &mut res.detached)?;
        let id = t.id.clone();
        let mut valid = Ok(());
        if !exists(tx, "block_templates", &id)? {
            valid = validate_template(tx, &mut t);
        }
        import_row(tx, client_id, "block_templates", &id, &t, &mut res, || {
            valid?;
            insert_template(tx, &t)
        })?;
    }

    for mut b in rows::<ScheduleBlock>(doc, "schedule_blocks", &mut errors) {
        detach(tx, "goals", &mut b.goal_id, &mut res.detached)?;
        detach(tx, "milestones", &mut b.milestone_id, &mut res.detached)?;
        detach(tx, "block_templates", &mut b.template_id, &mut res.detached)?;
        let is_new = !exists(tx, "schedule_blocks", &b.id)?;
        import_row(tx, client_id, "schedule_blocks", &b.id.clone(), &b, &mut res, || {
            validate_block(tx, &b)?;
            insert_block(tx, &b)
        })?;
        if is_new && !b.tags.is_empty() && exists(tx, "schedule_blocks", &b.id)? {
            if let Err(e) = write_tags(tx, client_id, &b.id, &b.tags) {
                res.errors.push(format!("schedule_blocks {} tags: {}", b.id, e.0));
            }
        }
    }

    for l in rows::<BlockLink>(doc, "block_links", &mut errors) {
        import_row(tx, client_id, "block_links", &l.id.clone(), &l, &mut res, || {
            validate_link(tx, &l)?;
            tx.execute(
                "INSERT INTO block_links (id, block_id, label, action_type, target_uri, created_at, updated_at, deleted_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![l.id, l.block_id, l.label, l.action_type, l.target_uri, l.created_at, l.updated_at, l.deleted_at],
            )?;
            Ok(())
        })?;
    }

    errors.append(&mut res.errors);
    res.errors = errors;
    Ok(res)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn export_data(db: State<'_, Db>) -> CmdResult<Value> {
    let conn = db.lock();
    build_export(&conn)
}

/// Accepts the export object itself or its JSON text.
#[tauri::command(rename_all = "snake_case")]
pub async fn import_data(db: State<'_, Db>, json: Value) -> CmdResult<ImportResult> {
    let doc = match json {
        Value::String(s) => serde_json::from_str::<Value>(&s).map_err(|e| crate::db::AppError(format!("invalid JSON: {e}")))?,
        v => v,
    };
    let mut conn = db.lock();
    let tx = conn.transaction()?;
    let res = apply_import(&tx, &db.client_id, &doc)?;
    tx.commit()?;
    Ok(res)
}

fn json_path(path: &str) -> CmdResult<PathBuf> {
    let p = PathBuf::from(path.trim());
    let is_json = p
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("json"));
    if !is_json {
        return err("choose a .json file");
    }
    Ok(p)
}

/// Writes the export to `path` (chosen in the save dialog). Returns bytes written.
#[tauri::command(rename_all = "snake_case")]
pub async fn export_data_to_file(db: State<'_, Db>, path: String) -> CmdResult<u64> {
    let p = json_path(&path)?;
    let doc = {
        let conn = db.lock();
        build_export(&conn)?
    };
    let text = serde_json::to_string_pretty(&doc)?;
    std::fs::write(&p, &text)?;
    Ok(text.len() as u64)
}

/// Reads an import file chosen in the open dialog (the frontend previews and confirms it).
#[tauri::command(rename_all = "snake_case")]
pub async fn read_import_file(path: String) -> CmdResult<String> {
    let p = json_path(&path)?;
    let meta = std::fs::metadata(&p)?;
    if !meta.is_file() {
        return err("not a file");
    }
    if meta.len() > MAX_IMPORT_BYTES {
        return err("file is larger than 64 MB");
    }
    Ok(std::fs::read_to_string(&p)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        for sql in crate::db::all_migrations_sql() {
            conn.execute_batch(sql).unwrap();
        }
        conn
    }

    fn seed(conn: &Connection) {
        conn.execute_batch(
            "INSERT INTO goals (id, title, category, target_weekly_hours) VALUES ('g1', 'Rust', 'coding', 5);
             INSERT INTO goals (id, title, deleted_at) VALUES ('g0', 'Gone', 'x');
             INSERT INTO milestones (id, goal_id, title) VALUES ('m1', 'g1', 'Ch. 1');
             INSERT INTO block_templates (id, task_name, start_time, end_time, recurrence) VALUES ('t1', 'Standup', '09:00', '09:15', 'daily');
             INSERT INTO schedule_blocks (id, date, start_time, end_time, goal_id, milestone_id, task_name, template_id)
               VALUES ('b1', '2026-12-02', '09:00', '10:00', 'g1', 'm1', 'Read', 't1');
             INSERT INTO schedule_blocks (id, date, start_time, end_time, goal_id, task_name)
               VALUES ('b2', '2026-12-01', '09:00', '10:00', 'g0', 'History');
             INSERT INTO block_links (id, block_id, label, action_type, target_uri) VALUES ('l1', 'b1', 'docs', 'uri', 'https://x');
             INSERT INTO block_tags (id, block_id, tag) VALUES ('b1#deep', 'b1', 'deep');",
        )
        .unwrap();
    }

    #[test]
    fn round_trip_into_empty_db_and_skip_duplicates() {
        let src = db();
        seed(&src);
        let doc = build_export(&src).unwrap();
        assert_eq!(doc["goals"].as_array().unwrap().len(), 1, "deleted goal excluded");

        let mut dst = db();
        let tx = dst.transaction().unwrap();
        let res = apply_import(&tx, "c", &doc).unwrap();
        tx.commit().unwrap();
        assert!(res.errors.is_empty(), "{:?}", res.errors);
        for t in TABLES {
            assert!(res.inserted.get(*t).copied().unwrap_or(0) >= 1, "{t} inserted");
        }
        assert_eq!(res.inserted["schedule_blocks"], 2);
        assert_eq!(res.detached, 1, "b2's deleted goal reference cleared");
        let logged: i64 = dst.query_row("SELECT COUNT(*) FROM changes_log", [], |r| r.get(0)).unwrap();
        assert_eq!(logged, 7, "6 rows + 1 tag");
        let tag: String = dst.query_row("SELECT tag FROM block_tags WHERE block_id='b1'", [], |r| r.get(0)).unwrap();
        assert_eq!(tag, "deep");

        // Second import: everything is a duplicate.
        let tx = dst.transaction().unwrap();
        let again = apply_import(&tx, "c", &doc).unwrap();
        tx.commit().unwrap();
        assert!(again.inserted.is_empty());
        assert_eq!(again.skipped["schedule_blocks"], 2);
    }

    #[test]
    fn rejects_foreign_documents_and_bad_rows() {
        let mut conn = db();
        let tx = conn.transaction().unwrap();
        assert!(apply_import(&tx, "c", &json!([1, 2])).is_err());
        assert!(apply_import(&tx, "c", &json!({"format": "other", "goals": []})).is_err());
        assert!(apply_import(&tx, "c", &json!({"hello": 1})).is_err());
        let res = apply_import(
            &tx,
            "c",
            &json!({"goals": [
                {"id": "g", "title": "", "category": "x", "target_weekly_hours": 1, "status": "active",
                 "created_at": "a", "updated_at": "a", "deleted_at": null},
                {"id": "h"}
            ]}),
        )
        .unwrap();
        assert!(res.inserted.is_empty());
        assert_eq!(res.errors.len(), 2, "{:?}", res.errors);
    }
}
