import {
 applyEvent, eventVisibleTo, initialRoomState, parseCommand, presentEvent, snapshotOf,
 type RoomEvent, type StoredRoomState
} from "./room-protocol";
import type { BoardCharacter, Log, RoomRole, RoomVariable } from "../shared/models";

interface SocketIdentity { playerId:string; role:RoomRole; roomId:string; inviteId:string|null; }
interface RoomHubEnv { SESSION_SECRET:string; DB:D1Database; }
const ATTACHMENT_VERSION=2;

/** Read the portrait asset reference from the canonical LibraryCharacterData JSON. */
export function portraitAssetIdFromData(data: unknown): string | null {
 if(!data || typeof data !== "object") return null;
 const value=(data as {portraitAssetId?:unknown}).portraitAssetId;
 return typeof value === "string" && value.length > 0 ? value : null;
}

export class RoomHub {
 private state:DurableObjectState;
 private roomId="";
 private commandQueue:Promise<void>=Promise.resolve();
 private env:RoomHubEnv;
 constructor(state:DurableObjectState,env:RoomHubEnv){this.state=state;this.env=env;}

 async fetch(request:Request):Promise<Response>{
  const url=new URL(request.url);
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
  this.roomId=roomId;
  const pair=new WebSocketPair(),client=pair[0],server=pair[1];
  this.state.acceptWebSocket(server);
  server.serializeAttachment({v:ATTACHMENT_VERSION,roomId,playerId,role:role as RoomRole,inviteId:request.headers.get("x-invite-id")} satisfies SocketIdentity & {v:number});
  const room=await this.getRoom();
  server.send(JSON.stringify({type:"room:snapshot",revision:room.revision,state:snapshotOf(room,playerId,role as RoomRole)}));
  await this.broadcastPresence();
  return new Response(null,{status:101,webSocket:client});
 }

 webSocketMessage(socket:WebSocket,message:string|ArrayBuffer):Promise<void>{
  const task=this.commandQueue.then(()=>this.processMessage(socket,message));
  this.commandQueue=task.catch(()=>undefined);return task;
 }
 private async processMessage(socket:WebSocket,message:string|ArrayBuffer):Promise<void>{
  const identity=this.identity(socket);
  if(!identity){socket.close(1008,"Invalid session");return;}
  this.roomId=identity.roomId;
  if(typeof message!=="string"){socket.send(this.error("INVALID_MESSAGE","Binary messages are not supported."));return;}
  const command=parseCommand(message);
  if(!command){socket.send(this.error("INVALID_MESSAGE","Malformed or unsupported room command."));return;}
  if(identity.role==="spectator"){socket.send(this.error("FORBIDDEN","Spectators cannot modify the room.",command.commandId));return;}
  const room=await this.getRoom();
  if(room.recentCommandIds.includes(command.commandId)){
   socket.send(JSON.stringify({type:"room:ack",commandId:command.commandId,revision:room.revision}));return;
  }
  if(command.expectedRevision!==room.revision){
   socket.send(this.error("REVISION_CONFLICT","Room state changed; apply the latest snapshot and retry.",command.commandId));
   socket.send(JSON.stringify({type:"room:snapshot",revision:room.revision,state:snapshotOf(room,identity.playerId,identity.role)}));return;
  }
  if(command.event.kind==="room:patch"&&identity.role!=="kp"){
   socket.send(this.error("FORBIDDEN","Only the KP can change scene settings.",command.commandId));return;
  }

  let event:RoomEvent|null=null;
  const clientEvent=command.event;
  switch(clientEvent.kind){
   case "log:append":{
    const log:Log={...clientEvent.log,playerId:identity.playerId};
    event={kind:"log:append",log,actorPlayerId:identity.playerId};break;
   }
   case "board-character:upsert":{
    if(clientEvent.character.roomId!==identity.roomId){socket.send(this.error("ROOM_MISMATCH","Character belongs to another room.",command.commandId));return;}
    const library=await this.env.DB.prepare("SELECT id,creator_player_id,visibility,name,status,data_json,revision FROM library_characters WHERE id=?").bind(clientEvent.character.libraryCharacterId).first<any>();
    if(!library){socket.send(this.error("CHARACTER_NOT_FOUND","Library character was not found.",command.commandId));return;}
    if(library.visibility==="creator"&&library.creator_player_id!==identity.playerId){socket.send(this.error("FORBIDDEN","This character is private to its creator.",command.commandId));return;}
    let data:any;
    try{data=JSON.parse(library.data_json);}catch{socket.send(this.error("INVALID_CHARACTER","Stored character data is invalid.",command.commandId));return;}
    if(!data?.derived||!Array.isArray(data.skills)||!Array.isArray(data.inventory)){socket.send(this.error("INVALID_CHARACTER","Stored character data is incomplete.",command.commandId));return;}
    const previous=room.boardCharacters[clientEvent.character.id] as BoardCharacter|undefined;
    const timestamp=new Date().toISOString();
    const character:BoardCharacter={
     id:clientEvent.character.id,roomId:identity.roomId,libraryCharacterId:library.id,name:library.name,
     snapshot:{derived:data.derived,skills:data.skills,inventory:data.inventory,status:library.status},
     portraitAssetId:portraitAssetIdFromData(data),displayNameOverride:clientEvent.character.displayNameOverride,
     secretPresentation:clientEvent.character.secretPresentation,libraryVisibility:library.visibility,
     creatorPlayerId:library.creator_player_id,libraryRevision:library.revision,
     boardRevision:(previous?.boardRevision??0)+1,createdAt:previous?.createdAt??timestamp,updatedAt:timestamp
    };
    event={kind:"board-character:upsert",character,actorPlayerId:identity.playerId};break;
   }
   case "board-character:remove":event={...clientEvent,actorPlayerId:identity.playerId};break;
   case "room:patch":event={...clientEvent,actorPlayerId:identity.playerId};break;
   case "room-variable:upsert":{
    const variable:RoomVariable={...clientEvent.variable,roomId:identity.roomId,updatedByPlayerId:identity.playerId,updatedAt:new Date().toISOString()};
    event={kind:"room-variable:upsert",variable,actorPlayerId:identity.playerId};break;
   }
   case "room-variable:remove":event={...clientEvent,actorPlayerId:identity.playerId};break;
  }
  if(!event)return;
  const next=applyEvent(room,event);
  next.recentCommandIds.push(command.commandId);
  if(next.recentCommandIds.length>500)next.recentCommandIds.splice(0,next.recentCommandIds.length-500);
  await this.state.storage.put("room",next);
  for(const peer of this.state.getWebSockets()){
   const recipient=this.identity(peer);if(!recipient||!eventVisibleTo(event,recipient.playerId,recipient.role))continue;
   try{peer.send(JSON.stringify({type:"room:event",revision:next.revision,commandId:command.commandId,event:presentEvent(event,recipient.playerId)}));}catch{}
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
 private async getRoom():Promise<StoredRoomState>{
  let room=await this.state.storage.get<StoredRoomState>("room");
  if(!room){room=initialRoomState(this.roomId);await this.state.storage.put("room",room);}
  return room;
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
