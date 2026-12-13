import type { BoardCharacter, Log, RoomVariable } from "../shared/models";

export type ClientLogInput = Pick<Log,"id"|"type"|"boardCharacterId"|"content"|"visibility"|"visibleToPlayerIds"|"payload">;
export type ClientRoomEvent =
 | { kind:"log:append"; log:ClientLogInput }
 | { kind:"board-character:upsert"; character:{id:string;roomId:string;libraryCharacterId:string;secretPresentation?:"name-and-portrait"|"anonymous";displayNameOverride:string|null;revision:number} }
 | { kind:"board-character:remove"; boardCharacterId:string }
 | { kind:"room:patch"; patch:Record<string,unknown> }
 | { kind:"room-variable:upsert"; variable:Pick<RoomVariable,"id"|"name"|"expression"> }
 | { kind:"room-variable:remove"; variableId:string };

export type RoomEvent =
 | { kind:"log:append"; log:Log; actorPlayerId:string }
 | { kind:"board-character:upsert"; character:BoardCharacter; actorPlayerId:string }
 | { kind:"board-character:remove"; boardCharacterId:string; actorPlayerId:string; secretPresentation:"name-and-portrait"|"anonymous"; libraryVisibility:"everyone"|"creator"; creatorPlayerId:string }
 | { kind:"room:patch"; patch:Record<string,unknown>; actorPlayerId:string }
 | { kind:"room-variable:upsert"; variable:RoomVariable; actorPlayerId:string }
 | { kind:"room-variable:remove"; variableId:string; actorPlayerId:string };

export interface RoomSnapshot {
 roomId:string; revision:number; scene:Record<string,unknown>;
 boardCharacters:Record<string,unknown>; variables:Record<string,RoomVariable>; logs:Log[];
}
export interface StoredRoomState extends RoomSnapshot { recentCommandIds:string[]; }
export interface ClientCommand { type:"room:command"; commandId:string; expectedRevision:number; event:ClientRoomEvent; }
export const MAX_MESSAGE_BYTES=64*1024;
const forbiddenKeys=new Set(["__proto__","prototype","constructor"]);
export function isRecord(value:unknown):value is Record<string,unknown>{
 return value!==null&&typeof value==="object"&&!Array.isArray(value);
}
const privatePayloadKeys=new Set([
 "playerId","actorPlayerId","libraryCharacterId","characterId","creatorPlayerId","ownerPlayerId",
 "actorId","ownerId","creatorId","playerName","actorName","characterName","displayName","realName","speakerDisplayName","name"
]);
function isPrivatePayloadKey(key:string):boolean{
 const normalized=key.replace(/[_-]/g,"").toLowerCase();
 return [...privatePayloadKeys].some(value=>value.replace(/[_-]/g,"").toLowerCase()===normalized);
}
function safeValue(value:unknown,depth=0):boolean{
 if(depth>8)return false;
 if(Array.isArray(value))return value.length<=500&&value.every(v=>safeValue(v,depth+1));
 if(isRecord(value))return Object.keys(value).length<=100&&Object.entries(value).every(([k,v])=>!forbiddenKeys.has(k)&&safeValue(v,depth+1));
 return value===null||["string","number","boolean"].includes(typeof value);
}
function hasPrivateIdentity(value:unknown,depth=0):boolean{
 if(depth>8)return true;
 if(Array.isArray(value))return value.some(v=>hasPrivateIdentity(v,depth+1));
 if(isRecord(value))return Object.entries(value).some(([key,child])=>isPrivatePayloadKey(key)||hasPrivateIdentity(child,depth+1));
 return false;
}

