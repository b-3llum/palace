//! SQLite access layer: connection state, migrations, change logging, shared helpers.

use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Serialize, Serializer};

/// Ordered list of migrations. `PRAGMA user_version` records the last applied one.
const MIGRATIONS: &[(i64, &str)] = &[
    (1, include_str!("../migrations/001_core_tables.sql")),
    (2, include_str!("../migrations/002_links_milestones_sync_cursors.sql")),
    (3, include_str!("../migrations/003_recurring_blocks.sql")),
    (4, include_str!("../migrations/004_tags_notes_overnight.sql")),
];

/// Every migration, in order (tests build in-memory databases from this).
#[cfg(test)]
pub fn all_migrations_sql() -> impl Iterator<Item = &'static str> {
    MIGRATIONS.iter().map(|(_, sql)| *sql)
}

/// Error type returned by every command. Serializes to a plain string for the frontend.
#[derive(Debug)]
pub struct AppError(pub String);

impl<E: std::fmt::Display> From<E> for AppError {
    fn from(e: E) -> Self {
        AppError(e.to_string())
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.0)
    }
}

pub type CmdResult<T> = Result<T, AppError>;

pub fn err<T>(msg: impl Into<String>) -> CmdResult<T> {
    Err(AppError(msg.into()))
}

/// Managed Tauri state holding the single SQLite connection.
pub struct Db {
    conn: Mutex<Connection>,
    pub client_id: String,
}

impl Db {
    pub fn open(path: &Path) -> CmdResult<Self> {
        let mut conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        run_migrations(&mut conn)?;
        let client_id = ensure_client_id(&conn)?;
        Ok(Db {
            conn: Mutex::new(conn),
            client_id,
        })
    }

    pub fn lock(&self) -> MutexGuard<'_, Connection> {
        // A poisoned mutex only means a previous command panicked mid-operation;
        // SQLite itself rolled back any open transaction, so the connection is usable.
        self.conn.lock().unwrap_or_else(|p| p.into_inner())
    }
}

fn run_migrations(conn: &mut Connection) -> CmdResult<()> {
    let current: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if !MIGRATIONS.iter().any(|(v, _)| *v > current) {
        return Ok(());
    }
    // Table rebuilds (004) drop a table other tables reference; SQLite's documented
    // procedure is to suspend FK enforcement (outside any transaction) meanwhile.
    conn.pragma_update(None, "foreign_keys", "OFF")?;
    let result = (|| -> CmdResult<()> {
        for (version, sql) in MIGRATIONS {
            if *version > current {
                let tx = conn.transaction()?;
                tx.execute_batch(sql)
                    .map_err(|e| AppError(format!("migration {version} failed: {e}")))?;
                tx.pragma_update(None, "user_version", version)?;
                tx.commit()?;
                log::info!("applied migration {version}");
            }
        }
        Ok(())
    })();
    conn.pragma_update(None, "foreign_keys", "ON")?;
    // Sync applies batches with FKs off, so dangling references can predate this run;
    // report them rather than refusing to open the database.
    let dangling: i64 = conn
        .prepare("PRAGMA foreign_key_check")?
        .query_map([], |_| Ok(()))?
        .count() as i64;
    if dangling > 0 {
        log::warn!("{dangling} rows reference missing parents (foreign_key_check)");
    }
    result
}

fn ensure_client_id(conn: &Connection) -> CmdResult<String> {
    let existing: Option<String> = conn
        .query_row("SELECT client_id FROM sync_metadata LIMIT 1", [], |r| r.get(0))
        .optional()?;
    if let Some(id) = existing {
        return Ok(id);
    }
    let id = new_id();
    conn.execute(
        "INSERT INTO sync_metadata (client_id, last_synced_at) VALUES (?1, NULL)",
        params![id],
    )?;
    Ok(id)
}

