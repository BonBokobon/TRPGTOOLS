import { chatSpeakerName } from "../shared/player-name";
import { chatScope, tabAccess } from "./chat-tabs";
import { evaluate, expand, RollError } from "./dice-engine";
import { diceAudience, notifyRestriction } from "./dice-notices";
import { project, publicationOwner, rollLog, selectRoll, type Receipt, type RollData } from "./dice-history";
import { isRecord, type StoredRoomState } from "./room-protocol";
import type { BoardCharacter, RoomRole } from "../shared/models";

interface Actor {roomId:string;playerId:string;role:RoomRole}
interface Context {
  db:D1Database;
  sender:WebSocket;
  actor:Actor;
  peers:()=>Map<WebSocket,Actor>;
  room:()=>Promise<StoredRoomState>;
  digest:(value:unknown)=>Promise<string>;
  schedule:(roomId:string,deadline:number)=>Promise<void>;
}
const lease=60000;
function send(socket:WebSocket,data:unknown) {
  try { socket.send(JSON.stringify(data)); } catch { /* A receipt survives disconnect. */ }
}
function validId(id:unknown):id is string {
  return typeof id==="string" && !!id.trim() && id.length<=100;
}
function allowed(input:Record<string,unknown>,keys:string[]) {
  return Object.keys(input).every(key=>keys.includes(key));
}

// Read membership and the current reference authority in one D1 snapshot.
// Do not retain a socket list across evaluation, publication or alarm recovery.
export async function deliverDice(db:D1Database,peers:Context["peers"],roomId:string,id:string,commandId:string) {
  const [roll,members]=await db.batch([
    db.prepare(selectRoll+" WHERE d.room_id=? AND d.id=?").bind(roomId,id),
    db.prepare("SELECT player_id,role FROM room_players JOIN rooms ON rooms.id=room_id WHERE room_id=? AND is_archived=0").bind(roomId)
  ]);
  const row=roll.results[0] as unknown as Receipt;
  if (!row) throw new Error("Missing dice receipt");
  const roles=new Map((members.results as {player_id:string;role:RoomRole}[]).map(member=>[member.player_id,member.role]));
  for (const [peer,identity] of peers()) {
    const player=identity.playerId;
    if (identity.roomId!==roomId || roles.get(player)!==identity.role) continue;
    const view=project(row,player);
    if (!view) {
      const log=rollLog(row,player,0);
      if (log) send(peer,{type:"room:event",revision:row.revision,event:{kind:"dice:result",log}});
      continue;
    }
    const envelope={type:"room:event",commandId,revision:row.revision};
    if ("code" in view) {
      send(peer,{...envelope,event:{kind:"dice:error",code:view.code}});
    } else {
      const log=rollLog(row,player,0);
      if (log) send(peer,{...envelope,event:{kind:"dice:result",roll:view,log}});
    }
  }
  return row;
}

