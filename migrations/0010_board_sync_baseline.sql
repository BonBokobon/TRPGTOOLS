ALTER TABLE board_characters ADD COLUMN sync_baseline_json TEXT;
-- Existing boards have no historical baseline. Preserve their current snapshot as the initial baseline.
UPDATE board_characters SET sync_baseline_json = snapshot_json WHERE sync_baseline_json IS NULL;
