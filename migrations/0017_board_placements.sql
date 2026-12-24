CREATE TABLE room_action_history_new (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  actor_player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('boardCharacterVisibility','scene','boardCharacterPosition')),
  target_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('visibility','update','move')),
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
  target_type TEXT NOT NULL CHECK (target_type IN ('boardCharacterVisibility','scene','boardCharacterPosition')),
  target_id TEXT NOT NULL,
  last_mutation_id TEXT NOT NULL,
  PRIMARY KEY (room_id, target_type, target_id)
);
INSERT INTO board_character_mutation_state_new SELECT * FROM board_character_mutation_state;
DROP TABLE board_character_mutation_state;
ALTER TABLE board_character_mutation_state_new RENAME TO board_character_mutation_state;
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

CREATE TABLE board_placements (
  board_id TEXT PRIMARY KEY REFERENCES board_characters(id) ON DELETE CASCADE,
  x REAL NOT NULL,
  y REAL NOT NULL,
  z_index INTEGER NOT NULL DEFAULT 100,
  position_revision INTEGER NOT NULL DEFAULT 0,
  mutation_id TEXT
);

-- Anonymous entries use a separate row so gaps cannot reveal their number.
WITH ranked AS (
 SELECT id,secret_presentation,row_number() OVER (
   PARTITION BY room_id,secret_presentation,iif(secret_presentation='anonymous',creator_player_id,'') ORDER BY entry_revision,created_at,id
 )-1 AS slot FROM board_characters WHERE is_removed=0
)
INSERT INTO board_placements(board_id,x,y)
 SELECT id,60+55*(slot%17),60+100*(slot/17)+50*(secret_presentation='anonymous') FROM ranked;

CREATE TRIGGER placement_removed AFTER UPDATE OF is_removed ON board_characters
WHEN NEW.is_removed=1
BEGIN
 DELETE FROM board_placements WHERE board_id=NEW.id;
 DELETE FROM board_character_mutation_state WHERE room_id=NEW.room_id AND target_type='boardCharacterPosition' AND target_id=NEW.id;
END;
