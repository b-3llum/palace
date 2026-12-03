//! Row types shared by CRUD commands, sync, and the AI bridge.
//! Field names are snake_case and mirror the SQLite columns 1:1 so that a
//! serialized row is also a valid sync payload.

use rusqlite::Row;
use serde::{Deserialize, Deserializer, Serialize};

/// Distinguishes "field absent" (None) from "field explicitly null" (Some(None)).
pub fn double_opt<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(d).map(Some)
}

// ---------------- goals ----------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Goal {
    pub id: String,
    pub title: String,
    pub category: String,
    pub target_weekly_hours: f64,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    /// Free-form notes (GoalDrawer); also given to the AI planner as context.
    #[serde(default)]
    pub notes: String,
    /// Stats frozen when the goal was last completed or archived.
    #[serde(default)]
    pub snapshot: Option<GoalSnapshot>,
}

/// Computed once when a goal moves to completed/archived; stored as JSON in goals.snapshot.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct GoalSnapshot {
    /// Sum of the durations of all its (non-deleted) blocks.
    pub total_hours: f64,
    pub completed_blocks: i64,
    pub total_blocks: i64,
    /// completed_blocks / total_blocks, 0..1 (0 when there are no blocks).
    pub completion_rate: f64,
    pub first_block_date: Option<String>,
    pub last_block_date: Option<String>,
    pub milestones_completed: i64,
    pub milestones_total: i64,
    /// Status the goal moved to ("completed" or "archived").
    pub status: String,
    pub computed_at: String,
}

pub const GOAL_COLS: &str =
    "id, title, category, target_weekly_hours, status, created_at, updated_at, deleted_at, notes, snapshot";

impl Goal {
    pub fn from_row(r: &Row) -> rusqlite::Result<Self> {
        Ok(Goal {
            id: r.get(0)?,
            title: r.get(1)?,
            category: r.get(2)?,
            target_weekly_hours: r.get::<_, Option<f64>>(3)?.unwrap_or(0.0),
            status: r.get(4)?,
            created_at: r.get(5)?,
            updated_at: r.get(6)?,
            deleted_at: r.get(7)?,
            notes: r.get::<_, Option<String>>(8)?.unwrap_or_default(),
            snapshot: r
                .get::<_, Option<String>>(9)?
                .and_then(|s| serde_json::from_str(&s).ok()),
        })
    }

    /// goals.snapshot column value.
    pub fn snapshot_json(&self) -> Option<String> {
        self.snapshot.as_ref().and_then(|s| serde_json::to_string(s).ok())
    }
}

#[derive(Debug, Deserialize)]
pub struct NewGoal {
    pub id: Option<String>,
    pub title: String,
    pub category: Option<String>,
    pub target_weekly_hours: Option<f64>,
    pub status: Option<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub struct GoalPatch {
    pub title: Option<String>,
    pub category: Option<String>,
    pub target_weekly_hours: Option<f64>,
    pub status: Option<String>,
    pub notes: Option<String>,
}

// ---------------- milestones ----------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Milestone {
    pub id: String,
    pub goal_id: String,
    pub title: String,
    pub completed: bool,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
}

pub const MILESTONE_COLS: &str =
    "id, goal_id, title, completed, sort_order, created_at, updated_at, deleted_at";

impl Milestone {
    pub fn from_row(r: &Row) -> rusqlite::Result<Self> {
        Ok(Milestone {
            id: r.get(0)?,
            goal_id: r.get(1)?,
            title: r.get(2)?,
            completed: r.get::<_, i64>(3)? != 0,
            sort_order: r.get(4)?,
            created_at: r.get(5)?,
            updated_at: r.get(6)?,
            deleted_at: r.get(7)?,
        })
    }
}

#[derive(Debug, Deserialize)]
pub struct NewMilestone {
    pub id: Option<String>,
    pub goal_id: String,
    pub title: String,
    pub completed: Option<bool>,
    pub sort_order: Option<i64>,
}

#[derive(Debug, Default, Deserialize)]
pub struct MilestonePatch {
    pub goal_id: Option<String>,
    pub title: Option<String>,
    pub completed: Option<bool>,
    pub sort_order: Option<i64>,
}

// ---------------- schedule blocks ----------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScheduleBlock {
    pub id: String,
    pub date: String,
    pub start_time: String,
    pub end_time: String,
    pub goal_id: Option<String>,
    pub milestone_id: Option<String>,
    pub task_name: String,
    pub completed: bool,
    pub reflection_notes: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    /// Recurring template this block was generated from (None = one-off block).
    #[serde(default)]
    pub template_id: Option<String>,
    /// Live tags from block_tags (not a column; filled in by the block queries).
    #[serde(default)]
    pub tags: Vec<String>,
}

pub const BLOCK_COLS: &str = "id, date, start_time, end_time, goal_id, milestone_id, task_name, \
     completed, reflection_notes, created_at, updated_at, deleted_at, template_id";

impl ScheduleBlock {
    pub fn from_row(r: &Row) -> rusqlite::Result<Self> {
        Ok(ScheduleBlock {
            id: r.get(0)?,
            date: r.get(1)?,
            start_time: r.get(2)?,
            end_time: r.get(3)?,
            goal_id: r.get(4)?,
            milestone_id: r.get(5)?,
            task_name: r.get(6)?,
            completed: r.get::<_, i64>(7)? != 0,
            reflection_notes: r.get(8)?,
            created_at: r.get(9)?,
            updated_at: r.get(10)?,
            deleted_at: r.get(11)?,
            template_id: r.get(12)?,
            tags: Vec::new(),
        })
    }
}