export function withServerOwnedLogFields(input:ClientLogInput,roomId:string,playerId:string,sequence:number,createdAt:string):Omit<Log,"speakerDisplayName"|"isAnonymous">{
 return {...input,roomId,playerId,sequence,createdAt};
}
export function initialRoomState(roomId:string):StoredRoomState{
 return {roomId,revision:0,scene:{},boardCharacters:{},variables:{},logs:[],recentCommandIds:[]};
}
export function applyEvent(state:StoredRoomState,event:RoomEvent):StoredRoomState{
 const next:StoredRoomState={...state,scene:{...state.scene},boardCharacters:{...state.boardCharacters},variables:{...state.variables},logs:[...state.logs],recentCommandIds:[...state.recentCommandIds]};
 switch(event.kind){
  case "log:append":next.logs.push(event.log);if(next.logs.length>5000)next.logs.splice(0,next.logs.length-5000);break;
  case "board-character:upsert":next.boardCharacters[event.character.id]=event.character;break;
  case "board-character:remove":delete next.boardCharacters[event.boardCharacterId];break;
  case "room:patch":Object.assign(next.scene,event.patch);break;
  case "room-variable:upsert":next.variables[event.variable.id]=event.variable;break;
  case "room-variable:remove":delete next.variables[event.variableId];break;
 }
 next.revision+=1;return next;
}
/**
 * Board presentation for someone other than the creator. Returns the character unchanged when it may be shown.
 * "anonymous" hides it even when it is public in the library (SPEC 3.9).
 */
function presentCharacter(c:BoardCharacter,playerId:string):unknown{
 // The creator is explicitly exempt from recipient-side character redaction.
 if(c.creatorPlayerId===playerId)return c;
 // Never send sheet data, the library ID or the portrait of an anonymous character to other players.
 if(c.secretPresentation==="anonymous")return {id:c.id,secret:true,displayName:"？？？"};
 if(c.libraryVisibility==="creator")return {id:c.id,secret:true,displayName:c.displayNameOverride??c.name,portraitAssetId:c.portraitAssetId};
 return c;
}
export function snapshotOf(state:StoredRoomState,playerId:string,role:"kp"|"player"|"spectator"):RoomSnapshot{
 const boardCharacters:Record<string,unknown>={};
 for(const [id,value] of Object.entries(state.boardCharacters)){
  boardCharacters[id]=presentCharacter(value as BoardCharacter,playerId);
 }
 const logs=state.logs.filter(log=>{
  if(log.visibility==="everyone")return true;
  if(log.visibility==="kp")return role==="kp";
  return log.visibleToPlayerIds.includes(playerId);
 });
 const presentedLogs=logs.map(log=>log.isAnonymous?({...log,playerId:null,boardCharacterId:null,payload:{}}):log);
 return {roomId:state.roomId,revision:state.revision,scene:state.scene,boardCharacters,variables:state.variables,logs:presentedLogs};
}
export function eventVisibleTo(event:RoomEvent,playerId:string,role:"kp"|"player"|"spectator"):boolean{
 if(event.kind==="log:append"){
  const log=event.log;
  return log.visibility==="everyone"||(log.visibility==="kp"&&role==="kp")||
   (log.visibility==="players"&&log.visibleToPlayerIds.includes(playerId));
 }
 return true;
}
export function presentEvent(event:RoomEvent,playerId:string,syncEnvelope?:{eventId:string;roomId:string;roomRevision:number}):unknown{
 if(event.kind==="log:append"&&event.log.isAnonymous){
  const {playerId:_playerId,boardCharacterId:_boardCharacterId,...safeLog}=event.log;
  return {kind:event.kind,log:{...safeLog,payload:{}}};
 }
 if(event.kind==="board-character:upsert"){
  const character=presentCharacter(event.character,playerId);
  if(character!==event.character)return event.character.secretPresentation==="anonymous"?{kind:event.kind,character}:{kind:event.kind,actorPlayerId:event.actorPlayerId,character};
 }
 if(event.kind==="board-character:remove"){
  if((event.secretPresentation==="anonymous"||event.libraryVisibility==="creator")&&event.creatorPlayerId!==playerId)return {
    kind:"room.sync-required",eventId:syncEnvelope?.eventId??event.boardCharacterId,
    type:"room.sync-required",roomId:syncEnvelope?.roomId??"",roomRevision:syncEnvelope?.roomRevision??0
   };
  return {kind:event.kind,boardCharacterId:event.boardCharacterId,actorPlayerId:event.actorPlayerId};
 }
 return event;
}
