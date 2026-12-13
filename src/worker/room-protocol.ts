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
 | { kind:"board-character:remove"; boardCharacterId:string; actorPlayerId:string }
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
function safeValue(value:unknown,depth=0):boolean{
 if(depth>8)return false;
 if(Array.isArray(value))return value.length<=500&&value.every(v=>safeValue(v,depth+1));
 if(isRecord(value))return Object.keys(value).length<=100&&Object.entries(value).every(([k,v])=>!forbiddenKeys.has(k)&&safeValue(v,depth+1));
 return value===null||["string","number","boolean"].includes(typeof value);
}
function shortString(v:unknown,max=200):v is string{return typeof v==="string"&&v.length>0&&v.length<=max;}
function validLog(v:unknown):v is ClientLogInput{
 if(!isRecord(v)||"playerId" in v||"roomId" in v||"sequence" in v||"createdAt" in v)return false;
 return shortString(v.id,100)&&
  ["chat","dice","status","system"].includes(String(v.type))&&
  (v.boardCharacterId===null||shortString(v.boardCharacterId,100))&&
  typeof v.content==="string"&&v.content.length<=8000&&
  ["everyone","kp","players"].includes(String(v.visibility))&&
  Array.isArray(v.visibleToPlayerIds)&&v.visibleToPlayerIds.length<=50&&v.visibleToPlayerIds.every(x=>shortString(x,100))&&
  isRecord(v.payload)&&safeValue(v.payload);
}
function validBoardCharacter(v:unknown):v is {id:string;roomId:string;libraryCharacterId:string;secretPresentation?:"name-and-portrait"|"anonymous";displayNameOverride:string|null;revision:number}{
 if(!isRecord(v)||!shortString(v.id,100)||!shortString(v.roomId,100)||!shortString(v.libraryCharacterId,100))return false;
 return (v.secretPresentation===undefined||["name-and-portrait","anonymous"].includes(String(v.secretPresentation)))&&
  (v.displayNameOverride===null||typeof v.displayNameOverride==="string"&&v.displayNameOverride.length<=200)&&
  Number.isSafeInteger(v.revision)&&Number(v.revision)>=0;
}\n\nimport type { BoardCharacter, Log, RoomVariable } from "../shared/models";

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
 | { kind:"board-character:remove"; boardCharacterId:string; actorPlayerId:string }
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
function safeValue(value:unknown,depth=0):boolean{
 if(depth>8)return false;
 if(Array.isArray(value))return value.length<=500&&value.every(v=>safeValue(v,depth+1));
 if(isRecord(value))return Object.keys(value).length<=100&&Object.entries(value).every(([k,v])=>!forbiddenKeys.has(k)&&safeValue(v,depth+1));
 return value===null||["string","number","boolean"].includes(typeof value);
}
function shortString(v:unknown,max=200):v is string{return typeof v==="string"&&v.length>0&&v.length<=max;}
function validLog(v:unknown):v is ClientLogInput{
 if(!isRecord(v)||"playerId" in v||"roomId" in v||"sequence" in v||"createdAt" in v)return false;
 return shortString(v.id,100)&&
  ["chat","dice","status","system"].includes(String(v.type))&&
  (v.boardCharacterId===null||shortString(v.boardCharacterId,100))&&
  typeof v.content==="string"&&v.content.length<=8000&&
  ["everyone","kp","players"].includes(String(v.visibility))&&
  Array.isArray(v.visibleToPlayerIds)&&v.visibleToPlayerIds.length<=50&&v.visibleToPlayerIds.every(x=>shortString(x,100))&&
  isRecord(v.payload)&&safeValue(v.payload);
}
function validBoardCharacter(v:unknown):v is Pick<BoardCharacter,"id"|"roomId"|"libraryCharacterId"|"secretPresentation"|"displayNameOverride">{
 if(!isRecord(v)||!shortString(v.id,100)||!shortString(v.roomId,100)||!shortString(v.libraryCharacterId,100))return false;
 return ["name-and-portrait","anonymous"].includes(String(v.secretPresentation))&&
  (v.displayNameOverride===null||shortString(v.displayNameOverride,200));
}

export function parseCommand(raw:string):ClientCommand|null{
 if(new TextEncoder().encode(raw).byteLength>MAX_MESSAGE_BYTES)return null;
 try{
  const v=JSON.parse(raw) as unknown;
  if(!isRecord(v)||v.type!=="room:command"||!shortString(v.commandId,100)||
   !Number.isSafeInteger(v.expectedRevision)||Number(v.expectedRevision)<0||!isRecord(v.event))return null;
  const e=v.event;
  switch(e.kind){
   case "log:append": if(!validLog(e.log))return null;break;
   case "board-character:upsert": if(!validBoardCharacter(e.character))return null;break;
   case "board-character:remove": if(!shortString(e.boardCharacterId,100))return null;break;
   case "room:patch": if(!isRecord(e.patch)||!safeValue(e.patch))return null;break;
   case "room-variable:upsert":
    if(!isRecord(e.variable)||!shortString(e.variable.id,100)||!shortString(e.variable.name,100)||!shortString(e.variable.expression,1000))return null;break;
   case "room-variable:remove": if(!shortString(e.variableId,100))return null;break;
   default:return null;
  }
  return v as unknown as ClientCommand;
 }catch{return null;}
}
export function withServerOwnedLogFields(input:ClientLogInput,roomId:string,playerId:string,sequence:number,createdAt:string):Log{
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
 const presentedLogs=logs.map(log=>log.isAnonymous?({...log,playerId:null,boardCharacterId:null}):log);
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
export function presentEvent(event:RoomEvent,playerId:string):unknown{
 if(event.kind==="board-character:upsert"){
  const character=presentCharacter(event.character,playerId);
  if(character!==event.character)return {kind:event.kind,actorPlayerId:event.actorPlayerId,character};
 }
 return event;
}
