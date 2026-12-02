CREATE TABLE IF NOT EXISTS goals (
  id TEXT PRIMARY KEY,       -- UUID v4, generated client-side
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general',
  target_weekly_hours REAL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','paused','completed','archived')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS milestones (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals(id),
  title TEXT NOT NULL,
  completed INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS schedule_blocks (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,          -- YYYY-MM-DD
  start_time TEXT NOT NULL,    -- HH:MM (24h)
  end_time TEXT NOT NULL,      -- HH:MM (24h)
  goal_id TEXT REFERENCES goals(id),
  task_name TEXT NOT NULL,
  completed INTEGER NOT NULL DEFAULT 0,
  reflection_notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  deleted_at TEXT,
  CHECK (start_time < end_time)
);

CREATE TABLE IF NOT EXISTS block_links (
  id TEXT PRIMARY KEY,
  block_id TEXT NOT NULL REFERENCES schedule_blocks(id),
  label TEXT NOT NULL,
  action_type TEXT NOT NULL
    CHECK (action_type IN ('uri','shell','obsidian')),
  target_uri TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- Change tracking for offline sync
CREATE TABLE IF NOT EXISTS changes_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  entity TEXT NOT NULL,        -- table name
  entity_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('INSERT','UPDATE','DELETE')),
  payload TEXT NOT NULL,       -- full row as JSON
  client_id TEXT NOT NULL,
  timestamp TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS sync_metadata (
  client_id TEXT PRIMARY KEY,
  last_synced_at TEXT
);

-- Indexes for common queries
CREATE INDEX IF NOT EXISTS idx_blocks_date ON schedule_blocks(date);
CREATE INDEX IF NOT EXISTS idx_milestones_goal ON milestones(goal_id);
CREATE INDEX IF NOT EXISTS idx_changes_timestamp ON changes_log(timestamp);
