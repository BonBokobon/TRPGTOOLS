CREATE TABLE room_command_receipts (
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  actor_player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  command_id TEXT NOT NULL,
  payload_fingerprint TEXT NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('changed','noop')),
  revision INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (room_id, actor_player_id, command_id)
);
CREATE INDEX room_command_receipts_created_idx ON room_command_receipts(created_at);
