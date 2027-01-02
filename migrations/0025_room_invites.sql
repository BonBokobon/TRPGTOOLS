CREATE TABLE room_invites (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,           -- KPが付けた宛名。初めての人の最初の表示名
  token_hash TEXT NOT NULL UNIQUE,
  version INTEGER NOT NULL DEFAULT 1,
  revoked_at TEXT,
  claimed_by_player_id TEXT REFERENCES players(id) ON DELETE SET NULL,
  claimed_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX room_invites_room_idx ON room_invites(room_id,created_at);

-- Personal invitations retired on transition to multi-room access stay retired.
ALTER TABLE invites ADD COLUMN retired INTEGER NOT NULL DEFAULT 0 CHECK(retired IN (0,1));
