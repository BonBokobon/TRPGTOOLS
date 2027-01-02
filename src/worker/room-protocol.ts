import { publicSnapshot } from "../shared/spoiler";
import type { BoardMove, BoardPlacement } from "../shared/placement";
import { reorderedVariables } from "../shared/room-variable";
import type { BoardCharacter, Log, RoomVariable } from "../shared/models";

export const CHARACTER_CHANGE_PATH = "/internal/character-change";

export type ClientLogInput = Pick<Log,"chatTabId"|"id"|"type"|"boardCharacterId"|"content"|"visibility"|"visibleToPlayerIds"|"payload"> & {speakerName?:string};
export type TabCommand =
 | { kind:"chat-tab:create"|"chat-tab:update"; tab:{id:string;name:string;viewerPlayerIds:string[]} }
 | { kind:"chat-tab:delete"; tabId:string };
export type ClientRoomEvent =
 | BoardMove
 | TabCommand
 | { kind:"log:append"; log:ClientLogInput }
 | { kind:"board-character:upsert"; character:{id:string;roomId:string;libraryCharacterId:string;secretPresentation?:"name-and-portrait"|"anonymous";displayNameOverride:string|null;revision:number} }
 | { kind:"board-character:remove"; boardCharacterId:string }
 | { kind:"board-character:sync-preview"; boardCharacterId:unknown; direction:unknown }
 | { kind:"board-character:sync"; boardCharacterId:unknown; direction:unknown; categories:unknown; expectedBoardRevision:unknown; expectedLibraryRevision:unknown }
 | { kind:"board-character:update-values"|"board-character:update-statuses"; boardCharacterId:unknown; expectedBoardRevision:unknown; patch:unknown; logValues:unknown }
 | { kind:"board-character:status-command"; boardCharacterId:string; expectedBoardRevision:number; text:string }
 | { kind:"board-character:set-palette"; boardCharacterId:string; expectedBoardRevision:number; text:string }
 | { kind:"board-character:set-presentation"; boardCharacterId:unknown; expectedBoardRevision:unknown; secretPresentation:unknown }
 | { kind:"room:patch"; patch:Record<string,unknown> }
 | { kind:"room-variable:upsert"; variable:Pick<RoomVariable,"id"|"name"|"expression"> }
 | { kind:"room-variable:remove"; variableId:string }
 | { kind:"room-variable:remove-many"; variableIds:string[] }
 | { kind:"room-variable:reorder"; variableIds:string[] };

export type RoomEvent =
 | { kind:"board-character:move"; boardCharacterId:string; placement:BoardPlacement }
 | { kind:"log:append"; log:Log; actorPlayerId:string }
 | { kind:"board-character:upsert"; character:BoardCharacter; placement?:BoardPlacement; actorPlayerId:string }
 | { kind:"board-character:remove"; boardCharacterId:string; actorPlayerId:string; secretPresentation:"name-and-portrait"|"anonymous"; libraryVisibility:BoardCharacter["libraryVisibility"]; creatorPlayerId:string }
 | { kind:"room:patch"; patch:Record<string,unknown>; actorPlayerId:string }
 | { kind:"room-variable:upsert"; variable:RoomVariable; systemLog?:Log; actorPlayerId:string }
 | { kind:"room-variable:remove"; variableId:string; systemLog?:Log; actorPlayerId:string }
 | { kind:"room-variable:remove-many"; variableIds:string[]; systemLog?:Log; actorPlayerId:string }
 | { kind:"room-variable:reorder"; variableIds:string[]; actorPlayerId:string };

