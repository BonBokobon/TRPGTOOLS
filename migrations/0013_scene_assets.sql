-- Rebuild constrained tables without losing existing portrait references or history.
DROP TRIGGER library_character_asset_ref_insert;
DROP TRIGGER library_character_asset_ref_update;
DROP TRIGGER library_character_asset_ref_delete;
DROP TRIGGER board_character_asset_ref_insert;
DROP TRIGGER board_character_asset_ref_update;
DROP TRIGGER board_character_asset_ref_delete;
CREATE TABLE asset_references_new (
  asset_id TEXT NOT NULL REFERENCES player_assets(id) ON DELETE CASCADE,
  owner_player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('library_character','board_character','room','panel','history')),
  target_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (asset_id, target_type, target_id)
);
INSERT INTO asset_references_new SELECT * FROM asset_references;
DROP TABLE asset_references;
ALTER TABLE asset_references_new RENAME TO asset_references;
CREATE INDEX asset_references_target_idx ON asset_references(target_type, target_id);
CREATE INDEX asset_references_owner_idx ON asset_references(owner_player_id, asset_id);
CREATE TABLE room_action_history_new (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  actor_player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('boardCharacterVisibility','scene')),
  target_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('visibility','update')),
  before_json TEXT NOT NULL,
  after_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  previous_mutation_id TEXT
);
INSERT INTO room_action_history_new SELECT * FROM room_action_history;
DROP TABLE room_action_history;
ALTER TABLE room_action_history_new RENAME TO room_action_history;
CREATE INDEX room_action_history_actor_idx ON room_action_history(room_id, actor_player_id, created_at DESC);
CREATE TABLE board_character_mutation_state_new (
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('boardCharacterVisibility','scene')),
  target_id TEXT NOT NULL,
  last_mutation_id TEXT NOT NULL,
  PRIMARY KEY (room_id, target_type, target_id)
);
INSERT INTO board_character_mutation_state_new SELECT * FROM board_character_mutation_state;
DROP TABLE board_character_mutation_state;
ALTER TABLE board_character_mutation_state_new RENAME TO board_character_mutation_state;
CREATE TRIGGER library_character_asset_ref_insert
AFTER INSERT ON library_characters
BEGIN
  INSERT OR IGNORE INTO asset_references(asset_id, owner_player_id, target_type, target_id, created_at)
  SELECT pa.id, pa.owner_player_id, 'library_character', NEW.id, NEW.created_at
  FROM player_assets pa
  WHERE pa.id = json_extract(NEW.data_json, '$.portraitAssetId');
END;

CREATE TRIGGER library_character_asset_ref_update
AFTER UPDATE OF data_json, owner_player_id ON library_characters
BEGIN
  DELETE FROM asset_references WHERE target_type = 'library_character' AND target_id = NEW.id;
  INSERT OR IGNORE INTO asset_references(asset_id, owner_player_id, target_type, target_id, created_at)
  SELECT pa.id, pa.owner_player_id, 'library_character', NEW.id, NEW.updated_at
  FROM player_assets pa
  WHERE pa.id = json_extract(NEW.data_json, '$.portraitAssetId');
END;

CREATE TRIGGER library_character_asset_ref_delete
AFTER DELETE ON library_characters
BEGIN
  DELETE FROM asset_references WHERE target_type = 'library_character' AND target_id = OLD.id;
END;

CREATE TRIGGER board_character_asset_ref_insert
AFTER INSERT ON board_characters
WHEN NEW.is_removed = 0
BEGIN
  INSERT OR IGNORE INTO asset_references(asset_id, owner_player_id, target_type, target_id, created_at)
  SELECT pa.id, pa.owner_player_id, 'board_character', NEW.id, NEW.created_at
  FROM player_assets pa
  WHERE pa.id = NEW.portrait_asset_id;
END;

CREATE TRIGGER board_character_asset_ref_update
AFTER UPDATE OF portrait_asset_id, is_removed ON board_characters
BEGIN
  DELETE FROM asset_references WHERE target_type = 'board_character' AND target_id = NEW.id;
  INSERT OR IGNORE INTO asset_references(asset_id, owner_player_id, target_type, target_id, created_at)
  SELECT pa.id, pa.owner_player_id, 'board_character', NEW.id, NEW.updated_at
  FROM player_assets pa
  WHERE pa.id = NEW.portrait_asset_id AND NEW.is_removed = 0;
END;

CREATE TRIGGER board_character_asset_ref_delete
AFTER DELETE ON board_characters
BEGIN
  DELETE FROM asset_references WHERE target_type = 'board_character' AND target_id = OLD.id;
END;

-- Pre-contract scene JSON did not validate image ownership. Never grant access from raw IDs.
ALTER TABLE rooms ADD COLUMN scene_validated INTEGER NOT NULL DEFAULT 0;

CREATE TRIGGER scene_asset_refs AFTER UPDATE OF scene_json ON rooms WHEN NEW.scene_validated=1
BEGIN
  DELETE FROM asset_references WHERE target_type='room' AND target_id=NEW.id;
  INSERT INTO asset_references(asset_id,owner_player_id,target_type,target_id,created_at)
  SELECT id,owner_player_id,'room',NEW.id,NEW.updated_at FROM player_assets WHERE id IN
    (json_extract(NEW.scene_json,'$.backgroundAssetId'),json_extract(NEW.scene_json,'$.mapAssetId'),json_extract(NEW.scene_json,'$.foregroundAssetId'));
END;
CREATE TRIGGER scene_removed AFTER DELETE ON rooms
BEGIN
  DELETE FROM asset_references WHERE target_type='room' AND target_id=OLD.id;
END;
CREATE TRIGGER scene_history_refs AFTER INSERT ON room_action_history WHEN NEW.target_type='scene'
BEGIN
  INSERT INTO asset_references(asset_id,owner_player_id,target_type,target_id,created_at)
  SELECT id,owner_player_id,'history',NEW.id,NEW.created_at FROM player_assets WHERE id IN
    (SELECT value FROM json_each(NEW.before_json) WHERE key IN ('backgroundAssetId','mapAssetId','foregroundAssetId')
     UNION SELECT value FROM json_each(NEW.after_json) WHERE key IN ('backgroundAssetId','mapAssetId','foregroundAssetId'));
END;
CREATE TRIGGER history_refs_removed AFTER DELETE ON room_action_history
BEGIN
  DELETE FROM asset_references WHERE target_type='history' AND target_id=OLD.id;
END;
