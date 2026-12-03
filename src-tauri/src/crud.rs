//! CRUD + query commands for goals, milestones, schedule blocks and block links.
//!
//! Every mutation runs in a transaction that also appends the full post-mutation
//! row to `changes_log`. Deletes are soft (they set `deleted_at`) so that they
//! replicate through sync like any other update.

use rusqlite::{params, Connection, OptionalExtension, Row, Transaction};
use tauri::State;

use crate::db::{
    block_minutes, err, log_change, new_id, now_iso, time_to_minutes, validate_date, validate_time,
    CmdResult, Db, Op, DAY_MINUTES,
};
use crate::models::*;

const GOAL_STATUSES: &[&str] = &["active", "paused", "completed", "archived"];
const LINK_TYPES: &[&str] = &["uri", "shell", "obsidian"];

pub(crate) fn fetch<T>(
    conn: &Connection,
    table: &str,
    cols: &str,
    id: &str,
    map: fn(&Row) -> rusqlite::Result<T>,
) -> CmdResult<T> {
    let sql = format!("SELECT {cols} FROM {table} WHERE id = ?1");
    match conn.query_row(&sql, params![id], map).optional()? {
        Some(v) => Ok(v),
        None => err(format!("{table} row '{id}' not found")),
    }
}

pub(crate) fn fetch_live<T>(
    conn: &Connection,
    table: &str,
    cols: &str,
    id: &str,
    map: fn(&Row) -> rusqlite::Result<T>,
) -> CmdResult<T> {
    let sql = format!("SELECT {cols} FROM {table} WHERE id = ?1 AND deleted_at IS NULL");
    match conn.query_row(&sql, params![id], map).optional()? {
        Some(v) => Ok(v),
        None => err(format!("{table} row '{id}' not found or deleted")),
    }
}

pub(crate) fn query_all<T, P: rusqlite::Params>(
    conn: &Connection,
    sql: &str,
    p: P,
    map: fn(&Row) -> rusqlite::Result<T>,
) -> CmdResult<Vec<T>> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map(p, map)?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub(crate) fn non_empty(field: &str, v: &str) -> CmdResult<()> {
    if v.trim().is_empty() {
        err(format!("{field} must not be empty"))
    } else {
        Ok(())
    }
}

// =====================================================================
// Goals
// =====================================================================

pub(crate) fn validate_goal(g: &Goal) -> CmdResult<()> {
    non_empty("title", &g.title)?;
    non_empty("category", &g.category)?;
    if !GOAL_STATUSES.contains(&g.status.as_str()) {
        return err(format!("invalid goal status '{}'", g.status));
    }
    if g.target_weekly_hours < 0.0 {
        return err("target_weekly_hours must be >= 0");
    }
    Ok(())
}

pub(crate) fn insert_goal(tx: &Connection, g: &Goal) -> CmdResult<()> {
    tx.execute(
        "INSERT INTO goals (id, title, category, target_weekly_hours, status, created_at, updated_at,
           deleted_at, notes, snapshot)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            g.id, g.title, g.category, g.target_weekly_hours, g.status, g.created_at, g.updated_at,
            g.deleted_at, g.notes, g.snapshot_json()
        ],
    )?;
    Ok(())
}

