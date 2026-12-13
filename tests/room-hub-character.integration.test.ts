import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Miniflare } from "miniflare";
import type { Env } from "../src/worker/auth";
import { RoomHub } from "../src/worker/room-hub";
import worker from "../src/worker/index";
import { applyMigrations } from "./helpers/migrations";

type SocketMessage = Record<string, any>;
function socket(playerId:string,roomId:string,role:"kp"|"player"|"spectator"){
  const messages:SocketMessage[]=[];
  return {
    messages,
    deserializeAttachment:()=>({v:2,roomId,playerId,role,inviteId:null}),
    send:(raw:string)=>{messages.push(JSON.parse(raw) as SocketMessage);},
    close:()=>undefined,
  };
}

describe("RoomHub character protocol against D1",()=>{
  let miniflare:Miniflare;
  let env:Env;
  let roomId:string;
  let creatorId:string;
  let creatorToken:string;

  beforeEach(async()=>{
    miniflare=new Miniflare({
      modules:true,script:"export default { fetch() { return new Response('ok'); } };",
      d1Databases:{DB:"room-hub-character-test"},
      r2Buckets:{ASSETS:"room-hub-character-assets"},
    });
    const DB=await miniflare.getD1Database("DB");
    await applyMigrations(DB as unknown as D1Database);
    env={
      DB:DB as unknown as D1Database,
      ASSETS:await miniflare.getR2Bucket("ASSETS") as unknown as R2Bucket,
      APP_ORIGIN:"https://app.example.test",
      SESSION_SECRET:"room-hub-test-session",
      BOOTSTRAP_SECRET:"room-hub-test-bootstrap",
      ROOM_HUB:{} as DurableObjectNamespace,
    } as unknown as Env;

    const boot=await worker.fetch(new Request("https://api.example.test/api/bootstrap",{
      method:"POST",
      headers:{"x-bootstrap-secret":env.BOOTSTRAP_SECRET,"content-type":"application/json"},
      body:JSON.stringify({roomName:"RoomHub test",displayName:"Creator"}),
    }),env,{} as ExecutionContext);
    expect(boot.status).toBe(201);
    const body=await boot.json() as {data:{sessionToken:string;identity:{roomId:string;player:{id:string}}}};
    creatorToken=body.data.sessionToken;
    creatorId=body.data.identity.player.id;
    roomId=body.data.identity.roomId;
  });

  afterEach(async()=>{await miniflare.dispose();});

  async function createLibraryCharacter(){
    const response=await worker.fetch(new Request("https://api.example.test/api/characters",{
      method:"POST",headers:{authorization:`Bearer ${creatorToken}`,"content-type":"application/json"},
      body:JSON.stringify({name:"秘匿の探索者"}),
    }),env,{} as ExecutionContext);
    expect(response.status).toBe(201);
    const payload=await response.json() as {data:{id:string;revision:number}};
    return payload.data;
  }

  it("redacts anonymous board upserts, keeps same-value upserts idempotent, and sends ID-free removal sync",async()=>{
    const library=await createLibraryCharacter();
    const outsiderId=crypto.randomUUID();
    const creatorSocket=socket(creatorId,roomId,"kp");
    const outsiderSocket=socket(outsiderId,roomId,"player");
    const recent=new Map<string,unknown>();
    const state={
      storage:{
        get:async<T>(key:string)=>recent.get(key) as T|undefined,
        put:async(key:string,value:unknown)=>{recent.set(key,value);},
      },
      getWebSockets:()=>[creatorSocket,outsiderSocket],
    } as unknown as DurableObjectState;
    const hub=new RoomHub(state,{DB:env.DB,SESSION_SECRET:env.SESSION_SECRET} as never);
    const boardId=crypto.randomUUID();
    const upsert=(commandId:string,expectedRevision:number)=>JSON.stringify({
      type:"room:command",commandId,expectedRevision,
      event:{kind:"board-character:upsert",character:{
        id:boardId,roomId,libraryCharacterId:library.id,secretPresentation:"anonymous",
        displayNameOverride:null,revision:library.revision,
      }},
    });

    await hub.webSocketMessage(creatorSocket as unknown as WebSocket,upsert("anonymous-upsert",0));
    expect(creatorSocket.messages).toHaveLength(1);
    expect(outsiderSocket.messages).toHaveLength(1);
    const creatorEvent=creatorSocket.messages[0].event;
    const outsiderEvent=outsiderSocket.messages[0].event;
    expect(creatorEvent).toMatchObject({kind:"board-character:upsert",actorPlayerId:creatorId});
    expect(creatorEvent.character).toMatchObject({id:boardId,libraryCharacterId:library.id,name:"秘匿の探索者"});
    expect(outsiderEvent).toEqual({kind:"board-character:upsert",character:{id:boardId,secret:true,displayName:"？？？"}});
    expect(JSON.stringify(outsiderSocket.messages)).not.toContain("秘匿の探索者");
    expect(JSON.stringify(outsiderSocket.messages)).not.toContain(library.id);
    const afterFirst=await env.DB.prepare("SELECT revision FROM rooms WHERE id=?").bind(roomId).first<{revision:number}>();
    expect(afterFirst?.revision).toBe(1);

    creatorSocket.messages.length=0;
    outsiderSocket.messages.length=0;
    await hub.webSocketMessage(creatorSocket as unknown as WebSocket,upsert("anonymous-upsert-same",1));
    const afterSame=await env.DB.prepare("SELECT revision FROM rooms WHERE id=?").bind(roomId).first<{revision:number}>();
    expect(afterSame?.revision).toBe(1);
    expect(creatorSocket.messages).toEqual([{type:"room:ack",commandId:"anonymous-upsert-same",revision:1}]);
    expect(outsiderSocket.messages).toHaveLength(0);

    creatorSocket.messages.length=0;
    outsiderSocket.messages.length=0;
    const logId=crypto.randomUUID();
    await hub.webSocketMessage(creatorSocket as unknown as WebSocket,JSON.stringify({
      type:"room:command",commandId:"anonymous-log",expectedRevision:1,
      event:{kind:"log:append",log:{
        id:logId,type:"chat",boardCharacterId:boardId,content:"匿名の行動記録",
        visibility:"everyone",visibleToPlayerIds:[],payload:{note:"private-name-in-free-text",nested:{secret:"private actor data"}},
      }},
    }));
    for(const peer of [creatorSocket,outsiderSocket]){
      expect(peer.messages).toHaveLength(1);
      expect(peer.messages[0].event).toMatchObject({
        kind:"log:append",log:{speakerDisplayName:"？？？",isAnonymous:true,payload:{}},
      });
      expect(peer.messages[0].event.log).not.toHaveProperty("playerId");
      expect(peer.messages[0].event.log).not.toHaveProperty("boardCharacterId");
      expect(JSON.stringify(peer.messages)).not.toContain(creatorId);
      expect(JSON.stringify(peer.messages)).not.toContain(boardId);
      expect(JSON.stringify(peer.messages)).not.toContain("private-name-in-free-text");
    }
    const persistedLog=await env.DB.prepare("SELECT player_id,board_character_id,payload_json,speaker_display_name,is_anonymous FROM logs WHERE id=?")
      .bind(logId).first<{player_id:string;board_character_id:string;payload_json:string;speaker_display_name:string;is_anonymous:number}>();
    expect(persistedLog).toEqual({
      player_id:creatorId,board_character_id:boardId,payload_json:"{}",speaker_display_name:"？？？",is_anonymous:1,
    });
    creatorSocket.messages.length=0;
    outsiderSocket.messages.length=0;
    await hub.webSocketMessage(creatorSocket as unknown as WebSocket,JSON.stringify({
      type:"room:command",commandId:"anonymous-remove",expectedRevision:2,
      event:{kind:"board-character:remove",boardCharacterId:boardId},
    }));
    expect(creatorSocket.messages[0].event).toMatchObject({
      kind:"board-character:remove",boardCharacterId:boardId,actorPlayerId:creatorId,
    });
    expect(outsiderSocket.messages[0].event).toMatchObject({
      kind:"room.sync-required",type:"room.sync-required",roomId,roomRevision:3,
    });
    expect(outsiderSocket.messages[0].event).toHaveProperty("eventId");
    expect(JSON.stringify(outsiderSocket.messages)).not.toContain(boardId);
    expect(JSON.stringify(outsiderSocket.messages)).not.toContain(creatorId);
    const afterRemove=await env.DB.prepare("SELECT revision FROM rooms WHERE id=?").bind(roomId).first<{revision:number}>();
    expect(afterRemove?.revision).toBe(3);

    creatorSocket.messages.length=0;
    outsiderSocket.messages.length=0;
    const notification=await hub.fetch(new Request("https://internal/internal/character-change",{
      method:"POST",
      headers:{"x-internal-secret":env.SESSION_SECRET,"content-type":"application/json"},
      body:JSON.stringify({type:"character.deleted",roomId,characterId:library.id}),
    }));
    expect(notification.status).toBe(204);
    for(const peer of [creatorSocket,outsiderSocket]){
      expect(peer.messages).toHaveLength(1);
      expect(peer.messages[0].event).toMatchObject({
        kind:"room.sync-required",type:"character.deleted",roomId,roomRevision:3,
      });
      expect(peer.messages[0].event).toHaveProperty("eventId");
      expect(JSON.stringify(peer.messages)).not.toContain(library.id);
      expect(JSON.stringify(peer.messages)).not.toContain(creatorId);
    }
  });

  it("normalizes legacy Library data through the RoomHub board-upsert path",async()=>{
    const library=await createLibraryCharacter();
    const legacy={
      abilities:{str:10,con:10,siz:12,dex:11,app:10,int:15,pow:10,edu:12},
      derived:{hp:{current:11,max:11},mp:{current:10,max:10},san:{current:50,max:50},idea:75,luck:50,knowledge:60,damageBonus:"0"},
      skills:[{name:"クトゥルフ神話",baseValue:20,currentValue:20}],
      weapons:[{name:"旧式拳銃",ammunition:"装填済み"}],
    };
    await env.DB.prepare("UPDATE library_characters SET data_json=? WHERE id=?").bind(JSON.stringify(legacy),library.id).run();
    const creatorSocket=socket(creatorId,roomId,"kp");
    const state={
      storage:{get:async()=>undefined,put:async()=>undefined},
      getWebSockets:()=>[creatorSocket],
    } as unknown as DurableObjectState;
    const hub=new RoomHub(state,{DB:env.DB,SESSION_SECRET:env.SESSION_SECRET} as never);
    const boardId=crypto.randomUUID();
    await hub.webSocketMessage(creatorSocket as unknown as WebSocket,JSON.stringify({
      type:"room:command",commandId:"legacy-character-upsert",expectedRevision:0,
      event:{kind:"board-character:upsert",character:{
        id:boardId,roomId,libraryCharacterId:library.id,secretPresentation:"name-and-portrait",
        displayNameOverride:null,revision:library.revision,
      }},
    }));
    const row=await env.DB.prepare("SELECT snapshot_json FROM board_characters WHERE id=?").bind(boardId).first<{snapshot_json:string}>();
    const snapshot=JSON.parse(row!.snapshot_json);
    expect(snapshot.skills[0]).toMatchObject({key:"cthulhuMythos",category:"knowledge",isCustom:false});
    expect(snapshot.weapons[0].ammunition).toEqual({current:null,max:null});
    expect(snapshot.weapons[0].memo).toContain("旧弾薬数: 装填済み");
  });
});
