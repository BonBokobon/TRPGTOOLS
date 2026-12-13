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
    await hub.webSocketMessage(creatorSocket as unknown as WebSocket,JSON.stringify({
      type:"room:command",commandId:"anonymous-remove",expectedRevision:1,
      event:{kind:"board-character:remove",boardCharacterId:boardId},
    }));
    expect(creatorSocket.messages[0].event).toMatchObject({
      kind:"board-character:remove",boardCharacterId:boardId,actorPlayerId:creatorId,
    });
    expect(outsiderSocket.messages[0].event).toMatchObject({
      kind:"room.sync-required",type:"room.sync-required",roomId,roomRevision:2,
    });
    expect(outsiderSocket.messages[0].event).toHaveProperty("eventId");
    expect(JSON.stringify(outsiderSocket.messages)).not.toContain(boardId);
    expect(JSON.stringify(outsiderSocket.messages)).not.toContain(creatorId);
    const afterRemove=await env.DB.prepare("SELECT revision FROM rooms WHERE id=?").bind(roomId).first<{revision:number}>();
    expect(afterRemove?.revision).toBe(2);
  });
});
