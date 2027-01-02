import { sheetVisibility } from "../shared/spoiler";
import { saveVariable } from "./room-variable";
import { statusCommand } from "./status-command";
import { parseBoardPalette } from "../shared/board-palette";
import { chatSpeakerName } from "../shared/player-name";
import { moveToken, placeToken, placementOf, type PlacementRow } from "./placements";
import { changeTab, chatScope, tabAccess, type ChatScope } from "./chat-tabs";
import { diceCommand, deliverDice } from "./dice-command";
import { expireDice, rollLog, selectRoll, type Receipt } from "./dice-history";
import { readScene, saveScene } from "./scene";
import { applySettings, defaultSettings, entrySettings } from "./status-settings";
import type { BoardCharacterStatusSettings } from "../shared/models";
import {
 CHARACTER_CHANGE_PATH, eventVisibleTo, initialRoomState, parseCommand, presentEvent, snapshotOf, withServerOwnedLogFields,
 type RoomEvent, type StoredRoomState
} from "./room-protocol";
import type { BoardCharacter, BoardValuesPatch, CharacterStatus, Log, RoomRole, RoomVariable } from "../shared/models";
import { validResourceCurrent } from "../shared/resource-current";
import { normalizeLegacyCharacterData, prepareSyncedCharacterData } from "./characters";
import { copySyncCategories, isSyncSnapshot, librarySnapshot, previewSync, syncCategories } from "./manual-sync";
import type { SyncCategory } from "../shared/models";

