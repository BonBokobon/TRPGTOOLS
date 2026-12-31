-- Only the original, still active room owner can recover access.
CREATE VIEW kp_recovery_owner AS
SELECT p.id AS player_id, r.id AS room_id
FROM bootstrap_state b
JOIN players p ON p.id=b.player_id AND p.is_kp=1
JOIN rooms r ON r.id=b.room_id AND r.created_by_player_id=p.id AND r.is_archived=0
JOIN room_players m ON m.room_id=r.id AND m.player_id=p.id AND m.role='kp'
WHERE b.singleton=1;

CREATE TABLE kp_recovery (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL CHECK(length(token_hash)=64),
  expires_at INTEGER NOT NULL
);