// ---------------- block tags ----------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlockTag {
    /// "{block_id}#{tag}": deterministic so devices tagging alike converge.
    pub id: String,
    pub block_id: String,
    pub tag: String,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
}

pub const TAG_COLS: &str = "id, block_id, tag, created_at, updated_at, deleted_at";

impl BlockTag {
    pub fn from_row(r: &Row) -> rusqlite::Result<Self> {
        Ok(BlockTag {
            id: r.get(0)?,
            block_id: r.get(1)?,
            tag: r.get(2)?,
            created_at: r.get(3)?,
            updated_at: r.get(4)?,
            deleted_at: r.get(5)?,
        })
    }
}

/// Result of create_block / update_block: the row plus a non-fatal overlap warning.
/// Flattened, so the frontend keeps treating it as a ScheduleBlock.
#[derive(Debug, Clone, Serialize)]
pub struct BlockMutation {
    #[serde(flatten)]
    pub block: ScheduleBlock,
    /// e.g. "Overlaps with: Standup, Review". None when the block overlaps
    /// nothing, or when an update did not change the block's date or times.
    pub warning: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct NewBlock {
    pub id: Option<String>,
    pub date: String,
    pub start_time: String,
    pub end_time: String,
    pub goal_id: Option<String>,
    pub milestone_id: Option<String>,
    pub task_name: String,
    pub completed: Option<bool>,
    pub reflection_notes: Option<String>,
    pub template_id: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub struct BlockPatch {
    pub date: Option<String>,
    pub start_time: Option<String>,
    pub end_time: Option<String>,
    #[serde(default, deserialize_with = "double_opt")]
    pub goal_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_opt")]
    pub milestone_id: Option<Option<String>>,
    pub task_name: Option<String>,
    pub completed: Option<bool>,
    #[serde(default, deserialize_with = "double_opt")]
    pub reflection_notes: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_opt")]
    pub template_id: Option<Option<String>>,
}

// ---------------- recurring block templates ----------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlockTemplate {
    pub id: String,
    pub task_name: String,
    pub goal_id: Option<String>,
    pub milestone_id: Option<String>,
    pub start_time: String,
    pub end_time: String,
    /// daily | weekdays | weekly | custom
    pub recurrence: String,
    /// Comma-separated weekdays, Mon=0 … Sun=6. Required for custom; weekly
    /// stores its single weekday here.
    pub days_of_week: Option<String>,
    pub active: bool,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
}

pub const TEMPLATE_COLS: &str = "id, task_name, goal_id, milestone_id, start_time, end_time, \
     recurrence, days_of_week, active, created_at, updated_at, deleted_at";

impl BlockTemplate {
    pub fn from_row(r: &Row) -> rusqlite::Result<Self> {
        Ok(BlockTemplate {
            id: r.get(0)?,
            task_name: r.get(1)?,
            goal_id: r.get(2)?,
            milestone_id: r.get(3)?,
            start_time: r.get(4)?,
            end_time: r.get(5)?,
            recurrence: r.get(6)?,
            days_of_week: r.get(7)?,
            active: r.get::<_, i64>(8)? != 0,
            created_at: r.get(9)?,
            updated_at: r.get(10)?,
            deleted_at: r.get(11)?,
        })
    }
}

#[derive(Debug, Deserialize)]
pub struct NewTemplate {
    pub id: Option<String>,
    pub task_name: String,
    pub goal_id: Option<String>,
    pub milestone_id: Option<String>,
    pub start_time: String,
    pub end_time: String,
    pub recurrence: String,
    pub days_of_week: Option<String>,
    pub active: Option<bool>,
}

#[derive(Debug, Default, Deserialize)]
pub struct TemplatePatch {
    pub task_name: Option<String>,
    #[serde(default, deserialize_with = "double_opt")]
    pub goal_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_opt")]
    pub milestone_id: Option<Option<String>>,
    pub start_time: Option<String>,
    pub end_time: Option<String>,
    pub recurrence: Option<String>,
    #[serde(default, deserialize_with = "double_opt")]
    pub days_of_week: Option<Option<String>>,
    pub active: Option<bool>,
}

// ---------------- block links ----------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlockLink {
    pub id: String,
    pub block_id: String,
    pub label: String,
    pub action_type: String,
    pub target_uri: String,
    pub created_at: Option<String>,
    pub updated_at: String,
    pub deleted_at: Option<String>,
}

pub const LINK_COLS: &str =
    "id, block_id, label, action_type, target_uri, created_at, updated_at, deleted_at";

impl BlockLink {
    pub fn from_row(r: &Row) -> rusqlite::Result<Self> {
        Ok(BlockLink {
            id: r.get(0)?,
            block_id: r.get(1)?,
            label: r.get(2)?,
            action_type: r.get(3)?,
            target_uri: r.get(4)?,
            created_at: r.get(5)?,
            updated_at: r.get(6)?,
            deleted_at: r.get(7)?,
        })
    }
}

#[derive(Debug, Deserialize)]
pub struct NewLink {
    pub id: Option<String>,
    pub block_id: String,
    pub label: String,
    pub action_type: String,
    pub target_uri: String,
}

#[derive(Debug, Default, Deserialize)]
pub struct LinkPatch {
    pub label: Option<String>,
    pub action_type: Option<String>,
    pub target_uri: Option<String>,
}
