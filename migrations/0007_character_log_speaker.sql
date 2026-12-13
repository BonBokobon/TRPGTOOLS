-- Preserve the speaker identity as it appeared at the time a log was created.
-- Existing rows cannot be reliably reconstructed from current character settings,
-- so they are conservatively treated as anonymous.
ALTER TABLE logs ADD COLUMN speaker_display_name TEXT NOT NULL DEFAULT '？？？';
ALTER TABLE logs ADD COLUMN is_anonymous INTEGER NOT NULL DEFAULT 1 CHECK (is_anonymous IN (0,1));
