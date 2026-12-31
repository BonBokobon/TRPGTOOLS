import { describe, expect, it } from "vitest";
import type { BoardCharacter, Log, RoomVariable } from "../src/shared/models";
import { applyEvent, eventVisibleTo, initialRoomState, parseCommand, presentEvent, snapshotOf, withServerOwnedLogFields } from "../src/worker/room-protocol";
import { portraitAssetIdFromData } from "../src/worker/room-hub";

const baseLog=(overrides:Partial<Log>={}):Log=>({
 id:"log-1",roomId:"room-1",sequence:1,type:"chat",playerId:"player-1",boardCharacterId:null,
 content:"hello",visibility:"everyone",visibleToPlayerIds:[],payload:{},createdAt:"2026-12-13T00:00:00.000Z",speakerDisplayName:"？？？",isAnonymous:false,...overrides
});
const character=(overrides:Partial<BoardCharacter>={}):BoardCharacter=>({
 id:"bc-1",roomId:"room-1",occupation: "医師", libraryCharacterId:"lc-1",name:"探索者",
 snapshot:{} as BoardCharacter["snapshot"],
 statusSettings:{maxOverrides:{hp:42},additionalStatuses:[],displayedStatusIds:["hp"]},
 syncSummary:{libraryRevision:2,categories:{currentValues:{changed:true,bothChanged:true},skills:{changed:false,bothChanged:false},
  inventory:{changed:false,bothChanged:false},status:{changed:false,bothChanged:false}}},
 portraitAssetId:"asset-1",imageColor:null,displayNameOverride:null,secretPresentation:"anonymous",
 libraryVisibility:"creator",creatorPlayerId:"creator-1",libraryRevision:1,boardRevision:1,
 createdAt:"2026-12-13T00:00:00.000Z",updatedAt:"2026-12-13T00:00:00.000Z",...overrides
});

