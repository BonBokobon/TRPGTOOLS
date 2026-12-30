import { variableExpression } from "./dice-engine";
import { orderedVariables, variableProblem } from "../shared/room-variable";
import type { Log, RoomVariable } from "../shared/models";
import type { ClientRoomEvent, RoomEvent, StoredRoomState } from "./room-protocol";

type Mutation = Extract<ClientRoomEvent, {kind:`room-variable:${string}`}>;

export async function saveVariable(db:D1Database, room:StoredRoomState, actorPlayerId:string, input:Mutation, updatedAt:string):Promise<RoomEvent|null> {
  const {roomId} = room;
  const definitions = orderedVariables(room.variables);
  const bump = db.prepare("UPDATE rooms SET revision=revision+1,updated_at=? WHERE id=?").bind(updatedAt,roomId);
  if (input.kind === "room-variable:reorder") {
    const ids = input.variableIds;
    // The protocol already rejects duplicate IDs. Only a full permutation is valid.
    if (ids.length !== definitions.length || definitions.some(v => !ids.includes(v.id)))
      throw new Error("ROOMHUB:ROOM_VARIABLE_NOT_FOUND");
    if (definitions.every((v,i) => v.id === ids[i])) return null;
    await db.batch([
      db.prepare(`UPDATE room_variables SET sort_order=(
        SELECT key+1 FROM json_each(?) WHERE value=room_variables.id
      ) WHERE room_id=?`).bind(JSON.stringify(ids),roomId),
      bump
    ]);
    return {kind:input.kind,variableIds:ids,actorPlayerId};
  }
  let mutation:D1PreparedStatement;
  let content:string;
  let event:RoomEvent;
  if (input.kind === "room-variable:remove" || input.kind === "room-variable:remove-many") {
    const ids = input.kind === "room-variable:remove" ? [input.variableId] : input.variableIds;
    const targets = definitions.filter(v => ids.includes(v.id));
    if (targets.length !== ids.length) throw new Error("ROOMHUB:ROOM_VARIABLE_NOT_FOUND");
    mutation = db.prepare("DELETE FROM room_variables WHERE room_id=? AND id IN (SELECT value FROM json_each(?))")
      .bind(roomId, JSON.stringify(ids));
    content = targets.length === 1 ? `Deleted room variable "${targets[0].name}".`
      : `Deleted room variables ${targets.map(v => '"'+v.name+'"').join(", ")}.`;
    event = input.kind === "room-variable:remove" ? {kind:input.kind,variableId:input.variableId,actorPlayerId}
      : {kind:input.kind,variableIds:ids,actorPlayerId};
  } else {
    const id = input.variable.id;
    const old = definitions.find(v => v.id === id);
    const name = input.variable.name.trim();
    const expression = variableExpression(input.variable.expression);
    if (expression === null) throw new Error("ROOMHUB:VARIABLE_VALUE");
    const sortOrder = old?.sortOrder ?? (definitions.at(-1)?.sortOrder ?? 0)+1;
    const variable:RoomVariable = {id,roomId,name,expression,sortOrder,updatedByPlayerId:actorPlayerId,updatedAt};
    if (!old && await db.prepare("SELECT 1 FROM room_variables WHERE id=?").bind(id).first()) throw new Error("ROOMHUB:FORBIDDEN");
    const issue = variableProblem(definitions,variable,expanded => variableExpression(expanded) !== null);
    if (issue) throw new Error("ROOMHUB:"+issue);
    if (old?.name === name && old.expression === expression) return null;
    mutation = old
      ? db.prepare("UPDATE room_variables SET name=?,expression=?,updated_by_player_id=?,updated_at=? WHERE id=? AND room_id=?")
          .bind(name,expression,actorPlayerId,updatedAt,id,roomId)
      : db.prepare("INSERT INTO room_variables(id,room_id,name,expression,updated_by_player_id,updated_at,sort_order) VALUES(?,?,?,?,?,?,?)")
          .bind(id,roomId,name,expression,actorPlayerId,updatedAt,sortOrder);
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
    bump
  ]);
  return {...event,systemLog};
}
