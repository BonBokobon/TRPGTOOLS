DROP VIEW kp_recovery_owner;
CREATE TABLE bootstrap_state_new (
  singleton INTEGER PRIMARY KEY CHECK (singleton=1),
  player_id TEXT NOT NULL REFERENCES players(id),
  room_id TEXT REFERENCES rooms(id) ON DELETE SET NULL, -- 行は残す（再初期化を防ぐ）
  created_at TEXT NOT NULL
);
INSERT INTO bootstrap_state_new SELECT * FROM bootstrap_state;
DROP TABLE bootstrap_state;
ALTER TABLE bootstrap_state_new RENAME TO bootstrap_state;
-- Only the original, still active room owner can recover access.
CREATE VIEW kp_recovery_owner AS
SELECT p.id AS player_id, r.id AS room_id
FROM bootstrap_state b
JOIN players p ON p.id=b.player_id AND p.is_kp=1
JOIN rooms r ON r.id=b.room_id AND r.created_by_player_id=p.id AND r.is_archived=0
JOIN room_players m ON m.room_id=r.id AND m.player_id=p.id AND m.role='kp'
WHERE b.singleton=1;


ALTER TABLE rooms ADD COLUMN delete_after TEXT; -- 完全に消す日時。NULL なら削除していない
CREATE INDEX rooms_delete_after_idx ON rooms(delete_after) WHERE delete_after IS NOT NULL;
CREATE INDEX logs_board_character_idx ON logs(board_character_id) WHERE board_character_id IS NOT NULL;
CREATE TABLE room_departures ( -- 自分で抜けた記録。これがある人だけが戻れる
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('player','spectator')), -- 抜けたときの役割。戻るときに上げない
  joined_at TEXT NOT NULL, -- 戻るときに元の値へ。参加者の並びが変わらない
  left_at TEXT NOT NULL,
  PRIMARY KEY(player_id,room_id)
);
CREATE INDEX room_departures_room_idx ON room_departures(room_id);
