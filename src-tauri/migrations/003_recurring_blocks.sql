CREATE TABLE IF NOT EXISTS block_templates (
  id TEXT PRIMARY KEY,
  task_name TEXT NOT NULL,
  goal_id TEXT REFERENCES goals(id),
  milestone_id TEXT REFERENCES milestones(id),
  start_time TEXT NOT NULL,  -- HH:MM
  end_time TEXT NOT NULL,    -- HH:MM
  recurrence TEXT NOT NULL CHECK (recurrence IN ('daily','weekdays','weekly','custom')),
  days_of_week TEXT,         -- comma-separated 0-6 (Mon=0) for 'custom', e.g. "0,2,4"
                             -- ('weekly' stores its single weekday here too)
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  deleted_at TEXT
);

-- Track which template instances have been generated so we don't duplicate
ALTER TABLE schedule_blocks ADD COLUMN template_id TEXT REFERENCES block_templates(id);
CREATE INDEX IF NOT EXISTS idx_blocks_template_date ON schedule_blocks(template_id, date);