export async function diceCommand(ctx:Context, message:Record<string,unknown>) {
  const {db,actor,sender,peers}=ctx;
  const {roomId,playerId}=actor;
  const {commandId,event}=message;
  const error=(code:string)=>send(sender,{type:"room:error",commandId,code,message:"ダイス操作を確認してください。"});
  if (!validId(commandId)) return error("INVALID_MESSAGE");
  const members=await db.prepare(`SELECT p.id,p.display_name,rp.role,r.dice_system FROM room_players rp
    JOIN players p ON p.id=rp.player_id JOIN rooms r ON r.id=rp.room_id WHERE rp.room_id=? AND r.is_archived=0`)
    .bind(roomId).all<{id:string;display_name:string;role:RoomRole;dice_system:string}>();
  const member=members.results.find(m=>m.id===playerId);
  if (!member || member.role!==actor.role || member.role==="spectator") return error("FORBIDDEN");
  let ids=new Set(members.results.map(m=>m.id));
  const key=[roomId,playerId,commandId];
  const lookup=()=>db.prepare("SELECT * FROM dice_commands WHERE room_id=? AND actor=? AND command_id=?").bind(...key).first<Receipt>();
  type Prior = Pick<Receipt,"fingerprint"|"revision"> & {state:Receipt["state"]|"processed"};
  // RoomHub serializes acceptance against tab deletion. A retired key can only
  // acknowledge a retry, never resume evaluation or disclose the old roll.
  const prior=()=>db.prepare(`SELECT fingerprint,revision,state FROM dice_commands WHERE room_id=? AND actor=? AND command_id=?
    UNION ALL SELECT fingerprint,revision,result FROM retired_dice_keys WHERE room_id=? AND actor=? AND command_id=?`)
    .bind(...key,...key).first<Prior>();
  const reply=(receipt:Prior|null)=>{
    if (!receipt || receipt.state==="pending" || receipt.state==="skipped") {
      send(sender,{type:"dice:status",commandId,state:receipt?.state??"unknown",
        retryAfterMs:receipt?.state==="pending"?1000:undefined});
      return;
    }
    const result=["changed","noop"].includes(receipt.state)?receipt.state:"processed";
    send(sender,{type:"room:ack",commandId,revision:receipt.revision,result});
  };

  if (message.type==="dice:status:get") return reply(await prior());
  if (message.type!=="room:command" || !isRecord(event) ||
      !allowed(message,["type","commandId","expectedRevision","event"])) return error("INVALID_MESSAGE");
  const fingerprint=await ctx.digest(event);
  const previous=await prior();
  if (previous) return previous.fingerprint===fingerprint ? reply(previous) : error("COMMAND_ID_REUSE");
  const room=await ctx.room();
  const revision=room.revision;
  const id=crypto.randomUUID();
  const created=new Date().toISOString();
  const generation=crypto.randomUUID();
  const load=(rollId:string)=>db.prepare(selectRoll+" WHERE d.room_id=? AND d.id=?").bind(roomId,rollId).first<Receipt>();
  if (event.kind==="dice:publish") {
    if (!validId(event.rollId) || !validId(event.previewId) || !allowed(event,["kind","rollId","previewId"])) return error("INVALID_MESSAGE");
    const row=await load(event.rollId);
    if (!row || !row.data || row.state!=="success" || publicationOwner(row,JSON.parse(row.data))!==playerId || !project(row,playerId)) return error("FORBIDDEN");
    const token=await db.prepare("SELECT 1 FROM dice_tokens WHERE token=? AND room_id=? AND actor=? AND purpose='preview' AND value=? AND expires>?")
      .bind(event.previewId,roomId,playerId,row.id,Date.now()).first();
    if (!token) return error("PREVIEW_EXPIRED");
    const guard=`EXISTS (SELECT 1 FROM dice_tokens t JOIN room_players m
      ON t.room_id=m.room_id AND t.actor=m.player_id
      WHERE t.token=? AND t.purpose='preview' AND t.value=? AND t.actor=? AND t.room_id=?
      AND t.expires>? AND m.role IN ('kp','player'))`;
    const guardArgs=[event.previewId,row.id,playerId,roomId,Date.now()];
    try {
      const [,receipt]=await db.batch([
        db.prepare("UPDATE dice_commands SET published_by=? WHERE id=? AND room_id=? AND state='success' AND published_by IS NULL AND "+guard)
          .bind(id,row.id,roomId,...guardArgs),
        db.prepare(`INSERT INTO dice_commands(id,room_id,actor,command_id,fingerprint,revision,state,created_at,chat_tab_id)
          SELECT ?,?,?,?,?,?,CASE WHEN published_by=? THEN 'changed' ELSE 'noop' END,?,chat_tab_id FROM dice_commands WHERE id=? AND ${guard}`)
          .bind(id,...key,fingerprint,revision,id,created,row.id,...guardArgs)
      ]);
      if (!receipt.meta.changes) return error("PREVIEW_EXPIRED");
    } catch (cause) {
      // If commit succeeded but its response was lost, still notify the room.
      if ((await lookup())?.id!==id) throw cause;
    }
    const published=await lookup();
    if (published?.state==="changed" && published.id===id) await deliverDice(db,peers,roomId,row.id,commandId);
    return reply(published);
  }
  if (event.kind!=="dice:roll" || !allowed(event,["kind","expression","boardCharacterId","chatTabId","speakerName"]) ||
      typeof event.expression!=="string" || !event.expression.trim() || new TextEncoder().encode(event.expression).length>4096 ||
      (event.boardCharacterId!==null && !validId(event.boardCharacterId))) return error("INVALID_MESSAGE");
  const tabId=event.chatTabId??null;
  if (tabId!==null) {
    const scope=await chatScope(db,roomId);
    if (!tabAccess(scope,tabId,actor)) return error("FORBIDDEN");
    ids=new Set(scope.chatTabs.find(t=>t.id===tabId)!.viewerPlayerIds);
  }
  const characterId=event.boardCharacterId;
  let character:BoardCharacter|undefined;
  if (characterId!==null) {
    const authority=await db.prepare(`SELECT lc.visibility,lc.spoiler_guard,lc.creator_player_id FROM board_characters bc
      JOIN library_characters lc ON lc.id=bc.library_character_id WHERE bc.id=? AND bc.room_id=? AND bc.is_removed=0`)
      .bind(characterId,roomId).first<{visibility:"creator"|"everyone";spoiler_guard:number;creator_player_id:string}>();
    if (!authority || !Object.hasOwn(room.boardCharacters,characterId) ||
        (authority.visibility==="creator" && !authority.spoiler_guard && authority.creator_player_id!==playerId)) return error("FORBIDDEN");
    character={...room.boardCharacters[characterId] as BoardCharacter,libraryVisibility:authority.spoiler_guard?"spoiler":authority.visibility,creatorPlayerId:authority.creator_player_id};
  }
  const speakerDisplayName=character
    ? (character.secretPresentation==="anonymous"?"？？？":character.displayNameOverride?.trim()||character.name)
    : chatSpeakerName(event.speakerName,member.display_name);
  if(speakerDisplayName===null)return error("INVALID_INPUT");
  const {detail,referenced,invalid}=expand(event.expression,Object.values(room.variables),character);
  const secret=/^s/i.test(event.expression.trim());
  const anonymous=character?.secretPresentation==="anonymous";
  const data:RollData={members:[...ids],viewers:[],restricted:secret,referenced,characterId,
    creator:character?.creatorPlayerId??null,isAnonymous:anonymous,
    speakerDisplayName,
    detail,dice:[],outcome:""};
  const context={roomId,members:ids,secret,commandId,revision,sender,sockets:peers(),
    references:referenced && character?[character]:[]};
  const viewers=diceAudience(context);
  data.viewers=[...viewers];
  data.restricted ||= viewers.size<ids.size || (referenced && !!character &&
    (anonymous || character.libraryVisibility==="creator"));
  const deadline=Date.now()+lease;
  await ctx.schedule(roomId,deadline);
  const insert=await db.prepare(`INSERT OR IGNORE INTO dice_commands
    (id,room_id,actor,command_id,fingerprint,revision,state,generation,deadline,created_at,data,chat_tab_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id,...key,fingerprint,revision,viewers.size?"pending":"skipped",
      viewers.size?generation:null,viewers.size?deadline:null,created,viewers.size?JSON.stringify(data):null,tabId).run();
  if (!insert.meta.changes) {
    const winner=await lookup();
    return winner?.fingerprint===fingerprint?reply(winner):error("COMMAND_ID_REUSE");
  }
  notifyRestriction(context,viewers);
  if (!viewers.size) return;
  // A D1 response may be lost after commit. Retry only the same serialized
  // write, never the evaluator or the generation that owns a different stage.
  async function persist(write:()=>Promise<boolean>, matches:(row:Receipt)=>boolean) {
    for (let attempt=0;attempt<2;attempt++) {
      try {
        if (await write()) return true;
      } catch (error) {
        if (attempt===1) {
          const saved=await lookup();
          if (saved && matches(saved)) return true;
          throw error;
        }
      }
      const saved=await lookup();
      if (!saved || saved.id!==id) return false;
      if (matches(saved)) return true;
      if (saved.state!=="pending" || saved.generation!==generation || saved.deadline<=Date.now()) return false;
    }
    return false;
  }
  let stage=0;
  async function checkpoint(drawing:boolean) {
    const payload=JSON.stringify(data);
    const nextStage=stage+Number(drawing);
    const updated=await persist(async()=>{
      const now=Date.now();
      const update=await db.prepare(`UPDATE dice_commands SET data=?,drawing=?,stage=?,deadline=?
        WHERE id=? AND state='pending' AND generation=? AND stage=? AND drawing=? AND deadline>?`)
        .bind(payload,Number(drawing),nextStage,now+lease,id,generation,stage,Number(!drawing),now).run();
      return update.meta.changes===1;
    },row=>row.generation===generation && row.deadline>Date.now() && row.stage===nextStage &&
      row.drawing===Number(drawing) && row.data===payload);
    if (!updated) throw new Error("Lost dice ownership");
    if (drawing) stage++;
  }
  try {
    if (invalid) throw new RollError("DICE_VARIABLE_REFERENCE_ERROR");
    if (member.dice_system!=="Cthulhu") throw new RollError("DICE_UNSUPPORTED_EXPRESSION");
    Object.assign(data,await evaluate(detail,secret,checkpoint));
  } catch (cause) {
    if (!(cause instanceof RollError)) throw cause;
    data.code=cause.code;
  }
  const terminal=data.code?"failed":"success";
  const payload=JSON.stringify(data);
  const saved=await persist(async()=>{
    const statements=[db.prepare(`UPDATE dice_commands SET state=?,data=?,generation=NULL,deadline=NULL,drawing=0
    WHERE id=? AND generation=? AND state='pending' AND deadline>? AND stage=?`)
    .bind(terminal,payload,id,generation,Date.now(),stage)];
    // Keep dice contents invisible until recipient projection. Freeze the display name at roll time.
    if (!data.code) statements.push(db.prepare(`INSERT INTO logs(id,room_id,sequence,type,content,visibility,created_at,speaker_display_name,chat_tab_id)
      SELECT id,room_id,(SELECT COALESCE(MAX(sequence),0)+1 FROM logs WHERE room_id=?),'dice','','players',created_at,?,chat_tab_id
      FROM dice_commands WHERE id=? AND state='success' AND changes()=1`).bind(roomId,speakerDisplayName,id));
    const [done]=await db.batch(statements);
    return done.meta.changes===1;
  },row=>row.state===terminal && row.data===payload);
  if (!saved) return reply(await lookup());
  reply(await deliverDice(db,peers,roomId,id,commandId));
}