export interface RoomSnapshot {
 roomId:string; revision:number; scene:Record<string,unknown>;
 placements?:Record<string,BoardPlacement>; boardCharacters:Record<string,unknown>; variables:Record<string,RoomVariable>; logs:Log[];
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
 "actorId","ownerId","creatorId","playerName","actorName","characterName","displayName","realName","speakerName","speakerDisplayName","name"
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
function sanitizePrivatePayload(value:unknown,depth=0):unknown{
 if(depth>8)return null;
 if(Array.isArray(value))return value.map(v=>sanitizePrivatePayload(v,depth+1));
 if(isRecord(value)){
  const safe:Record<string,unknown>={};
  for(const [key,child] of Object.entries(value)){
   if(!isPrivatePayloadKey(key))safe[key]=sanitizePrivatePayload(child,depth+1);
  }
  return safe;
 }
 return value;
}


function shortString(v:unknown,max=200):v is string{return typeof v==="string"&&v.length>0&&v.length<=max;}
function validLog(v:unknown):v is ClientLogInput{
 if(!isRecord(v)||"playerId" in v||"roomId" in v||"sequence" in v||"createdAt" in v)return false;
 return (v.chatTabId==null||shortString(v.chatTabId,100))&&shortString(v.id,100)&&
  ["chat","status","system"].includes(String(v.type))&&
  (v.boardCharacterId===null||shortString(v.boardCharacterId,100))&&
  typeof v.content==="string"&&v.content.length<=8000&&
  ["everyone","kp","players"].includes(String(v.visibility))&&
  Array.isArray(v.visibleToPlayerIds)&&v.visibleToPlayerIds.length<=50&&v.visibleToPlayerIds.every(x=>shortString(x,100))&&
  isRecord(v.payload)&&!("canPublish" in v.payload)&&!("secretPlaceholder" in v.payload)&&safeValue(v.payload)&&!hasPrivateIdentity(v.payload);
}
function validBoardCharacter(v:unknown):v is {id:string;roomId:string;libraryCharacterId:string;secretPresentation?:"name-and-portrait"|"anonymous";displayNameOverride:string|null;revision:number}{
 if(!isRecord(v)||!shortString(v.id,100)||!shortString(v.roomId,100)||!shortString(v.libraryCharacterId,100))return false;
 return (v.secretPresentation===undefined||["name-and-portrait","anonymous"].includes(String(v.secretPresentation)))&&
  (v.displayNameOverride===null||typeof v.displayNameOverride==="string"&&v.displayNameOverride.length<=200)&&
  Number.isSafeInteger(v.revision)&&Number(v.revision)>=0;
}

export function parseCommand(raw:string):ClientCommand|null{
 if(new TextEncoder().encode(raw).byteLength>MAX_MESSAGE_BYTES)return null;
 try{
  const v=JSON.parse(raw) as unknown;
  if(!isRecord(v)||v.type!=="room:command"||!shortString(v.commandId,100)||
   !Number.isSafeInteger(v.expectedRevision)||Number(v.expectedRevision)<0||!isRecord(v.event))return null;
  const e=v.event;
  switch(e.kind){
   case "chat-tab:create":
   case "chat-tab:update":
    if(!isRecord(e.tab)||!shortString(e.tab.id,100)||typeof e.tab.name!=="string"||
      !Array.isArray(e.tab.viewerPlayerIds)||!e.tab.viewerPlayerIds.every(id=>shortString(id,100)))return null;
    break;
   case "chat-tab:delete": if(!shortString(e.tabId,100))return null;break;
   case "log:append": if("chatTabId" in e||!validLog(e.log))return null;break;
   case "board-character:upsert": if(!validBoardCharacter(e.character))return null;break;
   case "board-character:move":
   case "board-character:remove": if(!shortString(e.boardCharacterId,100))return null;break;
   // Detailed validation follows authorization in RoomHub to avoid exposing target information.
   case "board-character:sync-preview": break;
   case "board-character:sync": break;
   case "board-character:update-statuses":
   case "board-character:update-values": break;
   case "board-character:status-command":
   case "board-character:set-palette":
   case "board-character:set-presentation": break;
   case "room:patch": if(!isRecord(e.patch)||!safeValue(e.patch))return null;break;
   case "room-variable:upsert":
    if(e.chatTabId!=null||!isRecord(e.variable)||!shortString(e.variable.id,100)||forbiddenKeys.has(e.variable.id)||!shortString(e.variable.name,100)||!shortString(e.variable.expression,1000))return null;break;
   case "room-variable:reorder":
   case "room-variable:remove-many":
    if(e.chatTabId!=null || !Array.isArray(e.variableIds) || !e.variableIds.length || e.variableIds.length>50 ||
      e.variableIds.some(id=>!shortString(id,100)||forbiddenKeys.has(id)) || new Set(e.variableIds).size!==e.variableIds.length)return null;
    break;
   case "room-variable:remove": if(e.chatTabId!=null||!shortString(e.variableId,100)||forbiddenKeys.has(e.variableId))return null;break;
   default:return null;
  }
  return v as unknown as ClientCommand;
 }catch{return null;}
}
export function withServerOwnedLogFields(input:ClientLogInput,roomId:string,playerId:string,sequence:number,createdAt:string):Omit<Log,"speakerDisplayName"|"isAnonymous">{
 const {id,type,boardCharacterId,content,visibility,visibleToPlayerIds,payload,chatTabId}=input;
 return {id,type,boardCharacterId,content,visibility,visibleToPlayerIds,payload,...(chatTabId!=null?{chatTabId}:{}),roomId,playerId,sequence,createdAt};
}
export function initialRoomState(roomId:string):StoredRoomState{
 return {roomId,revision:0,scene:{},boardCharacters:{},variables:{},logs:[],recentCommandIds:[]};
}
export function applyEvent(state:StoredRoomState,event:RoomEvent):StoredRoomState{
 const next:StoredRoomState={...state,scene:{...state.scene},boardCharacters:{...state.boardCharacters},variables:{...state.variables},logs:[...state.logs],recentCommandIds:[...state.recentCommandIds]};
 switch(event.kind){
  case "log:append":next.logs.push(event.log);if(next.logs.length>5000)next.logs.splice(0,next.logs.length-5000);break;
  case "board-character:move":next.placements={...state.placements,[event.boardCharacterId]:event.placement};break;
  case "board-character:upsert":
   next.boardCharacters[event.character.id]=event.character;
   if(event.placement)next.placements={...state.placements,[event.character.id]:event.placement};
   break;
  case "board-character:remove":
   delete next.boardCharacters[event.boardCharacterId];
   next.placements={...state.placements};
   delete next.placements[event.boardCharacterId];
   break;
  case "room:patch":Object.assign(next.scene,event.patch);break;
  case "room-variable:upsert":next.variables[event.variable.id]=event.variable;break;
  case "room-variable:reorder":next.variables=reorderedVariables(state.variables,event.variableIds);break;
  case "room-variable:remove-many":for(const id of event.variableIds)delete next.variables[id];break;
  case "room-variable:remove":delete next.variables[event.variableId];break;
 }
 if ("systemLog" in event && event.systemLog) {
  next.logs.push({...event.systemLog,sequence:(next.logs.at(-1)?.sequence??0)+1});
  if(next.logs.length>5000)next.logs.shift();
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
 // creator-only: other players still see the name and portrait, so they also get the image color (SPEC 3.11). Nothing else.
 if(c.libraryVisibility==="creator")return {id:c.id,secret:true,displayName:c.displayNameOverride?.trim()||c.name,portraitAssetId:c.portraitAssetId,imageColor:c.imageColor};
 if(c.libraryVisibility==="spoiler"){
  const {syncSummary,...publicCharacter}=c;
  return {...publicCharacter,snapshot:publicSnapshot(c.snapshot)};
 }
 return c;
}
export function snapshotOf(state:StoredRoomState,playerId:string,role:"kp"|"player"|"spectator",tabs:ReadonlySet<string>=new Set(),departed:ReadonlySet<string>=new Set()):RoomSnapshot{
 const boardCharacters:Record<string,unknown>={};
 const placements:Record<string,BoardPlacement>={};
 for(const [id,value] of Object.entries(state.boardCharacters)){
  const c=value as BoardCharacter;
  const presented=presentCharacter(c,playerId);
  boardCharacters[id]=role==="kp" && c.creatorPlayerId!==playerId && departed.has(c.creatorPlayerId) &&
    (c.secretPresentation==="anonymous"||c.libraryVisibility==="creator")
    ? Object.assign({},presented,{removable:true}) : presented;
  const placement=state.placements?.[id];
  if(placement&&(c.secretPresentation!=="anonymous"||c.creatorPlayerId===playerId))placements[id]=placement;
 }
 const logs=state.logs.filter(log=>{
  if(log.chatTabId!=null&&!tabs.has(log.chatTabId))return false;
  if(log.visibility==="everyone")return true;
  if(log.visibility==="kp")return role==="kp";
  return log.visibleToPlayerIds.includes(playerId);
 });
 const presentedLogs=logs.map(log=>log.isAnonymous?({...log,playerId:null,boardCharacterId:null,payload:{}}):log);
 return {roomId:state.roomId,revision:state.revision,scene:state.scene,boardCharacters,placements,variables:state.variables,logs:presentedLogs};
}
export function eventVisibleTo(event:RoomEvent,playerId:string,role:"kp"|"player"|"spectator",tabAllowed=false):boolean{
 if(event.kind==="log:append"){
  const log=event.log;
  if(log.chatTabId!=null&&!tabAllowed)return false;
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
  if(character!==event.character)return event.character.secretPresentation==="anonymous"?{kind:event.kind,character}:{...event,character};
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
