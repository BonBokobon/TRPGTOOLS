import { variableExpression } from "./dice-engine";
import { variableProblem } from "../shared/room-variable";
import type { Log, RoomVariable } from "../shared/models";
import type { ClientRoomEvent, RoomEvent, StoredRoomState } from "./room-protocol";

type Mutation = Extract<ClientRoomEvent, {kind:"room-variable:upsert"|"room-variable:remove"}>;

export async function saveVariable(db:D1Database, room:StoredRoomState, actorPlayerId:string, input:Mutation, updatedAt:string):Promise<RoomEvent|null> {
  const {roomId} = room;
  const id = input.kind === "room-variable:remove" ? input.variableId : input.variable.id;
  const definitions = Object.values(room.variables);
  const old = definitions.find(v => v.id === id);
  let mutation:D1PreparedStatement;
  let content:string;
  let event:RoomEvent;
  if (input.kind === "room-variable:remove") {
    if (!old) throw new Error("ROOMHUB:ROOM_VARIABLE_NOT_FOUND");
    mutation = db.prepare("DELETE FROM room_variables WHERE id=? AND room_id=?").bind(id,roomId);
    content = `Deleted room variable "${old.name}".`;
    event = {kind:input.kind,variableId:id,actorPlayerId};
  } else {
    const name = input.variable.name.trim();
    const expression = variableExpression(input.variable.expression);
    if (expression === null) throw new Error("ROOMHUB:VARIABLE_VALUE");
    const variable:RoomVariable = {id,roomId,name,expression,updatedByPlayerId:actorPlayerId,updatedAt};
    if (!old && await db.prepare("SELECT 1 FROM room_variables WHERE id=?").bind(id).first()) throw new Error("ROOMHUB:FORBIDDEN");
    const issue = variableProblem(definitions,variable);
    if (issue) throw new Error("ROOMHUB:"+issue);
    // One substitution pass suffices after the two-level graph check. Keep
    // unknown labels symbolic so a future character value is never guessed.
    const after = definitions.filter(v => v.id !== id).concat(variable);
    const values = new Map(after.map(v => [v.name,v.expression]));
    for (const item of after) {
      if (item.id !== id && !item.expression.includes("{"+name+"}")) continue;
      const expanded = item.expression.replace(/\{([^{}]+)\}/g,(ref,key:string) =>
        values.has(key) ? "("+values.get(key)+")" : ref);
      if (expanded.length>16384 || variableExpression(expanded) === null) throw new Error("ROOMHUB:VARIABLE_VALUE");
    }
    if (old?.name === name && old.expression === expression) return null;
    mutation = old
      ? db.prepare("UPDATE room_variables SET name=?,expression=?,updated_by_player_id=?,updated_at=? WHERE id=? AND room_id=?")
          .bind(name,expression,actorPlayerId,updatedAt,id,roomId)
      : db.prepare("INSERT INTO room_variables(id,room_id,name,expression,updated_by_player_id,updated_at) VALUES(?,?,?,?,?,?)")
          .bind(id,roomId,name,expression,actorPlayerId,updatedAt);
    content = !old ? `Created room variable "${name}" (${expression}).`
      : old.name === name ? `Updated room variable "${name}" (${old.expression} → ${expression}).`
      : `Updated room variable "${old.name}" (${old.expression}) → "${name}" (${expression}).`;
    event = {kind:input.kind,variable,actorPlayerId};
  }
  // Never expose the global sequence across private chat tabs.
  const systemLog:Log = {id:crypto.randomUUID(),roomId,sequence:0,type:"system",playerId:null,boardCharacterId:null,
    content,visibility:"everyone",visibleToPlayerIds:[],payload:{},createdAt:updatedAt,speakerDisplayName:"Cheese Nan System",isAnonymous:false};
  await db.batch([
    mutation,
    db.prepare(`INSERT INTO logs(id,room_id,sequence,type,content,created_at,speaker_display_name)
      SELECT ?,?,COALESCE(MAX(sequence),0)+1,'system',?,?,? FROM logs WHERE room_id=?`)
      .bind(systemLog.id,roomId,content,updatedAt,systemLog.speakerDisplayName,roomId),
    db.prepare("UPDATE rooms SET revision=revision+1,updated_at=? WHERE id=?").bind(updatedAt,roomId)
  ]);
  return {...event,systemLog};
}
