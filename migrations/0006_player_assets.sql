CREATE TABLE player_assets (
  id TEXT PRIMARY KEY,
  owner_player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  object_key TEXT NOT NULL UNIQUE,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL CHECK (content_type IN ('image/png','image/jpeg','image/webp','image/gif')),
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760),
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
