CREATE TABLE bootstrap_state (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  player_id TEXT NOT NULL REFERENCES players(id),
  room_id TEXT NOT NULL REFERENCES rooms(id),
  created_at TEXT NOT NULL
);