interface SocketIdentity { playerId:string; role:RoomRole; roomId:string; inviteId:string|null; }
interface RoomHubEnv { SESSION_SECRET:string; DB:D1Database; ROOM_HUB?:DurableObjectNamespace; }
interface RoomRow { id:string; revision:number; scene_json:string|null; scene_validated:number; }
interface BoardRow extends PlacementRow {
 additional_palette_json:string;
 status_settings_json:string;
 id:string; room_id:string; library_character_id:string; name:string; snapshot_json:string;
 portrait_asset_id:string|null; display_name_override:string|null; secret_presentation:"name-and-portrait"|"anonymous";
 library_visibility:"everyone"|"creator"; creator_player_id:string; library_revision:number;
 board_revision:number; created_at:string; updated_at:string; is_removed:number; image_color:string|null; sync_baseline_json?:string|null; library_data_json?:string; library_status?:CharacterStatus; library_revision_current?:number;
}
type ProfileRow = BoardRow & {visibility:"everyone"|"creator"; spoiler_guard:number; library_name:string; library_data_json:string};
interface VariableRow { sort_order:number; id:string; room_id:string; name:string; expression:string; updated_by_player_id:string; updated_at:string; }
interface LogRow {
 chat_tab_id:string|null;
 id:string; room_id:string; sequence:number; type:Log["type"]; player_id:string|null;
 board_character_id:string|null; content:string; visibility:Log["visibility"];
 visible_to_player_ids_json:string; payload_json:string; created_at:string; speaker_display_name:string; is_anonymous:number;
}
interface EditableBoardRow extends BoardRow {
 spoiler_guard:number; library_visibility_current: "everyone"|"creator"; library_creator_player_id: string; library_revision_current: number;
 library_name: string; library_status: CharacterStatus; library_data_json: string;
}
interface ReceiptRow { payload_fingerprint:string; result:"changed"|"noop"; revision:number; }
const ATTACHMENT_VERSION=2;
function uniqueRoomTimestamp():string{
 const ms=new Date().toISOString().slice(0,23);
 const suffix=String(Number.parseInt(crypto.randomUUID().replace(/-/g,"").slice(0,8),16)%1_000_000_000).padStart(9,"0");
 return `${ms}${suffix}Z`;
}
function canonicalJson(value:unknown):string{
 if(Array.isArray(value)){
  const entries=value.every(item=>isPlainRecord(item)&&typeof item.id==="string")&&new Set(value.map(item=>(item as Record<string,unknown>).id)).size===value.length
   ?[...value].sort((a,b)=>String((a as Record<string,unknown>).id).localeCompare(String((b as Record<string,unknown>).id)))
   :value;
  return `[${entries.map(canonicalJson).join(",")}]`;
 }
 if(value&&typeof value==="object")return `{${Object.entries(value as Record<string,unknown>).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
 return JSON.stringify(value)??"null";
}
async function fingerprint(value:unknown):Promise<string>{
 const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonicalJson(value)));
 return [...new Uint8Array(bytes)].map(v=>v.toString(16).padStart(2,"0")).join("");
}
const isPlainRecord=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==="object"&&!Array.isArray(value);
function validBoundedInteger(value:unknown,min:number,max:number):value is number{return Number.isSafeInteger(value)&&Number(value)>=min&&Number(value)<=max;}
const STATUS_LABEL:Record<CharacterStatus,string>={alive:"生存",dead:"死亡",retired:"引退",missing:"行方不明"};

export function portraitAssetIdFromData(data: unknown): string | null {
 if(!data || typeof data !== "object") return null;
 const value=(data as {portraitAssetId?:unknown}).portraitAssetId;
 return typeof value === "string" && value.length > 0 ? value : null;
}
function parseJson<T>(value:string|null|undefined,fallback:T):T {
 if(!value)return fallback;
 try{return JSON.parse(value) as T;}catch{return fallback;}
}
function boardFromRow(row:BoardRow,occupation:string):BoardCharacter {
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
  occupation,
  id:row.id,roomId:row.room_id,libraryCharacterId:row.library_character_id,name:row.name,
  additionalPalette:parseJson(row.additional_palette_json,[]),
  snapshot,statusSettings:parseJson(row.status_settings_json,defaultSettings()),
  portraitAssetId:row.portrait_asset_id,imageColor:typeof row.image_color==="string"&&/^#[0-9A-F]{6}$/.test(row.image_color)?row.image_color:null,displayNameOverride:row.display_name_override,
  secretPresentation:row.secret_presentation,libraryVisibility:row.library_visibility,
  creatorPlayerId:row.creator_player_id,libraryRevision:Number(row.library_revision),
  boardRevision:Number(row.board_revision),createdAt:row.created_at,updatedAt:row.updated_at
 };
}
function variableFromRow(row:VariableRow):RoomVariable {
 return {id:row.id,roomId:row.room_id,name:row.name,expression:row.expression,sortOrder:row.sort_order,updatedByPlayerId:row.updated_by_player_id,updatedAt:row.updated_at};
}
function logFromRow(row:LogRow):Log {
 return {
  ...(row.chat_tab_id!=null?{chatTabId:row.chat_tab_id}:{}),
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

 private async snapshot(room:StoredRoomState,playerId:string,role:RoomRole,scope?:ChatScope){
   const audience=scope??await chatScope(this.env.DB,room.roomId);
   const chatTabs=audience.chatTabs.filter(t=>tabAccess(audience,t.id,{playerId,role}));
   const visible=new Set(chatTabs.map(t=>t.id));
   // Limit after tab filtering. Traffic in other tabs must not push main chat off screen.
   const windowSql=`FROM logs WHERE room_id=? AND (chat_tab_id IS NULL OR
     chat_tab_id IN (SELECT value FROM json_each(?))) ORDER BY sequence DESC LIMIT 5000`;
   const tabIds=JSON.stringify([...visible]);
   const lines=await this.env.DB.prepare(`SELECT * FROM (SELECT * ${windowSql}) ORDER BY sequence`)
     .bind(room.roomId,tabIds).all<LogRow>();
   const logs=lines.results.map(logFromRow);
   const view=snapshotOf({...room,logs},playerId,role,visible,audience.departed);
   if(logs.some(log=>log.type==="dice")){
     const rows=await this.env.DB.prepare(selectRoll+
       ` WHERE d.room_id=? AND d.state='success' AND d.id IN (SELECT id ${windowSql})`)
       .bind(room.roomId,room.roomId,tabIds).all<Receipt>();
     const positions=new Map(logs.map(log=>[log.id,log.sequence]));
     for(const row of rows.results){
       const position=positions.get(row.id);
       if(position===undefined)continue;
       const log=rollLog(row,playerId,position);
       if(log&&(log.chatTabId==null||visible.has(log.chatTabId)))view.logs.push(log);
     }
     view.logs.sort((a,b)=>a.sequence-b.sequence);
   }
   view.logs=view.logs.map((log,i)=>({...log,sequence:i+1}));
   return {...view,chatTabs,participants:audience.participants};
 }

 private async scheduleDice(roomId:string,deadline:number){
   await this.state.storage.put("diceRoom",roomId);
   const alarm=await this.state.storage.getAlarm();
   if(alarm===null||alarm>deadline)await this.state.storage.setAlarm(deadline);
 }

 async alarm(){
   await this.enqueue(async()=>{
     const roomId=await this.state.storage.get<string>("diceRoom");
     if(!roomId)return;
     const expired=await expireDice(this.env.DB,roomId);
     for(const row of expired.results){
       await deliverDice(this.env.DB,()=>this.dicePeers(),roomId,row.id,row.command_id);
     }
     const deadline=await this.env.DB.prepare("SELECT MIN(deadline) AS next FROM dice_commands WHERE room_id=? AND state='pending'").bind(roomId).first<number>("next");
     if(deadline)await this.state.storage.setAlarm(deadline);
   });
 }

 async fetch(request:Request):Promise<Response>{
  const url=new URL(request.url);
  if(url.pathname===CHARACTER_CHANGE_PATH&&request.method==="POST"){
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
  if(url.pathname==="/internal/refresh-participants"&&request.method==="POST"){
   if(request.headers.get("x-internal-secret")!==this.env.SESSION_SECRET)return new Response("Forbidden",{status:403});
   const roomId=request.headers.get("x-room-id");
   if(!roomId)return new Response("Bad request",{status:400});
   await this.enqueue(async()=>{
    const first=this.dicePeers().values().next().value;
    if(first?.roomId!==roomId)return;
    const {participants}=await chatScope(this.env.DB,roomId);
    await this.broadcastPresence(participants);
   });
   return new Response(null,{status:204});
  }
  if((url.pathname==="/internal/close-room"||url.pathname==="/internal/purge-room")&&request.method==="POST"){
   if(request.headers.get("x-internal-secret")!==this.env.SESSION_SECRET)return new Response("Forbidden",{status:403});
   await this.enqueue(async()=>{
    for(const socket of this.state.getWebSockets())try{socket.close(4003,"Room closed");}catch{}
    if(url.pathname==="/internal/purge-room"){
     await this.state.storage.deleteAlarm();
     await this.state.storage.deleteAll();
    }
   });
   return new Response(null,{status:204});
  }
  if(url.pathname==="/internal/revoke-player"&&request.method==="POST"){
   if(request.headers.get("x-internal-secret")!==this.env.SESSION_SECRET)return new Response("Forbidden",{status:403});
   const body=await request.json().catch(()=>null) as {playerId?:string;inviteId?:string}|null;
   if(!body?.playerId||(!body.inviteId&&!request.headers.get("x-room-id")))return new Response("Bad request",{status:400});
   for(const socket of this.state.getWebSockets()){
    const identity=this.identity(socket);
    if(identity?.playerId===body.playerId&&(body.inviteId?identity.inviteId===body.inviteId:identity.roomId===request.headers.get("x-room-id"))){try{socket.close(body.inviteId?4001:4003,body.inviteId?"Invite revoked or reissued":"Left room");}catch{}}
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
    if(!await this.env.DB.prepare("SELECT 1 FROM room_players WHERE room_id=? AND player_id=? AND role=?").bind(roomId,playerId,role).first())throw new Error("No membership");
    const pair=new WebSocketPair(),socketClient=pair[0],server=pair[1];
    this.state.acceptWebSocket(server);
    server.serializeAttachment({v:ATTACHMENT_VERSION,roomId,playerId,role:role as RoomRole,inviteId:request.headers.get("x-invite-id")} satisfies SocketIdentity & {v:number});
    const state=await this.snapshot(room,playerId,role as RoomRole);
    server.send(JSON.stringify({type:"room:snapshot",revision:room.revision,state}));
    await this.broadcastPresence(state.participants);
    return socketClient;
   });
  }catch{return new Response("Room not found or unavailable",{status:404});}
  return new Response(null,{status:101,webSocket:client});
 }

 private dicePeers(){
   const peers=new Map<WebSocket,SocketIdentity>();
   for(const peer of this.state.getWebSockets()){
     const who=this.identity(peer);
     if(who)peers.set(peer,who);
   }
   return peers;
 }

 // Keep the entire write and delivery in the same per-room queue, including dice.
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
  // A departing client can still have queued frames when the close signal arrives.
  const unavailable=await this.env.DB.prepare(`SELECT 1 FROM rooms r WHERE r.id=? AND
   (r.is_archived=1 OR EXISTS(SELECT 1 FROM room_departures d WHERE d.room_id=r.id AND d.player_id=?))`)
   .bind(identity.roomId,identity.playerId).first();
  if(unavailable){socket.close(4003,"Room unavailable");return;}
  if(typeof message!=="string"){socket.send(this.error("INVALID_MESSAGE","Binary messages are not supported."));return;}
  if(message.length<=65536){
    let input:unknown;
    try{input=JSON.parse(message);}catch{ /* parseCommand reports malformed input */ }
    if(isPlainRecord(input)&&(input.type==="dice:status:get"||
       (isPlainRecord(input.event)&&["dice:roll","dice:publish"].includes(String(input.event.kind))))){
      try{
        await diceCommand({db:this.env.DB,actor:identity,sender:socket,peers:()=>this.dicePeers(),digest:fingerprint,
          room:()=>this.getRoom(identity.roomId),schedule:(room,deadline)=>this.scheduleDice(room,deadline)},input);
      }catch{
        socket.send(this.error("PERSISTENCE_ERROR","ダイスの受付状態を確認してください。",String(input.commandId)));
      }
      return;
    }
  }
  const command=parseCommand(message);
  if(!command){socket.send(this.error("INVALID_MESSAGE","Malformed or unsupported room command."));return;}
  if(identity.role==="spectator"){
   // Only the creator's palette is writable. Check before receipt lookup too:
   // the same player may have submitted the command earlier as a PL.
   const event=command.event;
   if(event.kind!=="board-character:set-palette"){
    socket.send(this.error("FORBIDDEN","Spectators cannot modify the room.",command.commandId));return;
   }
   if(typeof event.boardCharacterId!=="string"||
      !await this.env.DB.prepare(`SELECT 1 FROM board_characters bc
        JOIN library_characters lc ON lc.id=bc.library_character_id
        JOIN room_players rp ON rp.room_id=bc.room_id AND rp.player_id=lc.creator_player_id
        WHERE bc.room_id=? AND bc.id=? AND bc.is_removed=0 AND lc.creator_player_id=? AND rp.role='spectator'`)
       .bind(identity.roomId,event.boardCharacterId,identity.playerId).first()){
    socket.send(this.error("FORBIDDEN","Spectators may edit only their own character palettes.",command.commandId));return;
   }
  }
  if(command.event.kind.startsWith("room-variable:")){
   // Check current membership before disclosing variable conflicts or accepting a replay.
   if(identity.role!=="kp" || !await this.env.DB.prepare("SELECT 1 FROM room_players WHERE room_id=? AND player_id=? AND role='kp'")
    .bind(identity.roomId,identity.playerId).first()){
    socket.send(this.error("FORBIDDEN","Only the room KP can manage room variables.",command.commandId));return;
   }
  }
  if(command.event.kind==="board-character:sync-preview"||command.event.kind==="board-character:sync"){
   try{await this.processManualSync(socket,command,identity);}
   catch{socket.send(this.error("PERSISTENCE_ERROR","The synchronization could not be saved.",command.commandId));}
   return;
  }
  if(command.event.kind==="board-character:status-command"||command.event.kind==="board-character:set-palette"||command.event.kind==="board-character:update-statuses"||command.event.kind==="board-character:update-values"||command.event.kind==="board-character:set-presentation"){
   await this.processBoardMutation(socket,command,identity);
   return;
  }
  const room=await this.getRoom(identity.roomId);
  const recent=await this.state.storage.get<string[]>("recentCommandIds")??[];
  if(recent.includes(command.commandId)){
   socket.send(JSON.stringify({type:"room:ack",commandId:command.commandId,revision:room.revision}));return;
  }
  if(command.expectedRevision!==room.revision){
   socket.send(this.error("REVISION_CONFLICT","Room state changed; apply the latest snapshot and retry.",command.commandId));
   socket.send(JSON.stringify({type:"room:snapshot",revision:room.revision,state:await this.snapshot(room,identity.playerId,identity.role)}));return;
  }
  let event:RoomEvent|null;
  let affected:Set<string>|undefined;
  try{
   const input=command.event;
   if(input.kind==="chat-tab:create"||input.kind==="chat-tab:update"||input.kind==="chat-tab:delete"){
    affected=await changeTab(this.env.DB,identity.roomId,identity,input);
    event=null;
   }else event=await this.persistEvent(input,identity,room);
  }
  catch(error){
   const code=error instanceof Error&&error.message.startsWith("ROOMHUB:")?error.message.slice(8)
    :error instanceof Error&&error.message.includes("PORTRAIT_ASSET_NOT_FOUND")?"ASSET_NOT_FOUND"
    :"PERSISTENCE_ERROR";
   if(code==="REVISION_CONFLICT"){
    const latest=await this.getRoom(identity.roomId);
    socket.send(this.error(code,"Reload the room and retry.",command.commandId));
    socket.send(JSON.stringify({type:"room:snapshot",revision:latest.revision,state:await this.snapshot(latest,identity.playerId,identity.role)}));return;
   }
   const message=code==="INVALID_SCENE"?"Invalid scene or unavailable image."
    :code==="INVALID_INPUT"?"Invalid speaker name."
    :code==="BOARD_CHARACTER_NOT_FOUND"?"Board character was not found in this room."
    :code==="CHARACTER_ID_CONFLICT"?"The requested board-character ID is already in use."
    :code==="CHARACTER_REVISION_CONFLICT"?"The Library character changed. Reload and retry."
    :code==="SECRET_PRESENTATION_CONFLICT"?"secretPresentation can only be changed through the dedicated operation."
    :code==="CHARACTER_NOT_FOUND"?"Library character was not found."
    :code==="ASSET_NOT_FOUND"?"Character portrait asset was not found."
    :code==="FORBIDDEN"?"You are not allowed to use this character."
    :code==="INVALID_CHARACTER"?"Stored character data is invalid."
    :code==="ROOM_NOT_FOUND"?"Room was not found."
    :code==="VARIABLE_NAME_CONFLICT"?"A room variable with that name already exists."
    :code.startsWith("VARIABLE_")?"Invalid room variable definition."
    :code==="ROOM_VARIABLE_NOT_FOUND"?"Room variable was not found."
    :"The room change could not be saved.";
   socket.send(this.error(code,message,command.commandId));return;
  }
  if(affected){
   const next=await this.getRoom(identity.roomId);
   const scope=await chatScope(this.env.DB,identity.roomId);
   await this.state.storage.put("recentCommandIds",[...recent,command.commandId].slice(-500));
   // Replace the whole projection, including on sockets that just lost access.
   const snapshots=new Map<string,string>();
   for(const [peer,who] of this.dicePeers()){
    if(who.roomId!==identity.roomId||scope.departed.has(who.playerId)||!affected.has(who.playerId))continue;
    const key=who.role+":"+who.playerId;
    if(!snapshots.has(key))snapshots.set(key,JSON.stringify({type:"room:snapshot",revision:next.revision,
      state:await this.snapshot(next,who.playerId,who.role,scope)}));
    try{peer.send(snapshots.get(key)!);}catch{}
   }
   socket.send(JSON.stringify({type:"room:ack",commandId:command.commandId,revision:next.revision}));
   return;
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
  if(event.kind==="board-character:upsert"){
   // A simultaneous library save can restrict access after the insert.
   const latest=next.boardCharacters[event.character.id] as BoardCharacter|undefined;
   if(!latest){this.sendSyncRequired(this.state.getWebSockets(),next.revision,command.commandId,next.roomId);return;}
   event.character.libraryVisibility=latest.libraryVisibility;
   event.placement=next.placements?.[event.character.id];
  }
  const tab=event.kind==="log:append"?event.log.chatTabId:null;
  const scope=await chatScope(this.env.DB,identity.roomId);
  for(const peer of this.state.getWebSockets()){
   const recipient=this.identity(peer);
   if(!recipient||scope.departed.has(recipient.playerId)||recipient.roomId!==identity.roomId||
      !eventVisibleTo(event,recipient.playerId,recipient.role,!!scope&&tabAccess(scope,tab,recipient)))continue;
   if(event.kind==="board-character:move"){
    const c=next.boardCharacters[event.boardCharacterId] as BoardCharacter|undefined;
    if(!c||(c.secretPresentation==="anonymous"&&c.creatorPlayerId!==recipient.playerId))continue;
   }
   try{peer.send(JSON.stringify({type:"room:event",revision:next.revision,commandId:command.commandId,event:presentEvent(event.kind==="log:append"?{...event,log:{...event.log,sequence:0}}:event,recipient.playerId,{eventId,roomId:next.roomId,roomRevision:next.revision})}));}catch{}
  }
 }

 private async processManualSync(socket:WebSocket,command:NonNullable<ReturnType<typeof parseCommand>>,identity:SocketIdentity):Promise<void>{
  const event=command.event;
  if(event.kind!=="board-character:sync-preview"&&event.kind!=="board-character:sync")return;
  const db=this.env.DB,roomId=identity.roomId,commandId=command.commandId;
  const fail=(code:string,message:string)=>socket.send(this.error(code,message,commandId));
  if(typeof event.boardCharacterId!=="string"||!event.boardCharacterId||!["to-board","to-library"].includes(String(event.direction))){
   fail("INVALID_SYNC","Invalid synchronization request.");return;
  }
  const direction=event.direction as "to-board"|"to-library";
  const row=await db.prepare(`SELECT bc.*,lc.spoiler_guard,lc.visibility AS library_visibility_current,lc.creator_player_id AS library_creator_player_id,
   lc.revision AS library_revision_current,lc.name AS library_name,lc.status AS library_status,lc.data_json AS library_data_json
   FROM board_characters bc JOIN library_characters lc ON lc.id=bc.library_character_id
   JOIN room_players rp ON rp.room_id=bc.room_id AND rp.player_id=? AND rp.role=?
   WHERE bc.id=? AND bc.room_id=? AND bc.is_removed=0`)
   .bind(identity.playerId,identity.role,event.boardCharacterId,roomId).first<EditableBoardRow>();
  const creator=row?.library_creator_player_id===identity.playerId;
  if(!row||identity.role==="spectator"||(!creator&&(row.library_visibility_current!=="everyone"||row.secret_presentation!=="name-and-portrait"))){
   fail("FORBIDDEN","You are not allowed to synchronize this character.");return;
  }
  const allowed=event.kind==="board-character:sync-preview"?["kind","boardCharacterId","direction"]:
   ["kind","boardCharacterId","direction","categories","expectedBoardRevision","expectedLibraryRevision"];
  if(Object.keys(event).some(k=>!allowed.includes(k))||Object.keys(command).some(k=>!["type","commandId","expectedRevision","event"].includes(k))){
   fail("INVALID_SYNC","Invalid synchronization request.");return;
  }
  const data=normalizeLegacyCharacterData(parseJson(row.library_data_json,{}),row.library_character_id);
  const board=parseJson<BoardCharacter["snapshot"]>(row.snapshot_json,{} as BoardCharacter["snapshot"]);
  const baseline=parseJson<BoardCharacter["snapshot"]>(row.sync_baseline_json,board);
  if(!isSyncSnapshot(board)||!isSyncSnapshot(baseline)){fail("INVALID_SYNC","Stored synchronization data is invalid.");return;}
  const library=librarySnapshot(data,row.library_status);
  const preview=previewSync(baseline,board,library,Number(row.board_revision),Number(row.library_revision_current),direction);
  if(event.kind==="board-character:sync-preview"){
   socket.send(JSON.stringify({type:"room:sync-preview",commandId,direction,boardCharacterId:row.id,
    boardRevision:Number(row.board_revision),libraryRevision:Number(row.library_revision_current),preview}));return;
  }
  const categories=event.categories===undefined?syncCategories:event.categories;
  if(!Array.isArray(categories)||!categories.length||new Set(categories).size!==categories.length||
   categories.some(k=>!syncCategories.includes(k as SyncCategory))||
   !validBoundedInteger(event.expectedBoardRevision,0,Number.MAX_SAFE_INTEGER)||
   !validBoundedInteger(event.expectedLibraryRevision,0,Number.MAX_SAFE_INTEGER)){
   fail("INVALID_SYNC","Invalid synchronization request.");return;
  }
  const keys=categories as SyncCategory[];
  const digest=await fingerprint({event});
  const receipt=await db.prepare("SELECT payload_fingerprint,result,revision FROM room_command_receipts WHERE room_id=? AND actor_player_id=? AND command_id=?")
   .bind(roomId,identity.playerId,commandId).first<ReceiptRow>();
  if(receipt){
   if(receipt.payload_fingerprint!==digest){fail("COMMAND_ID_REUSE","This command ID was already used for a different operation.");return;}
   socket.send(JSON.stringify({type:"room:ack",commandId,revision:Number(receipt.revision),result:receipt.result}));
   if(receipt.result==="changed")this.sendSyncRequired([socket],Number(receipt.revision),commandId,roomId);
   return;
  }
  const conflict=async()=>{
   fail("SYNC_REVISION_CONFLICT","The Library or board changed. Request a new preview.");
   const room=await this.getRoom(roomId);
   socket.send(JSON.stringify({type:"room:snapshot",revision:room.revision,state:await this.snapshot(room,identity.playerId,identity.role)}));
  };
  if(Number(event.expectedBoardRevision)!==Number(row.board_revision)||Number(event.expectedLibraryRevision)!==Number(row.library_revision_current)){
   await conflict();return;
  }
  const source=direction==="to-board"?library:board;
  const nextLibrary=direction==="to-library"?copySyncCategories(library,source,keys):library;
  const libraryChanged=direction==="to-library"&&keys.some(k=>preview.categories[k].changed);
  let nextData=data;
  if(libraryChanged){
   nextData={...data,derived:nextLibrary.derived,skills:nextLibrary.skills,nativeLanguageName:nextLibrary.nativeLanguageName,
    inventory:nextLibrary.inventory,weapons:nextLibrary.weapons,scars:nextLibrary.scars,insanityRecords:nextLibrary.insanityRecords};
   const prepared=prepareSyncedCharacterData(nextData,data);
   if(!prepared){fail("INVALID_SYNC","The synchronized character would be invalid.");return;}
   nextData=prepared;
  }
  // Use the final Library representation, including any resolved legacy modifiers.
  const committed=libraryChanged?librarySnapshot(nextData,nextLibrary.status):library;
  const nextBoard=copySyncCategories(board,committed,keys);
  const nextBaseline=copySyncCategories(baseline,committed,keys);
  const serialized=JSON.stringify(nextBoard),baseJson=JSON.stringify(nextBaseline);
  const changed=serialized!==JSON.stringify(board)||baseJson!==JSON.stringify(baseline)||libraryChanged;
  const timestamp=uniqueRoomTimestamp(),nextBoardRevision=Number(row.board_revision)+1;
  const guard=[row.id,roomId,row.board_revision,row.updated_at,row.library_visibility_current,row.library_creator_player_id,row.library_revision_current];
  const guardSql=`id=? AND room_id=? AND board_revision=? AND updated_at=? AND is_removed=0
   AND EXISTS(SELECT 1 FROM library_characters lc WHERE lc.id=board_characters.library_character_id
    AND lc.visibility=? AND lc.creator_player_id=? AND lc.revision=?)`;
  const statements:D1PreparedStatement[]=[];
  if(changed){
   statements.push(db.prepare(`UPDATE board_characters SET snapshot_json=?,sync_baseline_json=?,library_revision=?,board_revision=?,updated_at=? WHERE ${guardSql}`)
    .bind(serialized,baseJson,Number(row.library_revision_current)+(libraryChanged?1:0),nextBoardRevision,timestamp,...guard));
   if(libraryChanged)statements.push(db.prepare(`UPDATE library_characters SET data_json=?,status=?,revision=revision+1,updated_at=?
    WHERE id=? AND revision=? AND EXISTS(SELECT 1 FROM board_characters WHERE id=? AND board_revision=? AND updated_at=?)`)
    .bind(JSON.stringify(nextData),nextLibrary.status,timestamp,row.library_character_id,row.library_revision_current,row.id,nextBoardRevision,timestamp));
   statements.push(db.prepare(`UPDATE rooms SET revision=revision+1,updated_at=? WHERE id=?
    AND EXISTS(SELECT 1 FROM board_characters WHERE id=? AND board_revision=? AND updated_at=?)`)
    .bind(timestamp,roomId,row.id,nextBoardRevision,timestamp));
   statements.push(db.prepare(`INSERT INTO room_command_receipts(room_id,actor_player_id,command_id,payload_fingerprint,result,revision,created_at)
    SELECT ?,?,?,?,'changed',revision,? FROM rooms WHERE id=?
    AND EXISTS(SELECT 1 FROM board_characters WHERE id=? AND board_revision=? AND updated_at=?)`)
    .bind(roomId,identity.playerId,commandId,digest,timestamp,roomId,row.id,nextBoardRevision,timestamp));
  }else{
   statements.push(db.prepare(`INSERT INTO room_command_receipts(room_id,actor_player_id,command_id,payload_fingerprint,result,revision,created_at)
    SELECT ?,?,?,?,'noop',revision,? FROM rooms WHERE id=?
    AND EXISTS(SELECT 1 FROM board_characters WHERE ${guardSql})`)
    .bind(roomId,identity.playerId,commandId,digest,timestamp,roomId,...guard));
  }
  const results=await db.batch(statements);
  if(results[0]?.meta?.changes!==1){await conflict();return;}
  const saved=await db.prepare("SELECT revision FROM room_command_receipts WHERE room_id=? AND actor_player_id=? AND command_id=?")
   .bind(roomId,identity.playerId,commandId).first<{revision:number}>();
  const revision=Number(saved?.revision);
  socket.send(JSON.stringify({type:"room:ack",commandId,revision,result:changed?"changed":"noop"}));
  if(changed)this.sendSyncRequired(this.state.getWebSockets(),revision,commandId,roomId);
  if(libraryChanged&&this.env.ROOM_HUB&&typeof this.state.waitUntil==="function"){
   const notify=async()=>{
    const rows=await db.prepare("SELECT DISTINCT room_id FROM board_characters WHERE library_character_id=? AND is_removed=0 AND room_id<>?")
     .bind(row.library_character_id,roomId).all<{room_id:string}>();
    await Promise.all((rows.results??[]).map(async other=>{
     try{await this.env.ROOM_HUB!.get(this.env.ROOM_HUB!.idFromName(other.room_id)).fetch(`https://internal${CHARACTER_CHANGE_PATH}`,{
      method:"POST",headers:{"x-internal-secret":this.env.SESSION_SECRET,"content-type":"application/json"},
      body:JSON.stringify({roomId:other.room_id,type:"character.updated"})});}catch{}
    }));
   };
   this.state.waitUntil(notify().catch(()=>undefined));
  }
 }

 private async processBoardMutation(socket:WebSocket,command:NonNullable<ReturnType<typeof parseCommand>>,identity:SocketIdentity):Promise<void>{
  const event=command.event;
  if(event.kind!=="board-character:status-command"&&event.kind!=="board-character:set-palette"&&event.kind!=="board-character:update-statuses"&&event.kind!=="board-character:update-values"&&event.kind!=="board-character:set-presentation")return;
  const db=this.env.DB,roomId=identity.roomId,commandId=command.commandId;
  const extraCommandFields=Object.fromEntries(Object.entries(command).filter(([key])=>!["type","commandId","expectedRevision","event"].includes(key)));
  const businessPayload={event,extraCommandFields};
  const digest=await fingerprint(businessPayload);
  const receipt=await db.prepare("SELECT payload_fingerprint,result,revision FROM room_command_receipts WHERE room_id=? AND actor_player_id=? AND command_id=?")
   .bind(roomId,identity.playerId,commandId).first<ReceiptRow>();
  if(receipt){
   if(receipt.payload_fingerprint!==digest){socket.send(this.error("COMMAND_ID_REUSE","This command ID was already used for a different operation.",commandId));return;}
   socket.send(JSON.stringify({type:"room:ack",commandId,revision:Number(receipt.revision),result:receipt.result}));
   if(receipt.result==="changed")this.sendSyncRequired([socket],Number(receipt.revision),commandId,roomId);
   return;
  }
  // Only the authenticated member and canonical Library record may determine edit permission.
  if(typeof event.boardCharacterId!=="string"||!event.boardCharacterId){socket.send(this.error("FORBIDDEN","You are not allowed to modify this character.",commandId));return;}
  const row=await db.prepare(`SELECT bc.*,lc.spoiler_guard,lc.visibility AS library_visibility_current,lc.creator_player_id AS library_creator_player_id,lc.revision AS library_revision_current,
    lc.name AS library_name,lc.status AS library_status,lc.data_json AS library_data_json
    FROM board_characters bc JOIN library_characters lc ON lc.id=bc.library_character_id
    JOIN room_players rp ON rp.room_id=bc.room_id AND rp.player_id=? AND rp.role=?
    WHERE bc.id=? AND bc.room_id=? AND bc.is_removed=0`)
   .bind(identity.playerId,identity.role,event.boardCharacterId,roomId).first<EditableBoardRow>();
  if(!row){socket.send(this.error("FORBIDDEN","You are not allowed to modify this character.",commandId));return;}
  const isCreator=row.library_creator_player_id===identity.playerId;
  const limited=row.spoiler_guard===1&&!isCreator;
  if(limited&&(event.kind==="board-character:set-palette"||
    ("patch" in event&&isPlainRecord(event.patch)&&("inventory" in event.patch||"weapons" in event.patch)))){
   socket.send(this.error("FORBIDDEN","Only the creator can change these fields.",commandId));return;
  }
  const publicValues=row.library_visibility_current==="everyone"||row.spoiler_guard===1;
  const canEditValues=isCreator||(publicValues&&row.secret_presentation==="name-and-portrait"&&identity.role!=="spectator");
  if(!canEditValues){socket.send(this.error("FORBIDDEN","You are not allowed to modify this character.",commandId));return;}
  const invalidCode=event.kind==="board-character:status-command"?"INVALID_STATUS_COMMAND":
   event.kind==="board-character:set-palette"?"INVALID_PALETTE":
   event.kind==="board-character:set-presentation"?"INVALID_PRESENTATION":"INVALID_BOARD_VALUES_PATCH";
  const allowedCommandKeys=event.kind==="board-character:set-palette"||event.kind==="board-character:status-command"
   ?["kind","boardCharacterId","expectedBoardRevision","text"]
   :event.kind!=="board-character:set-presentation"
   ?["kind","boardCharacterId","expectedBoardRevision","patch","logValues"]
   :["kind","boardCharacterId","expectedBoardRevision","secretPresentation"];
  if(event.kind==="board-character:set-presentation"&&!isCreator){socket.send(this.error("FORBIDDEN","You are not allowed to modify this character.",commandId));return;}
  if(Object.keys(event).some(key=>!allowedCommandKeys.includes(key))||Object.keys(command).some(key=>!["type","commandId","expectedRevision","event"].includes(key))){
   socket.send(this.error(invalidCode,"The board update payload is invalid.",commandId));return;
  }
  const snapshot=parseJson<BoardCharacter["snapshot"]>(row.snapshot_json,{} as BoardCharacter["snapshot"]);
  const timestamp=uniqueRoomTimestamp(),currentRoom=await this.getRoom(roomId);
  if(!Number.isSafeInteger(event.expectedBoardRevision)||Number(event.expectedBoardRevision)<0){
   socket.send(this.error(invalidCode,"The board revision is invalid.",commandId));return;
  }
  if(Number(event.expectedBoardRevision)!==Number(row.board_revision)){
   socket.send(this.error("BOARD_REVISION_CONFLICT","The character changed; reload and retry.",commandId));
   socket.send(JSON.stringify({type:"room:snapshot",revision:currentRoom.revision,state:await this.snapshot(currentRoom,identity.playerId,identity.role)}));return;
  }
  let nextSnapshot=snapshot,changed=false,log:Log|null=null,secretPresentation=row.secret_presentation;
  const settings=parseJson<BoardCharacterStatusSettings>(row.status_settings_json,defaultSettings());
  let nextSettings=settings;
  let paletteJson=row.additional_palette_json;
  if(event.kind==="board-character:set-palette"){
   if(typeof event.text!=="string"){
    socket.send(this.error(invalidCode,"Expected palette text.",commandId));return;
   }
   const {entries,errors}=parseBoardPalette(event.text);
   if(errors.length){
    socket.send(JSON.stringify({type:"room:error",commandId,code:invalidCode,message:"追加パレットの入力を確認してください。",errors}));
    return;
   }
   paletteJson=JSON.stringify(entries);
   changed=paletteJson!==row.additional_palette_json;
  }else if(event.kind!=="board-character:set-presentation"){
   let patch:unknown, logValues:unknown;
   let draws:string[]=[],memo="";
   if(event.kind==="board-character:status-command"){
    const result=await statusCommand(event.text,snapshot,settings);
    if(result.error){socket.send(this.error(result.error,"Invalid status operation.",commandId));return;}
    patch=result.patch;
    draws=result.draws;
    memo=result.memo;
    logValues=true;
   }else{
    patch=event.patch;
    logValues=event.logValues;
   }
   const extraLines:string[]=[];
   if(event.kind==="board-character:update-statuses"||event.kind==="board-character:status-command"){
    const updated=applySettings(settings,patch);
    if(!updated||!isPlainRecord(patch)||typeof logValues!=="boolean"){
     socket.send(this.error("INVALID_BOARD_VALUES_PATCH","Invalid status settings.",commandId));return;
    }
    nextSettings=updated;
    changed=canonicalJson(settings)!==canonicalJson(updated);
    for(const item of updated.additionalStatuses){
     const old=settings.additionalStatuses.find(s=>s.id===item.id);
     if(old&&old.currentValue!==item.currentValue)extraLines.push(`${item.label}: ${old.currentValue} → ${item.currentValue}`);
    }
    patch="currentValues" in patch?{currentValues:patch.currentValues}:undefined;
   }
   if(patch!==undefined||event.kind==="board-character:update-values"){
    const result=this.applyBoardValuesPatch(snapshot,patch,logValues);
    if(!result){socket.send(this.error("INVALID_BOARD_VALUES_PATCH","The board update payload is invalid.",commandId));return;}
    nextSnapshot=result.snapshot;
    changed=changed||result.changed;
   }
   if(logValues&&publicValues&&row.secret_presentation==="name-and-portrait")
    log=await this.buildValuesLog(row,snapshot,nextSnapshot,roomId,identity.playerId,timestamp,extraLines);
   if(log&&draws.length)log.content+="（"+draws.join("、")+"）";
   if(log&&memo)log.content+=" "+memo;
  }else{
   if(event.secretPresentation!=="name-and-portrait"&&event.secretPresentation!=="anonymous"){
    socket.send(this.error("INVALID_PRESENTATION","The presentation value is invalid.",commandId));return;
   }
   secretPresentation=event.secretPresentation;changed=secretPresentation!==row.secret_presentation;
  }
  if(!changed){
   const result=await db.batch([
    db.prepare("DELETE FROM room_command_receipts WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days')"),
    db.prepare(`INSERT INTO room_command_receipts(room_id,actor_player_id,command_id,payload_fingerprint,result,revision,created_at)
     SELECT ?,?,?,?,'noop',?,? WHERE EXISTS(SELECT 1 FROM board_characters bc JOIN library_characters lc ON lc.id=bc.library_character_id
      WHERE bc.id=? AND bc.room_id=? AND bc.board_revision=? AND bc.updated_at=? AND bc.is_removed=0
       AND lc.visibility=? AND lc.creator_player_id=? AND lc.revision=?)`)
     .bind(roomId,identity.playerId,commandId,digest,currentRoom.revision,timestamp,row.id,roomId,row.board_revision,row.updated_at,row.library_visibility_current,row.library_creator_player_id,row.library_revision_current)
   ]);
   if(result[1]?.meta?.changes!==1){
    const latest=await db.prepare(`SELECT bc.board_revision,lc.visibility,lc.creator_player_id,lc.revision AS library_revision
      FROM board_characters bc JOIN library_characters lc ON lc.id=bc.library_character_id
      WHERE bc.id=? AND bc.room_id=? AND bc.is_removed=0`).bind(row.id,roomId).first<{board_revision:number;visibility:string;creator_player_id:string;library_revision:number}>();
    const libraryChanged=!!latest&&(latest.visibility!==row.library_visibility_current||latest.creator_player_id!==row.library_creator_player_id||Number(latest.library_revision)!==Number(row.library_revision_current));
    socket.send(this.error(latest?(libraryChanged?"LIBRARY_VISIBILITY_CONFLICT":"BOARD_REVISION_CONFLICT"):"FORBIDDEN","The character changed; reload and retry.",commandId));
    const latestRoom=await this.getRoom(roomId);
    socket.send(JSON.stringify({type:"room:snapshot",revision:latestRoom.revision,state:await this.snapshot(latestRoom,identity.playerId,identity.role)}));return;
   }
   socket.send(JSON.stringify({type:"room:ack",commandId,revision:currentRoom.revision,result:"noop"}));return;
  }
  const nextBoardRevision=Number(row.board_revision)+1,nextRoomRevision=currentRoom.revision+1;
  const historyId=event.kind==="board-character:set-presentation"?crypto.randomUUID():null;
  const historyState=event.kind==="board-character:set-presentation"
   ?await db.prepare("SELECT last_mutation_id FROM board_character_mutation_state WHERE room_id=? AND target_type='boardCharacterVisibility' AND target_id=?").bind(roomId,row.id).first<{last_mutation_id:string}>():null;
  const [fields,values]=event.kind==="board-character:set-palette"
   ?["additional_palette_json=?",[paletteJson]] as const
   :event.kind==="board-character:set-presentation"
    ?["secret_presentation=?",[secretPresentation]] as const
    :["snapshot_json=?,status_settings_json=?",[JSON.stringify(nextSnapshot),JSON.stringify(nextSettings)]] as const;
  const statements=[
   db.prepare(`UPDATE board_characters SET ${fields},board_revision=?,updated_at=? WHERE id=? AND room_id=? AND board_revision=? AND is_removed=0
    AND EXISTS(SELECT 1 FROM library_characters WHERE id=board_characters.library_character_id AND visibility=? AND creator_player_id=? AND revision=?)
    AND EXISTS(SELECT 1 FROM room_players WHERE room_id=board_characters.room_id AND player_id=? AND role=?)`)
    .bind(...values,nextBoardRevision,timestamp,row.id,roomId,row.board_revision,row.library_visibility_current,row.library_creator_player_id,row.library_revision_current,identity.playerId,identity.role),
   db.prepare("UPDATE rooms SET revision=revision+1,updated_at=? WHERE id=? AND EXISTS(SELECT 1 FROM board_characters WHERE id=? AND board_revision=? AND updated_at=? AND is_removed=0)")
    .bind(timestamp,roomId,row.id,nextBoardRevision,timestamp),
   db.prepare("DELETE FROM room_command_receipts WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days')"),
  ];
  if(historyId){
   statements.push(db.prepare("INSERT INTO room_action_history(id,room_id,actor_player_id,target_type,target_id,action,before_json,after_json,created_at,previous_mutation_id) SELECT ?,?,?, 'boardCharacterVisibility',?,'visibility',?,?,?,? WHERE EXISTS(SELECT 1 FROM board_characters WHERE id=? AND board_revision=? AND updated_at=? AND is_removed=0)")
    .bind(historyId,roomId,identity.playerId,row.id,JSON.stringify({secretPresentation:row.secret_presentation}),JSON.stringify({secretPresentation}),timestamp,historyState?.last_mutation_id??null,row.id,nextBoardRevision,timestamp));
   statements.push(db.prepare("INSERT INTO board_character_mutation_state(room_id,target_type,target_id,last_mutation_id) SELECT ?,'boardCharacterVisibility',?,? WHERE EXISTS(SELECT 1 FROM room_action_history WHERE id=?) ON CONFLICT(room_id,target_type,target_id) DO UPDATE SET last_mutation_id=excluded.last_mutation_id")
    .bind(roomId,row.id,historyId,historyId));
   statements.push(db.prepare("DELETE FROM room_action_history WHERE room_id=? AND actor_player_id=? AND id NOT IN (SELECT id FROM room_action_history WHERE room_id=? AND actor_player_id=? ORDER BY created_at DESC,id DESC LIMIT 5)")
    .bind(roomId,identity.playerId,roomId,identity.playerId));
  }
  if(log)statements.push(db.prepare("INSERT INTO logs(id,room_id,sequence,type,player_id,board_character_id,content,visibility,visible_to_player_ids_json,payload_json,created_at,speaker_display_name,is_anonymous) SELECT ?,?,?,'status',?,?,?,'everyone','[]','{}',?,?,0 WHERE EXISTS(SELECT 1 FROM board_characters WHERE id=? AND board_revision=? AND updated_at=? AND is_removed=0)")
   .bind(log.id,roomId,log.sequence,log.playerId,row.id,log.content,timestamp,log.speakerDisplayName,row.id,nextBoardRevision,timestamp));
  statements.push(db.prepare("INSERT INTO room_command_receipts(room_id,actor_player_id,command_id,payload_fingerprint,result,revision,created_at) SELECT ?,?,?,?,'changed',?,? WHERE EXISTS(SELECT 1 FROM board_characters WHERE id=? AND board_revision=? AND updated_at=? AND is_removed=0)")
   .bind(roomId,identity.playerId,commandId,digest,nextRoomRevision,timestamp,row.id,nextBoardRevision,timestamp));
  const results=await db.batch(statements);
  // meta.changes also counts rows written by triggers (waiting dice previews), so only 0 means the guard failed.
  if(!results[0]?.meta?.changes||!results[1]?.meta?.changes){
   const latest=await db.prepare(`SELECT bc.board_revision,lc.visibility,lc.creator_player_id,lc.revision AS library_revision
     FROM board_characters bc JOIN library_characters lc ON lc.id=bc.library_character_id
     WHERE bc.id=? AND bc.room_id=? AND bc.is_removed=0`).bind(row.id,roomId).first<{board_revision:number;visibility:string;creator_player_id:string;library_revision:number}>();
   if(!latest){socket.send(this.error("FORBIDDEN","You are not allowed to modify this character.",commandId));return;}
   const libraryChanged=latest.visibility!==row.library_visibility_current||latest.creator_player_id!==row.library_creator_player_id||Number(latest.library_revision)!==Number(row.library_revision_current);
   socket.send(this.error(libraryChanged?"LIBRARY_VISIBILITY_CONFLICT":"BOARD_REVISION_CONFLICT","The character changed; reload and retry.",commandId));
   const latestRoom=await this.getRoom(roomId);
   socket.send(JSON.stringify({type:"room:snapshot",revision:latestRoom.revision,state:await this.snapshot(latestRoom,identity.playerId,identity.role)}));return;
  }
  socket.send(JSON.stringify({type:"room:ack",commandId,revision:nextRoomRevision,result:"changed"}));
  if(log){
   const stored={...log,roomId,boardCharacterId:row.id,visibility:"everyone" as const,visibleToPlayerIds:[],payload:{},createdAt:timestamp,type:"status" as const,isAnonymous:false};
   const active=await chatScope(db,roomId);
   for(const [peer,who] of this.dicePeers())if(active.members.some(m=>m.id===who.playerId))try{peer.send(JSON.stringify({type:"room:event",revision:nextRoomRevision,commandId,event:{kind:"log:append",log:{...stored,sequence:0}}}));}catch{}
  }
  this.sendSyncRequired(this.state.getWebSockets(),nextRoomRevision,commandId,roomId);
 }

 private applyBoardValuesPatch(snapshot:BoardCharacter["snapshot"],rawPatch:unknown,rawLogValues:unknown):{snapshot:BoardCharacter["snapshot"];changed:boolean}|null{
  if(!isPlainRecord(rawPatch)||Object.keys(rawPatch).length===0||typeof rawLogValues!=="boolean")return null;
  const allowed=new Set(["currentValues","status","skills","inventory","weapons"]);
  if(Object.keys(rawPatch).some(key=>!allowed.has(key)))return null;
  const next=JSON.parse(JSON.stringify(snapshot)) as BoardCharacter["snapshot"];
  let changed=false;
  if("currentValues" in rawPatch){
   const values=rawPatch.currentValues;
   if(!isPlainRecord(values)||Object.keys(values).some(key=>!["hp","mp","san"].includes(key)))return null;
   for(const [key,value] of Object.entries(values) as ["hp"|"mp"|"san",unknown][]){
    if(!validResourceCurrent(value))return null;
    const resource=next.derived[key];
    if(!resource||!resource.max)return null;
    if(resource.current!==value){resource.current=value as number|null;changed=true;}
   }
  }
  if("status" in rawPatch){
   if(!["alive","dead","retired","missing"].includes(String(rawPatch.status)))return null;
   if(next.status!==rawPatch.status){next.status=rawPatch.status as CharacterStatus;changed=true;}
  }
  if("skills" in rawPatch){
   const entries=rawPatch.skills;
   if(!Array.isArray(entries)||entries.length>500)return null;
   const ids=new Set<string>();
   for(const entry of entries){
    if(!isPlainRecord(entry)||Object.keys(entry).length!==2||typeof entry.id!=="string"||!entry.id||typeof entry.growthChecked!=="boolean"||ids.has(entry.id))return null;
    ids.add(entry.id);
    const skill=next.skills.find(item=>item.id===entry.id);if(!skill)return null;
    if(skill.growthChecked!==entry.growthChecked){skill.growthChecked=entry.growthChecked;changed=true;}
   }
  }
  if("inventory" in rawPatch){
   const entries=rawPatch.inventory;
   if(!Array.isArray(entries)||entries.length>500)return null;
   const ids=new Set<string>();
   for(const entry of entries){
    if(!isPlainRecord(entry)||Object.keys(entry).length!==2||typeof entry.id!=="string"||!entry.id||ids.has(entry.id)||!validBoundedInteger(entry.quantity,0,1_000_000_000))return null;
    ids.add(entry.id);const item=next.inventory.find(value=>value.id===entry.id);if(!item)return null;
    if(item.quantity!==entry.quantity){item.quantity=entry.quantity;changed=true;}
   }
  }
  if("weapons" in rawPatch){
   const entries=rawPatch.weapons;
   if(!Array.isArray(entries)||entries.length>500)return null;
   const ids=new Set<string>();
   for(const entry of entries){
    if(!isPlainRecord(entry)||typeof entry.id!=="string"||!entry.id||ids.has(entry.id)||Object.keys(entry).some(key=>!["id","ammunitionCurrent","durabilityCurrent"].includes(key))||Object.keys(entry).length<2)return null;
    ids.add(entry.id);const weapon=next.weapons.find(value=>value.id===entry.id);if(!weapon)return null;
    for(const [field,target] of [["ammunitionCurrent",weapon.ammunition],["durabilityCurrent",weapon.durability]] as const){
     if(field in entry){const value=entry[field];if(value!==null&&!validBoundedInteger(value,0,1_000_000_000))return null;if(target.current!==value){target.current=value as number|null;changed=true;}}
    }
   }
  }
  return {snapshot:next,changed};
 }

 private async buildValuesLog(row:EditableBoardRow,before:BoardCharacter["snapshot"],after:BoardCharacter["snapshot"],roomId:string,playerId:string,createdAt:string,extraLines:string[]=[]):Promise<Log|null>{
  const labels:[string,number|null,number|null][]=[];
  for(const [key,label] of [["hp","HP"],["mp","MP"],["san","SAN"]] as const){
   const oldValue=before.derived[key]?.current??null,newValue=after.derived[key]?.current??null;
   if(oldValue!==newValue)labels.push([label,oldValue,newValue]);
  }
  if(before.status!==after.status)labels.push(["状態",null,null]);
  if(!labels.length&&!extraLines.length)return null;
  const lines=labels.map(([label,oldValue,newValue])=>label==="状態"
   ?`状態: ${STATUS_LABEL[before.status]} → ${STATUS_LABEL[after.status]}`
   :`${label}: ${oldValue===null?"未設定":oldValue} → ${newValue===null?"未設定":newValue}`);
  lines.push(...extraLines);
  const sequenceRow=await this.env.DB.prepare("SELECT COALESCE(MAX(sequence),0)+1 AS next_sequence FROM logs WHERE room_id=?").bind(roomId).first<{next_sequence:number}>();
  return {id:crypto.randomUUID(),roomId,sequence:Number(sequenceRow?.next_sequence??1),type:"status",playerId:null,boardCharacterId:row.id,content:lines.join("\n"),visibility:"everyone",visibleToPlayerIds:[],payload:{},createdAt,speakerDisplayName:row.display_name_override?.trim()||row.library_name,isAnonymous:false};
 }

 private sendSyncRequired(sockets:WebSocket[],revision:number,commandId:string,roomId:string):void{
  const eventId=crypto.randomUUID();
  for(const peer of sockets){
   if(!this.identity(peer))continue;
   try{peer.send(JSON.stringify({type:"room:event",revision,commandId,event:{kind:"room.sync-required",eventId,type:"room.sync-required",roomId,roomRevision:revision}}));}catch{}
  }
 }

 private async persistEvent(input:NonNullable<ReturnType<typeof parseCommand>>["event"],identity:SocketIdentity,room:StoredRoomState):Promise<RoomEvent|null>{
  const db=this.env.DB,roomId=identity.roomId,timestamp=uniqueRoomTimestamp();
  switch(input.kind){
   case "board-character:move":return moveToken(db,identity,input,room.revision,timestamp);
   case "log:append":{
    const clientLog=input.log;
    if(clientLog.chatTabId!=null&&!tabAccess(await chatScope(db,roomId),clientLog.chatTabId,identity))
      throw new Error("ROOMHUB:FORBIDDEN");
    let speakerDisplayName="？？？";
    let isAnonymous=false;
    if(clientLog.boardCharacterId){
     const character=await db.prepare("SELECT lc.creator_player_id,lc.spoiler_guard,lc.visibility AS library_visibility,lc.name,bc.display_name_override,bc.secret_presentation FROM board_characters bc JOIN library_characters lc ON lc.id=bc.library_character_id WHERE bc.id=? AND bc.room_id=? AND bc.is_removed=0")
      .bind(clientLog.boardCharacterId,roomId).first<{creator_player_id:string;spoiler_guard:number;library_visibility:string;name:string;display_name_override:string|null;secret_presentation:"name-and-portrait"|"anonymous"}>();
     if(!character)throw new Error("ROOMHUB:BOARD_CHARACTER_NOT_FOUND");
     if(character.library_visibility==="creator"&&!character.spoiler_guard&&character.creator_player_id!==identity.playerId)throw new Error("ROOMHUB:FORBIDDEN");
     isAnonymous=character.secret_presentation==="anonymous";
     speakerDisplayName=isAnonymous?"？？？":(character.display_name_override?.trim()||character.name);
    }else{
     const player=await db.prepare("SELECT display_name FROM players WHERE id=?").bind(identity.playerId).first<{display_name:string}>();
     const name=chatSpeakerName(clientLog.speakerName,player?.display_name??"？？？");
     if(name===null)throw new Error("ROOMHUB:INVALID_INPUT");
     speakerDisplayName=name;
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
     db.prepare("INSERT INTO logs(id,room_id,sequence,type,player_id,board_character_id,content,visibility,visible_to_player_ids_json,payload_json,created_at,speaker_display_name,is_anonymous,chat_tab_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind(log.id,roomId,sequence,log.type,identity.playerId,log.boardCharacterId,log.content,log.visibility,JSON.stringify(log.visibleToPlayerIds),JSON.stringify(log.payload),timestamp,speakerDisplayName,isAnonymous?1:0,log.chatTabId??null),
     db.prepare("UPDATE rooms SET revision=revision+1,updated_at=? WHERE id=?").bind(timestamp,roomId)
    ]);
    return {kind:"log:append",log,actorPlayerId:identity.playerId};
   }
   case "board-character:upsert":{
     if(input.character.roomId!==roomId)throw new Error("ROOMHUB:FORBIDDEN");
     const library=await db.prepare("SELECT id,creator_player_id,visibility,spoiler_guard,name,status,data_json,revision FROM library_characters WHERE id=?")
      .bind(input.character.libraryCharacterId).first<any>();
     if(!library)throw new Error("ROOMHUB:CHARACTER_NOT_FOUND");
     const isCreator=library.creator_player_id===identity.playerId;
     if(library.visibility==="creator"&&!library.spoiler_guard&&!isCreator)throw new Error("ROOMHUB:FORBIDDEN");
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
     const preserveExisting=!!existing&&!isTombstone;
     const snapshot=preserveExisting?parseJson<BoardCharacter["snapshot"]>(existing!.snapshot_json as string,{} as BoardCharacter["snapshot"]):{
      abilities:data.abilities,derived:data.derived,skills:data.skills,nativeLanguageName:data.nativeLanguageName,inventory:data.inventory,weapons:data.weapons,
      scars:data.scars,insanityRecords:data.insanityRecords,status:library.status
     };
     const character:BoardCharacter={
      occupation:data.occupation,
      id:requestedId,roomId,libraryCharacterId:library.id,name:library.name,snapshot,
      additionalPalette:preserveExisting?parseJson(existing!.additional_palette_json,[]):[],
      statusSettings:preserveExisting?parseJson(existing!.status_settings_json,defaultSettings()):entrySettings(data.derived),
      portraitAssetId:preserveExisting?existing!.portrait_asset_id:portraitAssetId,imageColor:typeof data.imageColor==="string"&&/^#[0-9A-F]{6}$/.test(data.imageColor)?data.imageColor:null,
      displayNameOverride:input.character.displayNameOverride,secretPresentation,
      libraryVisibility:sheetVisibility(library.visibility,library.spoiler_guard),creatorPlayerId:library.creator_player_id,
      libraryRevision:preserveExisting?Number(existing!.library_revision):Number(library.revision),
      boardRevision:Number(existing?.board_revision??0)+1,createdAt:existing?.created_at??timestamp,updatedAt:timestamp
     };
     if(existing&&!isTombstone){
      const unchanged=existing.name===character.name&&
       JSON.stringify(parseJson(existing.snapshot_json,{}))===JSON.stringify(character.snapshot)&&
       existing.portrait_asset_id===character.portraitAssetId&&
       existing.display_name_override===character.displayNameOverride&&
       existing.secret_presentation===character.secretPresentation&&
       existing.library_visibility===library.visibility&&
       existing.creator_player_id===character.creatorPlayerId&&
       Number(existing.library_revision)===character.libraryRevision;
      if(unchanged)return null;
     }
     const insertSql="INSERT INTO board_characters(id,room_id,library_character_id,name,snapshot_json,portrait_asset_id,display_name_override,secret_presentation,library_visibility,creator_player_id,library_revision,board_revision,created_at,updated_at,status_settings_json,is_removed,entry_revision)";
     const insertValues="SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,(SELECT revision+1 FROM rooms WHERE id=?)";
     const values:any[]=[character.id,roomId,library.id,character.name,JSON.stringify(character.snapshot),character.portraitAssetId,character.displayNameOverride,character.secretPresentation,library.visibility,character.creatorPlayerId,character.libraryRevision,character.boardRevision,character.createdAt,character.updatedAt,JSON.stringify(character.statusSettings),roomId];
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
       entry_revision=CASE WHEN board_characters.is_removed=1 THEN excluded.entry_revision ELSE board_characters.entry_revision END,
       additional_palette_json=CASE WHEN board_characters.is_removed=1 THEN '[]' ELSE board_characters.additional_palette_json END,
       status_settings_json=CASE WHEN board_characters.is_removed=1 THEN excluded.status_settings_json ELSE board_characters.status_settings_json END,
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
      ...(!existing||isTombstone?[placeToken(db,roomId,character.id,timestamp)]:[]),
      db.prepare("UPDATE board_characters SET sync_baseline_json=? WHERE id=? AND board_revision=? AND updated_at=? AND (sync_baseline_json IS NULL OR ?=1)")
       .bind(JSON.stringify(snapshot),character.id,expectedBoardRevision,timestamp,isTombstone?1:0),
      db.prepare("UPDATE rooms SET revision=revision+1,updated_at=? WHERE id=? AND EXISTS(SELECT 1 FROM board_characters WHERE room_id=? AND library_character_id=? AND board_revision=? AND updated_at=? AND is_removed=0)")
       .bind(timestamp,roomId,roomId,library.id,expectedBoardRevision,timestamp)
     ]);
     // meta.changes also counts rows written by triggers (portrait references), so only 0 means the guard failed.
     if(!batchResults[0]?.meta?.changes)throw new Error("ROOMHUB:CHARACTER_REVISION_CONFLICT");
     return {kind:"board-character:upsert",character,actorPlayerId:identity.playerId};
    }
    case "board-character:remove":{
    const row=await db.prepare("SELECT lc.creator_player_id,lc.visibility AS library_visibility,bc.secret_presentation,lc.spoiler_guard,bc.board_revision FROM board_characters bc JOIN library_characters lc ON lc.id=bc.library_character_id WHERE bc.id=? AND bc.room_id=? AND bc.is_removed=0")
     .bind(input.boardCharacterId,roomId).first<{board_revision:number;creator_player_id:string;spoiler_guard:number;library_visibility:"everyone"|"creator";secret_presentation:"name-and-portrait"|"anonymous"}>();
    if(!row)throw new Error("ROOMHUB:BOARD_CHARACTER_NOT_FOUND");
    const [removed]=await db.batch([
     db.prepare(`UPDATE board_characters SET is_removed=1,updated_at=?1
       WHERE id=?2 AND room_id=?3 AND is_removed=0 AND board_revision=?4
       AND EXISTS(SELECT 1 FROM room_players m JOIN rooms r ON r.id=m.room_id
        WHERE m.room_id=?3 AND m.player_id=?5 AND m.role!='spectator' AND r.is_archived=0 AND (
         board_characters.creator_player_id=?5 OR
         (secret_presentation='name-and-portrait' AND EXISTS(SELECT 1 FROM library_characters lc
           WHERE lc.id=board_characters.library_character_id AND (lc.visibility='everyone' OR lc.spoiler_guard=1))) OR
         (m.role='kp' AND EXISTS(SELECT 1 FROM room_departures d WHERE d.room_id=?3
           AND d.player_id=board_characters.creator_player_id)))) RETURNING id`)
      .bind(timestamp,input.boardCharacterId,roomId,row.board_revision,identity.playerId),
     db.prepare("UPDATE rooms SET revision=revision+1,updated_at=? WHERE id=? AND changes()=1").bind(timestamp,roomId)
    ]);
    if(removed.results.length!==1)throw new Error("ROOMHUB:FORBIDDEN");
    return {kind:"board-character:remove",boardCharacterId:input.boardCharacterId,actorPlayerId:identity.playerId,secretPresentation:row.secret_presentation,libraryVisibility:sheetVisibility(row.library_visibility,row.spoiler_guard),creatorPlayerId:row.creator_player_id};
   }
   case "room:patch":{
    const patch=await saveScene(db,identity,room.revision,readScene(room.scene,true),input.patch,timestamp);
    return patch?{kind:"room:patch",patch,actorPlayerId:identity.playerId}:null;
   }
   case "room-variable:reorder":
   case "room-variable:remove-many":
   case "room-variable:upsert":
   case "room-variable:remove":return saveVariable(db,room,identity.playerId,input,timestamp);
   default:return null;
  }
 }

 async webSocketClose(socket:WebSocket):Promise<void>{await this.broadcastPresence(undefined,socket);}
 async webSocketError(socket:WebSocket):Promise<void>{await this.broadcastPresence(undefined,socket);}

 private identity(socket:WebSocket):SocketIdentity|null{
  try{
   const a=socket.deserializeAttachment() as (SocketIdentity&{v:number})|null;
   if(!a||a.v!==ATTACHMENT_VERSION||!a.roomId||!a.playerId||!(a.inviteId===null||typeof a.inviteId==="string")||!["kp","player","spectator"].includes(a.role))return null;
   return a;
  }catch{return null;}
 }
 private async getRoom(roomId:string):Promise<StoredRoomState>{
  const roomRow=await this.env.DB.prepare("SELECT id,revision,scene_json,scene_validated FROM rooms WHERE id=? AND is_archived=0").bind(roomId).first<RoomRow>();
  if(!roomRow)throw new Error("ROOMHUB:ROOM_NOT_FOUND");
  const [boardRows,variableRows,recent]=await Promise.all([
   this.env.DB.prepare("SELECT bc.*,lc.visibility,lc.spoiler_guard,lc.name AS library_name,bp.x,bp.y,bp.z_index,bp.position_revision,json_extract(lc.data_json,'$.imageColor') AS image_color,lc.data_json AS library_data_json,lc.status AS library_status,lc.revision AS library_revision_current FROM board_characters bc LEFT JOIN board_placements bp ON bp.board_id=bc.id JOIN library_characters lc ON lc.id=bc.library_character_id WHERE bc.room_id=? AND bc.is_removed=0 ORDER BY bc.entry_revision,bc.created_at,bc.id").bind(roomId).all<ProfileRow>(),
   this.env.DB.prepare("SELECT * FROM room_variables WHERE room_id=? ORDER BY sort_order,rowid").bind(roomId).all<VariableRow>(),
   this.state.storage.get<string[]>("recentCommandIds")
  ]);
  const state=initialRoomState(roomId);
  state.revision=Number(roomRow.revision);
  state.scene=readScene(parseJson(roomRow.scene_json,{}),roomRow.scene_validated===1);
  state.placements={};
  for(const row of boardRows.results??[]){
   if(row.position_revision!=null)state.placements[row.id]=placementOf(row);
   // Read through to the Library even for old rows whose copied name is stale.
   const data=normalizeLegacyCharacterData(parseJson(row.library_data_json,{}),row.library_character_id);
   const character=boardFromRow({...row,name:row.library_name},data.occupation);
   character.libraryVisibility=sheetVisibility(row.visibility,row.spoiler_guard);
   if(row.library_status&&row.library_revision_current!==undefined){
    const baseline=parseJson<BoardCharacter["snapshot"]>(row.sync_baseline_json,character.snapshot);
    if(!isSyncSnapshot(character.snapshot)||!isSyncSnapshot(baseline)){state.boardCharacters[character.id]=character;continue;}
    const preview=previewSync(baseline,character.snapshot,librarySnapshot(data,row.library_status),character.boardRevision,Number(row.library_revision_current),"to-board");
    character.syncSummary={libraryRevision:Number(row.library_revision_current),categories:Object.fromEntries(syncCategories.map(key=>
     [key,{changed:preview.categories[key].changed,bothChanged:preview.categories[key].bothChanged}])) as NonNullable<BoardCharacter["syncSummary"]>["categories"]};
   }
   state.boardCharacters[character.id]=character;
  }
  for(const row of variableRows.results??[]){const variable=variableFromRow(row);state.variables[variable.id]=variable;}
  state.recentCommandIds=recent??[];
  return state;
 }
 private async broadcastPresence(participants?:ChatScope["participants"],gone?:WebSocket):Promise<void>{
  // getWebSockets() may still return a socket that is closing, so leave those out of the count.
  const peers=new Map([...this.dicePeers()].filter(([socket])=>socket!==gone&&!(socket.readyState>1)));
  const first=peers.values().next().value;
  if(!first)return;
  const playerIds=[...new Set([...peers.values()].map(p=>p.playerId))];
  const payload=JSON.stringify({type:"room:presence",playerIds,participants});
  for(const [socket,who] of peers){
   if(who.roomId===first.roomId)try{socket.send(payload);}catch{}
  }
 }
 private error(code:string,message:string,commandId?:string):string{
  return JSON.stringify({type:"room:error",code,message,...(commandId?{commandId}:{})});
 }
}
