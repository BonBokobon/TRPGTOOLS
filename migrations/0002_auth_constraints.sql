-- Remove the former global single-KP restriction; KP identity is not globally unique.
DROP INDEX IF EXISTS players_single_kp_idx;

-- Short-lived, single-use credentials for browser WebSocket handshakes.
CREATE TABLE IF NOT EXISTS socket_tickets (
  token_hash TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('kp','player','spectator')),
  invite_id TEXT REFERENCES invites(id) ON DELETE CASCADE,
  invite_version INTEGER,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS socket_tickets_expiry_idx ON socket_tickets(expires_at);