/// ISO 8601 UTC timestamp with millisecond precision, e.g. `2026-12-02T05:35:00.123Z`.
pub fn now_iso() -> String {
    chrono::Utc::now()
        .format("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string()
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

#[derive(Clone, Copy)]
pub enum Op {
    Insert,
    Update,
    Delete,
}

impl Op {
    fn as_str(self) -> &'static str {
        match self {
            Op::Insert => "INSERT",
            Op::Update => "UPDATE",
            Op::Delete => "DELETE",
        }
    }
}

/// Append a row snapshot to `changes_log`. Must be called inside the same
/// transaction as the mutation it describes.
pub fn log_change<T: Serialize>(
    tx: &Transaction<'_>,
    client_id: &str,
    entity: &str,
    entity_id: &str,
    op: Op,
    row: &T,
) -> CmdResult<()> {
    let payload = serde_json::to_string(row)?;
    tx.execute(
        "INSERT INTO changes_log (entity, entity_id, operation, payload, client_id, timestamp)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![entity, entity_id, op.as_str(), payload, client_id, now_iso()],
    )?;
    Ok(())
}

// ---------- validation helpers ----------

pub fn validate_date(d: &str) -> CmdResult<()> {
    chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d")
        .map(|_| ())
        .map_err(|_| AppError(format!("invalid date '{d}', expected YYYY-MM-DD")))
}

pub fn validate_time(t: &str) -> CmdResult<()> {
    let ok = t.len() == 5
        && chrono::NaiveTime::parse_from_str(t, "%H:%M").is_ok();
    if ok {
        Ok(())
    } else {
        err(format!("invalid time '{t}', expected HH:MM (24h)"))
    }
}

/// "HH:MM" -> minutes since midnight. Assumes the input was validated.
pub fn time_to_minutes(t: &str) -> i64 {
    let mut it = t.split(':');
    let h: i64 = it.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let m: i64 = it.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    h * 60 + m
}

pub const DAY_MINUTES: i64 = 24 * 60;

/// Length of a block in minutes. `end <= start` means it ends the next day
/// (23:00–02:00 = 180); equal times are rejected by validation.
pub fn block_minutes(start: &str, end: &str) -> i64 {
    let (s, e) = (time_to_minutes(start), time_to_minutes(end));
    if e > s {
        e - s
    } else {
        DAY_MINUTES - s + e
    }
}

pub fn minutes_to_time(m: i64) -> String {
    let m = m.clamp(0, 23 * 60 + 59);
    format!("{:02}:{:02}", m / 60, m % 60)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A database created by v0.3.0 (migrations 1–3, with data and links) upgrades
    /// to 004 without losing rows, and the rebuilt table accepts overnight blocks.
    #[test]
    fn upgrade_from_v3_keeps_data_and_allows_overnight() {
        let path = std::env::temp_dir().join(format!("palace-mig-{}.db", new_id()));
        {
            let conn = Connection::open(&path).unwrap();
            conn.pragma_update(None, "foreign_keys", "ON").unwrap();
            for (v, sql) in MIGRATIONS.iter().filter(|(v, _)| *v <= 3) {
                conn.execute_batch(sql).unwrap();
                conn.pragma_update(None, "user_version", v).unwrap();
            }
            conn.execute_batch(
                "INSERT INTO goals (id, title) VALUES ('g', 'Rust');
                 INSERT INTO block_templates (id, task_name, start_time, end_time, recurrence) VALUES ('t','S','09:00','09:15','daily');
                 INSERT INTO schedule_blocks (id, date, start_time, end_time, goal_id, task_name, template_id)
                   VALUES ('b', '2026-12-02', '09:00', '10:00', 'g', 'Read', 't');
                 INSERT INTO block_links (id, block_id, label, action_type, target_uri) VALUES ('l','b','x','uri','https://x');",
            )
            .unwrap();
            assert!(conn
                .execute("INSERT INTO schedule_blocks (id, date, start_time, end_time, task_name) VALUES ('o','2026-12-02','23:00','01:00','late')", [])
                .is_err(), "v3 rejects overnight");
        }
        let db = Db::open(&path).unwrap();
        let conn = db.lock();
        let v: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap();
        assert_eq!(v, 4);
        let (goal, tpl): (String, String) = conn
            .query_row("SELECT goal_id, template_id FROM schedule_blocks WHERE id='b'", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!((goal.as_str(), tpl.as_str()), ("g", "t"));
        conn.execute("INSERT INTO schedule_blocks (id, date, start_time, end_time, task_name) VALUES ('o','2026-12-02','23:00','01:00','late')", [])
            .unwrap();
        assert!(conn
            .execute("INSERT INTO schedule_blocks (id, date, start_time, end_time, task_name) VALUES ('e','2026-12-02','09:00','09:00','x')", [])
            .is_err());
        // FKs are back on and still point at the rebuilt table.
        assert!(conn
            .execute("INSERT INTO block_links (id, block_id, label, action_type, target_uri) VALUES ('l2','nope','x','uri','u')", [])
            .is_err());
        conn.execute("INSERT INTO block_tags (id, block_id, tag) VALUES ('b#x','b','x')", []).unwrap();
        let notes: String = conn.query_row("SELECT notes FROM goals WHERE id='g'", [], |r| r.get(0)).unwrap();
        assert_eq!(notes, "");
        drop(conn);
        drop(db);
        for ext in ["", "-wal", "-shm"] {
            std::fs::remove_file(format!("{}{ext}", path.display())).ok();
        }
    }
}
