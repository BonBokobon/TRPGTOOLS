-- The current UI opens one room per player. A Google identity must never move
-- between players or gain a different role on a subsequent login.
CREATE TABLE google_links (
  id TEXT PRIMARY KEY NOT NULL,
  subject_hash TEXT NOT NULL UNIQUE,
  player_id TEXT NOT NULL UNIQUE,
  room_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('kp','player')),
  FOREIGN KEY(room_id,player_id) REFERENCES room_players(room_id,player_id) ON DELETE CASCADE
);
CREATE TABLE google_used_nonces (
  nonce TEXT PRIMARY KEY NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX google_nonce_expiry ON google_used_nonces(expires_at);
ALTER TABLE socket_tickets ADD COLUMN google_link_id TEXT REFERENCES google_links(id) ON DELETE CASCADE;
