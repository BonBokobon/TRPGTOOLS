-- A retired ID cannot be reused to regain access to old logs or receipts.
CREATE TABLE chat_tabs (
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  creator TEXT NOT NULL,
  viewers TEXT NOT NULL CHECK(json_valid(viewers) AND json_type(viewers)='array'),
  deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0,1)),
  PRIMARY KEY(room_id,id)
);
CREATE UNIQUE INDEX chat_tab_names ON chat_tabs(room_id,name) WHERE deleted=0;
ALTER TABLE logs ADD COLUMN chat_tab_id TEXT;
ALTER TABLE dice_commands ADD COLUMN chat_tab_id TEXT;

-- Never carry a publication confirmation across an audience change.
CREATE TRIGGER chat_tab_invalidate AFTER UPDATE OF viewers,deleted ON chat_tabs
BEGIN
  DELETE FROM dice_tokens WHERE room_id=NEW.room_id AND purpose='preview'
    AND value IN (SELECT id FROM dice_commands WHERE room_id=NEW.room_id AND chat_tab_id=NEW.id);
END;

-- No tab, roll ID, timestamps, results, input or names survive in this receipt.
CREATE TABLE retired_dice_keys (
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  actor TEXT NOT NULL,
  command_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  revision INTEGER NOT NULL,
  result TEXT NOT NULL CHECK(result IN ('processed','skipped','changed','noop')),
  PRIMARY KEY(room_id,actor,command_id)
);
CREATE INDEX dice_by_tab ON dice_commands(room_id,chat_tab_id) WHERE chat_tab_id IS NOT NULL;
CREATE INDEX logs_by_tab ON logs(room_id,chat_tab_id) WHERE chat_tab_id IS NOT NULL;
