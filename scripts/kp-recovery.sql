INSERT INTO kp_recovery(singleton,player_id,room_id,token_hash,expires_at)
SELECT 1,player_id,room_id,'__HASH__',unixepoch()+600
FROM kp_recovery_owner WHERE TRUE
ON CONFLICT(singleton) DO UPDATE SET player_id=excluded.player_id,
  room_id=excluded.room_id, token_hash=excluded.token_hash, expires_at=excluded.expires_at
RETURNING expires_at;
