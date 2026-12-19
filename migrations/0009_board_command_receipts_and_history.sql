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

CREATE TABLE room_action_history (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  actor_player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('boardCharacterVisibility')),
  target_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('visibility')),
  before_json TEXT NOT NULL,
  after_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  previous_mutation_id TEXT
);
CREATE INDEX room_action_history_actor_idx ON room_action_history(room_id, actor_player_id, created_at DESC);

CREATE TABLE board_character_mutation_state (
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('boardCharacterVisibility')),
  target_id TEXT NOT NULL,
  last_mutation_id TEXT NOT NULL,
  PRIMARY KEY (room_id, target_type, target_id)
);
