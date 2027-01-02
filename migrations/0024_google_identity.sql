CREATE TABLE google_links_new (
  id TEXT PRIMARY KEY NOT NULL,
  subject_hash TEXT NOT NULL UNIQUE,
  player_id TEXT NOT NULL UNIQUE REFERENCES players(id) ON DELETE CASCADE,
  room_id TEXT REFERENCES rooms(id) ON DELETE SET NULL, -- 最初に開く部屋。権限には使わない
  role TEXT CHECK(role IN ('kp','player'))              -- 旧 Worker 用。新しいコードは読まない
);
INSERT INTO google_links_new SELECT id,subject_hash,player_id,room_id,role FROM google_links;
DROP TABLE google_links;
ALTER TABLE google_links_new RENAME TO google_links;
CREATE INDEX room_players_player_idx ON room_players(player_id,room_id);
