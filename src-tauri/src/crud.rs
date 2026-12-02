//! CRUD + query commands for goals, milestones, schedule blocks and block links.
//!
//! Every mutation runs in a transaction that also appends the full post-mutation
//! row to `changes_log`. Deletes are soft (they set `deleted_at`) so that they
//! replicate through sync like any other update.

use rusqlite::{params, Connection, OptionalExtension, Row};
use tauri::State;

use crate::db::{
    err, log_change, new_id, now_iso, validate_date, validate_time, CmdResult, Db, Op,
};
use crate::models::*;

const GOAL_STATUSES: &[&str] = &["active", "paused", "completed", "archived"];
const LINK_TYPES: &[&str] = &["uri", "shell", "obsidian"];

fn fetch<T>(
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

fn fetch_live<T>(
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

fn query_all<T, P: rusqlite::Params>(
    conn: &Connection,
    sql: &str,
    p: P,
    map: fn(&Row) -> rusqlite::Result<T>,
) -> CmdResult<Vec<T>> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map(p, map)?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn non_empty(field: &str, v: &str) -> CmdResult<()> {
    if v.trim().is_empty() {
        err(format!("{field} must not be empty"))
    } else {
        Ok(())
    }
}

// =====================================================================
// Goals
// =====================================================================

fn validate_goal(g: &Goal) -> CmdResult<()> {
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
    };
    validate_goal(&g)?;
    let mut conn = db.lock();
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO goals (id, title, category, target_weekly_hours, status, created_at, updated_at, deleted_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL)",
        params![g.id, g.title, g.category, g.target_weekly_hours, g.status, g.created_at, g.updated_at],
    )?;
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
    if let Some(v) = patch.status {
        g.status = v;
    }
    g.updated_at = now_iso();
    validate_goal(&g)?;
    tx.execute(
        "UPDATE goals SET title=?2, category=?3, target_weekly_hours=?4, status=?5, updated_at=?6 WHERE id=?1",
        params![g.id, g.title, g.category, g.target_weekly_hours, g.status, g.updated_at],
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

fn validate_block(conn: &Connection, b: &ScheduleBlock) -> CmdResult<()> {
    validate_date(&b.date)?;
    validate_time(&b.start_time)?;
    validate_time(&b.end_time)?;
    if b.start_time >= b.end_time {
        return err(format!(
            "start_time ({}) must be before end_time ({})",
            b.start_time, b.end_time
        ));
    }
    non_empty("task_name", &b.task_name)?;
    if let Some(gid) = &b.goal_id {
        fetch(conn, "goals", GOAL_COLS, gid, Goal::from_row)?;
    }
    if let Some(mid) = &b.milestone_id {
        fetch(conn, "milestones", MILESTONE_COLS, mid, Milestone::from_row)?;
    }
    Ok(())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn create_block(db: State<'_, Db>, block: NewBlock) -> CmdResult<ScheduleBlock> {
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
    };
    validate_block(&tx, &b)?;
    tx.execute(
        "INSERT INTO schedule_blocks (id, date, start_time, end_time, goal_id, milestone_id, task_name,
           completed, reflection_notes, created_at, updated_at, deleted_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, NULL)",
        params![
            b.id, b.date, b.start_time, b.end_time, b.goal_id, b.milestone_id, b.task_name,
            b.completed as i64, b.reflection_notes, b.created_at, b.updated_at
        ],
    )?;
    log_change(&tx, &db.client_id, "schedule_blocks", &b.id, Op::Insert, &b)?;
    tx.commit()?;
    Ok(b)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn update_block(
    db: State<'_, Db>,
    id: String,
    patch: BlockPatch,
) -> CmdResult<ScheduleBlock> {
    let mut conn = db.lock();
    let tx = conn.transaction()?;
    let mut b = fetch_live(&tx, "schedule_blocks", BLOCK_COLS, &id, ScheduleBlock::from_row)?;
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
    b.updated_at = now_iso();
    validate_block(&tx, &b)?;
    tx.execute(
        "UPDATE schedule_blocks SET date=?2, start_time=?3, end_time=?4, goal_id=?5, milestone_id=?6,
           task_name=?7, completed=?8, reflection_notes=?9, updated_at=?10 WHERE id=?1",
        params![
            b.id, b.date, b.start_time, b.end_time, b.goal_id, b.milestone_id, b.task_name,
            b.completed as i64, b.reflection_notes, b.updated_at
        ],
    )?;
    log_change(&tx, &db.client_id, "schedule_blocks", &b.id, Op::Update, &b)?;
    tx.commit()?;
    Ok(b)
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
    query_all(
        &conn,
        &format!(
            "SELECT {BLOCK_COLS} FROM schedule_blocks
             WHERE deleted_at IS NULL AND date >= ?1 AND date <= ?2
             ORDER BY date, start_time"
        ),
        params![from, to],
        ScheduleBlock::from_row,
    )
}

#[tauri::command(rename_all = "snake_case")]
pub async fn get_block(db: State<'_, Db>, id: String) -> CmdResult<ScheduleBlock> {
    let conn = db.lock();
    fetch(&conn, "schedule_blocks", BLOCK_COLS, &id, ScheduleBlock::from_row)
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
    blocks_for_date(&conn, &date)
}

// =====================================================================
// Block links
// =====================================================================

fn validate_link(conn: &Connection, l: &BlockLink) -> CmdResult<()> {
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
