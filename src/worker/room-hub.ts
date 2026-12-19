import {
 eventVisibleTo, initialRoomState, parseCommand, presentEvent, snapshotOf, withServerOwnedLogFields,
 type RoomEvent, type StoredRoomState
} from "./room-protocol";
import type { BoardCharacter, Log, RoomRole, RoomVariable } from "../shared/models";
import { normalizeLegacyCharacterData } from "./characters";

interface SocketIdentity { playerId:string; role:RoomRole; roomId:string; inviteId:string|null; }
interface RoomHubEnv { SESSION_SECRET:string; DB:D1Database; }
interface RoomRow { id:string; revision:number; scene_json:string|null; }
interface BoardRow {
 id:string; room_id:string; library_character_id:string; name:string; snapshot_json:string;
 portrait_asset_id:string|null; display_name_override:string|null; secret_presentation:"name-and-portrait"|"anonymous";
 library_visibility:"everyone"|"creator"; creator_player_id:string; library_revision:number;
 board_revision:number; created_at:string; updated_at:string; is_removed:number; image_color:string|null;
}
interface VariableRow { id:string; room_id:string; name:string; expression:string; updated_by_player_id:string; updated_at:string; }
interface LogRow {
 id:string; room_id:string; sequence:number; type:Log["type"]; player_id:string|null;
 board_character_id:string|null; content:string; visibility:Log["visibility"];
 visible_to_player_ids_json:string; payload_json:string; created_at:string; speaker_display_name:string; is_anonymous:number;
}
const ATTACHMENT_VERSION=2;
function uniqueRoomTimestamp():string{
 const ms=new Date().toISOString().slice(0,23);
 const suffix=String(Number.parseInt(crypto.randomUUID().replace(/-/g,"").slice(0,8),16)%1_000_000_000).padStart(9,"0");
 return `${ms}${suffix}Z`;
}

export function portraitAssetIdFromData(data: unknown): string | null {
 if(!data || typeof data !== "object") return null;
 const value=(data as {portraitAssetId?:unknown}).portraitAssetId;
 return typeof value === "string" && value.length > 0 ? value : null;
}
function parseJson<T>(value:string|null|undefined,fallback:T):T {
 if(!value)return fallback;
 try{return JSON.parse(value) as T;}catch{return fallback;}
}
function boardFromRow(row:BoardRow):BoardCharacter {
 const snapshot=parseJson(row.snapshot_json,{derived:{} as BoardCharacter["snapshot"]["derived"],skills:[],nativeLanguageName:"日本語",inventory:[],status:"alive"} as unknown as BoardCharacter["snapshot"]);
 const nativeSkill=snapshot.skills.find(skill=>skill.key==="nativeLanguage"||skill.name==="母国語"||/^母国語[（(].+[）)]$/u.test(skill.name));
 if(typeof snapshot.nativeLanguageName!=="string"||!snapshot.nativeLanguageName.trim()||Array.from(snapshot.nativeLanguageName.trim()).length>64){
  const fromSpecialty=nativeSkill?.specialty?.trim();
  const fromLabel=nativeSkill?.name.match(/^母国語[（(](.+)[）)]$/u)?.[1]?.trim();
  const legacyName=fromSpecialty||fromLabel;
  snapshot.nativeLanguageName=legacyName&&Array.from(legacyName).length<=64?legacyName:"日本語";
 }
 snapshot.skills=snapshot.skills.map(skill=>skill.key==="nativeLanguage"||skill.name==="母国語"||/^母国語[（(].+[）)]$/u.test(skill.name)?{...skill,key:"nativeLanguage",name:"母国語",category:"social",specialty:null,isCustom:false}:skill);
 return {
  id:row.id,roomId:row.room_id,libraryCharacterId:row.library_character_id,name:row.name,
  snapshot,
  portraitAssetId:row.portrait_asset_id,imageColor:typeof row.image_color==="string"&&/^#[0-9A-F]{6}$/.test(row.image_color)?row.image_color:null,displayNameOverride:row.display_name_override,
  secretPresentation:row.secret_presentation,libraryVisibility:row.library_visibility,
  creatorPlayerId:row.creator_player_id,libraryRevision:Number(row.library_revision),
  boardRevision:Number(row.board_revision),createdAt:row.created_at,updatedAt:row.updated_at
 };
}
function variableFromRow(row:VariableRow):RoomVariable {
 return {id:row.id,roomId:row.room_id,name:row.name,expression:row.expression,updatedByPlayerId:row.updated_by_player_id,updatedAt:row.updated_at};
}
function logFromRow(row:LogRow):Log {
 return {
  id:row.id,roomId:row.room_id,sequence:Number(row.sequence),type:row.type,playerId:row.player_id,
  boardCharacterId:row.board_character_id,content:row.content,visibility:row.visibility,
  visibleToPlayerIds:parseJson(row.visible_to_player_ids_json,[] as string[]),
  payload:parseJson(row.payload_json,{} as Record<string,unknown>),createdAt:row.created_at,speakerDisplayName:row.speaker_display_name,isAnonymous:row.is_anonymous===1
 };
}

