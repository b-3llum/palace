-- 004: overnight blocks, block tags, per-goal notes and completion snapshots.
-- Runs with foreign_keys OFF (see db.rs::run_migrations) because SQLite can
-- only drop a CHECK constraint by rebuilding the table.

-- 1. Overnight blocks: rebuild schedule_blocks without CHECK (start_time < end_time).
--    end_time <= start_time now means the block crosses midnight (23:00–02:00).
--    Column order matches the table as built by 001–003.
CREATE TABLE schedule_blocks_new (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,          -- YYYY-MM-DD (the day the block starts)
  start_time TEXT NOT NULL,    -- HH:MM (24h)
  end_time TEXT NOT NULL,      -- HH:MM (24h); <= start_time = ends the next day
  goal_id TEXT REFERENCES goals(id),
  task_name TEXT NOT NULL,
  completed INTEGER NOT NULL DEFAULT 0,
  reflection_notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  deleted_at TEXT,
  milestone_id TEXT REFERENCES milestones(id),
  template_id TEXT REFERENCES block_templates(id),
  CHECK (start_time <> end_time)
);
INSERT INTO schedule_blocks_new (id, date, start_time, end_time, goal_id, task_name, completed,
  reflection_notes, created_at, updated_at, deleted_at, milestone_id, template_id)
SELECT id, date, start_time, end_time, goal_id, task_name, completed,
  reflection_notes, created_at, updated_at, deleted_at, milestone_id, template_id
FROM schedule_blocks;
DROP TABLE schedule_blocks;
ALTER TABLE schedule_blocks_new RENAME TO schedule_blocks;
CREATE INDEX IF NOT EXISTS idx_blocks_date ON schedule_blocks(date);
CREATE INDEX IF NOT EXISTS idx_blocks_milestone ON schedule_blocks(milestone_id);
CREATE INDEX IF NOT EXISTS idx_blocks_template_date ON schedule_blocks(template_id, date);

-- 2. Block tags. Besides the (block_id, tag) key from the spec, rows carry a
--    deterministic id ("{block_id}#{tag}") and timestamps so they replicate
--    through sync with Last-Write-Wins and soft deletes like every other table.
CREATE TABLE IF NOT EXISTS block_tags (
  id TEXT PRIMARY KEY,
  block_id TEXT NOT NULL REFERENCES schedule_blocks(id),
  tag TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  deleted_at TEXT,
  UNIQUE (block_id, tag)
);
CREATE INDEX IF NOT EXISTS idx_tags_tag ON block_tags(tag);

-- 3. Per-goal notes, and the stats computed when a goal is completed/archived (JSON).
ALTER TABLE goals ADD COLUMN notes TEXT DEFAULT '';
ALTER TABLE goals ADD COLUMN snapshot TEXT;
