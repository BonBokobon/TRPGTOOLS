ALTER TABLE rooms ADD COLUMN dice_system TEXT NOT NULL DEFAULT 'Cthulhu';

-- A receipt survives log trimming and the generic 30-day receipt cleanup.
CREATE TABLE dice_commands (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  actor TEXT NOT NULL,
  command_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  revision INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','success','failed','interrupted','skipped','changed','noop')),
  generation TEXT,
  deadline INTEGER,
  stage INTEGER NOT NULL DEFAULT 0,
  drawing INTEGER NOT NULL DEFAULT 0,
  data TEXT,
  published_by TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(room_id,actor,command_id)
);
CREATE INDEX dice_character ON dice_commands(json_extract(data,'$.characterId'),room_id);
CREATE INDEX dice_history ON dice_commands(room_id,created_at,id);
CREATE INDEX dice_deadlines ON dice_commands(room_id,deadline) WHERE state='pending';
CREATE TABLE dice_tokens (
  token TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  actor TEXT NOT NULL,
  purpose TEXT NOT NULL,
  value TEXT NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX dice_expiry ON dice_tokens(expires);

-- Losing permission invalidates outstanding previews even if access is restored.
CREATE TRIGGER dice_member_removed AFTER DELETE ON room_players BEGIN
  DELETE FROM dice_tokens WHERE room_id=OLD.room_id AND actor=OLD.player_id;
END;
CREATE TRIGGER dice_role_changed AFTER UPDATE OF role ON room_players
WHEN NEW.role IS NOT OLD.role BEGIN
  DELETE FROM dice_tokens WHERE room_id=OLD.room_id AND actor=OLD.player_id;
END;
CREATE TRIGGER dice_character_changed AFTER UPDATE OF secret_presentation,is_removed ON board_characters
WHEN OLD.secret_presentation IS NOT NEW.secret_presentation OR OLD.is_removed IS NOT NEW.is_removed BEGIN
  DELETE FROM dice_tokens WHERE purpose='preview' AND room_id=OLD.room_id AND value IN
    (SELECT id FROM dice_commands WHERE room_id=OLD.room_id AND json_extract(data,'$.characterId')=OLD.id);
END;
CREATE TRIGGER dice_library_changed AFTER UPDATE OF visibility,creator_player_id ON library_characters
WHEN OLD.visibility IS NOT NEW.visibility OR OLD.creator_player_id IS NOT NEW.creator_player_id BEGIN
  DELETE FROM dice_tokens WHERE purpose='preview' AND value IN
    (SELECT id FROM dice_commands WHERE json_extract(data,'$.characterId') IN
      (SELECT id FROM board_characters WHERE library_character_id=OLD.id));
END;

CREATE TRIGGER dice_character_deleted BEFORE DELETE ON board_characters BEGIN
  DELETE FROM dice_tokens WHERE purpose='preview' AND room_id=OLD.room_id AND value IN
    (SELECT id FROM dice_commands WHERE room_id=OLD.room_id AND json_extract(data,'$.characterId')=OLD.id);
END;
CREATE TRIGGER dice_library_deleted BEFORE DELETE ON library_characters BEGIN
  DELETE FROM dice_tokens WHERE purpose='preview' AND value IN
    (SELECT id FROM dice_commands WHERE json_extract(data,'$.characterId') IN
      (SELECT id FROM board_characters WHERE library_character_id=OLD.id));
END;