export class RoomHub {
 private state:DurableObjectState;
 private commandQueue:Promise<void>=Promise.resolve();
 private env:RoomHubEnv;
 constructor(state:DurableObjectState,env:RoomHubEnv){this.state=state;this.env=env;}

 async fetch(request:Request):Promise<Response>{
  const url=new URL(request.url);
  if(url.pathname==="/internal/character-change"&&request.method==="POST"){
   if(request.headers.get("x-internal-secret")!==this.env.SESSION_SECRET)return new Response("Forbidden",{status:403});
   const body=await request.json().catch(()=>({})) as {type?:string;roomId?:string};
   await this.enqueue(async()=>{
    const sockets=this.state.getWebSockets();
    const firstIdentity=sockets.map(socket=>this.identity(socket)).find((value):value is SocketIdentity=>!!value);
    const roomId=body.roomId??firstIdentity?.roomId;
    if(!roomId)return;
    const room=await this.getRoom(roomId);
    const eventId=crypto.randomUUID();
    // Send only a generic resync signal. Recipients receive no resource identifier or actor data.
    for(const socket of sockets){
     if(!this.identity(socket))continue;
     try{socket.send(JSON.stringify({type:"room:event",revision:room.revision,event:{kind:"room.sync-required",eventId,type:body.type??"room.sync-required",roomId,roomRevision:room.revision}}));}catch{}
    }
   });
   return new Response(null,{status:204});
  }
  if(url.pathname==="/internal/revoke-player"&&request.method==="POST"){
   if(request.headers.get("x-internal-secret")!==this.env.SESSION_SECRET)return new Response("Forbidden",{status:403});
   const body=await request.json().catch(()=>null) as {playerId?:string;inviteId?:string}|null;
   if(!body?.playerId||!body.inviteId)return new Response("Bad request",{status:400});
   for(const socket of this.state.getWebSockets()){
    const identity=this.identity(socket);
    if(identity?.playerId===body.playerId&&identity.inviteId===body.inviteId){try{socket.close(4001,"Invite revoked or reissued");}catch{}}
   }
   await this.broadcastPresence();return new Response(null,{status:204});
  }
  if(request.headers.get("Upgrade")?.toLowerCase()!=="websocket")return new Response("WebSocket upgrade required",{status:426});
  const roomId=request.headers.get("x-room-id"),playerId=request.headers.get("x-player-id"),role=request.headers.get("x-player-role");
  if(!roomId||!playerId||!["kp","player","spectator"].includes(role??""))return new Response("Unauthorized",{status:401});
  let client:WebSocket;
  try{
   client=await this.enqueue(async()=>{
    const room=await this.getRoom(roomId);
    const pair=new WebSocketPair(),socketClient=pair[0],server=pair[1];
    this.state.acceptWebSocket(server);
    server.serializeAttachment({v:ATTACHMENT_VERSION,roomId,playerId,role:role as RoomRole,inviteId:request.headers.get("x-invite-id")} satisfies SocketIdentity & {v:number});
    server.send(JSON.stringify({type:"room:snapshot",revision:room.revision,state:snapshotOf(room,playerId,role as RoomRole)}));
    return socketClient;
   });
  }catch{return new Response("Room not found or unavailable",{status:404});}
  await this.broadcastPresence();
  return new Response(null,{status:101,webSocket:client});
 }

