-- Board-only commands. Removed rows retain their last state for Undo only.
ALTER TABLE board_characters ADD COLUMN additional_palette_json TEXT NOT NULL DEFAULT '[]';
