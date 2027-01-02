import { nextPlacement, type BoardMove, type BoardPlacement } from "../shared/placement";
import type { RoomRole } from "../shared/models";

export interface PlacementRow {
  x: number; y: number; z_index: number; position_revision: number;
}

export function placementOf(row: PlacementRow): BoardPlacement {
  return { position: { x: row.x, y: row.y }, zIndex: row.z_index, positionRevision: row.position_revision };
}

export async function moveToken(db: D1Database, actor: {roomId:string;playerId:string;role:RoomRole},
  move: BoardMove, revision: number, timestamp: string) {
  const { roomId, playerId, role } = actor;
  const id = move.boardCharacterId;
  const guard = `FROM board_characters b JOIN library_characters l ON l.id=b.library_character_id
    JOIN room_players rp ON rp.room_id=b.room_id AND rp.player_id=? AND rp.role=? AND rp.role IN ('kp','player')
    WHERE b.room_id=? AND b.id=? AND b.is_removed=0 AND (l.creator_player_id=? OR
      ((l.visibility='everyone' OR l.spoiler_guard=1) AND b.secret_presentation='name-and-portrait'))`;
  const args = [playerId,role,roomId,id,playerId];
  const row = await db.prepare(`SELECT * FROM board_placements WHERE board_id=? AND EXISTS(SELECT 1 ${guard})`)
    .bind(id,...args).first<PlacementRow>();
  if (!row) throw new Error("ROOMHUB:FORBIDDEN");
  if (revision !== move.expectedRoomRevision || row.position_revision !== move.expectedPositionRevision)
    throw new Error("ROOMHUB:REVISION_CONFLICT");
  const before = placementOf(row);
  const after = nextPlacement(before,move);
  if (!after) throw new Error("ROOMHUB:INVALID_POSITION");
  if (after === before) return null;

  const mutation = crypto.randomUUID();
  const action = before.position.x === after.position.x && before.position.y === after.position.y ? "update" : "move";
  const result = await db.batch([
    db.prepare(`UPDATE board_placements SET x=?,y=?,z_index=?,position_revision=position_revision+1,mutation_id=?
      WHERE board_id=? AND position_revision=? AND EXISTS(SELECT 1 ${guard})
      AND EXISTS(SELECT 1 FROM rooms WHERE id=? AND revision=?) RETURNING position_revision`)
      .bind(after.position.x,after.position.y,after.zIndex,mutation,id,before.positionRevision,...args,roomId,revision),
    db.prepare(`UPDATE rooms SET revision=revision+1,updated_at=? WHERE id=?
      AND EXISTS(SELECT 1 FROM board_placements WHERE board_id=? AND mutation_id=?)`).bind(timestamp,roomId,id,mutation),
    db.prepare(`INSERT INTO room_action_history(id,room_id,actor_player_id,target_type,target_id,action,before_json,after_json,created_at,previous_mutation_id)
      SELECT ?,?,?,'boardCharacterPosition',?,?,?,?,?,(SELECT last_mutation_id FROM board_character_mutation_state
        WHERE room_id=? AND target_type='boardCharacterPosition' AND target_id=?)
      FROM board_placements WHERE board_id=? AND mutation_id=?`)
      .bind(mutation,roomId,playerId,id,action,JSON.stringify(before),JSON.stringify(after),timestamp,roomId,id,id,mutation),
    db.prepare(`INSERT INTO board_character_mutation_state(room_id,target_type,target_id,last_mutation_id)
      SELECT room_id,target_type,target_id,id FROM room_action_history WHERE id=?
      ON CONFLICT(room_id,target_type,target_id) DO UPDATE SET last_mutation_id=excluded.last_mutation_id`).bind(mutation),
    db.prepare(`DELETE FROM room_action_history WHERE room_id=? AND actor_player_id=?
      AND EXISTS(SELECT 1 FROM room_action_history WHERE id=?) AND id NOT IN
      (SELECT id FROM room_action_history WHERE room_id=? AND actor_player_id=? ORDER BY created_at DESC,id DESC LIMIT 5)`)
      .bind(roomId,playerId,mutation,roomId,playerId)
  ]);
  if (!result[0].results.length) throw new Error("ROOMHUB:REVISION_CONFLICT");
  return {kind:move.kind,boardCharacterId:id,placement:after};
}

// Pick the first free slot, including after removal and re-entry. Public slots
// never depend on the presence of anonymous characters.
export function placeToken(db:D1Database, roomId:string, id:string, timestamp:string) {
  return db.prepare(`INSERT INTO board_placements(board_id,x,y)
    WITH RECURSIVE slots(n) AS (
      SELECT 0 UNION ALL SELECT n+1 FROM slots WHERE n<(SELECT 2*count(*) FROM board_characters WHERE room_id=? AND is_removed=0)
    ), candidates AS (
      SELECT n,b.id,b.creator_player_id,b.secret_presentation,60+55*(n%17) AS x,60+100*(n/17)+50*(b.secret_presentation='anonymous') AS y
      FROM slots JOIN board_characters b ON b.id=? AND b.room_id=? AND b.updated_at=? AND b.is_removed=0
    )
    SELECT c.id,c.x,c.y FROM candidates c WHERE NOT EXISTS (
      SELECT 1 FROM board_placements p JOIN board_characters b ON b.id=p.board_id
      WHERE b.room_id=? AND b.secret_presentation=c.secret_presentation AND (b.secret_presentation!='anonymous' OR b.creator_player_id=c.creator_player_id) AND abs(p.x-c.x)<40 AND abs(p.y-c.y)<40
    ) ORDER BY n LIMIT 1`).bind(roomId,id,roomId,timestamp,roomId);
}