 webSocketMessage(socket:WebSocket,message:string|ArrayBuffer):Promise<void>{
  return this.enqueue(()=>this.processMessage(socket,message));
 }
 private enqueue<T>(operation:()=>Promise<T>):Promise<T>{
  const task=this.commandQueue.then(operation);
  this.commandQueue=task.then(()=>undefined,()=>undefined);
  return task;
 }
 private async processMessage(socket:WebSocket,message:string|ArrayBuffer):Promise<void>{
  const identity=this.identity(socket);
  if(!identity){socket.close(1008,"Invalid session");return;}
  if(typeof message!=="string"){socket.send(this.error("INVALID_MESSAGE","Binary messages are not supported."));return;}
  const command=parseCommand(message);
  if(!command){socket.send(this.error("INVALID_MESSAGE","Malformed or unsupported room command."));return;}
  if(identity.role==="spectator"){socket.send(this.error("FORBIDDEN","Spectators cannot modify the room.",command.commandId));return;}
  const room=await this.getRoom(identity.roomId);
  const recent=await this.state.storage.get<string[]>("recentCommandIds")??[];
  if(recent.includes(command.commandId)){
   socket.send(JSON.stringify({type:"room:ack",commandId:command.commandId,revision:room.revision}));return;
  }
  if(command.expectedRevision!==room.revision){
   socket.send(this.error("REVISION_CONFLICT","Room state changed; apply the latest snapshot and retry.",command.commandId));
   socket.send(JSON.stringify({type:"room:snapshot",revision:room.revision,state:snapshotOf(room,identity.playerId,identity.role)}));return;
  }
  if(command.event.kind==="room:patch"&&identity.role!=="kp"){
   socket.send(this.error("FORBIDDEN","Only the KP can change scene settings.",command.commandId));return;
  }

  let event:RoomEvent|null;
  try{event=await this.persistEvent(command.event,identity,room);}
  catch(error){
   const code=error instanceof Error&&error.message.startsWith("ROOMHUB:")?error.message.slice(8)
    :error instanceof Error&&error.message.includes("PORTRAIT_ASSET_NOT_FOUND")?"ASSET_NOT_FOUND"
    :"PERSISTENCE_ERROR";
   const message=code==="BOARD_CHARACTER_NOT_FOUND"?"Board character was not found in this room."
    :code==="CHARACTER_ID_CONFLICT"?"The requested board-character ID is already in use."
    :code==="CHARACTER_REVISION_CONFLICT"?"The Library character changed. Reload and retry."
    :code==="SECRET_PRESENTATION_CONFLICT"?"secretPresentation can only be changed through the dedicated operation."
    :code==="CHARACTER_NOT_FOUND"?"Library character was not found."
    :code==="ASSET_NOT_FOUND"?"Character portrait asset was not found."
    :code==="FORBIDDEN"?"You are not allowed to use this character."
    :code==="INVALID_CHARACTER"?"Stored character data is invalid."
    :code==="ROOM_NOT_FOUND"?"Room was not found."
    :code==="VARIABLE_NAME_CONFLICT"?"A room variable with that name already exists."
    :code==="ROOM_VARIABLE_NOT_FOUND"?"Room variable was not found."
    :"The room change could not be saved.";
   socket.send(this.error(code,message,command.commandId));return;
  }
  if(event===null){
   const nextRecent=[...recent,command.commandId].slice(-500);
   await this.state.storage.put("recentCommandIds",nextRecent);
   socket.send(JSON.stringify({type:"room:ack",commandId:command.commandId,revision:room.revision}));
   return;
  }
  const next=await this.getRoom(identity.roomId);
  const nextRecent=[...recent,command.commandId].slice(-500);
  await this.state.storage.put("recentCommandIds",nextRecent);
  next.recentCommandIds=nextRecent;
  const eventId=crypto.randomUUID();
  for(const peer of this.state.getWebSockets()){
   const recipient=this.identity(peer);if(!recipient||!eventVisibleTo(event,recipient.playerId,recipient.role))continue;
   try{peer.send(JSON.stringify({type:"room:event",revision:next.revision,commandId:command.commandId,event:presentEvent(event,recipient.playerId,{eventId,roomId:next.roomId,roomRevision:next.revision})}));}catch{}
  }
 }

