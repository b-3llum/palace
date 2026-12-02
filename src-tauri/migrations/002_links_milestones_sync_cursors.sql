-- Additive changes on top of 001 (the 001 schema is kept verbatim from the spec).
--
-- 1. block_links gets created_at/deleted_at so it follows the same soft-delete
--    pattern as every other table (deletes must propagate through sync).
ALTER TABLE block_links ADD COLUMN created_at TEXT;
ALTER TABLE block_links ADD COLUMN deleted_at TEXT;
UPDATE block_links SET created_at = updated_at WHERE created_at IS NULL;

-- 2. schedule_blocks can be tied to a milestone. This is what makes
--    get_unscheduled_milestones(date) and milestone drag-and-drop possible.
ALTER TABLE schedule_blocks ADD COLUMN milestone_id TEXT REFERENCES milestones(id);
CREATE INDEX IF NOT EXISTS idx_blocks_milestone ON schedule_blocks(milestone_id);
CREATE INDEX IF NOT EXISTS idx_links_block ON block_links(block_id);

-- 3. Separate sync cursors. Pushing is tracked by local changes_log.seq (immune to
--    clock skew); pulling is tracked by the server's receive-time cursor.
--    last_synced_at stays as "wall time of last successful sync" for display.
ALTER TABLE sync_metadata ADD COLUMN last_pushed_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sync_metadata ADD COLUMN last_pulled_at TEXT;