describe("room protocol",()=>{
 it("never sends board-only status settings of a hidden character to anyone but its creator (#77 Minor)",()=>{
  const state=initialRoomState("room-1");
  const withExtra={maxOverrides:{hp:42},additionalStatuses:[{id:"x-1",label:"気力",currentValue:3,maxValue:5}],displayedStatusIds:["hp","x-1"]};
  for(const overrides of [{secretPresentation:"anonymous" as const,libraryVisibility:"everyone" as const},{secretPresentation:"name-and-portrait" as const,libraryVisibility:"creator" as const}]){
   state.boardCharacters={"bc-1":character({...overrides,statusSettings:withExtra})};
   const other=JSON.stringify(snapshotOf(state,"player-2","player").boardCharacters["bc-1"]);
   expect(other).not.toContain("statusSettings");
   expect(other).not.toContain("気力");
   expect(other).not.toContain("42");
   expect(snapshotOf(state,"creator-1","player").boardCharacters["bc-1"]).toMatchObject({statusSettings:withExtra});
  }
  state.boardCharacters={"bc-1":character({secretPresentation:"name-and-portrait",libraryVisibility:"everyone",statusSettings:withExtra})};
  expect(snapshotOf(state,"player-2","player").boardCharacters["bc-1"]).toMatchObject({statusSettings:withExtra});
 });
 it("reads portrait asset IDs from library character data rather than a nonexistent SQL column",()=>{
  expect(portraitAssetIdFromData({portraitAssetId:"portrait-1"})).toBe("portrait-1");
  expect(portraitAssetIdFromData({portraitAssetId:null})).toBeNull();
  expect(portraitAssetIdFromData({})).toBeNull();
  expect(portraitAssetIdFromData(null)).toBeNull();
 });
 it("rejects malformed, oversized, unsupported and sender-spoofing commands",()=>{
  expect(parseCommand("{")).toBeNull();
  expect(parseCommand(" ".repeat(64*1024+1))).toBeNull();
  expect(parseCommand(JSON.stringify({type:"room:command",commandId:"1",expectedRevision:0,event:{kind:"unknown"}}))).toBeNull();
  const spoof=baseLog() as Log & {playerId:string};
  expect(parseCommand(JSON.stringify({type:"room:command",commandId:"2",expectedRevision:0,event:{kind:"log:append",log:spoof}}))).toBeNull();
 });
 it("rejects client-supplied server-owned log fields",()=>{
  const log={id:"log-client",type:"chat",boardCharacterId:null,content:"hello",visibility:"everyone",visibleToPlayerIds:[],payload:{}};
  const command=(value:unknown)=>JSON.stringify({type:"room:command",commandId:"cmd",expectedRevision:0,event:{kind:"log:append",log:value}});
  expect(parseCommand(command(log))).not.toBeNull();
  expect(parseCommand(command({...log,roomId:"other-room"}))).toBeNull();
  expect(parseCommand(command({...log,sequence:999}))).toBeNull();
  expect(parseCommand(command({...log,createdAt:"2000-01-01T00:00:00.000Z"}))).toBeNull();
  expect(parseCommand(command({...log,payload:{secretPlaceholder:true}}))).toBeNull();
  expect(parseCommand(command({...log,payload:{nested:{actorPlayerId:"spoof"}}}))).toBeNull();
 });
 it("overwrites client-controlled log room, sequence and timestamp with server values",()=>{
  const client=baseLog({roomId:"attacker-room",sequence:999,createdAt:"2000-01-01T00:00:00.000Z"});
  const normalized=withServerOwnedLogFields(client,"room-1","authenticated-player",7,"2026-12-13T00:00:00.000Z");
  expect(normalized.roomId).toBe("room-1");
  expect(normalized.playerId).toBe("authenticated-player");
  expect(normalized.sequence).toBe(7);
  expect(normalized.createdAt).toBe("2026-12-13T00:00:00.000Z");
 });
 it("applies typed events with monotonically increasing revisions",()=>{
  const state=initialRoomState("room-1");
  const next=applyEvent(state,{kind:"log:append",log:baseLog(),actorPlayerId:"player-1"});
  expect(next.revision).toBe(1);expect(next.logs).toHaveLength(1);expect(state.logs).toHaveLength(0);
 });
 it("caps logs and filters them by recipient",()=>{
  let state=initialRoomState("room-1");
  for(let i=0;i<5002;i++)state=applyEvent(state,{kind:"log:append",log:baseLog({id:String(i),sequence:i}),actorPlayerId:"player-1"});
  expect(state.logs).toHaveLength(5000);
  const privateLog=baseLog({id:"private",visibility:"players",visibleToPlayerIds:["player-2"]});
  state=applyEvent(state,{kind:"log:append",log:privateLog,actorPlayerId:"player-1"});
  expect(snapshotOf(state,"player-1","player").logs.some(x=>x.id==="private")).toBe(false);
  expect(snapshotOf(state,"player-2","player").logs.some(x=>x.id==="private")).toBe(true);
 });
 it("does not broadcast creator-only character sheets to other players",()=>{
  let state=initialRoomState("room-1");
  const creatorOnly=character({secretPresentation:"name-and-portrait"});
  state=applyEvent(state,{kind:"board-character:upsert",character:creatorOnly,actorPlayerId:"creator-1"});
  const outsider=snapshotOf(state,"player-2","player").boardCharacters["bc-1"] as Record<string,unknown>;
  expect(outsider).toEqual({id:"bc-1",secret:true,displayName:"探索者",portraitAssetId:"asset-1",imageColor:null});
  expect(outsider).not.toHaveProperty("snapshot");
  expect(snapshotOf(state,"creator-1","player").boardCharacters["bc-1"]).toHaveProperty("snapshot");
  const event={kind:"board-character:upsert" as const,character:creatorOnly,actorPlayerId:"creator-1"};
  expect(presentEvent(event,"player-2")).toMatchObject({character:{id:"bc-1",secret:true,displayName:"探索者",portraitAssetId:"asset-1"}});
  expect(eventVisibleTo({kind:"log:append",log:baseLog({visibility:"kp"}),actorPlayerId:"kp"}, "player-2","player")).toBe(false);
 });
 it("updates and removes room variables",()=>{
  let state=initialRoomState("room-1");
  const variable:RoomVariable={id:"v1",roomId:"room-1",name:"難易度",expression:"50",updatedByPlayerId:"kp",updatedAt:"2026-12-13T00:00:00.000Z"};
  state=applyEvent(state,{kind:"room-variable:upsert",variable,actorPlayerId:"kp"});
  expect(state.variables.v1).toBeTruthy();
  state=applyEvent(state,{kind:"room-variable:remove",variableId:"v1",actorPlayerId:"kp"});
  expect(state.variables.v1).toBeUndefined();
 });
 it("hides an anonymous character from other players while preserving the creator exception",()=>{
  const anonymous=character({libraryVisibility:"everyone",secretPresentation:"anonymous"});
  const state=applyEvent(initialRoomState("room-1"),{kind:"board-character:upsert",character:anonymous,actorPlayerId:"creator-1"});
  const hidden={id:"bc-1",secret:true,displayName:"？？？"};
  const event={kind:"board-character:upsert",character:anonymous,actorPlayerId:"creator-1"} as const;
  for(const [playerId,role] of [["other","kp"],["other","player"],["other","spectator"]] as const){
   expect(snapshotOf(state,playerId,role).boardCharacters["bc-1"]).toEqual(hidden);
  }
  expect(snapshotOf(state,"creator-1","player").boardCharacters["bc-1"]).toEqual(anonymous);
  expect(presentEvent(event,"other")).toEqual({kind:"board-character:upsert",character:hidden});
  expect(presentEvent(event,"creator-1")).toEqual(event);
 });
 it("redacts legacy anonymous log payload identifiers for every recipient",()=>{
  const anonymousLog=baseLog({isAnonymous:true,playerId:"secret-player",boardCharacterId:"secret-board",payload:{text:"message",nested:{libraryCharacterId:"secret-library",safe:true}}});
  const state=applyEvent(initialRoomState("room-1"),{kind:"log:append",log:anonymousLog,actorPlayerId:"secret-player"});
  const presented=snapshotOf(state,"creator-1","kp").logs[0];
  expect(presented.playerId).toBeNull();
  expect(presented.boardCharacterId).toBeNull();
  expect(presented.payload).toEqual({});
  const event=presentEvent({kind:"log:append",log:anonymousLog,actorPlayerId:"secret-player"},"creator-1") as {log:Record<string,unknown>};
  expect(event.log.payload).toEqual({});
  expect(event.log).not.toHaveProperty("playerId");
  expect(event.log).not.toHaveProperty("boardCharacterId");
  expect(JSON.stringify(event)).not.toContain("secret-library");
 });
 it("does not identify an anonymous board character in remove events to non-creators",()=>{
  const event={kind:"board-character:remove" as const,boardCharacterId:"bc-secret",actorPlayerId:"actor-secret",secretPresentation:"anonymous" as const,libraryVisibility:"everyone" as const,creatorPlayerId:"creator-1"};
  expect(presentEvent(event,"player-2",{eventId:"event-1",roomId:"room-1",roomRevision:3})).toEqual({
   kind:"room.sync-required",eventId:"event-1",type:"room.sync-required",roomId:"room-1",roomRevision:3,
  });
  expect(presentEvent(event,"creator-1")).toEqual({kind:"board-character:remove",boardCharacterId:"bc-secret",actorPlayerId:"actor-secret"});
  expect(presentEvent({...event,secretPresentation:"name-and-portrait",libraryVisibility:"creator"},"player-2",{eventId:"event-2",roomId:"room-1",roomRevision:4})).toMatchObject({
   kind:"room.sync-required",eventId:"event-2",roomRevision:4,
  });
 });
 it("shows a public name-and-portrait character to everyone",()=>{
  const shown=character({libraryVisibility:"everyone",secretPresentation:"name-and-portrait"});
  const state=applyEvent(initialRoomState("room-1"),{kind:"board-character:upsert",character:shown,actorPlayerId:"creator-1"});
  expect(snapshotOf(state,"other","player").boardCharacters["bc-1"]).toEqual(shown);
 });
 it("sends the image color with the name and portrait, and hides it with them (SPEC 3.11, contract 12.1)",()=>{
  const add=(c:BoardCharacter)=>applyEvent(initialRoomState("room-1"),{kind:"board-character:upsert",character:c,actorPlayerId:"creator-1"});
  const everyone=character({id:"bc-e",imageColor:"#3AA99F",secretPresentation:"name-and-portrait",libraryVisibility:"everyone"});
  const creatorOnly=character({id:"bc-c",name:"黒崎",imageColor:"#3AA99F",secretPresentation:"name-and-portrait",libraryVisibility:"creator"});
  const anonymous=character({id:"bc-a",imageColor:"#3AA99F",secretPresentation:"anonymous",libraryVisibility:"everyone"});
  for(const viewer of ["creator-1","other-1"]){
   expect(snapshotOf(add(everyone),viewer,"player").boardCharacters["bc-e"]).toMatchObject({imageColor:"#3AA99F"});
  }
  // creator-only: everyone who sees the name and portrait also gets the color, and nothing more.
  expect(snapshotOf(add(creatorOnly),"creator-1","player").boardCharacters["bc-c"]).toMatchObject({imageColor:"#3AA99F",snapshot:{}});
  expect(snapshotOf(add(creatorOnly),"other-1","player").boardCharacters["bc-c"])
   .toEqual({id:"bc-c",secret:true,displayName:"黒崎",portraitAssetId:"asset-1",imageColor:"#3AA99F"});
  expect(presentEvent({kind:"board-character:upsert",character:creatorOnly,actorPlayerId:"creator-1"},"other-1"))
   .toEqual({kind:"board-character:upsert",actorPlayerId:"creator-1",character:{id:"bc-c",secret:true,displayName:"黒崎",portraitAssetId:"asset-1",imageColor:"#3AA99F"}});
  // anonymous: the creator sees everything; others get neither name, portrait nor color.
  expect(snapshotOf(add(anonymous),"creator-1","player").boardCharacters["bc-a"]).toMatchObject({imageColor:"#3AA99F"});
  expect(snapshotOf(add(anonymous),"other-1","kp").boardCharacters["bc-a"]).toEqual({id:"bc-a",secret:true,displayName:"？？？"});
  expect(presentEvent({kind:"board-character:upsert",character:anonymous,actorPlayerId:"creator-1"},"other-1"))
   .toEqual({kind:"board-character:upsert",character:{id:"bc-a",secret:true,displayName:"？？？"}});
 });
});
