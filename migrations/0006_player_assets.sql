CREATE TABLE player_assets (
  id TEXT PRIMARY KEY,
  owner_player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  object_key TEXT NOT NULL UNIQUE,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL CHECK (content_type IN ('image/png','image/jpeg','image/webp','image/gif')),
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10000000),
  original_size_bytes INTEGER NOT NULL CHECK (original_size_bytes > 0),
  optimized INTEGER NOT NULL DEFAULT 0 CHECK (optimized IN (0,1)),
  created_at TEXT NOT NULL
);
CREATE INDEX player_assets_owner_created_idx ON player_assets(owner_player_id, created_at DESC);

CREATE TABLE asset_references (
  asset_id TEXT NOT NULL REFERENCES player_assets(id) ON DELETE CASCADE,
  owner_player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('library_character','board_character')),
  target_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (asset_id, target_type, target_id)
);
CREATE INDEX asset_references_target_idx ON asset_references(target_type, target_id);
CREATE INDEX asset_references_owner_idx ON asset_references(owner_player_id, asset_id);

-- Backfill references for portrait IDs already stored before the image library migration.
INSERT OR IGNORE INTO asset_references(asset_id, owner_player_id, target_type, target_id, created_at)
SELECT pa.id, pa.owner_player_id, 'library_character', lc.id, lc.updated_at
FROM library_characters lc
JOIN player_assets pa ON pa.id = json_extract(lc.data_json, '$.portraitAssetId');

INSERT OR IGNORE INTO asset_references(asset_id, owner_player_id, target_type, target_id, created_at)
SELECT pa.id, pa.owner_player_id, 'board_character', bc.id, bc.updated_at
FROM board_characters bc
JOIN player_assets pa ON pa.id = bc.portrait_asset_id
WHERE bc.is_removed = 0;


-- Enforce the per-player quota atomically, including concurrent uploads.
CREATE TRIGGER player_assets_quota_before_insert
BEFORE INSERT ON player_assets
WHEN (
  SELECT COALESCE(SUM(size_bytes), 0)
  FROM player_assets
  WHERE owner_player_id = NEW.owner_player_id
) + NEW.size_bytes > 1000000000
BEGIN
  SELECT RAISE(ABORT, 'PLAYER_QUOTA_EXCEEDED');
END;

-- Keep asset_references as a server-maintained derived index of canonical character fields.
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

-- Reject dangling canonical portrait IDs instead of silently losing their derived index.
CREATE TRIGGER library_character_portrait_asset_validate_insert
BEFORE INSERT ON library_characters
WHEN json_extract(NEW.data_json, '$.portraitAssetId') IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM player_assets WHERE id = json_extract(NEW.data_json, '$.portraitAssetId'))
BEGIN
  SELECT RAISE(ABORT, 'PORTRAIT_ASSET_NOT_FOUND');
END;

CREATE TRIGGER library_character_portrait_asset_validate_update
BEFORE UPDATE OF data_json ON library_characters
WHEN json_extract(NEW.data_json, '$.portraitAssetId') IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM player_assets WHERE id = json_extract(NEW.data_json, '$.portraitAssetId'))
BEGIN
  SELECT RAISE(ABORT, 'PORTRAIT_ASSET_NOT_FOUND');
END;

CREATE TRIGGER board_character_portrait_asset_validate_insert
BEFORE INSERT ON board_characters
WHEN NEW.portrait_asset_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM player_assets WHERE id = NEW.portrait_asset_id)
BEGIN
  SELECT RAISE(ABORT, 'PORTRAIT_ASSET_NOT_FOUND');
END;

CREATE TRIGGER board_character_portrait_asset_validate_update
BEFORE UPDATE OF portrait_asset_id ON board_characters
WHEN NEW.portrait_asset_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM player_assets WHERE id = NEW.portrait_asset_id)
BEGIN
  SELECT RAISE(ABORT, 'PORTRAIT_ASSET_NOT_FOUND');
END;