 private async persistEvent(input:NonNullable<ReturnType<typeof parseCommand>>["event"],identity:SocketIdentity,room:StoredRoomState):Promise<RoomEvent|null>{
  const db=this.env.DB,roomId=identity.roomId,timestamp=uniqueRoomTimestamp();
  switch(input.kind){
   case "log:append":{
    const clientLog=input.log;
    let speakerDisplayName="？？？";
    let isAnonymous=false;
    if(clientLog.boardCharacterId){
     const character=await db.prepare("SELECT creator_player_id,library_visibility,name,display_name_override,secret_presentation FROM board_characters WHERE id=? AND room_id=? AND is_removed=0")
      .bind(clientLog.boardCharacterId,roomId).first<{creator_player_id:string;library_visibility:string;name:string;display_name_override:string|null;secret_presentation:"name-and-portrait"|"anonymous"}>();
     if(!character)throw new Error("ROOMHUB:BOARD_CHARACTER_NOT_FOUND");
     if(character.library_visibility==="creator"&&character.creator_player_id!==identity.playerId)throw new Error("ROOMHUB:FORBIDDEN");
     isAnonymous=character.secret_presentation==="anonymous";
     speakerDisplayName=isAnonymous?"？？？":(character.display_name_override?.trim()||character.name);
    }else{
     const player=await db.prepare("SELECT display_name FROM players WHERE id=?").bind(identity.playerId).first<{display_name:string}>();
     speakerDisplayName=player?.display_name??"？？？";
    }
    const recipients=clientLog.visibleToPlayerIds??[];
    if(recipients.length){
     const placeholders=recipients.map(()=>"?").join(",");
     const rows=await db.prepare("SELECT player_id FROM room_players WHERE room_id=? AND player_id IN ("+placeholders+")")
      .bind(roomId,...recipients).all<{player_id:string}>();
     if((rows.results??[]).length!==new Set(recipients).size)throw new Error("ROOMHUB:FORBIDDEN");
    }
    const sequenceRow=await db.prepare("SELECT COALESCE(MAX(sequence),0)+1 AS next_sequence FROM logs WHERE room_id=?")
     .bind(roomId).first<{next_sequence:number}>();
    const sequence=Number(sequenceRow?.next_sequence??1);
    const logInput=isAnonymous?{...clientLog,payload:{}}:clientLog;
    const log:Log={...withServerOwnedLogFields(logInput,roomId,identity.playerId,sequence,timestamp),speakerDisplayName,isAnonymous};
    await db.batch([
     db.prepare("INSERT INTO logs(id,room_id,sequence,type,player_id,board_character_id,content,visibility,visible_to_player_ids_json,payload_json,created_at,speaker_display_name,is_anonymous) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind(log.id,roomId,sequence,log.type,identity.playerId,log.boardCharacterId,log.content,log.visibility,JSON.stringify(log.visibleToPlayerIds),JSON.stringify(log.payload),timestamp,speakerDisplayName,isAnonymous?1:0),
     db.prepare("UPDATE rooms SET revision=revision+1,updated_at=? WHERE id=?").bind(timestamp,roomId)
    ]);
    return {kind:"log:append",log,actorPlayerId:identity.playerId};
   }
   case "board-character:upsert":{
     if(input.character.roomId!==roomId)throw new Error("ROOMHUB:FORBIDDEN");
     const library=await db.prepare("SELECT id,creator_player_id,visibility,name,status,data_json,revision FROM library_characters WHERE id=?")
      .bind(input.character.libraryCharacterId).first<any>();
     if(!library)throw new Error("ROOMHUB:CHARACTER_NOT_FOUND");
     const isCreator=library.creator_player_id===identity.playerId;
     if(library.visibility==="creator"&&!isCreator)throw new Error("ROOMHUB:FORBIDDEN");
     const data=normalizeLegacyCharacterData(parseJson<unknown>(library.data_json,null),library.id);
     if(Number(input.character.revision)!==Number(library.revision))throw new Error("ROOMHUB:CHARACTER_REVISION_CONFLICT");
     const existing=await db.prepare("SELECT * FROM board_characters WHERE room_id=? AND library_character_id=?")
      .bind(roomId,library.id).first<BoardRow>();
     const isTombstone=!!existing&&existing.is_removed===1;
     if(existing&&input.character.secretPresentation!==undefined&&input.character.secretPresentation!==existing.secret_presentation)throw new Error("ROOMHUB:SECRET_PRESENTATION_CONFLICT");
     if(!existing&&!isCreator&&input.character.secretPresentation==="anonymous")throw new Error("ROOMHUB:FORBIDDEN");
     if(existing&&!isCreator&&!isTombstone&&Number(existing.library_revision)!==Number(input.character.revision))throw new Error("ROOMHUB:CHARACTER_REVISION_CONFLICT");
     const requestedId=existing?.id??input.character.id;
     const idCollision=await db.prepare("SELECT id,room_id,library_character_id FROM board_characters WHERE id=?")
      .bind(requestedId).first<{id:string;room_id:string;library_character_id:string}>();
     if(idCollision&&(idCollision.room_id!==roomId||idCollision.library_character_id!==library.id))throw new Error("ROOMHUB:CHARACTER_ID_CONFLICT");
     const portraitAssetId=portraitAssetIdFromData(data);
     if(portraitAssetId){
      const asset=await db.prepare("SELECT id FROM player_assets WHERE id=?").bind(portraitAssetId).first<{id:string}>();
      if(!asset)throw new Error("ROOMHUB:ASSET_NOT_FOUND");
     }
     const secretPresentation=existing?.secret_presentation??input.character.secretPresentation??"name-and-portrait";
     const preserveExisting=!isCreator&&!!existing&&!isTombstone;
     const snapshot=preserveExisting?parseJson<BoardCharacter["snapshot"]>(existing!.snapshot_json as string,{} as BoardCharacter["snapshot"]):{
      abilities:data.abilities,derived:data.derived,skills:data.skills,nativeLanguageName:data.nativeLanguageName,inventory:data.inventory,weapons:data.weapons,
      scars:data.scars,insanityRecords:data.insanityRecords,status:library.status
     };
     const character:BoardCharacter={
      id:requestedId,roomId,libraryCharacterId:library.id,name:library.name,snapshot,
      portraitAssetId:preserveExisting?existing!.portrait_asset_id:portraitAssetId,imageColor:typeof data.imageColor==="string"&&/^#[0-9A-F]{6}$/.test(data.imageColor)?data.imageColor:null,
      displayNameOverride:input.character.displayNameOverride,secretPresentation,
      libraryVisibility:library.visibility,creatorPlayerId:library.creator_player_id,
      libraryRevision:preserveExisting?Number(existing!.library_revision):Number(library.revision),
      boardRevision:Number(existing?.board_revision??0)+1,createdAt:existing?.created_at??timestamp,updatedAt:timestamp
     };
     if(existing&&!isTombstone){
      const unchanged=existing.name===character.name&&
       JSON.stringify(parseJson(existing.snapshot_json,{}))===JSON.stringify(character.snapshot)&&
       existing.portrait_asset_id===character.portraitAssetId&&
       existing.display_name_override===character.displayNameOverride&&
       existing.secret_presentation===character.secretPresentation&&
       existing.library_visibility===character.libraryVisibility&&
       existing.creator_player_id===character.creatorPlayerId&&
       Number(existing.library_revision)===character.libraryRevision;
      if(unchanged)return null;
     }
     const insertSql="INSERT INTO board_characters(id,room_id,library_character_id,name,snapshot_json,portrait_asset_id,display_name_override,secret_presentation,library_visibility,creator_player_id,library_revision,board_revision,created_at,updated_at,is_removed)";
     const insertValues="SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,0";
     const values:any[]=[character.id,roomId,library.id,character.name,JSON.stringify(character.snapshot),character.portraitAssetId,character.displayNameOverride,character.secretPresentation,character.libraryVisibility,character.creatorPlayerId,character.libraryRevision,character.boardRevision,character.createdAt,character.updatedAt];
     let upsertSql:string;
     let bindings:any[];
     if(existing){
      // The SELECT guard prevents an existing row removed or changed after the read from being re-created.
      upsertSql=insertSql+" "+insertValues+` FROM board_characters AS guard
       WHERE guard.id=? AND guard.room_id=? AND guard.library_character_id=?
       AND guard.board_revision=? AND guard.library_revision=? AND guard.secret_presentation=?
       AND guard.library_visibility=? AND guard.creator_player_id=? AND guard.is_removed=?
       AND guard.portrait_asset_id IS ?
       AND EXISTS(SELECT 1 FROM library_characters WHERE id=? AND revision=? AND visibility=? AND creator_player_id=?)
       ON CONFLICT DO UPDATE SET
       name=excluded.name,snapshot_json=excluded.snapshot_json,portrait_asset_id=excluded.portrait_asset_id,
       display_name_override=excluded.display_name_override,secret_presentation=excluded.secret_presentation,
       library_visibility=excluded.library_visibility,creator_player_id=excluded.creator_player_id,
       library_revision=excluded.library_revision,board_revision=excluded.board_revision,
       updated_at=excluded.updated_at,is_removed=0
       WHERE board_characters.id=? AND board_characters.board_revision=? AND board_characters.library_revision=?
       AND board_characters.secret_presentation=? AND board_characters.library_visibility=?
       AND board_characters.creator_player_id=? AND board_characters.is_removed=?
       AND board_characters.portrait_asset_id IS ?
       AND EXISTS(SELECT 1 FROM library_characters WHERE id=? AND revision=? AND visibility=? AND creator_player_id=?)`;
      bindings=[
       ...values,
       existing.id,roomId,library.id,Number(existing.board_revision),Number(existing.library_revision),existing.secret_presentation,
       existing.library_visibility,existing.creator_player_id,Number(existing.is_removed),existing.portrait_asset_id,
       library.id,Number(library.revision),library.visibility,library.creator_player_id,
       existing.id,Number(existing.board_revision),Number(existing.library_revision),existing.secret_presentation,existing.library_visibility,
       existing.creator_player_id,Number(existing.is_removed),existing.portrait_asset_id,
       library.id,Number(library.revision),library.visibility,library.creator_player_id
      ];
     }else{
      // A new board row is inserted only while the Library row still has the revision and visibility read above.
      upsertSql=insertSql+" "+insertValues+` FROM library_characters AS guard
       WHERE guard.id=? AND guard.revision=? AND guard.visibility=? AND guard.creator_player_id=?
       ON CONFLICT DO NOTHING`;
      bindings=[...values,library.id,Number(library.revision),library.visibility,library.creator_player_id];
     }
     const expectedBoardRevision=character.boardRevision;
     const batchResults=await db.batch([
      db.prepare(upsertSql).bind(...bindings),
      db.prepare("UPDATE rooms SET revision=revision+1,updated_at=? WHERE id=? AND EXISTS(SELECT 1 FROM board_characters WHERE room_id=? AND library_character_id=? AND board_revision=? AND updated_at=? AND is_removed=0)")
       .bind(timestamp,roomId,roomId,library.id,expectedBoardRevision,timestamp)
     ]);
     if(batchResults[0]?.meta?.changes!==1)throw new Error("ROOMHUB:CHARACTER_REVISION_CONFLICT");
     return {kind:"board-character:upsert",character,actorPlayerId:identity.playerId};
    }
    case "board-character:remove":{
    const row=await db.prepare("SELECT creator_player_id,library_visibility,secret_presentation FROM board_characters WHERE id=? AND room_id=? AND is_removed=0")
     .bind(input.boardCharacterId,roomId).first<{creator_player_id:string;library_visibility:string;secret_presentation:"name-and-portrait"|"anonymous"}>();
    if(!row)throw new Error("ROOMHUB:BOARD_CHARACTER_NOT_FOUND");
    if(row.library_visibility==="creator"&&row.creator_player_id!==identity.playerId)throw new Error("ROOMHUB:FORBIDDEN");
    await db.batch([
     db.prepare("UPDATE board_characters SET is_removed=1,updated_at=? WHERE id=? AND room_id=? AND is_removed=0").bind(timestamp,input.boardCharacterId,roomId),
     db.prepare("UPDATE rooms SET revision=revision+1,updated_at=? WHERE id=?").bind(timestamp,roomId)
    ]);
    return {kind:"board-character:remove",boardCharacterId:input.boardCharacterId,actorPlayerId:identity.playerId,secretPresentation:row.secret_presentation,libraryVisibility:row.library_visibility as "everyone"|"creator",creatorPlayerId:row.creator_player_id};
   }
   case "room:patch":{
    if(identity.role!=="kp")throw new Error("ROOMHUB:FORBIDDEN");
    const scene={...room.scene,...input.patch};
    const result=await db.prepare("UPDATE rooms SET scene_json=?,revision=revision+1,updated_at=? WHERE id=?")
     .bind(JSON.stringify(scene),timestamp,roomId).run();
    if(!result.meta.changes)throw new Error("ROOMHUB:ROOM_NOT_FOUND");
    return {kind:"room:patch",patch:input.patch,actorPlayerId:identity.playerId};
   }
   case "room-variable:upsert":{
    const byId=await db.prepare("SELECT id,room_id,name FROM room_variables WHERE id=?").bind(input.variable.id)
     .first<{id:string;room_id:string;name:string}>();
    if(byId&&byId.room_id!==roomId)throw new Error("ROOMHUB:FORBIDDEN");
    const byName=await db.prepare("SELECT id FROM room_variables WHERE room_id=? AND name=?").bind(roomId,input.variable.name)
     .first<{id:string}>();
    if(byName&&byName.id!==(byId?.id??input.variable.id))throw new Error("ROOMHUB:VARIABLE_NAME_CONFLICT");
    const variable:RoomVariable={id:byId?.id??input.variable.id,roomId,name:input.variable.name,expression:input.variable.expression,updatedByPlayerId:identity.playerId,updatedAt:timestamp};
    await db.batch([
     db.prepare("INSERT INTO room_variables(id,room_id,name,expression,updated_by_player_id,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,expression=excluded.expression,updated_by_player_id=excluded.updated_by_player_id,updated_at=excluded.updated_at")
      .bind(variable.id,roomId,variable.name,variable.expression,identity.playerId,timestamp),
     db.prepare("UPDATE rooms SET revision=revision+1,updated_at=? WHERE id=?").bind(timestamp,roomId)
    ]);
    return {kind:"room-variable:upsert",variable,actorPlayerId:identity.playerId};
   }
   case "room-variable:remove":{
    const row=await db.prepare("SELECT id FROM room_variables WHERE id=? AND room_id=?").bind(input.variableId,roomId).first<{id:string}>();
    if(!row)throw new Error("ROOMHUB:ROOM_VARIABLE_NOT_FOUND");
    await db.batch([
     db.prepare("DELETE FROM room_variables WHERE id=? AND room_id=?").bind(input.variableId,roomId),
     db.prepare("UPDATE rooms SET revision=revision+1,updated_at=? WHERE id=?").bind(timestamp,roomId)
    ]);
    return {kind:"room-variable:remove",variableId:input.variableId,actorPlayerId:identity.playerId};
   }
  }
 }

 async webSocketClose(_socket:WebSocket):Promise<void>{await this.broadcastPresence();}
 async webSocketError(_socket:WebSocket):Promise<void>{await this.broadcastPresence();}

 private identity(socket:WebSocket):SocketIdentity|null{
  try{
   const a=socket.deserializeAttachment() as (SocketIdentity&{v:number})|null;
   if(!a||a.v!==ATTACHMENT_VERSION||!a.roomId||!a.playerId||!(a.inviteId===null||typeof a.inviteId==="string")||!["kp","player","spectator"].includes(a.role))return null;
   return a;
  }catch{return null;}
 }
 private async getRoom(roomId:string):Promise<StoredRoomState>{
  const roomRow=await this.env.DB.prepare("SELECT id,revision,scene_json FROM rooms WHERE id=?").bind(roomId).first<RoomRow>();
  if(!roomRow)throw new Error("ROOMHUB:ROOM_NOT_FOUND");
  const [boardRows,variableRows,logRows,recent]=await Promise.all([
   this.env.DB.prepare("SELECT bc.*,json_extract(lc.data_json,'$.imageColor') AS image_color FROM board_characters bc JOIN library_characters lc ON lc.id=bc.library_character_id WHERE bc.room_id=? AND bc.is_removed=0 ORDER BY bc.created_at,bc.id").bind(roomId).all<BoardRow>(),
   this.env.DB.prepare("SELECT * FROM room_variables WHERE room_id=? ORDER BY name").bind(roomId).all<VariableRow>(),
   this.env.DB.prepare("SELECT * FROM (SELECT * FROM logs WHERE room_id=? ORDER BY sequence DESC LIMIT 5000) ORDER BY sequence ASC").bind(roomId).all<LogRow>(),
   this.state.storage.get<string[]>("recentCommandIds")
  ]);
  const state=initialRoomState(roomId);
  state.revision=Number(roomRow.revision);
  state.scene=parseJson(roomRow.scene_json,{});
  for(const row of boardRows.results??[]){const character=boardFromRow(row);state.boardCharacters[character.id]=character;}
  for(const row of variableRows.results??[]){const variable=variableFromRow(row);state.variables[variable.id]=variable;}
  state.logs=(logRows.results??[]).map(logFromRow);
  state.recentCommandIds=recent??[];
  return state;
 }
 private async broadcastPresence():Promise<void>{
  const playerIds=[...new Set(this.state.getWebSockets().map(s=>this.identity(s)?.playerId).filter((v):v is string=>!!v))];
  const payload=JSON.stringify({type:"room:presence",playerIds});
  for(const socket of this.state.getWebSockets()){try{socket.send(payload);}catch{}}
 }
 private error(code:string,message:string,commandId?:string):string{
  return JSON.stringify({type:"room:error",code,message,...(commandId?{commandId}:{})});
 }
}