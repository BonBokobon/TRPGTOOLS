-- Only the most recent successful save may authorize a page-exit follow-up.
ALTER TABLE room_private_notes ADD COLUMN last_save_id TEXT;
