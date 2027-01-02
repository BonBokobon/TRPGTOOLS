-- Older Workers must treat protected sheets as creator-only.
ALTER TABLE library_characters ADD COLUMN spoiler_guard INTEGER NOT NULL DEFAULT 0
  CHECK (spoiler_guard = 0 OR (spoiler_guard = 1 AND visibility = 'creator'));
