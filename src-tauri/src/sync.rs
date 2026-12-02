//! Local half of the sync engine. The network loop lives in the frontend
//! (`src/hooks/useSyncEngine.ts`); these commands give it:
//!   - the local changes that still need pushing (cursor = changes_log.seq),
//!   - a way to mark them pushed,
//!   - Last-Write-Wins application of remote changes (cursor = server receive time).
//!
//! Remote changes are applied WITHOUT writing to changes_log, otherwise every
//! pulled change would be echoed back to the server.

use rusqlite::{params, types::Value as SqlValue, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::db::{now_iso, CmdResult, Db};

/// Whitelisted tables and the columns a remote payload may write.
const SYNC_TABLES: &[(&str, &[&str])] = &[
    (
        "goals",
        &["id", "title", "category", "target_weekly_hours", "status", "created_at", "updated_at", "deleted_at"],
    ),
    (
        "milestones",
        &["id", "goal_id", "title", "completed", "sort_order", "created_at", "updated_at", "deleted_at"],
    ),
    (
        "schedule_blocks",
        &[
            "id", "date", "start_time", "end_time", "goal_id", "milestone_id", "task_name",
            "completed", "reflection_notes", "created_at", "updated_at", "deleted_at", "template_id",
        ],
    ),
    (
        "block_links",
        &["id", "block_id", "label", "action_type", "target_uri", "created_at", "updated_at", "deleted_at"],
    ),
    (
        "block_templates",
        &[
            "id", "task_name", "goal_id", "milestone_id", "start_time", "end_time", "recurrence",
            "days_of_week", "active", "created_at", "updated_at", "deleted_at",
        ],
    ),
];

#[derive(Debug, Clone, Serialize)]
pub struct SyncStatus {
    pub client_id: String,
    pub last_synced_at: Option<String>,
    pub last_pushed_seq: i64,
    pub last_pulled_at: Option<String>,
    pub pending: i64,
}

/// A local change in the wire format expected by `POST /api/v1/sync/push`.
#[derive(Debug, Clone, Serialize)]
pub struct OutgoingChange {
    pub seq: i64,
    pub entity: String,
    pub entity_id: String,
    pub operation: String,
    pub payload: serde_json::Value,
    pub timestamp: String,
}

/// A change as returned by `GET /api/v1/sync/pull`.
#[derive(Debug, Clone, Deserialize)]
pub struct IncomingChange {
    pub entity: String,
    pub entity_id: String,
    #[allow(dead_code)]
    pub operation: String,
    /// Full row, either as a JSON object or as a JSON-encoded string.
    pub payload: serde_json::Value,
}

#[derive(Debug, Clone, Serialize)]
pub struct ApplyResult {
    pub applied: usize,
    pub skipped: usize,
    pub errors: Vec<String>,
}

fn read_status(conn: &Connection, client_id: &str) -> CmdResult<SyncStatus> {
    let (last_synced_at, last_pushed_seq, last_pulled_at): (Option<String>, i64, Option<String>) =
        conn.query_row(
            "SELECT last_synced_at, last_pushed_seq, last_pulled_at FROM sync_metadata WHERE client_id=?1",
            params![client_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
    let pending: i64 = conn.query_row(
        "SELECT COUNT(*) FROM changes_log WHERE seq > ?1 AND client_id = ?2",
        params![last_pushed_seq, client_id],
        |r| r.get(0),
    )?;
    Ok(SyncStatus {
        client_id: client_id.to_string(),
        last_synced_at,
        last_pushed_seq,
        last_pulled_at,
        pending,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn sync_status(db: State<'_, Db>) -> CmdResult<SyncStatus> {
    let conn = db.lock();
    read_status(&conn, &db.client_id)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn sync_pending_changes(
    db: State<'_, Db>,
    limit: Option<i64>,
) -> CmdResult<Vec<OutgoingChange>> {
    let conn = db.lock();
    let status = read_status(&conn, &db.client_id)?;
    let mut stmt = conn.prepare(
        "SELECT seq, entity, entity_id, operation, payload, timestamp FROM changes_log
         WHERE seq > ?1 AND client_id = ?2 ORDER BY seq LIMIT ?3",
    )?;
    let rows = stmt
        .query_map(
            params![status.last_pushed_seq, db.client_id, limit.unwrap_or(500).clamp(1, 5000)],
            |r| {
                let payload: String = r.get(4)?;
                Ok(OutgoingChange {
                    seq: r.get(0)?,
                    entity: r.get(1)?,
                    entity_id: r.get(2)?,
                    operation: r.get(3)?,
                    payload: serde_json::from_str(&payload).unwrap_or(serde_json::Value::String(payload)),
                    timestamp: r.get(5)?,
                })
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn sync_mark_pushed(db: State<'_, Db>, up_to_seq: i64) -> CmdResult<SyncStatus> {
    let conn = db.lock();
    conn.execute(
        "UPDATE sync_metadata SET last_pushed_seq = MAX(last_pushed_seq, ?2), last_synced_at = ?3
         WHERE client_id = ?1",
        params![db.client_id, up_to_seq, now_iso()],
    )?;
    read_status(&conn, &db.client_id)
}

fn json_to_sql(v: &serde_json::Value) -> SqlValue {
    match v {
        serde_json::Value::Null => SqlValue::Null,
        serde_json::Value::Bool(b) => SqlValue::Integer(*b as i64),
        serde_json::Value::Number(n) => n
            .as_i64()
            .map(SqlValue::Integer)
            .or_else(|| n.as_f64().map(SqlValue::Real))
            .unwrap_or(SqlValue::Null),
        serde_json::Value::String(s) => SqlValue::Text(s.clone()),
        other => SqlValue::Text(other.to_string()),
    }
}

/// True if `incoming` is strictly newer than `local`. Parses RFC 3339 so that
/// second-precision and millisecond-precision timestamps compare correctly.
pub fn is_newer(incoming: &str, local: &str) -> bool {
    match (
        chrono::DateTime::parse_from_rfc3339(incoming),
        chrono::DateTime::parse_from_rfc3339(local),
    ) {
        (Ok(a), Ok(b)) => a > b,
        _ => incoming > local,
    }
}

/// Applies one change with LWW on `updated_at`. Returns Ok(true) if written.
fn apply_one(conn: &Connection, change: &IncomingChange) -> Result<bool, String> {
    let Some((table, cols)) = SYNC_TABLES.iter().find(|(t, _)| *t == change.entity) else {
        return Err(format!("unknown entity '{}'", change.entity));
    };
    let payload = match &change.payload {
        serde_json::Value::String(s) => serde_json::from_str::<serde_json::Value>(s)
            .map_err(|e| format!("bad payload for {}: {e}", change.entity_id))?,
        v => v.clone(),
    };
    let obj = payload
        .as_object()
        .ok_or_else(|| format!("payload for {} is not an object", change.entity_id))?;
    let id = obj
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or(&change.entity_id)
        .to_string();
    let Some(incoming_ts) = obj.get("updated_at").and_then(|v| v.as_str()) else {
        return Err(format!("payload for {id} has no updated_at"));
    };

    let local_ts: Option<String> = conn
        .query_row(
            &format!("SELECT updated_at FROM {table} WHERE id = ?1"),
            params![id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some(local) = &local_ts {
        if !is_newer(incoming_ts, local) {
            return Ok(false);
        }
    }

    let present: Vec<&str> = cols
        .iter()
        .copied()
        .filter(|c| *c == "id" || obj.contains_key(*c))
        .collect();
    let mut values: Vec<SqlValue> = present
        .iter()
        .map(|c| {
            if *c == "id" {
                SqlValue::Text(id.clone())
            } else {
                json_to_sql(&obj[*c])
            }
        })
        .collect();
    let placeholders = (1..=present.len()).map(|i| format!("?{i}")).collect::<Vec<_>>().join(", ");
    let updates = present
        .iter()
        .filter(|c| **c != "id")
        .map(|c| format!("{c} = excluded.{c}"))
        .collect::<Vec<_>>()
        .join(", ");
    let sql = format!(
        "INSERT INTO {table} ({}) VALUES ({placeholders}) ON CONFLICT(id) DO UPDATE SET {updates}",
        present.join(", ")
    );
    // Make sure the trailing `updated_at` really is the incoming one.
    if let Some(pos) = present.iter().position(|c| *c == "updated_at") {
        values[pos] = SqlValue::Text(incoming_ts.to_string());
    }
    conn.execute(&sql, rusqlite::params_from_iter(values.iter()))
        .map_err(|e| format!("{table}/{id}: {e}"))?;
    Ok(true)
}

/// Applies pulled changes (in order) with Last-Write-Wins and advances the pull cursor.
#[tauri::command(rename_all = "snake_case")]
pub async fn sync_apply_remote(
    db: State<'_, Db>,
    changes: Vec<IncomingChange>,
    pulled_at: String,
) -> CmdResult<ApplyResult> {
    let mut conn = db.lock();
    // Changes may arrive child-before-parent; FK enforcement is suspended for the
    // batch (PRAGMA foreign_keys cannot change inside a transaction).
    conn.pragma_update(None, "foreign_keys", "OFF")?;
    let result = (|| -> CmdResult<ApplyResult> {
        let tx = conn.transaction()?;
        let mut res = ApplyResult {
            applied: 0,
            skipped: 0,
            errors: vec![],
        };
        for change in &changes {
            match apply_one(&tx, change) {
                Ok(true) => res.applied += 1,
                Ok(false) => res.skipped += 1,
                Err(e) => {
                    log::warn!("sync: skipping change: {e}");
                    res.skipped += 1;
                    res.errors.push(e);
                }
            }
        }
        tx.execute(
            "UPDATE sync_metadata SET last_pulled_at = ?2, last_synced_at = ?3 WHERE client_id = ?1",
            params![db.client_id, pulled_at, now_iso()],
        )?;
        tx.commit()?;
        Ok(res)
    })();
    conn.pragma_update(None, "foreign_keys", "ON")?;
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lww_compares_mixed_precision() {
        assert!(is_newer("2026-01-01T00:00:00.500Z", "2026-01-01T00:00:00Z"));
        assert!(!is_newer("2026-01-01T00:00:00Z", "2026-01-01T00:00:00.500Z"));
        assert!(!is_newer("2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z"));
    }

    #[test]
    fn apply_upserts_and_respects_lww() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(include_str!("../migrations/001_core_tables.sql")).unwrap();
        conn.execute_batch(include_str!("../migrations/002_links_milestones_sync_cursors.sql")).unwrap();
        conn.execute_batch(include_str!("../migrations/003_recurring_blocks.sql")).unwrap();
        let mk = |title: &str, ts: &str| IncomingChange {
            entity: "goals".into(),
            entity_id: "g1".into(),
            operation: "UPDATE".into(),
            payload: serde_json::json!({
                "id": "g1", "title": title, "category": "general", "target_weekly_hours": 2.0,
                "status": "active", "created_at": "2026-01-01T00:00:00Z", "updated_at": ts, "deleted_at": null
            }),
        };
        assert_eq!(apply_one(&conn, &mk("v1", "2026-01-01T00:00:01.000Z")), Ok(true));
        assert_eq!(apply_one(&conn, &mk("old", "2026-01-01T00:00:00.500Z")), Ok(false));
        assert_eq!(apply_one(&conn, &mk("v2", "2026-01-01T00:00:02.000Z")), Ok(true));
        let title: String = conn.query_row("SELECT title FROM goals WHERE id='g1'", [], |r| r.get(0)).unwrap();
        assert_eq!(title, "v2");
        let logged: i64 = conn.query_row("SELECT COUNT(*) FROM changes_log", [], |r| r.get(0)).unwrap();
        assert_eq!(logged, 0, "remote applies must not be re-logged");
    }
}