/// Stats for a goal as of now: every live block linked to it, and its milestones.
pub(crate) fn compute_goal_snapshot(conn: &Connection, goal_id: &str, status: &str) -> CmdResult<GoalSnapshot> {
    let mut stmt = conn.prepare(
        "SELECT date, start_time, end_time, completed FROM schedule_blocks
         WHERE goal_id = ?1 AND deleted_at IS NULL ORDER BY date",
    )?;
    let blocks: Vec<(String, String, String, bool)> = stmt
        .query_map(params![goal_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get::<_, i64>(3)? != 0)))?
        .collect::<Result<_, _>>()?;
    let minutes: i64 = blocks.iter().map(|b| block_minutes(&b.1, &b.2)).sum();
    let completed = blocks.iter().filter(|b| b.3).count() as i64;
    let total = blocks.len() as i64;
    let (milestones_completed, milestones_total): (i64, i64) = conn.query_row(
        "SELECT COALESCE(SUM(completed), 0), COUNT(*) FROM milestones WHERE goal_id = ?1 AND deleted_at IS NULL",
        params![goal_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(GoalSnapshot {
        total_hours: (minutes as f64 / 60.0 * 100.0).round() / 100.0,
        completed_blocks: completed,
        total_blocks: total,
        completion_rate: if total > 0 { completed as f64 / total as f64 } else { 0.0 },
        first_block_date: blocks.first().map(|b| b.0.clone()),
        last_block_date: blocks.last().map(|b| b.0.clone()),
        milestones_completed,
        milestones_total,
        status: status.to_string(),
        computed_at: now_iso(),
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn create_goal(db: State<'_, Db>, goal: NewGoal) -> CmdResult<Goal> {
    let now = now_iso();
    let g = Goal {
        id: goal.id.unwrap_or_else(new_id),
        title: goal.title.trim().to_string(),
        category: goal
            .category
            .map(|c| c.trim().to_string())
            .filter(|c| !c.is_empty())
            .unwrap_or_else(|| "general".into()),
        target_weekly_hours: goal.target_weekly_hours.unwrap_or(0.0),
        status: goal.status.unwrap_or_else(|| "active".into()),
        created_at: now.clone(),
        updated_at: now,
        deleted_at: None,
        notes: goal.notes.unwrap_or_default(),
        snapshot: None,
    };
    validate_goal(&g)?;
    let mut conn = db.lock();
    let tx = conn.transaction()?;
    insert_goal(&tx, &g)?;
    log_change(&tx, &db.client_id, "goals", &g.id, Op::Insert, &g)?;
    tx.commit()?;
    Ok(g)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_goal(db: State<'_, Db>, id: String, patch: GoalPatch) -> CmdResult<Goal> {
    let mut conn = db.lock();
    let tx = conn.transaction()?;
    let mut g = fetch_live(&tx, "goals", GOAL_COLS, &id, Goal::from_row)?;
    if let Some(v) = patch.title {
        g.title = v.trim().to_string();
    }
    if let Some(v) = patch.category {
        g.category = v.trim().to_string();
    }
    if let Some(v) = patch.target_weekly_hours {
        g.target_weekly_hours = v;
    }
    let old_status = g.status.clone();
    if let Some(v) = patch.status {
        g.status = v;
    }
    if let Some(v) = patch.notes {
        g.notes = v;
    }
    g.updated_at = now_iso();
    validate_goal(&g)?;
    // Freeze the goal's stats the moment it is completed or archived.
    if g.status != old_status && (g.status == "completed" || g.status == "archived") {
        g.snapshot = Some(compute_goal_snapshot(&tx, &g.id, &g.status)?);
    }
    tx.execute(
        "UPDATE goals SET title=?2, category=?3, target_weekly_hours=?4, status=?5, updated_at=?6,
           notes=?7, snapshot=?8 WHERE id=?1",
        params![
            g.id, g.title, g.category, g.target_weekly_hours, g.status, g.updated_at, g.notes,
            g.snapshot_json()
        ],
    )?;
    log_change(&tx, &db.client_id, "goals", &g.id, Op::Update, &g)?;
    tx.commit()?;
    Ok(g)
}

/// Soft-deletes the goal and cascades the soft-delete to its milestones.
/// Schedule blocks are history and are kept (they still reference the goal row).
#[tauri::command(rename_all = "snake_case")]
pub async fn delete_goal(db: State<'_, Db>, id: String) -> CmdResult<()> {
    let mut conn = db.lock();
    let tx = conn.transaction()?;
    let mut g = fetch_live(&tx, "goals", GOAL_COLS, &id, Goal::from_row)?;
    let now = now_iso();
    g.deleted_at = Some(now.clone());
    g.updated_at = now.clone();
    tx.execute(
        "UPDATE goals SET deleted_at=?2, updated_at=?2 WHERE id=?1",
        params![id, now],
    )?;
    log_change(&tx, &db.client_id, "goals", &id, Op::Delete, &g)?;

    let children = query_all(
        &tx,
        &format!("SELECT {MILESTONE_COLS} FROM milestones WHERE goal_id=?1 AND deleted_at IS NULL"),
        params![id],
        Milestone::from_row,
    )?;
    for mut m in children {
        m.deleted_at = Some(now.clone());
        m.updated_at = now.clone();
        tx.execute(
            "UPDATE milestones SET deleted_at=?2, updated_at=?2 WHERE id=?1",
            params![m.id, now],
        )?;
        log_change(&tx, &db.client_id, "milestones", &m.id, Op::Delete, &m)?;
    }
    tx.commit()?;
    Ok(())
}

/// Lists non-deleted goals, optionally filtered by status.
#[tauri::command(rename_all = "snake_case")]
pub async fn list_goals(db: State<'_, Db>, status: Option<String>) -> CmdResult<Vec<Goal>> {
    let conn = db.lock();
    match status {
        Some(s) => query_all(
            &conn,
            &format!("SELECT {GOAL_COLS} FROM goals WHERE deleted_at IS NULL AND status=?1 ORDER BY category, created_at"),
            params![s],
            Goal::from_row,
        ),
        None => query_all(
            &conn,
            &format!("SELECT {GOAL_COLS} FROM goals WHERE deleted_at IS NULL ORDER BY category, created_at"),
            [],
            Goal::from_row,
        ),
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_goal(db: State<'_, Db>, id: String) -> CmdResult<Goal> {
    let conn = db.lock();
    fetch(&conn, "goals", GOAL_COLS, &id, Goal::from_row)
}

// =====================================================================
// Milestones
// =====================================================================

#[tauri::command(rename_all = "snake_case")]
pub async fn create_milestone(db: State<'_, Db>, milestone: NewMilestone) -> CmdResult<Milestone> {
    non_empty("title", &milestone.title)?;
    let mut conn = db.lock();
    let tx = conn.transaction()?;
    fetch_live(&tx, "goals", GOAL_COLS, &milestone.goal_id, Goal::from_row)?;
    let sort_order = match milestone.sort_order {
        Some(s) => s,
        None => tx.query_row(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM milestones WHERE goal_id=?1 AND deleted_at IS NULL",
            params![milestone.goal_id],
            |r| r.get(0),
        )?,
    };
    let now = now_iso();
    let m = Milestone {
        id: milestone.id.unwrap_or_else(new_id),
        goal_id: milestone.goal_id,
        title: milestone.title.trim().to_string(),
        completed: milestone.completed.unwrap_or(false),
        sort_order,
        created_at: now.clone(),
        updated_at: now,
        deleted_at: None,
    };
    tx.execute(
        "INSERT INTO milestones (id, goal_id, title, completed, sort_order, created_at, updated_at, deleted_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL)",
        params![m.id, m.goal_id, m.title, m.completed as i64, m.sort_order, m.created_at, m.updated_at],
    )?;
    log_change(&tx, &db.client_id, "milestones", &m.id, Op::Insert, &m)?;
    tx.commit()?;
    Ok(m)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_milestone(
    db: State<'_, Db>,
    id: String,
    patch: MilestonePatch,
) -> CmdResult<Milestone> {
    let mut conn = db.lock();
    let tx = conn.transaction()?;
    let mut m = fetch_live(&tx, "milestones", MILESTONE_COLS, &id, Milestone::from_row)?;
    if let Some(v) = patch.goal_id {
        fetch_live(&tx, "goals", GOAL_COLS, &v, Goal::from_row)?;
        m.goal_id = v;
    }
    if let Some(v) = patch.title {
        non_empty("title", &v)?;
        m.title = v.trim().to_string();
    }
    if let Some(v) = patch.completed {
        m.completed = v;
    }
    if let Some(v) = patch.sort_order {
        m.sort_order = v;
    }
    m.updated_at = now_iso();
    tx.execute(
        "UPDATE milestones SET goal_id=?2, title=?3, completed=?4, sort_order=?5, updated_at=?6 WHERE id=?1",
        params![m.id, m.goal_id, m.title, m.completed as i64, m.sort_order, m.updated_at],
    )?;
    log_change(&tx, &db.client_id, "milestones", &m.id, Op::Update, &m)?;
    tx.commit()?;
    Ok(m)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn delete_milestone(db: State<'_, Db>, id: String) -> CmdResult<()> {
    let mut conn = db.lock();
    let tx = conn.transaction()?;
    let mut m = fetch_live(&tx, "milestones", MILESTONE_COLS, &id, Milestone::from_row)?;
    let now = now_iso();
    m.deleted_at = Some(now.clone());
    m.updated_at = now.clone();
    tx.execute(
        "UPDATE milestones SET deleted_at=?2, updated_at=?2 WHERE id=?1",
        params![id, now],
    )?;
    log_change(&tx, &db.client_id, "milestones", &id, Op::Delete, &m)?;
    tx.commit()?;
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_milestones(db: State<'_, Db>) -> CmdResult<Vec<Milestone>> {
    let conn = db.lock();
    query_all(
        &conn,
        &format!("SELECT {MILESTONE_COLS} FROM milestones WHERE deleted_at IS NULL ORDER BY goal_id, sort_order, created_at"),
        [],
        Milestone::from_row,
    )
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_milestone(db: State<'_, Db>, id: String) -> CmdResult<Milestone> {
    let conn = db.lock();
    fetch(&conn, "milestones", MILESTONE_COLS, &id, Milestone::from_row)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_milestones_for_goal(db: State<'_, Db>, goal_id: String) -> CmdResult<Vec<Milestone>> {
    let conn = db.lock();
    query_all(
        &conn,
        &format!("SELECT {MILESTONE_COLS} FROM milestones WHERE goal_id=?1 AND deleted_at IS NULL ORDER BY sort_order, created_at"),
        params![goal_id],
        Milestone::from_row,
    )
}

/// Incomplete milestones of non-deleted goals that are not tied to any
/// (non-deleted) schedule block on `date`.
#[tauri::command(rename_all = "snake_case")]
pub async fn get_unscheduled_milestones(db: State<'_, Db>, date: String) -> CmdResult<Vec<Milestone>> {
    validate_date(&date)?;
    let conn = db.lock();
    let cols = MILESTONE_COLS
        .split(", ")
        .map(|c| format!("m.{c}"))
        .collect::<Vec<_>>()
        .join(", ");
    query_all(
        &conn,
        &format!(
            "SELECT {cols} FROM milestones m
             JOIN goals g ON g.id = m.goal_id AND g.deleted_at IS NULL
             WHERE m.deleted_at IS NULL AND m.completed = 0
               AND NOT EXISTS (
                 SELECT 1 FROM schedule_blocks b
                 WHERE b.milestone_id = m.id AND b.date = ?1 AND b.deleted_at IS NULL
               )
             ORDER BY m.goal_id, m.sort_order, m.created_at"
        ),
        params![date],
        Milestone::from_row,
    )
}

// =====================================================================
// Schedule blocks
// =====================================================================

pub(crate) fn validate_block(conn: &Connection, b: &ScheduleBlock) -> CmdResult<()> {
    validate_date(&b.date)?;
    validate_time(&b.start_time)?;
    validate_time(&b.end_time)?;
    if b.start_time == b.end_time {
        return err(format!("start_time and end_time are both {}", b.start_time));
    }
    non_empty("task_name", &b.task_name)?;
    if let Some(gid) = &b.goal_id {
        fetch(conn, "goals", GOAL_COLS, gid, Goal::from_row)?;
    }
    if let Some(mid) = &b.milestone_id {
        fetch(conn, "milestones", MILESTONE_COLS, mid, Milestone::from_row)?;
    }
    if let Some(tid) = &b.template_id {
        fetch(conn, "block_templates", TEMPLATE_COLS, tid, BlockTemplate::from_row)?;
    }
    Ok(())
}

/// [start, end) of a block in minutes from midnight of `base` (overnight blocks run past 1440).
fn span_from(base: chrono::NaiveDate, date: &str, start: &str, end: &str) -> Option<(i64, i64)> {
    let d = chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").ok()?;
    let s = (d - base).num_days() * DAY_MINUTES + time_to_minutes(start);
    Some((s, s + block_minutes(start, end)))
}

/// Task names of other live blocks whose time range overlaps `b`, including
/// overnight blocks from the previous day and, when `b` runs past midnight,
/// blocks early on the next day.
pub(crate) fn overlapping_tasks(conn: &Connection, b: &ScheduleBlock) -> CmdResult<Vec<String>> {
    let Ok(base) = chrono::NaiveDate::parse_from_str(&b.date, "%Y-%m-%d") else {
        return Ok(vec![]);
    };
    let Some((s0, e0)) = span_from(base, &b.date, &b.start_time, &b.end_time) else {
        return Ok(vec![]);
    };
    let fmt = |d: Option<chrono::NaiveDate>| d.map(|d| d.format("%Y-%m-%d").to_string()).unwrap_or_default();
    let mut stmt = conn.prepare(
        "SELECT date, start_time, end_time, task_name FROM schedule_blocks
         WHERE date >= ?1 AND date <= ?2 AND id != ?3 AND deleted_at IS NULL
         ORDER BY date, start_time",
    )?;
    let rows: Vec<(String, String, String, String)> = stmt
        .query_map(params![fmt(base.pred_opt()), fmt(base.succ_opt()), b.id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })?
        .collect::<Result<_, _>>()?;
    Ok(rows
        .into_iter()
        .filter(|(d, s, e, _)| span_from(base, d, s, e).is_some_and(|(s1, e1)| s1 < e0 && e1 > s0))
        .map(|r| r.3)
        .collect())
}

fn overlap_warning(names: Vec<String>) -> Option<String> {
    if names.is_empty() {
        return None;
    }
    const SHOWN: usize = 3;
    let mut text = names.iter().take(SHOWN).cloned().collect::<Vec<_>>().join(", ");
    if names.len() > SHOWN {
        text.push_str(&format!(" +{} more", names.len() - SHOWN));
    }
    Some(format!("Overlaps with: {text}"))
}

pub(crate) fn insert_block(tx: &Connection, b: &ScheduleBlock) -> CmdResult<()> {
    tx.execute(
        "INSERT INTO schedule_blocks (id, date, start_time, end_time, goal_id, milestone_id, task_name,
           completed, reflection_notes, created_at, updated_at, deleted_at, template_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        params![
            b.id, b.date, b.start_time, b.end_time, b.goal_id, b.milestone_id, b.task_name,
            b.completed as i64, b.reflection_notes, b.created_at, b.updated_at, b.deleted_at,
            b.template_id
        ],
    )?;
    Ok(())
}

/// Creates the block even if it overlaps others; the overlap comes back as `warning`.
#[tauri::command(rename_all = "snake_case")]
pub async fn create_block(db: State<'_, Db>, block: NewBlock) -> CmdResult<BlockMutation> {
    let mut conn = db.lock();
    let tx = conn.transaction()?;
    let now = now_iso();
    let b = ScheduleBlock {
        id: block.id.unwrap_or_else(new_id),
        date: block.date,
        start_time: block.start_time,
        end_time: block.end_time,
        goal_id: block.goal_id.filter(|s| !s.is_empty()),
        milestone_id: block.milestone_id.filter(|s| !s.is_empty()),
        task_name: block.task_name.trim().to_string(),
        completed: block.completed.unwrap_or(false),
        reflection_notes: block.reflection_notes,
        created_at: now.clone(),
        updated_at: now,
        deleted_at: None,
        template_id: block.template_id.filter(|s| !s.is_empty()),
        tags: Vec::new(),
    };
    validate_block(&tx, &b)?;
    let warning = overlap_warning(overlapping_tasks(&tx, &b)?);
    insert_block(&tx, &b)?;
    log_change(&tx, &db.client_id, "schedule_blocks", &b.id, Op::Insert, &b)?;
    tx.commit()?;
    Ok(BlockMutation { block: b, warning })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_block(
    db: State<'_, Db>,
    id: String,
    patch: BlockPatch,
) -> CmdResult<BlockMutation> {
    let mut conn = db.lock();
    let tx = conn.transaction()?;
    let mut b = fetch_live(&tx, "schedule_blocks", BLOCK_COLS, &id, ScheduleBlock::from_row)?;
    let before = (b.date.clone(), b.start_time.clone(), b.end_time.clone());
    if let Some(v) = patch.date {
        b.date = v;
    }
    if let Some(v) = patch.start_time {
        b.start_time = v;
    }
    if let Some(v) = patch.end_time {
        b.end_time = v;
    }
    if let Some(v) = patch.goal_id {
        b.goal_id = v.filter(|s| !s.is_empty());
    }
    if let Some(v) = patch.milestone_id {
        b.milestone_id = v.filter(|s| !s.is_empty());
    }
    if let Some(v) = patch.task_name {
        b.task_name = v.trim().to_string();
    }
    if let Some(v) = patch.completed {
        b.completed = v;
    }
    if let Some(v) = patch.reflection_notes {
        b.reflection_notes = v;
    }
    if let Some(v) = patch.template_id {
        b.template_id = v.filter(|s| !s.is_empty());
    }
    b.updated_at = now_iso();
    validate_block(&tx, &b)?;
    // Only warn when the block was moved/resized, not on every rename or tick.
    let moved = before != (b.date.clone(), b.start_time.clone(), b.end_time.clone());
    let warning = if moved {
        overlap_warning(overlapping_tasks(&tx, &b)?)
    } else {
        None
    };
    tx.execute(
        "UPDATE schedule_blocks SET date=?2, start_time=?3, end_time=?4, goal_id=?5, milestone_id=?6,
           task_name=?7, completed=?8, reflection_notes=?9, updated_at=?10, template_id=?11 WHERE id=?1",
        params![
            b.id, b.date, b.start_time, b.end_time, b.goal_id, b.milestone_id, b.task_name,
            b.completed as i64, b.reflection_notes, b.updated_at, b.template_id
        ],
    )?;
    log_change(&tx, &db.client_id, "schedule_blocks", &b.id, Op::Update, &b)?;
    tx.commit()?;
    b.tags = tags_for_block(&conn, &b.id)?;
    Ok(BlockMutation { block: b, warning })
}

/// Soft-deletes the block and its links.
#[tauri::command(rename_all = "snake_case")]
pub async fn delete_block(db: State<'_, Db>, id: String) -> CmdResult<()> {
    let mut conn = db.lock();
    let tx = conn.transaction()?;
    let mut b = fetch_live(&tx, "schedule_blocks", BLOCK_COLS, &id, ScheduleBlock::from_row)?;
    let now = now_iso();
    b.deleted_at = Some(now.clone());
    b.updated_at = now.clone();
    tx.execute(
        "UPDATE schedule_blocks SET deleted_at=?2, updated_at=?2 WHERE id=?1",
        params![id, now],
    )?;
    log_change(&tx, &db.client_id, "schedule_blocks", &id, Op::Delete, &b)?;

    let links = query_all(
        &tx,
        &format!("SELECT {LINK_COLS} FROM block_links WHERE block_id=?1 AND deleted_at IS NULL"),
        params![id],
        BlockLink::from_row,
    )?;
    for mut l in links {
        l.deleted_at = Some(now.clone());
        l.updated_at = now.clone();
        tx.execute(
            "UPDATE block_links SET deleted_at=?2, updated_at=?2 WHERE id=?1",
            params![l.id, now],
        )?;
        log_change(&tx, &db.client_id, "block_links", &l.id, Op::Delete, &l)?;
    }
    let tags = query_all(
        &tx,
        &format!("SELECT {TAG_COLS} FROM block_tags WHERE block_id=?1 AND deleted_at IS NULL"),
        params![id],
        BlockTag::from_row,
    )?;
    for mut t in tags {
        t.deleted_at = Some(now.clone());
        t.updated_at = now.clone();
        tx.execute("UPDATE block_tags SET deleted_at=?2, updated_at=?2 WHERE id=?1", params![t.id, now])?;
        log_change(&tx, &db.client_id, "block_tags", &t.id, Op::Delete, &t)?;
    }
    tx.commit()?;
    Ok(())
}

/// Lists non-deleted blocks, optionally limited to an inclusive date range.
#[tauri::command(rename_all = "snake_case")]
pub async fn list_blocks(
    db: State<'_, Db>,
    from: Option<String>,
    to: Option<String>,
) -> CmdResult<Vec<ScheduleBlock>> {
    let conn = db.lock();
    let from = from.unwrap_or_else(|| "0000-01-01".into());
    let to = to.unwrap_or_else(|| "9999-12-31".into());
    let mut blocks = query_all(
        &conn,
        &format!(
            "SELECT {BLOCK_COLS} FROM schedule_blocks
             WHERE deleted_at IS NULL AND date >= ?1 AND date <= ?2
             ORDER BY date, start_time"
        ),
        params![from, to],
        ScheduleBlock::from_row,
    )?;
    attach_tags(&conn, &mut blocks)?;
    Ok(blocks)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_block(db: State<'_, Db>, id: String) -> CmdResult<ScheduleBlock> {
    let conn = db.lock();
    let mut b = fetch(&conn, "schedule_blocks", BLOCK_COLS, &id, ScheduleBlock::from_row)?;
    b.tags = tags_for_block(&conn, &id)?;
    Ok(b)
}

pub fn blocks_for_date(conn: &Connection, date: &str) -> CmdResult<Vec<ScheduleBlock>> {
    query_all(
        conn,
        &format!(
            "SELECT {BLOCK_COLS} FROM schedule_blocks WHERE date=?1 AND deleted_at IS NULL ORDER BY start_time"
        ),
        params![date],
        ScheduleBlock::from_row,
    )
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_blocks_for_date(db: State<'_, Db>, date: String) -> CmdResult<Vec<ScheduleBlock>> {
    validate_date(&date)?;
    let conn = db.lock();
    let mut blocks = blocks_for_date(&conn, &date)?;
    attach_tags(&conn, &mut blocks)?;
    Ok(blocks)
}

// =====================================================================
// Block links
// =====================================================================

pub(crate) fn validate_link(conn: &Connection, l: &BlockLink) -> CmdResult<()> {
    non_empty("label", &l.label)?;
    non_empty("target_uri", &l.target_uri)?;
    if !LINK_TYPES.contains(&l.action_type.as_str()) {
        return err(format!("invalid action_type '{}'", l.action_type));
    }
    fetch_live(conn, "schedule_blocks", BLOCK_COLS, &l.block_id, ScheduleBlock::from_row)?;
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn create_link(db: State<'_, Db>, link: NewLink) -> CmdResult<BlockLink> {
    let mut conn = db.lock();
    let tx = conn.transaction()?;
    let now = now_iso();
    let l = BlockLink {
        id: link.id.unwrap_or_else(new_id),
        block_id: link.block_id,
        label: link.label.trim().to_string(),
        action_type: link.action_type,
        target_uri: link.target_uri.trim().to_string(),
        created_at: Some(now.clone()),
        updated_at: now,
        deleted_at: None,
    };
    validate_link(&tx, &l)?;
    tx.execute(
        "INSERT INTO block_links (id, block_id, label, action_type, target_uri, created_at, updated_at, deleted_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL)",
        params![l.id, l.block_id, l.label, l.action_type, l.target_uri, l.created_at, l.updated_at],
    )?;
    log_change(&tx, &db.client_id, "block_links", &l.id, Op::Insert, &l)?;
    tx.commit()?;
    Ok(l)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_link(db: State<'_, Db>, id: String, patch: LinkPatch) -> CmdResult<BlockLink> {
    let mut conn = db.lock();
    let tx = conn.transaction()?;
    let mut l = fetch_live(&tx, "block_links", LINK_COLS, &id, BlockLink::from_row)?;
    if let Some(v) = patch.label {
        l.label = v.trim().to_string();
    }
    if let Some(v) = patch.action_type {
        l.action_type = v;
    }
    if let Some(v) = patch.target_uri {
        l.target_uri = v.trim().to_string();
    }
    l.updated_at = now_iso();
    validate_link(&tx, &l)?;
    tx.execute(
        "UPDATE block_links SET label=?2, action_type=?3, target_uri=?4, updated_at=?5 WHERE id=?1",
        params![l.id, l.label, l.action_type, l.target_uri, l.updated_at],
    )?;
    log_change(&tx, &db.client_id, "block_links", &l.id, Op::Update, &l)?;
    tx.commit()?;
    Ok(l)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn delete_link(db: State<'_, Db>, id: String) -> CmdResult<()> {
    let mut conn = db.lock();
    let tx = conn.transaction()?;
    let mut l = fetch_live(&tx, "block_links", LINK_COLS, &id, BlockLink::from_row)?;
    let now = now_iso();
    l.deleted_at = Some(now.clone());
    l.updated_at = now.clone();
    tx.execute(
        "UPDATE block_links SET deleted_at=?2, updated_at=?2 WHERE id=?1",
        params![id, now],
    )?;
    log_change(&tx, &db.client_id, "block_links", &id, Op::Delete, &l)?;
    tx.commit()?;
    Ok(())
}

/// Lists non-deleted links, optionally for a single block.
#[tauri::command(rename_all = "snake_case")]
pub async fn list_links(db: State<'_, Db>, block_id: Option<String>) -> CmdResult<Vec<BlockLink>> {
    let conn = db.lock();
    match block_id {
        Some(b) => query_all(
            &conn,
            &format!("SELECT {LINK_COLS} FROM block_links WHERE block_id=?1 AND deleted_at IS NULL ORDER BY created_at"),
            params![b],
            BlockLink::from_row,
        ),
        None => query_all(
            &conn,
            &format!("SELECT {LINK_COLS} FROM block_links WHERE deleted_at IS NULL ORDER BY created_at"),
            [],
            BlockLink::from_row,
        ),
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_link(db: State<'_, Db>, id: String) -> CmdResult<BlockLink> {
    let conn = db.lock();
    fetch(&conn, "block_links", LINK_COLS, &id, BlockLink::from_row)
}

/// All live links attached to live blocks on `date` (one round-trip for the matrix).
#[tauri::command(rename_all = "snake_case")]
pub async fn get_links_for_date(db: State<'_, Db>, date: String) -> CmdResult<Vec<BlockLink>> {
    validate_date(&date)?;
    let conn = db.lock();
    let cols = LINK_COLS
        .split(", ")
        .map(|c| format!("l.{c}"))
        .collect::<Vec<_>>()
        .join(", ");
    query_all(
        &conn,
        &format!(
            "SELECT {cols} FROM block_links l
             JOIN schedule_blocks b ON b.id = l.block_id AND b.deleted_at IS NULL
             WHERE b.date = ?1 AND l.deleted_at IS NULL
             ORDER BY l.created_at"
        ),
        params![date],
        BlockLink::from_row,
    )
}

// =====================================================================
// Block tags
// =====================================================================

const MAX_TAGS_PER_BLOCK: usize = 12;
const MAX_TAG_LEN: usize = 32;

/// Lowercase, no leading '#', inner whitespace collapsed to '-'. None if empty.
pub(crate) fn normalize_tag(raw: &str) -> Option<String> {
    let t = raw.trim().trim_start_matches('#').trim().to_lowercase();
    let t = t.split_whitespace().collect::<Vec<_>>().join("-");
    if t.is_empty() {
        return None;
    }
    Some(t.chars().take(MAX_TAG_LEN).collect())
}

pub(crate) fn tag_id(block_id: &str, tag: &str) -> String {
    format!("{block_id}#{tag}")
}

pub(crate) fn tags_for_block(conn: &Connection, block_id: &str) -> CmdResult<Vec<String>> {
    let mut stmt = conn.prepare_cached(
        "SELECT tag FROM block_tags WHERE block_id = ?1 AND deleted_at IS NULL ORDER BY tag",
    )?;
    let tags = stmt
        .query_map(params![block_id], |r| r.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(tags)
}

/// Fills `tags` on every block (one cached statement, one query per block).
pub(crate) fn attach_tags(conn: &Connection, blocks: &mut [ScheduleBlock]) -> CmdResult<()> {
    for b in blocks.iter_mut() {
        b.tags = tags_for_block(conn, &b.id)?;
    }
    Ok(())
}

/// Makes the block's live tags exactly `tags` (normalized), logging each row change.
/// Removed tags are soft-deleted; re-adding one revives its row.
pub(crate) fn write_tags(tx: &Transaction<'_>, client_id: &str, block_id: &str, tags: &[String]) -> CmdResult<Vec<String>> {
    let mut wanted: Vec<String> = tags.iter().filter_map(|t| normalize_tag(t)).collect();
    wanted.sort();
    wanted.dedup();
    if wanted.len() > MAX_TAGS_PER_BLOCK {
        return err(format!("a block can have at most {MAX_TAGS_PER_BLOCK} tags"));
    }
    let existing = query_all(
        tx,
        &format!("SELECT {TAG_COLS} FROM block_tags WHERE block_id = ?1"),
        params![block_id],
        BlockTag::from_row,
    )?;
    let now = now_iso();
    for mut row in existing.iter().cloned() {
        let keep = wanted.contains(&row.tag);
        if keep && row.deleted_at.is_some() {
            row.deleted_at = None;
            row.updated_at = now.clone();
            tx.execute("UPDATE block_tags SET deleted_at=NULL, updated_at=?2 WHERE id=?1", params![row.id, now])?;
            log_change(tx, client_id, "block_tags", &row.id, Op::Update, &row)?;
        } else if !keep && row.deleted_at.is_none() {
            row.deleted_at = Some(now.clone());
            row.updated_at = now.clone();
            tx.execute("UPDATE block_tags SET deleted_at=?2, updated_at=?2 WHERE id=?1", params![row.id, now])?;
            log_change(tx, client_id, "block_tags", &row.id, Op::Delete, &row)?;
        }
    }
    for tag in &wanted {
        if existing.iter().any(|r| &r.tag == tag) {
            continue;
        }
        let row = BlockTag {
            id: tag_id(block_id, tag),
            block_id: block_id.to_string(),
            tag: tag.clone(),
            created_at: now.clone(),
            updated_at: now.clone(),
            deleted_at: None,
        };
        tx.execute(
            "INSERT INTO block_tags (id, block_id, tag, created_at, updated_at, deleted_at)
             VALUES (?1, ?2, ?3, ?4, ?5, NULL)",
            params![row.id, row.block_id, row.tag, row.created_at, row.updated_at],
        )?;
        log_change(tx, client_id, "block_tags", &row.id, Op::Insert, &row)?;
    }
    Ok(wanted)
}

/// Replaces all tags of a block. Returns the stored (normalized, sorted) tags.
#[tauri::command(rename_all = "snake_case")]
pub async fn set_block_tags(db: State<'_, Db>, block_id: String, tags: Vec<String>) -> CmdResult<Vec<String>> {
    let mut conn = db.lock();
    let tx = conn.transaction()?;
    fetch_live(&tx, "schedule_blocks", BLOCK_COLS, &block_id, ScheduleBlock::from_row)?;
    let out = write_tags(&tx, &db.client_id, &block_id, &tags)?;
    tx.commit()?;
    Ok(out)
}

/// Distinct tags on live blocks, most used first.
#[tauri::command(rename_all = "snake_case")]
pub async fn list_tags(db: State<'_, Db>) -> CmdResult<Vec<String>> {
    let conn = db.lock();
    let mut stmt = conn.prepare(
        "SELECT t.tag FROM block_tags t
         JOIN schedule_blocks b ON b.id = t.block_id AND b.deleted_at IS NULL
         WHERE t.deleted_at IS NULL
         GROUP BY t.tag ORDER BY COUNT(*) DESC, t.tag",
    )?;
    let tags = stmt.query_map([], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
    Ok(tags)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_blocks_by_tag(db: State<'_, Db>, tag: String) -> CmdResult<Vec<ScheduleBlock>> {
    let Some(tag) = normalize_tag(&tag) else {
        return Ok(vec![]);
    };
    let conn = db.lock();
    let cols = BLOCK_COLS.split(", ").map(|c| format!("b.{c}")).collect::<Vec<_>>().join(", ");
    let mut blocks = query_all(
        &conn,
        &format!(
            "SELECT {cols} FROM schedule_blocks b
             JOIN block_tags t ON t.block_id = b.id AND t.deleted_at IS NULL AND t.tag = ?1
             WHERE b.deleted_at IS NULL ORDER BY b.date, b.start_time"
        ),
        params![tag],
        ScheduleBlock::from_row,
    )?;
    attach_tags(&conn, &mut blocks)?;
    Ok(blocks)
}

// =====================================================================
// Duplicate / restore
// =====================================================================

/// Copies a block to `date` (same times, goal, milestone, tags and links) as a
/// fresh, uncompleted, one-off block.
#[tauri::command(rename_all = "snake_case")]
pub async fn duplicate_block(db: State<'_, Db>, id: String, date: String) -> CmdResult<BlockMutation> {
    validate_date(&date)?;
    let mut conn = db.lock();
    let tx = conn.transaction()?;
    let src = fetch_live(&tx, "schedule_blocks", BLOCK_COLS, &id, ScheduleBlock::from_row)?;
    let now = now_iso();
    let mut b = ScheduleBlock {
        id: new_id(),
        date,
        completed: false,
        reflection_notes: None,
        created_at: now.clone(),
        updated_at: now.clone(),
        deleted_at: None,
        template_id: None,
        tags: Vec::new(),
        ..src.clone()
    };
    validate_block(&tx, &b)?;
    let warning = overlap_warning(overlapping_tasks(&tx, &b)?);
    insert_block(&tx, &b)?;
    log_change(&tx, &db.client_id, "schedule_blocks", &b.id, Op::Insert, &b)?;
    let src_tags = tags_for_block(&tx, &src.id)?;
    b.tags = write_tags(&tx, &db.client_id, &b.id, &src_tags)?;
    let links = query_all(
        &tx,
        &format!("SELECT {LINK_COLS} FROM block_links WHERE block_id=?1 AND deleted_at IS NULL ORDER BY created_at"),
        params![src.id],
        BlockLink::from_row,
    )?;
    for l in links {
        let copy = BlockLink {
            id: new_id(),
            block_id: b.id.clone(),
            created_at: Some(now.clone()),
            updated_at: now.clone(),
            deleted_at: None,
            ..l
        };
        tx.execute(
            "INSERT INTO block_links (id, block_id, label, action_type, target_uri, created_at, updated_at, deleted_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL)",
            params![copy.id, copy.block_id, copy.label, copy.action_type, copy.target_uri, copy.created_at, copy.updated_at],
        )?;
        log_change(&tx, &db.client_id, "block_links", &copy.id, Op::Insert, &copy)?;
    }
    tx.commit()?;
    Ok(BlockMutation { block: b, warning })
}

/// Clears `deleted_at` on rows of `table` matching `where_sql` (params ?1, ?2) and logs them.
fn restore_where<T: serde::Serialize>(
    tx: &Transaction<'_>,
    client_id: &str,
    table: &str,
    cols: &str,
    where_sql: &str,
    a: &str,
    b: &str,
    now: &str,
    map: fn(&Row) -> rusqlite::Result<T>,
    id_of: fn(&T) -> String,
) -> CmdResult<usize> {
    let rows = query_all(tx, &format!("SELECT {cols} FROM {table} WHERE {where_sql}"), params![a, b], map)?;
    for row in &rows {
        let id = id_of(row);
        tx.execute(
            &format!("UPDATE {table} SET deleted_at=NULL, updated_at=?2 WHERE id=?1"),
            params![id, now],
        )?;
        let fresh = fetch(tx, table, cols, &id, map)?;
        log_change(tx, client_id, table, &id, Op::Update, &fresh)?;
    }
    Ok(rows.len())
}

/// Undoes a soft delete (used by undo/redo). Children deleted in the same
/// operation come back too: a goal's milestones, a block's links and tags.
#[tauri::command(rename_all = "snake_case")]
pub async fn restore_row(db: State<'_, Db>, entity: String, id: String) -> CmdResult<()> {
    let mut conn = db.lock();
    let tx = conn.transaction()?;
    let now = now_iso();
    let cid = db.client_id.as_str();
    let deleted_at: Option<String> = match entity.as_str() {
        "goals" | "milestones" | "schedule_blocks" | "block_links" => tx
            .query_row(&format!("SELECT deleted_at FROM {entity} WHERE id=?1"), params![id], |r| r.get(0))
            .optional()?
            .ok_or_else(|| crate::db::AppError(format!("{entity} row '{id}' not found")))?,
        other => return err(format!("cannot restore '{other}'")),
    };
    let Some(when) = deleted_at else {
        return Ok(()); // already live
    };
    match entity.as_str() {
        "goals" => {
            restore_where(&tx, cid, "goals", GOAL_COLS, "id=?1 AND ?2 IS NOT NULL", &id, &when, &now, Goal::from_row, |g| g.id.clone())?;
            restore_where(&tx, cid, "milestones", MILESTONE_COLS, "goal_id=?1 AND deleted_at=?2", &id, &when, &now, Milestone::from_row, |m| m.id.clone())?;
        }
        "milestones" => {
            let m = fetch(&tx, "milestones", MILESTONE_COLS, &id, Milestone::from_row)?;
            fetch_live(&tx, "goals", GOAL_COLS, &m.goal_id, Goal::from_row)?;
            restore_where(&tx, cid, "milestones", MILESTONE_COLS, "id=?1 AND ?2 IS NOT NULL", &id, &when, &now, Milestone::from_row, |m| m.id.clone())?;
        }
        "schedule_blocks" => {
            restore_where(&tx, cid, "schedule_blocks", BLOCK_COLS, "id=?1 AND ?2 IS NOT NULL", &id, &when, &now, ScheduleBlock::from_row, |b| b.id.clone())?;
            restore_where(&tx, cid, "block_links", LINK_COLS, "block_id=?1 AND deleted_at=?2", &id, &when, &now, BlockLink::from_row, |l| l.id.clone())?;
            restore_where(&tx, cid, "block_tags", TAG_COLS, "block_id=?1 AND deleted_at=?2", &id, &when, &now, BlockTag::from_row, |t| t.id.clone())?;
        }
        _ => {
            let l = fetch(&tx, "block_links", LINK_COLS, &id, BlockLink::from_row)?;
            fetch_live(&tx, "schedule_blocks", BLOCK_COLS, &l.block_id, ScheduleBlock::from_row)?;
            restore_where(&tx, cid, "block_links", LINK_COLS, "id=?1 AND ?2 IS NOT NULL", &id, &when, &now, BlockLink::from_row, |l| l.id.clone())?;
        }
    }
    tx.commit()?;
    Ok(())
}

// =====================================================================
// Recurring block templates
// =====================================================================

const RECURRENCES: &[&str] = &["daily", "weekdays", "weekly", "custom"];
/// Upper bound for one generate_recurring_blocks call.
const MAX_GENERATE_DAYS: i64 = 366;

/// "0,2,4" -> [0, 2, 4] (Mon=0 … Sun=6), sorted and de-duplicated.
pub(crate) fn parse_days(s: Option<&str>) -> CmdResult<Vec<u32>> {
    let mut days = Vec::new();
    for part in s.unwrap_or("").split(',').map(str::trim).filter(|p| !p.is_empty()) {
        match part.parse::<u32>() {
            Ok(d) if d <= 6 => days.push(d),
            _ => return err(format!("invalid weekday '{part}' in days_of_week (expected 0-6, Mon=0)")),
        }
    }
    days.sort_unstable();
    days.dedup();
    Ok(days)
}

fn normalize_days(days: &[u32]) -> Option<String> {
    (!days.is_empty()).then(|| days.iter().map(u32::to_string).collect::<Vec<_>>().join(","))
}

/// Validates the template and canonicalizes `days_of_week` in place.
pub(crate) fn validate_template(conn: &Connection, t: &mut BlockTemplate) -> CmdResult<()> {
    non_empty("task_name", &t.task_name)?;
    validate_time(&t.start_time)?;
    validate_time(&t.end_time)?;
    if t.start_time == t.end_time {
        return err(format!("start_time and end_time are both {}", t.start_time));
    }
    if !RECURRENCES.contains(&t.recurrence.as_str()) {
        return err(format!("invalid recurrence '{}'", t.recurrence));
    }
    let days = parse_days(t.days_of_week.as_deref())?;
    match t.recurrence.as_str() {
        "custom" if days.is_empty() => return err("custom recurrence needs at least one weekday"),
        "weekly" if days.len() > 1 => return err("weekly recurrence takes a single weekday"),
        _ => {}
    }
    t.days_of_week = normalize_days(&days);
    if let Some(gid) = &t.goal_id {
        fetch(conn, "goals", GOAL_COLS, gid, Goal::from_row)?;
    }
    if let Some(mid) = &t.milestone_id {
        fetch(conn, "milestones", MILESTONE_COLS, mid, Milestone::from_row)?;
    }
    Ok(())
}

/// Local calendar date the template was created on (generation never backfills before it).
fn template_start(t: &BlockTemplate) -> Option<chrono::NaiveDate> {
    chrono::DateTime::parse_from_rfc3339(&t.created_at)
        .ok()
        .map(|d| d.with_timezone(&chrono::Local).date_naive())
}

/// Whether `t` produces an instance on `date` (ignores `active` and the start date).
pub(crate) fn template_matches(t: &BlockTemplate, date: chrono::NaiveDate) -> bool {
    use chrono::Datelike;
    let wd = date.weekday().num_days_from_monday();
    let days = parse_days(t.days_of_week.as_deref()).unwrap_or_default();
    match t.recurrence.as_str() {
        "daily" => true,
        "weekdays" => wd < 5,
        "weekly" => match days.first() {
            Some(d) => *d == wd,
            None => template_start(t).is_some_and(|s| s.weekday().num_days_from_monday() == wd),
        },
        "custom" => days.contains(&wd),
        _ => false,
    }
}

pub(crate) fn insert_template(tx: &Connection, t: &BlockTemplate) -> CmdResult<()> {
    tx.execute(
        "INSERT INTO block_templates (id, task_name, goal_id, milestone_id, start_time, end_time,
           recurrence, days_of_week, active, created_at, updated_at, deleted_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            t.id, t.task_name, t.goal_id, t.milestone_id, t.start_time, t.end_time, t.recurrence,
            t.days_of_week, t.active as i64, t.created_at, t.updated_at, t.deleted_at
        ],
    )?;
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn create_block_template(db: State<'_, Db>, template: NewTemplate) -> CmdResult<BlockTemplate> {
    let mut conn = db.lock();
    let tx = conn.transaction()?;
    let now = now_iso();
    let mut t = BlockTemplate {
        id: template.id.unwrap_or_else(new_id),
        task_name: template.task_name.trim().to_string(),
        goal_id: template.goal_id.filter(|s| !s.is_empty()),
        milestone_id: template.milestone_id.filter(|s| !s.is_empty()),
        start_time: template.start_time,
        end_time: template.end_time,
        recurrence: template.recurrence,
        days_of_week: template.days_of_week,
        active: template.active.unwrap_or(true),
        created_at: now.clone(),
        updated_at: now,
        deleted_at: None,
    };
    validate_template(&tx, &mut t)?;
    insert_template(&tx, &t)?;
    log_change(&tx, &db.client_id, "block_templates", &t.id, Op::Insert, &t)?;
    tx.commit()?;
    Ok(t)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_block_template(
    db: State<'_, Db>,
    id: String,
    patch: TemplatePatch,
) -> CmdResult<BlockTemplate> {
    let mut conn = db.lock();
    let tx = conn.transaction()?;
    let mut t = fetch_live(&tx, "block_templates", TEMPLATE_COLS, &id, BlockTemplate::from_row)?;
    if let Some(v) = patch.task_name {
        t.task_name = v.trim().to_string();
    }
    if let Some(v) = patch.goal_id {
        t.goal_id = v.filter(|s| !s.is_empty());
    }
    if let Some(v) = patch.milestone_id {
        t.milestone_id = v.filter(|s| !s.is_empty());
    }
    if let Some(v) = patch.start_time {
        t.start_time = v;
    }
    if let Some(v) = patch.end_time {
        t.end_time = v;
    }
    if let Some(v) = patch.recurrence {
        t.recurrence = v;
    }
    if let Some(v) = patch.days_of_week {
        t.days_of_week = v;
    }
    if let Some(v) = patch.active {
        t.active = v;
    }
    t.updated_at = now_iso();
    validate_template(&tx, &mut t)?;
    tx.execute(
        "UPDATE block_templates SET task_name=?2, goal_id=?3, milestone_id=?4, start_time=?5, end_time=?6,
           recurrence=?7, days_of_week=?8, active=?9, updated_at=?10 WHERE id=?1",
        params![
            t.id, t.task_name, t.goal_id, t.milestone_id, t.start_time, t.end_time, t.recurrence,
            t.days_of_week, t.active as i64, t.updated_at
        ],
    )?;
    log_change(&tx, &db.client_id, "block_templates", &t.id, Op::Update, &t)?;
    tx.commit()?;
    Ok(t)
}

/// Soft-deletes the template. Blocks already generated from it are kept.
#[tauri::command(rename_all = "snake_case")]
pub async fn delete_block_template(db: State<'_, Db>, id: String) -> CmdResult<()> {
    let mut conn = db.lock();
    let tx = conn.transaction()?;
    let mut t = fetch_live(&tx, "block_templates", TEMPLATE_COLS, &id, BlockTemplate::from_row)?;
    let now = now_iso();
    t.deleted_at = Some(now.clone());
    t.updated_at = now.clone();
    tx.execute(
        "UPDATE block_templates SET deleted_at=?2, updated_at=?2 WHERE id=?1",
        params![id, now],
    )?;
    log_change(&tx, &db.client_id, "block_templates", &id, Op::Delete, &t)?;
    tx.commit()?;
    Ok(())
}

/// Lists non-deleted templates (active and paused).
#[tauri::command(rename_all = "snake_case")]
pub async fn list_block_templates(db: State<'_, Db>) -> CmdResult<Vec<BlockTemplate>> {
    let conn = db.lock();
    query_all(
        &conn,
        &format!("SELECT {TEMPLATE_COLS} FROM block_templates WHERE deleted_at IS NULL ORDER BY start_time, created_at"),
        [],
        BlockTemplate::from_row,
    )
}

/// Creates the missing instances of every active template for dates in
/// [from, to] (inclusive) and returns the blocks it created.
///
/// A date is skipped when any block, including a soft-deleted one, already
/// carries the template's id on that date, so deleting one occurrence sticks.
/// Instance ids are deterministic (`{template_id}@{date}`) so two synced
/// devices generating the same occurrence converge on one row.
pub(crate) fn generate_instances(
    tx: &Transaction<'_>,
    client_id: &str,
    from: chrono::NaiveDate,
    to: chrono::NaiveDate,
) -> CmdResult<Vec<ScheduleBlock>> {
    let templates = query_all(
        tx,
        &format!("SELECT {TEMPLATE_COLS} FROM block_templates WHERE deleted_at IS NULL AND active = 1"),
        [],
        BlockTemplate::from_row,
    )?;
    let mut created = Vec::new();
    for t in &templates {
        let mut date = template_start(t).map_or(from, |s| s.max(from));
        while date <= to {
            if template_matches(t, date) {
                let day = date.format("%Y-%m-%d").to_string();
                let id = format!("{}@{}", t.id, day);
                let exists: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM schedule_blocks WHERE (template_id = ?1 AND date = ?2) OR id = ?3)",
                    params![t.id, day, id],
                    |r| r.get(0),
                )?;
                if !exists {
                    let now = now_iso();
                    let b = ScheduleBlock {
                        id,
                        date: day,
                        start_time: t.start_time.clone(),
                        end_time: t.end_time.clone(),
                        goal_id: t.goal_id.clone(),
                        milestone_id: t.milestone_id.clone(),
                        task_name: t.task_name.clone(),
                        completed: false,
                        reflection_notes: None,
                        created_at: now.clone(),
                        updated_at: now,
                        deleted_at: None,
                        template_id: Some(t.id.clone()),
                        tags: Vec::new(),
                    };
                    insert_block(tx, &b)?;
                    log_change(tx, client_id, "schedule_blocks", &b.id, Op::Insert, &b)?;
                    created.push(b);
                }
            }
            match date.succ_opt() {
                Some(next) => date = next,
                None => break,
            }
        }
    }
    Ok(created)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn generate_recurring_blocks(
    db: State<'_, Db>,
    from_date: String,
    to_date: String,
) -> CmdResult<Vec<ScheduleBlock>> {
    validate_date(&from_date)?;
    validate_date(&to_date)?;
    let from = chrono::NaiveDate::parse_from_str(&from_date, "%Y-%m-%d")?;
    let to = chrono::NaiveDate::parse_from_str(&to_date, "%Y-%m-%d")?;
    if to < from {
        return err("to_date must not be before from_date");
    }
    if (to - from).num_days() > MAX_GENERATE_DAYS {
        return err(format!("date range is limited to {MAX_GENERATE_DAYS} days"));
    }
    let mut conn = db.lock();
    let tx = conn.transaction()?;
    let created = generate_instances(&tx, &db.client_id, from, to)?;
    tx.commit()?;
    Ok(created)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tpl(recurrence: &str, days: Option<&str>) -> BlockTemplate {
        BlockTemplate {
            id: "t1".into(),
            task_name: "Standup".into(),
            goal_id: None,
            milestone_id: None,
            start_time: "09:00".into(),
            end_time: "09:15".into(),
            recurrence: recurrence.into(),
            days_of_week: days.map(Into::into),
            active: true,
            created_at: "2026-11-30T12:00:00.000Z".into(),
            updated_at: "2026-11-30T12:00:00.000Z".into(),
            deleted_at: None,
        }
    }

    fn d(s: &str) -> chrono::NaiveDate {
        chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap()
    }

    pub(crate) fn test_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        for sql in crate::db::all_migrations_sql() {
            conn.execute_batch(sql).unwrap();
        }
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        conn
    }

    #[test]
    fn recurrence_patterns() {
        // 2026-11-30 is a Monday, 2026-12-05 a Saturday.
        assert!(template_matches(&tpl("daily", None), d("2026-12-05")));
        assert!(template_matches(&tpl("weekdays", None), d("2026-12-04")));
        assert!(!template_matches(&tpl("weekdays", None), d("2026-12-05")));
        assert!(template_matches(&tpl("weekly", Some("2")), d("2026-12-02")));
        assert!(!template_matches(&tpl("weekly", Some("2")), d("2026-12-03")));
        assert!(template_matches(&tpl("custom", Some("0,4")), d("2026-12-04")));
        assert!(!template_matches(&tpl("custom", Some("0,4")), d("2026-12-03")));
    }

    #[test]
    fn parse_days_rejects_bad_input() {
        assert_eq!(parse_days(Some("4, 0,4")).unwrap(), vec![0, 4]);
        assert!(parse_days(Some("7")).is_err());
        assert!(parse_days(Some("x")).is_err());
        assert!(parse_days(None).unwrap().is_empty());
    }

    #[test]
    fn generation_is_idempotent_and_respects_deletes() {
        let mut conn = test_db();
        let mut t = tpl("weekdays", None);
        validate_template(&conn, &mut t).unwrap();
        insert_template(&conn, &t).unwrap();

        // Range starts well after creation so the local-timezone start date doesn't matter.
        let tx = conn.transaction().unwrap();
        let made = generate_instances(&tx, "c1", d("2026-12-07"), d("2026-12-13")).unwrap();
        tx.commit().unwrap();
        assert_eq!(made.len(), 5, "Mon–Fri only");
        assert!(made.iter().all(|b| b.template_id.as_deref() == Some("t1")));
        assert_eq!(made[0].id, "t1@2026-12-07");

        // Soft-delete one occurrence; regenerating must not bring it back or duplicate others.
        conn.execute("UPDATE schedule_blocks SET deleted_at = 'x' WHERE date = '2026-12-09'", []).unwrap();
        let tx = conn.transaction().unwrap();
        let again = generate_instances(&tx, "c1", d("2026-12-07"), d("2026-12-13")).unwrap();
        tx.commit().unwrap();
        assert!(again.is_empty());

        // Paused templates generate nothing.
        conn.execute("UPDATE block_templates SET active = 0", []).unwrap();
        let tx = conn.transaction().unwrap();
        assert!(generate_instances(&tx, "c1", d("2026-12-14"), d("2026-12-20")).unwrap().is_empty());
    }

    #[test]
    fn generation_never_backfills_before_creation() {
        let mut conn = test_db();
        let mut t = tpl("daily", None);
        validate_template(&conn, &mut t).unwrap();
        insert_template(&conn, &t).unwrap();
        let tx = conn.transaction().unwrap();
        assert!(generate_instances(&tx, "c1", d("2026-11-01"), d("2026-11-28")).unwrap().is_empty());
    }

    #[test]
    fn template_validation() {
        let conn = test_db();
        let mut t = tpl("custom", None);
        assert!(validate_template(&conn, &mut t).is_err(), "custom needs days");
        let mut t = tpl("weekly", Some("1,3"));
        assert!(validate_template(&conn, &mut t).is_err(), "weekly takes one day");
        let mut t = tpl("custom", Some("4,0, 4"));
        validate_template(&conn, &mut t).unwrap();
        assert_eq!(t.days_of_week.as_deref(), Some("0,4"));
        let mut t = tpl("hourly", None);
        assert!(validate_template(&conn, &mut t).is_err());
    }

    #[test]
    fn overlap_detection() {
        let conn = test_db();
        let mk = |id: &str, s: &str, e: &str| ScheduleBlock {
            id: id.into(),
            date: "2026-12-02".into(),
            start_time: s.into(),
            end_time: e.into(),
            goal_id: None,
            milestone_id: None,
            task_name: id.into(),
            completed: false,
            reflection_notes: None,
            created_at: "x".into(),
            updated_at: "x".into(),
            deleted_at: None,
            template_id: None,
            tags: Vec::new(),
        };
        insert_block(&conn, &mk("a", "09:00", "10:00")).unwrap();
        insert_block(&conn, &mk("b", "10:00", "11:00")).unwrap();
        // Touching edges do not overlap.
        assert!(overlapping_tasks(&conn, &mk("n", "11:00", "12:00")).unwrap().is_empty());
        assert_eq!(overlapping_tasks(&conn, &mk("n", "09:30", "10:30")).unwrap(), vec!["a", "b"]);
        // A block never overlaps itself.
        assert!(overlapping_tasks(&conn, &mk("a", "09:00", "10:00")).unwrap().is_empty());
        assert_eq!(
            overlap_warning(vec!["a".into(), "b".into(), "c".into(), "d".into()]).unwrap(),
            "Overlaps with: a, b, c +1 more"
        );
    }

    fn blk(id: &str, date: &str, s: &str, e: &str) -> ScheduleBlock {
        ScheduleBlock {
            id: id.into(),
            date: date.into(),
            start_time: s.into(),
            end_time: e.into(),
            goal_id: None,
            milestone_id: None,
            task_name: id.into(),
            completed: false,
            reflection_notes: None,
            created_at: "2026-12-01T00:00:00.000Z".into(),
            updated_at: "2026-12-01T00:00:00.000Z".into(),
            deleted_at: None,
            template_id: None,
            tags: Vec::new(),
        }
    }

    #[test]
    fn overnight_blocks_validate_and_overlap_across_midnight() {
        let conn = test_db();
        // 23:00–02:00 is allowed now; equal times are not.
        validate_block(&conn, &blk("n", "2026-12-02", "23:00", "02:00")).unwrap();
        assert!(validate_block(&conn, &blk("z", "2026-12-02", "09:00", "09:00")).is_err());
        insert_block(&conn, &blk("late", "2026-12-02", "23:00", "02:00")).unwrap();
        insert_block(&conn, &blk("early", "2026-12-03", "08:00", "09:00")).unwrap();
        // The next morning's continuation (00:00–02:00) overlaps a 01:00 block…
        assert_eq!(overlapping_tasks(&conn, &blk("x", "2026-12-03", "01:00", "01:30")).unwrap(), vec!["late"]);
        // …but not one at 02:00 or later.
        assert!(overlapping_tasks(&conn, &blk("x", "2026-12-03", "02:00", "03:00")).unwrap().is_empty());
        // A new overnight block reaches into the next day's blocks.
        assert_eq!(overlapping_tasks(&conn, &blk("y", "2026-12-02", "22:00", "08:30")).unwrap(), vec!["late", "early"]);
        assert_eq!(crate::db::block_minutes("23:00", "02:00"), 180);
        assert_eq!(crate::db::block_minutes("22:00", "00:00"), 120);
    }

    #[test]
    fn tags_normalize_soft_delete_and_revive() {
        let mut conn = test_db();
        insert_block(&conn, &blk("b1", "2026-12-02", "09:00", "10:00")).unwrap();
        let tx = conn.transaction().unwrap();
        let t = write_tags(&tx, "c", "b1", &["  Deep Work ".into(), "#rust".into(), "rust".into(), "".into()]).unwrap();
        assert_eq!(t, vec!["deep-work", "rust"]);
        assert_eq!(write_tags(&tx, "c", "b1", &["rust".into()]).unwrap(), vec!["rust"]);
        assert_eq!(tags_for_block(&tx, "b1").unwrap(), vec!["rust"]);
        // Re-adding revives the soft-deleted row (same deterministic id) instead of inserting.
        write_tags(&tx, "c", "b1", &["rust".into(), "deep work".into()]).unwrap();
        let rows: i64 = tx.query_row("SELECT COUNT(*) FROM block_tags", [], |r| r.get(0)).unwrap();
        assert_eq!(rows, 2);
        assert_eq!(tags_for_block(&tx, "b1").unwrap(), vec!["deep-work", "rust"]);
        let too_many: Vec<String> = (0..13).map(|i| format!("t{i}")).collect();
        assert!(write_tags(&tx, "c", "b1", &too_many).is_err());
    }

    #[test]
    fn goal_snapshot_counts_hours_blocks_and_milestones() {
        let conn = test_db();
        conn.execute_batch(
            "INSERT INTO goals (id, title) VALUES ('g', 'Rust');
             INSERT INTO milestones (id, goal_id, title, completed) VALUES ('m1','g','a',1), ('m2','g','b',0);",
        )
        .unwrap();
        let mut a = blk("a", "2026-09-12", "09:00", "11:00");
        a.goal_id = Some("g".into());
        a.completed = true;
        let mut b = blk("b", "2026-11-28", "23:00", "01:00");
        b.goal_id = Some("g".into());
        insert_block(&conn, &a).unwrap();
        insert_block(&conn, &b).unwrap();
        let s = compute_goal_snapshot(&conn, "g", "completed").unwrap();
        assert_eq!(s.total_hours, 4.0);
        assert_eq!((s.completed_blocks, s.total_blocks), (1, 2));
        assert_eq!(s.completion_rate, 0.5);
        assert_eq!(s.first_block_date.as_deref(), Some("2026-09-12"));
        assert_eq!(s.last_block_date.as_deref(), Some("2026-11-28"));
        assert_eq!((s.milestones_completed, s.milestones_total), (1, 2));
    }

    #[test]
    fn restore_brings_back_children_deleted_together() {
        let mut conn = test_db();
        insert_block(&conn, &blk("b1", "2026-12-02", "09:00", "10:00")).unwrap();
        conn.execute_batch(
            "INSERT INTO block_links (id, block_id, label, action_type, target_uri, deleted_at, updated_at)
               VALUES ('l1','b1','x','uri','https://x','T1','T1'), ('l0','b1','old','uri','https://y','T0','T0');
             UPDATE schedule_blocks SET deleted_at='T1' WHERE id='b1';",
        )
        .unwrap();
        let tx = conn.transaction().unwrap();
        restore_where(&tx, "c", "schedule_blocks", BLOCK_COLS, "id=?1 AND ?2 IS NOT NULL", "b1", "T1", "now", ScheduleBlock::from_row, |b| b.id.clone()).unwrap();
        let n = restore_where(&tx, "c", "block_links", LINK_COLS, "block_id=?1 AND deleted_at=?2", "b1", "T1", "now", BlockLink::from_row, |l| l.id.clone()).unwrap();
        assert_eq!(n, 1, "only the link deleted with the block comes back");
        let live: i64 = tx.query_row("SELECT COUNT(*) FROM block_links WHERE deleted_at IS NULL", [], |r| r.get(0)).unwrap();
        assert_eq!(live, 1);
        let logged: i64 = tx.query_row("SELECT COUNT(*) FROM changes_log", [], |r| r.get(0)).unwrap();
        assert_eq!(logged, 2);
    }
}
