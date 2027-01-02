import { chatScope, tabAccess } from "../src/worker/chat-tabs";
import { returnToRoom } from "../src/worker/room-lifecycle";
import { legacyFighting } from "./helpers/fighting";
import { previewCcfoliaPalette } from "../src/ui/board/palette-paste";
import { __test as iachara } from "../src/worker/iachara";
import { applyIacharaImport } from "../src/ui/characters/iachara";
import { buildPatch, clone } from "../src/ui/characters/logic";
import { skillCurrentValue } from "../src/shared/skills";
import { locksmithHtml } from "./iachara-view.fixture";
import type { BoardCharacterSnapshot, LibraryCharacter, Log } from "../src/shared/models";
import { readFileSync } from "node:fs";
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

  it("limits anonymous removal to a KP during absence and restores limited tab access on return",async()=>{
    const library=await createLibraryCharacter(),id=crypto.randomUUID(),tab=crypto.randomUUID();
    const kp=socket(creatorId,roomId,"kp"),pl=socket("guest",roomId,"player");
    const db=env.DB;
    await db.batch([
      db.prepare("INSERT INTO players VALUES('guest','guest',0,'now','now')"),
      db.prepare("INSERT INTO room_players VALUES(?,'guest','player','now')").bind(roomId),
      db.prepare("UPDATE library_characters SET visibility='creator',creator_player_id='guest',owner_player_id='guest' WHERE id=?").bind(library.id),
      db.prepare("INSERT INTO chat_tabs(room_id,id,name,creator,viewers) VALUES(?,?,'limited','guest',?)")
        .bind(roomId,tab,JSON.stringify([creatorId,"guest"]))
    ]);
    const hub=new RoomHub({storage:{get:async()=>undefined,put:async()=>{}},
      getWebSockets:()=>[kp,pl]} as unknown as DurableObjectState,env);
    const send=async(s:typeof pl,event:object)=>{
      const revision=(await hub["getRoom"](roomId)).revision;
      await hub.webSocketMessage(s as unknown as WebSocket,JSON.stringify({type:"room:command",commandId:crypto.randomUUID(),expectedRevision:revision,event}));
    };
    const view=async()=> (await hub["snapshot"](await hub["getRoom"](roomId),creatorId,"kp")).boardCharacters[id];
    const leave=()=>db.batch([
      db.prepare("INSERT INTO room_departures SELECT room_id,player_id,role,joined_at,'now' FROM room_players WHERE room_id=? AND player_id='guest'").bind(roomId),
      db.prepare("DELETE FROM room_players WHERE room_id=? AND player_id='guest'").bind(roomId)
    ]);
    const access=async()=>tabAccess(await chatScope(db,roomId),tab,{playerId:"guest",role:"player"});
    await send(pl,{kind:"board-character:upsert",character:{id,roomId,libraryCharacterId:library.id,
      revision:library.revision,displayNameOverride:null,secretPresentation:"anonymous"}});
    const remove={kind:"board-character:remove",boardCharacterId:id};
    const hidden={id,secret:true,displayName:"？？？"};
    expect(await view()).toEqual(hidden);
    await leave();
    expect(await access()).toBe(false);
    expect(await view()).toEqual({...hidden,removable:true});
    await returnToRoom(env,roomId,"guest",async()=>{});
    expect(await access()).toBe(true);
    await send(kp,remove);
    expect(await view()).toEqual(hidden);
    await leave();
    await send(kp,remove);
    expect(await view()).toBeUndefined();
  });

  it("projects spoiler events and snapshots but keeps public board operations and palette reading",async()=>{
    const library=await createLibraryCharacter(),id=crypto.randomUUID();
    const creator=socket(creatorId,roomId,"kp"),peer=socket("guest",roomId,"player");
    await env.DB.batch([
      env.DB.prepare("INSERT INTO players VALUES('guest','guest',0,'now','now')"),
      env.DB.prepare("INSERT INTO room_players VALUES(?,'guest','player','now')").bind(roomId),
      env.DB.prepare("UPDATE library_characters SET visibility='creator',spoiler_guard=1,data_json=json_set(data_json,'$.inventory',json(?)) WHERE id=?")
        .bind(JSON.stringify([{id:"item",quantity:1,name:"private-canary",memo:""}]),library.id)
    ]);
    const hub=new RoomHub({storage:{get:async()=>undefined,put:async()=>{}},
      getWebSockets:()=>[creator,peer]} as unknown as DurableObjectState,env);
    const send=async(commandId:string,event:object)=>{
      const revision=(await hub["getRoom"](roomId)).revision;
      await hub.webSocketMessage(peer as unknown as WebSocket,JSON.stringify({type:"room:command",commandId,expectedRevision:revision,event}));
    };
    await send("bring",{kind:"board-character:upsert",character:{id,roomId,libraryCharacterId:library.id,
      revision:library.revision,displayNameOverride:null}});
    expect(JSON.stringify(creator.messages)).toContain("private-canary");
    expect(JSON.stringify(peer.messages)).not.toContain("private-canary");
    expect(peer.messages.at(-1)?.event.character).toMatchObject({libraryVisibility:"spoiler",snapshot:{inventory:[]}});
    await env.DB.prepare("UPDATE board_characters SET additional_palette_json=? WHERE id=?")
      .bind(JSON.stringify([{name:"公開",expression:"1D6"}]),id).run();
    const room=await hub["getRoom"](roomId);
    for(const role of ["player","kp","spectator"] as const){
      const view=await hub["snapshot"](room,"guest",role);
      expect(JSON.stringify(view)).not.toContain("private-canary");
      expect(view.boardCharacters[id]).toMatchObject({additionalPalette:[{name:"公開"}],snapshot:{inventory:[]}});
      expect(view.boardCharacters[id]).not.toHaveProperty("syncSummary");
    }
    const target={boardCharacterId:id,expectedBoardRevision:1};
    for(const [index,event] of [
      {kind:"board-character:set-palette",text:"New 1D6"},
      {kind:"board-character:update-values",patch:{inventory:[{id:"item",quantity:2}]},logValues:false},
      {kind:"board-character:update-values",patch:{weapons:[]},logValues:false},
      {kind:"board-character:sync-preview",direction:"to-library"}
    ].entries()){
      await send("blocked-"+index,{...target,...event});
      expect(peer.messages.at(-1)).toMatchObject({code:"FORBIDDEN"});
    }
    await send("hp",{...target,kind:"board-character:update-values",patch:{currentValues:{hp:5}},logValues:true});
    const updated=await hub["getRoom"](roomId);
    expect(updated.boardCharacters[id]).toMatchObject({snapshot:{derived:{hp:{current:5}},inventory:[{quantity:1}]}});
    expect(JSON.stringify(peer.messages)).not.toContain("private-canary");
    await send("remove",{kind:"board-character:remove",boardCharacterId:id});
    const removed=await hub["getRoom"](roomId);
    expect(removed.boardCharacters[id]).toBeUndefined();
    expect(removed.revision).toBe(updated.revision+1);
  });

  it("isolates #96 chat and dice across delivery, refresh, audience changes, publication and deletion",async()=>{
    async function api(path:string,session:string,body?:object){
      const response=await worker.fetch(new Request("https://api.example.test/api/"+path,{
        method:body?"POST":"GET",headers:{authorization:"Bearer "+session,"content-type":"application/json"},
        body:body?JSON.stringify(body):undefined
      }),env,{} as ExecutionContext);
      return {status:response.status,data:(await response.json() as SocketMessage).data};
    }
    const invite=(await api("rooms/"+roomId+"/invites",creatorToken,{displayName:"PL",role:"player"})).data;
    const token=new URLSearchParams(new URL(invite.url).hash.slice(1)).get("invite");
    const pl=(await api("invites/consume",creatorToken,{token})).data;
    const plId=invite.invite.playerId;
    const owner=socket(plId,roomId,"player"), kp=socket(creatorId,roomId,"kp"), guest=socket("guest",roomId,"spectator");
    await env.DB.batch([
      env.DB.prepare("INSERT INTO players VALUES('guest','Guest',0,'now','now')"),
      env.DB.prepare("INSERT INTO room_players VALUES(?,'guest','spectator','now')").bind(roomId)
    ]);
    const storage=new Map<string,unknown>();
    const state={storage:{get:async(k:string)=>storage.get(k),put:async(k:string,v:unknown)=>storage.set(k,v),
      getAlarm:async()=>null,setAlarm:async()=>{}},getWebSockets:()=>[owner,kp,guest]} as unknown as DurableObjectState;
    const hub=new RoomHub(state,env);
    const send=async(peer:typeof owner,event:object,commandId=String(crypto.randomUUID()))=>{
      const expectedRevision=await env.DB.prepare("SELECT revision FROM rooms WHERE id=?").bind(roomId).first("revision");
      await hub.webSocketMessage(peer as unknown as WebSocket,JSON.stringify({type:"room:command",commandId,expectedRevision,event}));
      return peer.messages.at(-1)!;
    };
    const snap=async(peer:typeof owner)=>{
      const {playerId,role}=peer.deserializeAttachment();
      return hub["snapshot"](await hub["getRoom"](roomId),playerId,role);
    };
    const id=crypto.randomUUID();
    const create=(name:string,viewerPlayerIds:string[]=[],tabId:string=id)=>({kind:"chat-tab:create",tab:{id:tabId,name,viewerPlayerIds}});
    const edit=(viewerPlayerIds:string[])=>({kind:"chat-tab:update",tab:{id,name:"限定",viewerPlayerIds}});
    const del={kind:"chat-tab:delete",tabId:id};
    const chat=(chatTabId:string|null)=>({kind:"log:append",log:{id:crypto.randomUUID(),type:"chat",boardCharacterId:null,
      chatTabId,content:"相談内容",visibility:"everyone",visibleToPlayerIds:[],payload:{}}});
    const roll=(expression:string)=>({kind:"dice:roll",chatTabId:id,boardCharacterId:null,expression});
    const dice="rooms/"+roomId+"/dice/";
    const history=async(session:string)=>(await api(dice+"history",session)).data.items;
    expect((await send(guest,create("不可"))).code).toBe("FORBIDDEN");
    guest.messages.length=0;
    for(const bad of [create("メイン"),create("  "),create("あ".repeat(21)),create("他",["guest"]),create("他",["missing"]),create("他",[],"main")])
      expect((await send(owner,bad)).code).toBe("INVALID_CHAT_TAB");
    expect((await send(owner,create(" 限定 "))).type).toBe("room:ack");
    expect((await snap(owner)).chatTabs).toEqual([{id,name:"限定",createdByPlayerId:plId,viewerPlayerIds:[plId]}]);
    expect((await send(owner,chat(id))).event.log.chatTabId).toBe(id);
    expect((await send(owner,roll("1D1"),"once")).result).toBe("processed");
    expect(owner.messages.at(-2)?.event.log.chatTabId).toBe(id);
    await send(owner,roll("S0D6"));
    await send(owner,roll("S1D1"));
    const secret=owner.messages.at(-2)?.event.roll.id;
    const preview=async()=>(await api(dice+"preview?id="+secret,pl.sessionToken,{})).data.previewId;
    const publish=(previewId:string)=>({kind:"dice:publish",rollId:secret,previewId});
    const stale=await preview();
    expect(kp.messages).toEqual([]);
    expect(guest.messages).toEqual([]);
    expect((await snap(kp)).chatTabs).toEqual([]);
    expect((await snap(kp)).logs).toEqual([]);
    expect(await history(creatorToken)).toEqual([]);
    expect((await send(kp,chat(id))).code).toBe("FORBIDDEN");
    expect((await send(kp,roll("1D1"))).code).toBe("FORBIDDEN");
    expect((await send(kp,create("限定",[],crypto.randomUUID()))).code).toBe("INVALID_CHAT_TAB");
    const missing=crypto.randomUUID();
    expect((await send(owner,chat(missing))).code).toBe("FORBIDDEN");
    expect((await send(owner,{...roll("1D1"),chatTabId:missing})).code).toBe("FORBIDDEN");
    expect((await snap(owner)).logs.every(log=>log.chatTabId===id)).toBe(true);
    expect(await history(creatorToken)).toEqual([]);
    expect((await send(owner,edit([creatorId]))).type).toBe("room:ack");
    expect(kp.messages.at(-1)?.state.logs.map((l:Log)=>l.type)).toEqual(["chat","dice","dice"]);
    expect(kp.messages.at(-1)?.state.logs.at(-1)).toMatchObject({id:secret,chatTabId:id,payload:{secretPlaceholder:true}});
    expect((await history(creatorToken)).some((r:SocketMessage)=>r.id===secret)).toBe(false);
    expect((await api(dice+"preview?id="+secret,creatorToken,{})).status).toBe(403);
    expect((await send(kp,edit([]))).code).toBe("FORBIDDEN");
    expect((await send(kp,del)).code).toBe("FORBIDDEN");
    await send(owner,{...roll("S1D1"),speakerName:"  旅人  "});
    const named=kp.messages.at(-1)?.event;
    expect(named.log).toMatchObject({chatTabId:id,speakerDisplayName:"旅人",payload:{secretPlaceholder:true}});
    expect(named).not.toHaveProperty("roll");
    expect(guest.messages).toEqual([]);
    expect((await send(owner,publish(stale))).code).toBe("PREVIEW_EXPIRED");
    expect((await send(owner,publish(await preview()))).result).toBe("changed");
    expect(kp.messages.at(-1)?.event.log.chatTabId).toBe(id);
    expect(kp.messages.at(-1)?.event.roll.detail).toBeUndefined();
    expect((await history(creatorToken))[0].visibility).toBe("published");
    const cursor=(await api(dice+"history?limit=1",creatorToken)).data.nextCursor;
    expect(cursor).toBeTruthy();
    await send(owner,edit([]));
    expect((await api(dice+"history?limit=1&before="+cursor,creatorToken)).data.items).toEqual([]);
    expect(kp.messages.at(-1)?.state.logs).toEqual([]);
    expect(await history(creatorToken)).toEqual([]);
    const count=kp.messages.length;
    await send(owner,roll("1D1"));
    await send(owner,roll("S1D1"));
    await send(owner,roll("0D6"));
    expect(kp.messages).toHaveLength(count);
    expect(guest.messages).toEqual([]);
    await send(owner,edit([creatorId]));
    expect((await history(creatorToken)).some((r:SocketMessage)=>r.visibility==="published")).toBe(true);
    await send(owner,chat(null));
    // A failed cleanup must leave the tab, history and original receipts together.
    await env.DB.prepare("CREATE TRIGGER fail_cleanup BEFORE DELETE ON dice_commands BEGIN SELECT RAISE(ABORT,'test'); END").run();
    expect((await send(owner,del)).code).toBe("PERSISTENCE_ERROR");
    expect((await snap(owner)).chatTabs).toHaveLength(1);
    expect((await history(pl.sessionToken)).length).toBeGreaterThan(0);
    expect(await env.DB.prepare("SELECT * FROM retired_dice_keys").first()).toBeNull();
    await env.DB.prepare("DROP TRIGGER fail_cleanup").run();
    await send(owner,del);
    expect((await snap(owner)).logs.map(l=>l.type)).toEqual(["chat"]);
    expect(await history(pl.sessionToken)).toEqual([]);
    expect(await env.DB.prepare("SELECT id FROM logs WHERE chat_tab_id IS NOT NULL").first()).toBeNull();
    expect(await env.DB.prepare("SELECT id FROM dice_commands").first()).toBeNull();
    expect(await env.DB.prepare("SELECT result FROM retired_dice_keys WHERE command_id='once'").first("result")).toBe("processed");
    expect((await api(dice+"preview?id="+secret,pl.sessionToken,{})).status).toBe(403);
    await hub.webSocketMessage(owner as unknown as WebSocket,JSON.stringify({type:"dice:status:get",commandId:"once"}));
    expect(owner.messages.at(-1)?.result).toBe("processed");
    expect((await send(owner,roll("1D1"),"once")).result).toBe("processed");
    expect((await send(owner,roll("1D6"),"once")).code).toBe("COMMAND_ID_REUSE");
    expect((await snap(owner)).logs.map(l=>l.type)).toEqual(["chat"]);
    expect((await send(owner,chat(id))).code).toBe("FORBIDDEN");
    expect((await send(owner,create("復活"))).code).toBe("INVALID_CHAT_TAB");
    for(let n=0;n<10;n++)expect((await send(owner,create("組"+n,[],crypto.randomUUID()))).type).toBe("room:ack");
    expect((await send(kp,create("11",[],crypto.randomUUID()))).code).toBe("CHAT_TAB_LIMIT");
  },15000);

  it("applies the snapshot limit after excluding other tabs",async()=>{
    const hub=new RoomHub({storage:{get:async()=>undefined}} as unknown as DurableObjectState,env);
    await env.DB.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<5001)
      INSERT INTO logs(id,room_id,sequence,type,content,created_at,chat_tab_id)
      SELECT 'line'||i,?,i,'chat','text'||i,'now',CASE WHEN i=1 THEN NULL ELSE 'other' END FROM n`)
      .bind(roomId).run();
    const view=await hub["snapshot"](await hub["getRoom"](roomId),creatorId,"kp");
    expect(view.logs.map(l=>l.content)).toEqual(["text1"]);
  });

  it("keeps mixed commands ordered across lost D1 responses and replaces recipients before delivery",async()=>{
    const creator=socket(creatorId,roomId,"kp");
    const removed=socket("leaving",roomId,"player");
    const newcomer=socket("joining",roomId,"spectator");
    const peers=[creator,removed];
    await env.DB.batch([
      env.DB.prepare("INSERT INTO players VALUES('leaving','PL',0,'now','now')"),
      env.DB.prepare("INSERT INTO players VALUES('joining','Guest',0,'now','now')"),
      env.DB.prepare("INSERT INTO room_players VALUES(?,'leaving','player','now')").bind(roomId)
    ]);
    const storage=new Map<string,unknown>();
    let alarm=0;
    const state={storage:{get:async(k:string)=>storage.get(k),put:async(k:string,v:unknown)=>storage.set(k,v),
      getAlarm:async()=>alarm||null,setAlarm:async(value:number)=>{alarm=value;}},
      getWebSockets:()=>peers} as unknown as DurableObjectState;
    const db=env.DB;
    let lostCheckpoint=false,lostCommit=false;
    const interruptedDB={
      prepare(sql:string){
        const stmt=db.prepare(sql);
        if (!sql.includes("SET data=?,drawing=?")) return stmt;
        return {bind(...args:unknown[]){
          const bound=stmt.bind(...args);
          if (lostCheckpoint || args[1]!==0) return bound;
          return {run:async()=>{
            await bound.run();
            lostCheckpoint=true;
            throw Error("lost checkpoint response");
          }};
        }};
      },
      async batch(statements:D1PreparedStatement[]){
        const result=await db.batch(statements);
        if (!lostCommit && lostCheckpoint) {
          lostCommit=true;
          peers.push(newcomer);
          await db.batch([
            db.prepare("DELETE FROM room_players WHERE room_id=? AND player_id='leaving'").bind(roomId),
            db.prepare("INSERT INTO room_players VALUES(?,'joining','spectator','now')").bind(roomId)
          ]);
          throw Error("lost final response");
        }
        return result;
      }
    } as unknown as D1Database;
    const hub=new RoomHub(state,{...env,DB:interruptedDB});
    const send=(commandId:string,event:object)=>hub.webSocketMessage(creator as unknown as WebSocket,
      JSON.stringify({type:"room:command",commandId,expectedRevision:0,event}));
    const roll=(expression:string)=>({kind:"dice:roll",expression,boardCharacterId:null});
    const started=Date.now();
    await Promise.all([
      send("first",roll("(1D6+2)D6 目星")),
      send("chat",{kind:"log:append",log:{id:"line",type:"chat",boardCharacterId:null,content:"次",
        payload:{},visibility:"everyone",visibleToPlayerIds:[]}}),
      send("last",roll("1D4"))
    ]);
    expect(alarm).toBeGreaterThanOrEqual(started+60000);
    expect(alarm).toBeLessThanOrEqual(Date.now()+60000);
    expect(lostCommit).toBe(true);
    expect(removed.messages.filter(m=>m.event?.kind==="dice:result")).toHaveLength(0);
    expect(newcomer.messages[0].event.roll.detail.original).toBe("(1D6+2)D6 目星");
    expect(newcomer.messages[0].event.roll.detail.steps).toHaveLength(2);
    const snapshot=await hub["snapshot"](await hub["getRoom"](roomId),"joining","spectator");
    expect(snapshot.logs.map(l=>l.type)).toEqual(["dice","chat","dice"]);
    expect(snapshot.logs.map(l=>l.sequence)).toEqual([1,2,3]);
    expect(newcomer.messages.map(m=>m.event.log.id)).toEqual(snapshot.logs.map(l=>l.id));
    await send("bad",roll("S0D6"));
    expect(newcomer.messages.at(-1)?.event.code).toBe("DICE_ROLL_FAILED");
    expect(removed.messages.some(m=>m.event?.kind==="dice:error")).toBe(false);
    const request=async(path:string,body?:object,session=creatorToken)=>{
      const response=await worker.fetch(new Request("https://api.example.test/api/"+path,{
        method:body?"POST":"GET",headers:{authorization:"Bearer "+session,"content-type":"application/json"},
        body:body?JSON.stringify(body):undefined
      }),env,{} as ExecutionContext);
      return (await response.json() as SocketMessage).data;
    };
    // This fixture is already a spectator. New invitations create a new player.
    const token=crypto.randomUUID();
    const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token));
    const hash=Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,"0")).join("");
    await db.prepare("INSERT INTO invites(id,player_id,token_hash,created_at,updated_at) VALUES('fixture','joining',?,'now','now')").bind(hash).run();
    const guest=await request("invites/consume",{token});
    const history=await request("rooms/"+roomId+"/dice/history",undefined,guest.sessionToken);
    expect(history.items[0]).toEqual({code:"DICE_ROLL_FAILED"});
    expect(history.items.at(-1).detail.original).toBe("(1D6+2)D6 目星");
    await send("choice",roll("Schoice2[猫,犬,鳥]"));
    const choice=creator.messages.at(-2)?.event.roll;
    const preview=await request("rooms/"+roomId+"/dice/preview?id="+choice.id,{});
    expect(preview.dice).toHaveLength(2);
    expect(new Set(preview.dice).size).toBe(2);
    expect(JSON.stringify(preview)).not.toMatch(/猫|犬|鳥/);
    await send("publish",{kind:"dice:publish",rollId:choice.id,previewId:preview.previewId});
    expect(newcomer.messages.at(-1)?.event.roll.dice).toEqual(preview.dice);
    expect(JSON.stringify(newcomer.messages.at(-1))).not.toMatch(/猫|犬|鳥/);
  });

  it.each([
    ["((1D1)×3)D1*2","(3D1*2)",6],
    ["((1D1)×3)D1÷2*2","((3D1/2)*2)",2],
  ] as const)("keeps %s and its result once across retries (#86)",async(expression,outer,total)=>{
    const finalResult=new RegExp("＞ "+total+"$");
    const creator=socket(creatorId,roomId,"kp");
    const state={storage:{get:async()=>undefined,put:async()=>{},getAlarm:async()=>null,setAlarm:async()=>{}},
      getWebSockets:()=>[creator]} as unknown as DurableObjectState;
    const hub=new RoomHub(state,env);
    const command=JSON.stringify({type:"room:command",commandId:"multiply",expectedRevision:0,
      event:{kind:"dice:roll",expression,boardCharacterId:null}});
    for(let i=0;i<2;i++) await hub.webSocketMessage(creator as unknown as WebSocket,command);
    const logs=(await hub["snapshot"](await hub["getRoom"](roomId),creatorId,"kp")).logs;
    expect(logs).toHaveLength(1);
    expect(logs[0].content).toContain(expression);
    expect(logs[0].content).toMatch(finalResult);
    const response=await worker.fetch(new Request("https://api.example.test/api/rooms/"+roomId+"/dice/history",
      {headers:{authorization:"Bearer "+creatorToken}}),env,{} as ExecutionContext);
    const {data}=await response.json() as SocketMessage;
    expect(data.items).toHaveLength(1);
    expect(data.items[0]).toMatchObject({state:"success",dice:[1,1,1],detail:{
      original:expression,outerExpression:outer,steps:[
        {expression:"1D1",dice:[1],total:1},{expression:outer,dice:[1,1,1]},
      ],finalText:expect.stringMatching(finalResult),
    }});
  });

  it.each([
    {rows:[["A","0"],["B","{A}"]],name:"C",expression:"{B}D6"},
    {rows:[["A","2"],["B","{A}-1"],["C","{B}D6"]],name:"A",expression:"0"},
  ])("#132 rejects a third level when saving $name, without changing definitions or logs",async({rows,name,expression})=>{
    const kp=socket(creatorId,roomId,"kp");
    const hub=new RoomHub({getWebSockets:()=>[kp],storage:{get:async()=>undefined,put:async()=>{}}} as unknown as DurableObjectState,env);
    // Seed the legacy three-level graph directly, since new writes cannot create it.
    await env.DB.batch(rows.map(([key,value])=>env.DB.prepare(
      "INSERT INTO room_variables(id,room_id,name,expression,updated_by_player_id,updated_at) VALUES(?,?,?,?,?,?)").bind(key,roomId,key,value,creatorId,"now")));
    const before=await hub["getRoom"](roomId);
    await hub.webSocketMessage(kp as unknown as WebSocket,JSON.stringify({
      type:"room:command",commandId:"change",expectedRevision:before.revision,
      event:{kind:"room-variable:upsert",variable:{id:name,name,expression}}
    }));
    expect(kp.messages).toMatchObject([{type:"room:error",code:"VARIABLE_DEPTH"}]);
    const after=await hub["getRoom"](roomId);
    expect(after.variables).toEqual(before.variables);
    expect(after.revision).toBe(before.revision);
    expect((await hub["snapshot"](after,creatorId,"kp")).logs).toEqual([]);
  });

  it("preserves registration order in 0020 and accepts only a KP permutation of this room",async()=>{
    const kp=socket(creatorId,roomId,"kp"),pl=socket("pl",roomId,"player"),watch=socket("watch",roomId,"spectator");
    const hub=new RoomHub({getWebSockets:()=>[kp,pl,watch],storage:{get:async()=>undefined,put:async()=>{}}} as unknown as DurableObjectState,env);
    await env.DB.prepare("ALTER TABLE room_variables DROP COLUMN sort_order").run();
    for (const id of ["z","a","b"]) {
      await env.DB.prepare("INSERT INTO room_variables VALUES(?,?,?,?,?,?)").bind(id,roomId,id,"4",creatorId,"old").run();
    }
    await applyMigrations(env.DB,name=>name.startsWith("0020_"));
    const rows=async()=> (await env.DB.prepare("SELECT id,sort_order,updated_at FROM room_variables ORDER BY sort_order").all()).results;
    const expected=(ids:string[])=>ids.map((id,i)=>({id,sort_order:i+1,updated_at:"old"}));
    expect(await rows()).toEqual(expected(["z","a","b"]));
    const reorder=async(peer:typeof kp,variableIds:string[],expectedRevision=0)=>{
      peer.messages.length=0;
      await hub.webSocketMessage(peer as unknown as WebSocket,JSON.stringify({type:"room:command",commandId:crypto.randomUUID(),
        expectedRevision,event:{kind:"room-variable:reorder",variableIds}}));
      return peer.messages[0];
    };
    const order=["a","b","z"];
    for(const other of [pl,watch]) expect((await reorder(other,order)).code).toBe("FORBIDDEN");
    expect((await reorder(kp,["a","a","z"])).code).toBe("INVALID_MESSAGE");
    for(const ids of [["z","b"],["z","a","outside"]]) expect((await reorder(kp,ids)).code).toBe("ROOM_VARIABLE_NOT_FOUND");
    expect(await rows()).toEqual(expected(["z","a","b"]));
    expect(await reorder(kp,order)).toMatchObject({type:"room:event",revision:1});
    expect(watch.messages.at(-1)?.event).toMatchObject({kind:"room-variable:reorder",variableIds:order});
    expect(await reorder(kp,order,1)).toMatchObject({type:"room:ack",revision:1});
    expect((await reorder(kp,["a","z","b"])).code).toBe("REVISION_CONFLICT");
    expect(await rows()).toEqual(expected(order));
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM logs").first("n")).toBe(0);
  });

  it("limits bulk variable removal to the KP, refusing the whole selection on conflict",async()=>{
    const kp=socket(creatorId,roomId,"kp"),pl=socket("pl",roomId,"player"),watch=socket("watch",roomId,"spectator");
    const hub=new RoomHub({getWebSockets:()=>[kp,pl,watch],storage:{get:async()=>undefined,put:async()=>{}}} as unknown as DurableObjectState,env);
    const send=async(peer:typeof kp,event:object,expectedRevision:number)=>{
      peer.messages.length=0;
      await hub.webSocketMessage(peer as unknown as WebSocket,JSON.stringify({
        type:"room:command",commandId:crypto.randomUUID(),expectedRevision,event}));
      return peer.messages[0];
    };
    for (const [index,id] of ["A","B","C"].entries()) {
      expect((await send(kp,{kind:"room-variable:upsert",variable:{id,name:id,expression:"3"}},index)).revision).toBe(index+1);
    }
    const remove=(...variableIds:string[])=>({kind:"room-variable:remove-many",variableIds});
    for(const peer of [pl,watch]) expect((await send(peer,remove("A","B"),3)).code).toBe("FORBIDDEN");
    for(const invalid of [remove(),remove("A","A"),{...remove("A","B"),chatTabId:"secret"}]){
      expect((await send(kp,invalid,3)).code).toBe("INVALID_MESSAGE");
    }
    expect((await send(kp,remove("A","B"),2)).code).toBe("REVISION_CONFLICT");
    expect((await send(kp,remove("A","unknown"),3)).code).toBe("ROOM_VARIABLE_NOT_FOUND");
    expect(Object.keys((await hub["getRoom"](roomId)).variables)).toEqual(["A","B","C"]);
    expect(await send(kp,remove("A","C"),3)).toMatchObject({type:"room:event",revision:4});
    expect(watch.messages.at(-1)?.event).toMatchObject({kind:"room-variable:remove-many",variableIds:["A","C"],
      systemLog:{sequence:0,content:'Deleted room variables "A", "C".'}});
    const room=await hub["getRoom"](roomId);
    expect(Object.keys(room.variables)).toEqual(["B"]);
    expect((await hub["snapshot"](room,creatorId,"kp")).logs).toHaveLength(4);
  });

  it("#69 restricts variable writes to the room KP and records zero substitution after deletion",async()=>{
    const kp=socket(creatorId,roomId,"kp"),pl=socket("pl",roomId,"player"),watch=socket("watch",roomId,"spectator");
    await env.DB.batch([pl,watch].flatMap(peer=>{
      const {playerId,role}=peer.deserializeAttachment();
      return [env.DB.prepare("INSERT INTO players VALUES(?,?,0,'now','now')").bind(playerId,playerId),
        env.DB.prepare("INSERT INTO room_players VALUES(?,?,?,'now')").bind(roomId,playerId,role)];
    }));
    const hub=new RoomHub({getWebSockets:()=>[kp,pl,watch],storage:{get:async()=>undefined,put:async()=>{},getAlarm:async()=>null,setAlarm:async()=>{}}} as unknown as DurableObjectState,env);
    const send=async(peer:typeof kp,event:object,expectedRevision:number)=>{
      peer.messages.length=0;
      await hub.webSocketMessage(peer as unknown as WebSocket,JSON.stringify({type:"room:command",commandId:crypto.randomUUID(),expectedRevision,event}));
      return peer.messages[0];
    };
    const save=(expression:string)=>({kind:"room-variable:upsert",variable:{id:"v",name:"修正",expression}});
    const remove={kind:"room-variable:remove",variableId:"v"};
    for(const peer of [pl,watch]) expect((await send(peer,save("1"),0)).code).toBe("FORBIDDEN");
    expect((await send(kp,save("1"),0)).revision).toBe(1);
    for(const peer of [pl,watch]){
      expect(peer.messages.at(-1)?.event.variable.expression).toBe("1");
      expect(peer.messages.at(-1)?.event.systemLog).toMatchObject({type:"system",sequence:0,
        speakerDisplayName:"Cheese Nan System",content:'Created room variable "修正" (1).'});
      expect((await send(peer,save("2"),1)).code).toBe("FORBIDDEN");
      expect((await send(peer,remove,1)).code).toBe("FORBIDDEN");
    }
    expect((await send(kp,save("不正な値"),1)).code).toBe("VARIABLE_VALUE");
    expect((await send(kp,save("{修正}+1"),1)).code).toBe("VARIABLE_CYCLE");
    expect((await send(kp,save("1"),1)).revision).toBe(1);
    expect((await send(kp,save("3"),1)).revision).toBe(2);
    expect((await send(kp,remove,2)).revision).toBe(3);
    const logs = (await hub["snapshot"](await hub["getRoom"](roomId),creatorId,"kp")).logs;
    expect(logs.map(log => log.content)).toEqual(['Created room variable "修正" (1).',
      'Updated room variable "修正" (1 → 3).','Deleted room variable "修正".']);
    const roll=(expression:string)=>({kind:"dice:roll",expression,boardCharacterId:null});
    await send(pl,roll("1D1+{修正}"),3);
    const history=await worker.fetch(new Request("https://api.example.test/api/rooms/"+roomId+"/dice/history",
      {headers:{authorization:"Bearer "+creatorToken}}),env,{} as ExecutionContext);
    const item=(await history.json() as SocketMessage).data.items[0];
    expect(item).toMatchObject({state:"success",detail:{zeroReplacements:[{label:"修正",offset:4}]}});
    for(const expression of ["S0D6","S1D0"]){
      kp.messages.length=watch.messages.length=0;
      await send(pl,roll(expression),3);
      expect(pl.messages[0].event).toEqual({kind:"dice:visibility-restricted"});
      expect(pl.messages[1].event).toEqual({kind:"dice:error",code:expression==="S0D6"?"DICE_COUNT_INVALID":"DICE_SIDES_INVALID"});
      for(const peer of [kp,watch])expect(peer.messages.map(m=>m.event)).toEqual([{kind:"dice:error",code:"DICE_ROLL_FAILED"}]);
    }
  },15000);

  it("freezes typed names for characterless chat and rolls without changing identity",async()=>{
    const creator=socket(creatorId,roomId,"kp");
    const state={storage:{get:async()=>undefined,put:async()=>{},getAlarm:async()=>null,setAlarm:async()=>{}},
      getWebSockets:()=>[creator]} as unknown as DurableObjectState;
    const hub=new RoomHub(state,env);
    const send=(commandId:string,event:object,expectedRevision=0)=>hub.webSocketMessage(creator as unknown as WebSocket,
      JSON.stringify({type:"room:command",commandId,expectedRevision,event}));
    const chat=(speakerName:unknown)=>({kind:"log:append",log:{id:crypto.randomUUID(),type:"chat",
      boardCharacterId:null,content:"こんにちは",visibility:"everyone",visibleToPlayerIds:[],payload:{},speakerName}});
    const roll=(speakerName:unknown)=>({kind:"dice:roll",boardCharacterId:null,expression:"1D6",speakerName});
    for(const name of [null,1,"x".repeat(41),"a\nb","a\u0000b","a\u2028b"]){
      for(const event of [chat(name),roll(name)]){
        await send(crypto.randomUUID(),event);
        expect(creator.messages.at(-1)).toMatchObject({type:"room:error",code:"INVALID_INPUT"});
      }
    }
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM dice_commands").first("n")).toBe(0);
    const alias="名".repeat(40);
    await send("chat",chat("　"+alias+" "));
    const live=creator.messages.at(-1)?.event.log;
    expect(live).toMatchObject({speakerDisplayName:alias,isAnonymous:false,playerId:creatorId});
    expect(live).not.toHaveProperty("speakerName");
    await send("roll",roll(" 旅人 "));
    expect(creator.messages.at(-2)?.event.log).toMatchObject({speakerDisplayName:"旅人",isAnonymous:false});
    await send("roll",roll("別人"));
    expect(creator.messages.at(-1)?.code).toBe("COMMAND_ID_REUSE");
    await send("empty",chat("　 "),1);
    await send("empty-roll",roll(""));
    await env.DB.prepare("UPDATE players SET display_name='改名' WHERE id=?").bind(creatorId).run();
    const snapshot=await hub["snapshot"](await hub["getRoom"](roomId),creatorId,"kp");
    const names=[alias,"旅人","Creator","Creator"];
    expect(snapshot.logs.map(l=>l.speakerDisplayName)).toEqual(names);
    expect((await env.DB.prepare("SELECT speaker_display_name FROM logs ORDER BY sequence").all()).results
      .map(row=>row.speaker_display_name)).toEqual(names);
    const history=await worker.fetch(new Request("https://api.example.test/api/rooms/"+roomId+"/dice/history",
      {headers:{authorization:"Bearer "+creatorToken}}),env,{} as ExecutionContext);
    expect((await history.json() as any).data.items.map((r:Log)=>r.speakerDisplayName).sort()).toEqual(["Creator","旅人"]);
  });

  it("executes nested rolls once, projects secret snapshots and publishes the same log",async()=>{
    const creator=socket(creatorId,roomId,"kp");
    const other=socket("other",roomId,"player");
    const guest=socket("guest",roomId,"spectator");
    await env.DB.batch([
      env.DB.prepare("INSERT INTO players VALUES('guest','Guest',0,'now','now')"),
      env.DB.prepare("INSERT INTO room_players VALUES(?,'guest','spectator','now')").bind(roomId),
      env.DB.prepare("INSERT INTO players VALUES('other','other',0,'now','now')"),
      env.DB.prepare("INSERT INTO room_players VALUES(?,'other','player','now')").bind(roomId)
    ]);
    const state={storage:{get:async()=>undefined,put:async()=>{},getAlarm:async()=>null,setAlarm:async()=>{}},
      getWebSockets:()=>[creator,other,guest]} as unknown as DurableObjectState;
    const hub=new RoomHub(state,env);
    const send=(commandId:string,event:object,peer=creator)=>hub.webSocketMessage(peer as unknown as WebSocket,
      JSON.stringify({type:"room:command",commandId,expectedRevision:999,event}));
    const roll=(expression:string)=>({kind:"dice:roll",expression,boardCharacterId:null});
    await send("hidden",roll("S1D6"));
    expect(creator.messages.map(m=>m.event?.kind??m.type)).toEqual(["dice:visibility-restricted","dice:result","room:ack"]);
    const id=creator.messages[1].event.roll.id;
    const placeholder={id,roomId,type:"dice",sequence:0,createdAt:creator.messages[1].event.log.createdAt,
      playerId:null,boardCharacterId:null,visibility:"players",visibleToPlayerIds:[],
      content:"シークレットダイス",speakerDisplayName:"Creator",isAnonymous:false,payload:{secretPlaceholder:true}};
    expect(other.messages).toEqual([{type:"room:event",revision:0,event:{kind:"dice:result",log:placeholder}}]);
    expect(guest.messages).toEqual(other.messages);
    const room=await hub["getRoom"](roomId);
    expect((await hub["snapshot"](room,"guest","spectator")).logs).toEqual([{...placeholder,sequence:1}]);
    expect((await hub["snapshot"](room,creatorId,"kp")).logs.map(l=>l.content)).toEqual([creator.messages[1].event.log.content]);
    expect(creator.messages[1].event.log.payload).not.toHaveProperty("sharedDiceResult");
    expect(creator.messages[1].event.log.payload).not.toHaveProperty("shareFullDice");
    await send("hidden",roll("S1D6"));
    expect(creator.messages).toHaveLength(4);
    expect(other.messages).toHaveLength(1);
    await send("hidden",roll("1D20"));
    expect(creator.messages.at(-1)?.code).toBe("COMMAND_ID_REUSE");
    await send("nested",roll("(1D6+2)D(1D4+1D4)"));
    expect(other.messages.at(-1)?.event.roll.detail.steps).toHaveLength(4);
    expect(other.messages.at(-1)?.revision).toBe(0);
    const getSnapshot=async()=>hub["snapshot"](await hub["getRoom"](roomId),"other","player");
    const before=await getSnapshot();
    expect(before.logs.map(l=>l.sequence)).toEqual([1,2]);
    expect(before.logs[0]).toEqual({...placeholder,sequence:1});
    const api=async(path:string,method="GET")=>{
      const response=await worker.fetch(new Request("https://api.example.test/api/rooms/"+roomId+"/dice/"+path,
        {method,headers:{authorization:"Bearer "+creatorToken}}),env,{} as ExecutionContext);
      return await response.json() as SocketMessage;
    };
    const started=Date.now();
    const preview=await api("preview?id="+id,"POST");
    const expires=await env.DB.prepare("SELECT expires FROM dice_tokens WHERE token=?").bind(preview.data.previewId).first<number>("expires");
    expect(expires).toBeGreaterThanOrEqual(started+300000);
    expect(expires).toBeLessThanOrEqual(Date.now()+300000);
    const stale=await api("preview?id="+id,"POST");
    await env.DB.prepare("UPDATE dice_tokens SET expires=0 WHERE token=?").bind(stale.data.previewId).run();
    await send("expired",{kind:"dice:publish",rollId:id,previewId:stale.data.previewId});
    expect(creator.messages.at(-1)?.code).toBe("PREVIEW_EXPIRED");
    const publish={kind:"dice:publish",rollId:id,previewId:preview.data.previewId};
    await send("wrong",publish,other);
    expect(other.messages.at(-1)?.code).toBe("FORBIDDEN");
    await send("show",publish);
    const publishedLog=creator.messages.at(-2)?.event.log;
    expect(publishedLog.content).toContain("S1D6");
    expect(publishedLog.payload.sharedDiceResult).toBe(preview.data.dice.join(" ・ "));
    expect(publishedLog.payload.shareFullDice).toBeUndefined();
    const delivered=other.messages.length;
    await send("show",publish);
    expect(other.messages).toHaveLength(delivered);
    expect(creator.messages.at(-1)?.result).toBe("changed");
    await send("again",publish);
    expect(creator.messages.at(-1)?.result).toBe("noop");
    const publishedSnapshot=await getSnapshot();
    expect(publishedSnapshot.logs.map(l=>l.id)).toEqual([id,before.logs[1].id]);
    expect(publishedSnapshot.logs[0].payload).not.toHaveProperty("secretPlaceholder");
    expect(publishedSnapshot.logs[0].payload.sharedDiceResult).toBe(publishedLog.payload.sharedDiceResult);
    expect(publishedSnapshot.logs[1].payload.shareFullDice).toBe(true);
    expect(other.messages.at(-1)?.event.roll.detail).toBeUndefined();
    const history=await api("history?limit=1");
    expect(history.data.items).toHaveLength(1);
    expect((await api("history?limit=1&before="+history.data.nextCursor)).data.items[0].id).toBe(id);
    expect((await api("history?limit=1&before=invalid")).ok).toBe(false);
    await send("bad",roll("(1D1-2)D6"));
    const failed=(await api("history")).data.items[0];
    expect(failed.state).toBe("failed");
    expect(failed.detail.steps).toHaveLength(1);
    expect((await getSnapshot()).logs).toHaveLength(2);

    // Simulate losing the evaluator after the inner draw, then waking on an alarm.
    const storage=new Map<string,unknown>([["diceRoom",roomId]]);
    const restarted=new RoomHub({...state,storage:{get:async(k:string)=>storage.get(k)}} as unknown as DurableObjectState,env);
    await env.DB.prepare("UPDATE dice_commands SET state='pending',generation='old',deadline=1 WHERE command_id='bad'").run();
    await restarted.alarm();
    expect((await api("history")).data.items[0].state).toBe("interrupted");
    await restarted.webSocketMessage(creator as unknown as WebSocket,JSON.stringify({type:"room:command",commandId:"bad",event:roll("(1D1-2)D6")}));
    expect(creator.messages.at(-1)?.result).toBe("processed");
    expect((await api("history")).data.items[0].state).toBe("interrupted");
  });

  it.each([
    ["everyone","name-and-portrait",null],
    ["everyone","name-and-portrait","通称"],
    ["creator","name-and-portrait",null],
    ["creator","anonymous",null],
  ] as const)("refreshes names and occupations without rewriting speakers (%s / %s / %s)",async(visibility,presentation,alias)=>{
    const library=await createLibraryCharacter(),id=crypto.randomUUID();
    const creator=socket(creatorId,roomId,"kp"),peer=socket("guest",roomId,"player");
    await env.DB.batch([
      env.DB.prepare("INSERT INTO players VALUES('guest','guest',0,'now','now')"),
      env.DB.prepare("INSERT INTO room_players VALUES(?,'guest','player','now')").bind(roomId),
      env.DB.prepare("UPDATE library_characters SET visibility=?,data_json=json_set(data_json,'$.occupation','作家') WHERE id=?")
        .bind(visibility,library.id),
    ]);
    const state={storage:{get:async()=>undefined,put:async()=>{},getAlarm:async()=>null,setAlarm:async()=>{}},
      getWebSockets:()=>[creator,peer]} as unknown as DurableObjectState;
    const hub=new RoomHub(state,env);
    env.ROOM_HUB={idFromName:(name:string)=>name,get:()=>({
      fetch:(url:string,init:RequestInit)=>hub.fetch(new Request(url,init)),
    })} as unknown as DurableObjectNamespace;
    const send=async(event:object)=>{
      const expectedRevision=(await hub["getRoom"](roomId)).revision;
      creator.messages.length=peer.messages.length=0;
      await hub.webSocketMessage(creator as unknown as WebSocket,JSON.stringify({
        type:"room:command",commandId:crypto.randomUUID(),expectedRevision,event}));
      expect(creator.messages.find(m=>m.type==="room:error")).toBeUndefined();
    };
    const patch=async(revision:number,name:string,occupation:string)=>{
      creator.messages.length=peer.messages.length=0;
      const response=await worker.fetch(new Request("https://api.example.test/api/characters/"+library.id,{
        method:"PATCH",headers:{authorization:"Bearer "+creatorToken,"content-type":"application/json"},
        body:JSON.stringify({revision,patch:{name,data:{occupation}}}),
      }),env,{} as ExecutionContext);
      expect(response.status).toBe(200);
    };
    const place=(revision:number)=>send({kind:"board-character:upsert",character:{id,roomId,
      libraryCharacterId:library.id,revision,secretPresentation:presentation,displayNameOverride:alias}});
    const talk=()=>send({kind:"log:append",log:{type:"chat",id:crypto.randomUUID(),content:"こんにちは",
      boardCharacterId:id,visibility:"everyone",visibleToPlayerIds:[],payload:{}}});
    const roll=()=>send({kind:"dice:roll",expression:"1D6",boardCharacterId:id});
    await place(1);
    expect(creator.messages[0].event.character).toMatchObject({occupation:"作家"});
    if(visibility==="creator")expect(peer.messages[0].event.character).not.toHaveProperty("occupation");
    await talk();
    await roll();
    await patch(1,"新しい名前","医師");
    for(const client of [creator,peer]){
      expect(client.messages).toHaveLength(1);
      expect(client.messages[0].event).toEqual({kind:"room.sync-required",type:"character.updated",
        eventId:expect.any(String),roomId,roomRevision:3});
    }
    const room=await hub["getRoom"](roomId);
    const current={name:"新しい名前",occupation:"医師",boardRevision:2,displayNameOverride:alias};
    expect(room.boardCharacters[id]).toMatchObject(current);
    const other=(await hub["snapshot"](room,"guest","player")).boardCharacters[id];
    if(visibility==="everyone")expect(other).toMatchObject(current);
    else if(presentation==="anonymous")expect(other).toEqual({id,secret:true,displayName:"？？？"});
    else expect(other).toEqual({id,secret:true,displayName:"新しい名前",portraitAssetId:null,imageColor:null});

    // Simulate a pre-upgrade board copy with an obsolete name.
    await env.DB.prepare("UPDATE board_characters SET name='古いコピー' WHERE id=?").bind(id).run();
    await talk();
    await roll();
    await send({kind:"board-character:update-values",boardCharacterId:id,expectedBoardRevision:2,
      patch:{currentValues:{hp:4}},logValues:true});
    const snapshot=await hub["snapshot"](await hub["getRoom"](roomId),creatorId,"kp");
    const old=presentation==="anonymous"?"？？？":alias??"秘匿の探索者";
    const fresh=presentation==="anonymous"?"？？？":alias??"新しい名前";
    expect(snapshot.logs.map(l=>[l.type,l.speakerDisplayName])).toEqual([
      ["chat",old],["dice",old],["chat",fresh],["dice",fresh],
      ...(visibility==="everyone"?[["status",fresh]]:[]),
    ]);
    await send({kind:"board-character:remove",boardCharacterId:id});
    await patch(2,"再登場","記者");
    expect(peer.messages).toEqual([]);
    await place(3);
    expect(creator.messages[0].event.character).toMatchObject({name:"再登場",occupation:"記者"});
  });

  it("invalidates live dice details when only Library visibility changes",async()=>{
    const library=await createLibraryCharacter();
    const boardId=crypto.randomUUID();
    const creator=socket(creatorId,roomId,"kp");
    const peer=socket("guest",roomId,"player");
    await env.DB.batch([
      env.DB.prepare("INSERT INTO players VALUES('guest','guest',0,'now','now')"),
      env.DB.prepare("INSERT INTO room_players VALUES(?,'guest','player','now')").bind(roomId),
      env.DB.prepare("UPDATE library_characters SET visibility='everyone' WHERE id=?").bind(library.id)
    ]);
    const state={storage:{get:async()=>undefined,put:async()=>{},getAlarm:async()=>null,setAlarm:async()=>{}},
      getWebSockets:()=>[creator,peer]} as unknown as DurableObjectState;
    const hub=new RoomHub(state,env);
    env.ROOM_HUB={
      idFromName:(name:string)=>name,
      get:(id:string)=>({fetch:(url:string,init:RequestInit)=>{
        if(id!==roomId) throw Error("wrong room");
        return hub.fetch(new Request(url,init));
      }})
    } as unknown as DurableObjectNamespace;
    await hub.webSocketMessage(creator as unknown as WebSocket,JSON.stringify({
      type:"room:command",commandId:"place",expectedRevision:0,event:{kind:"board-character:upsert",
        character:{id:boardId,roomId,libraryCharacterId:library.id,secretPresentation:"name-and-portrait",
          displayNameOverride:null,revision:library.revision}}}));
    await hub.webSocketMessage(peer as unknown as WebSocket,JSON.stringify({
      type:"room:command",commandId:"roll",event:{kind:"dice:roll",expression:"S1D6+{HP}",boardCharacterId:boardId}}));
    expect(peer.messages.at(-2)?.event.roll).toMatchObject({canPublish:true,detail:{original:"S1D6+{HP}"}});
    const response=await worker.fetch(new Request("https://api.example.test/api/characters/"+library.id,{
      method:"PATCH",headers:{authorization:"Bearer "+creatorToken,"content-type":"application/json"},
      body:JSON.stringify({revision:library.revision,patch:{visibility:"creator"}})
    }),env,{} as ExecutionContext);
    expect(response.status).toBe(200);
    for(const client of [creator,peer]){
      const signal=client.messages.at(-1)?.event;
      expect(signal).toMatchObject({kind:"room.sync-required",type:"character.visibility-changed",roomId});
      expect(JSON.stringify(signal)).not.toContain(library.id);
    }
    // 権限を失った実行者には結果も他人向けの通知も返さない。
    const refreshed=await hub["snapshot"](await hub["getRoom"](roomId),"guest","player");
    expect(refreshed.logs).toHaveLength(0);
  });

  it("combines anonymous presentation with current library authority and skips empty audiences",async()=>{
    const library=await createLibraryCharacter();
    const boardId=crypto.randomUUID();
    const creator=socket(creatorId,roomId,"kp");
    const peer=socket("guest",roomId,"player");
    await env.DB.batch([
      env.DB.prepare("INSERT INTO players VALUES('guest','guest',0,'now','now')"),
      env.DB.prepare("INSERT INTO room_players VALUES(?,'guest','player','now')").bind(roomId),
      env.DB.prepare("UPDATE library_characters SET visibility='everyone' WHERE id=?").bind(library.id)
    ]);
    const state={storage:{get:async()=>undefined,put:async()=>{},getAlarm:async()=>null,setAlarm:async()=>{}},
      getWebSockets:()=>[creator,peer]} as unknown as DurableObjectState;
    const hub=new RoomHub(state,env);
    const send=(socket:typeof peer,commandId:string,event:object)=>hub.webSocketMessage(socket as unknown as WebSocket,
      JSON.stringify({type:"room:command",commandId,expectedRevision:0,event}));
    await send(creator,"place",{kind:"board-character:upsert",character:{
      id:boardId,roomId,libraryCharacterId:library.id,secretPresentation:"anonymous",
      displayNameOverride:null,revision:library.revision}});
    const roll=(expression:string)=>({kind:"dice:roll",boardCharacterId:boardId,expression});
    peer.messages.length=0;
    creator.messages.length=0;
    await send(peer,"secret",roll("S1D6+{HP}"));
    expect(creator.messages).toHaveLength(0);
    expect(peer.messages.map(m=>m.event?.kind)).toEqual(["dice:visibility-restricted"]);
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM logs").first("n")).toBe(0);
    await send(peer,"normal",{...roll("1D6 目星"),speakerName:"別の名前"});
    const result=peer.messages.at(-2)?.event;
    expect(result.roll.speakerDisplayName).toBe("？？？");
    expect(result.roll.detail).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain(boardId);
    expect(creator.messages.at(-1)?.event.roll.detail.original).toBe("1D6 目星");
    await env.DB.prepare("UPDATE library_characters SET visibility='creator' WHERE id=?").bind(library.id).run();
    await send(peer,"denied",roll("1D6"));
    expect(peer.messages.at(-1)?.code).toBe("FORBIDDEN");
    await send(creator,"private",roll("1D6+{HP}"));
    const privateId=creator.messages.at(-2)?.event.roll.id;
    const notice=peer.messages.at(-1)?.event;
    expect(notice.log).toMatchObject({id:privateId,boardCharacterId:null,playerId:null,isAnonymous:true,
      speakerDisplayName:"？？？",content:"シークレットダイス",payload:{secretPlaceholder:true}});
    expect(JSON.stringify(notice)).not.toMatch(/秘匿の探索者|1D6|HP/);
    expect(notice).not.toHaveProperty("roll");
    const preview=async()=>{
      const response=await worker.fetch(new Request("https://api.example.test/api/rooms/"+roomId+"/dice/preview?id="+privateId,
        {method:"POST",headers:{authorization:"Bearer "+creatorToken}}),env,{} as ExecutionContext);
      return (await response.json() as SocketMessage).data.previewId;
    };
    const changedId=await preview();
    await env.DB.prepare("UPDATE library_characters SET visibility='everyone' WHERE id=?").bind(library.id).run();
    expect(await env.DB.prepare("SELECT token FROM dice_tokens WHERE token=?").bind(changedId).first()).toBeNull();
    const staleId=await preview();
    await env.DB.prepare("UPDATE board_characters SET is_removed=1 WHERE id=?").bind(boardId).run();
    const publish=(previewId:string)=>({kind:"dice:publish",rollId:privateId,previewId});
    await send(creator,"stale",publish(staleId));
    expect(creator.messages.at(-1)?.code).toBe("PREVIEW_EXPIRED");
    const refreshed=await preview();
    await send(creator,"creator-only",publish(refreshed));
    expect(creator.messages.at(-1)?.result).toBe("changed");
    expect(peer.messages.at(-1)?.event.roll.detail).toBeUndefined();
    await env.DB.prepare("UPDATE board_characters SET is_removed=0 WHERE id=?").bind(boardId).run();
    await send(creator,"allowed",roll("1D6"));
    expect(peer.messages.at(-1)?.event.kind).toBe("dice:result");
    await send(creator,"unreferenced",roll("S1D6"));
    const unreferenced=creator.messages.at(-2)?.event.roll.id;
    const previewResponse=await worker.fetch(new Request("https://api.example.test/api/rooms/"+roomId+"/dice/preview?id="+unreferenced,
      {method:"POST",headers:{authorization:"Bearer "+creatorToken}}),env,{} as ExecutionContext);
    const deletionPreview=(await previewResponse.json() as SocketMessage).data.previewId;
    await env.DB.prepare("DELETE FROM board_characters WHERE id=?").bind(boardId).run();
    expect(await env.DB.prepare("SELECT token FROM dice_tokens WHERE token=?").bind(deletionPreview).first()).toBeNull();
  });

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
        id:logId,type:"chat",boardCharacterId:boardId,content:"匿名の行動記録",speakerName:"別の名前",
        visibility:"everyone",visibleToPlayerIds:[],payload:{note:"private-name-in-free-text",nested:{secret:"private actor data"}},
      }},
    }));
    for(const peer of [creatorSocket,outsiderSocket]){
      expect(peer.messages).toHaveLength(1);
      expect(peer.messages[0].event).toMatchObject({
        kind:"log:append",log:{speakerDisplayName:"？？？",isAnonymous:true,payload:{}},
      });
      expect(peer.messages[0].event.log).not.toHaveProperty("speakerName");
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

  it("updates board values only, is idempotent, and restricts presentation changes to the creator",async()=>{
    const library=await createLibraryCharacter();
    const outsiderId=crypto.randomUUID();
    await env.DB.prepare("INSERT INTO players(id,display_name,is_kp,created_at,updated_at) VALUES(?,?,0,?,?)")
      .bind(outsiderId,"Other",new Date().toISOString(),new Date().toISOString()).run();
    await env.DB.prepare("INSERT INTO room_players(room_id,player_id,role,joined_at) VALUES(?,?,?,?)")
      .bind(roomId,outsiderId,"player",new Date().toISOString()).run();
    const creatorSocket=socket(creatorId,roomId,"kp"),outsiderSocket=socket(outsiderId,roomId,"player");
    const recent=new Map<string,unknown>();
    const state={storage:{get:async<T>(key:string)=>recent.get(key) as T|undefined,put:async(key:string,value:unknown)=>{recent.set(key,value);}},getWebSockets:()=>[creatorSocket,outsiderSocket]} as unknown as DurableObjectState;
    const hub=new RoomHub(state,{DB:env.DB,SESSION_SECRET:env.SESSION_SECRET} as never);
    const boardId=crypto.randomUUID();
    await hub.webSocketMessage(creatorSocket as unknown as WebSocket,JSON.stringify({type:"room:command",commandId:"value-upsert",expectedRevision:0,event:{kind:"board-character:upsert",character:{id:boardId,roomId,libraryCharacterId:library.id,secretPresentation:"name-and-portrait",displayNameOverride:null,revision:library.revision}}}));
    const originalData=await env.DB.prepare("SELECT data_json FROM library_characters WHERE id=?").bind(library.id).first<{data_json:string}>();
    const testSnapshot={abilities:{},derived:{hp:{current:5,max:{automatic:10,modifier:0,legacyPendingValue:null}},mp:{current:3,max:{automatic:10,modifier:0,legacyPendingValue:null}},san:{current:40,max:{automatic:50,modifier:0,legacyPendingValue:null}}},skills:[],nativeLanguageName:"日本語",inventory:[],weapons:[],scars:[],insanityRecords:[],status:"alive"};
    await env.DB.prepare("UPDATE board_characters SET snapshot_json=? WHERE id=?").bind(JSON.stringify(testSnapshot),boardId).run();
    creatorSocket.messages.length=0;outsiderSocket.messages.length=0;
    const update={type:"room:command",commandId:"value-change",expectedRevision:999,event:{kind:"board-character:update-values",boardCharacterId:boardId,expectedBoardRevision:1,patch:{currentValues:{hp:-2},status:"dead"},logValues:true}};
    await hub.webSocketMessage(outsiderSocket as unknown as WebSocket,JSON.stringify(update));
    expect(outsiderSocket.messages[0]).toMatchObject({type:"room:ack",commandId:"value-change",revision:2,result:"changed"});
    expect(creatorSocket.messages.some(message=>message.event?.kind==="room.sync-required")).toBe(true);
    const saved=await env.DB.prepare("SELECT snapshot_json,board_revision FROM board_characters WHERE id=?").bind(boardId).first<{snapshot_json:string;board_revision:number}>();
    expect(JSON.parse(saved!.snapshot_json).derived.hp.current).toBe(-2);
    expect(saved!.board_revision).toBe(2);
    const libraryAfter=await env.DB.prepare("SELECT data_json FROM library_characters WHERE id=?").bind(library.id).first<{data_json:string}>();
    expect(libraryAfter?.data_json).toBe(originalData?.data_json);
    const generatedLog=await env.DB.prepare("SELECT content,visibility,speaker_display_name,is_anonymous FROM logs WHERE room_id=?").bind(roomId).first<{content:string;visibility:string;speaker_display_name:string;is_anonymous:number}>();
    expect(generatedLog).toMatchObject({content:"HP: 5 → -2\n状態: 生存 → 死亡",visibility:"everyone",speaker_display_name:"秘匿の探索者",is_anonymous:0});

    outsiderSocket.messages.length=0;creatorSocket.messages.length=0;
    await hub.webSocketMessage(outsiderSocket as unknown as WebSocket,JSON.stringify(update));
    expect(outsiderSocket.messages).toHaveLength(2);
    expect(outsiderSocket.messages[0]).toEqual({type:"room:ack",commandId:"value-change",revision:2,result:"changed"});
    expect(outsiderSocket.messages[1].event).toMatchObject({kind:"room.sync-required",roomRevision:2});
    const room=await env.DB.prepare("SELECT revision FROM rooms WHERE id=?").bind(roomId).first<{revision:number}>();
    expect(room?.revision).toBe(2);
    const noop={type:"room:command",commandId:"value-noop",expectedRevision:0,event:{kind:"board-character:update-values",boardCharacterId:boardId,expectedBoardRevision:2,patch:{currentValues:{hp:-2}},logValues:false}};
    outsiderSocket.messages.length=0;
    await hub.webSocketMessage(outsiderSocket as unknown as WebSocket,JSON.stringify(noop));
    expect(outsiderSocket.messages[0]).toMatchObject({type:"room:ack",commandId:"value-noop",revision:2,result:"noop"});
    await hub.webSocketMessage(outsiderSocket as unknown as WebSocket,JSON.stringify(noop));
    expect(outsiderSocket.messages.at(-1)).toMatchObject({type:"room:ack",commandId:"value-noop",revision:2,result:"noop"});
    const reused={...noop,event:{...noop.event,patch:{currentValues:{hp:9}}}};
    await hub.webSocketMessage(outsiderSocket as unknown as WebSocket,JSON.stringify(reused));
    expect(outsiderSocket.messages.at(-1)).toMatchObject({type:"room:error",code:"COMMAND_ID_REUSE",commandId:"value-noop"});
    const forbidden=JSON.stringify({type:"room:command",commandId:"presentation-outsider",expectedRevision:2,event:{kind:"board-character:set-presentation",boardCharacterId:boardId,expectedBoardRevision:2,secretPresentation:"anonymous"}});
    await hub.webSocketMessage(outsiderSocket as unknown as WebSocket,forbidden);
    expect(outsiderSocket.messages.at(-1)).toMatchObject({type:"room:error",code:"FORBIDDEN",commandId:"presentation-outsider"});
    const forbiddenMessage=outsiderSocket.messages.at(-1)!.message;
    await hub.webSocketMessage(outsiderSocket as unknown as WebSocket,JSON.stringify({type:"room:command",commandId:"presentation-missing",expectedRevision:2,event:{kind:"board-character:set-presentation",boardCharacterId:crypto.randomUUID(),expectedBoardRevision:0,secretPresentation:"anonymous"}}));
    expect(outsiderSocket.messages.at(-1)).toMatchObject({type:"room:error",code:"FORBIDDEN",message:forbiddenMessage});
    const creatorChange=JSON.stringify({type:"room:command",commandId:"presentation-creator",expectedRevision:2,event:{kind:"board-character:set-presentation",boardCharacterId:boardId,expectedBoardRevision:2,secretPresentation:"anonymous"}});
    await hub.webSocketMessage(creatorSocket as unknown as WebSocket,creatorChange);
    expect(creatorSocket.messages.at(-2)).toMatchObject({type:"room:ack",commandId:"presentation-creator",revision:3,result:"changed"});
    expect(outsiderSocket.messages.at(-1)?.event).toMatchObject({kind:"room.sync-required",roomRevision:3});
    await hub.webSocketMessage(outsiderSocket as unknown as WebSocket,JSON.stringify({type:"room:command",commandId:"anonymous-invalid-values",expectedRevision:3,event:{kind:"board-character:update-values",boardCharacterId:boardId,expectedBoardRevision:3,patch:{notAllowed:true},logValues:"bad"}}));
    expect(outsiderSocket.messages.at(-1)).toMatchObject({type:"room:error",code:"FORBIDDEN",commandId:"anonymous-invalid-values"});
    const history=await env.DB.prepare("SELECT target_type,before_json,after_json FROM room_action_history WHERE room_id=?").bind(roomId).first<{target_type:string;before_json:string;after_json:string}>();
    expect(history).toMatchObject({target_type:"boardCharacterVisibility",before_json:'{"secretPresentation":"name-and-portrait"}',after_json:'{"secretPresentation":"anonymous"}'});
  });

  it("rejects invalid value patches atomically and accepts both numeric boundaries",async()=>{
    const library=await createLibraryCharacter();
    const actor=socket(creatorId,roomId,"kp");
    const state={storage:{get:async()=>undefined,put:async()=>undefined},getWebSockets:()=>[actor]} as unknown as DurableObjectState;
    const hub=new RoomHub(state,{DB:env.DB,SESSION_SECRET:env.SESSION_SECRET} as never);
    const boardId=crypto.randomUUID();
    await hub.webSocketMessage(actor as unknown as WebSocket,JSON.stringify({type:"room:command",commandId:"validation-upsert",expectedRevision:0,event:{kind:"board-character:upsert",character:{id:boardId,roomId,libraryCharacterId:library.id,secretPresentation:"name-and-portrait",displayNameOverride:null,revision:library.revision}}}));
    const initial=JSON.stringify({abilities:{},derived:{hp:{current:5,max:{automatic:10,modifier:0,legacyPendingValue:null}},mp:{current:3,max:{automatic:10,modifier:0,legacyPendingValue:null}},san:{current:40,max:{automatic:50,modifier:0,legacyPendingValue:null}}},skills:[],nativeLanguageName:"日本語",inventory:[],weapons:[],scars:[],insanityRecords:[],status:"alive"});
    await env.DB.prepare("UPDATE board_characters SET snapshot_json=? WHERE id=?").bind(initial,boardId).run();
    for(const [index,patch] of [
      {currentValues:{hp:1_000_000_001}},
      {currentValues:{hp:1.5}},
      {currentValues:{hp:9},status:"not-a-status"},
      {skills:[{id:"duplicate",growthChecked:true},{id:"duplicate",growthChecked:false}]},
      {inventory:[{id:"negative",quantity:-1}]},
      {unknown:true},
      {},
    ].entries()){
      await hub.webSocketMessage(actor as unknown as WebSocket,JSON.stringify({type:"room:command",commandId:`invalid-${index}`,expectedRevision:index+1,event:{kind:"board-character:update-values",boardCharacterId:boardId,expectedBoardRevision:1,patch,logValues:false}}));
      expect(actor.messages.at(-1)).toMatchObject({type:"room:error",code:"INVALID_BOARD_VALUES_PATCH"});
    }
    const unchanged=await env.DB.prepare("SELECT snapshot_json,board_revision FROM board_characters WHERE id=?").bind(boardId).first<{snapshot_json:string;board_revision:number}>();
    expect(unchanged?.board_revision).toBe(1);
    expect(JSON.parse(unchanged!.snapshot_json).derived.hp.current).toBe(5);
    for(const [value,label] of [[-1_000_000_000,"min"],[1_000_000_000,"max"]] as const){
      const current=await env.DB.prepare("SELECT board_revision FROM board_characters WHERE id=?").bind(boardId).first<{board_revision:number}>();
      await hub.webSocketMessage(actor as unknown as WebSocket,JSON.stringify({type:"room:command",commandId:`boundary-${label}`,expectedRevision:1,event:{kind:"board-character:update-values",boardCharacterId:boardId,expectedBoardRevision:current!.board_revision,patch:{currentValues:{hp:value}},logValues:false}}));
      expect(actor.messages.at(-2)).toMatchObject({type:"room:ack",result:"changed"});
    }
    const latest=await env.DB.prepare("SELECT board_revision,snapshot_json FROM board_characters WHERE id=?").bind(boardId).first<{board_revision:number;snapshot_json:string}>();
    await hub.webSocketMessage(actor as unknown as WebSocket,JSON.stringify({type:"room:command",commandId:"stale-board-revision",expectedRevision:1,event:{kind:"board-character:update-values",boardCharacterId:boardId,expectedBoardRevision:1,patch:{currentValues:{hp:0}},logValues:false}}));
    expect(actor.messages.at(-2)).toMatchObject({type:"room:error",code:"BOARD_REVISION_CONFLICT"});
    const afterConflict=await env.DB.prepare("SELECT snapshot_json,board_revision FROM board_characters WHERE id=?").bind(boardId).first<{snapshot_json:string;board_revision:number}>();
    expect(afterConflict?.board_revision).toBe(latest?.board_revision);
    expect(JSON.parse(afterConflict!.snapshot_json).derived.hp.current).toBe(JSON.parse(latest!.snapshot_json).derived.hp.current);
  });

  it("restores entry order on reconnect, moving only re-entered cards to the end", async () => {
    const actor = socket(creatorId, roomId, "kp");
    const state = { getWebSockets: () => [actor], storage: { get: async () => [], put: async () => undefined } } as unknown as DurableObjectState;
    const hub = new RoomHub(state, env);
    let revision = 0;
    const send = async (event: object) => {
      actor.messages.length = 0;
      await hub.webSocketMessage(actor as unknown as WebSocket, JSON.stringify({
        type: "room:command", commandId: crypto.randomUUID(), expectedRevision: revision++, event,
      }));
      expect(actor.messages[0]?.type).toBe("room:event");
    };
    const first = { id: crypto.randomUUID(), roomId, libraryCharacterId: (await createLibraryCharacter()).id, revision: 1, displayNameOverride: null };
    const second = { ...first, id: crypto.randomUUID(), libraryCharacterId: (await createLibraryCharacter()).id };
    const order = async () => {
      const snapshot = await hub["snapshot"](await hub["getRoom"](roomId), creatorId, "kp");
      return Object.keys(snapshot.boardCharacters);
    };
    await send({ kind: "board-character:upsert", character: first });
    await send({ kind: "board-character:upsert", character: second });
    await send({ kind: "board-character:upsert", character: { ...first, displayNameOverride: "別名" } });
    expect(await order()).toEqual([first.id, second.id]);
    await send({ kind: "board-character:remove", boardCharacterId: first.id });
    await send({ kind: "board-character:upsert", character: first });
    expect(await order()).toEqual([second.id, first.id]);
  });

  it.each([["everyone","name-and-portrait"],["creator","name-and-portrait"],["creator","anonymous"]])(
    "lets a spectator edit only their own palette (%s / %s)",async(visibility,presentation)=>{
      const library=await createLibraryCharacter(),id=crypto.randomUUID();
      await env.DB.prepare("UPDATE library_characters SET visibility=? WHERE id=?").bind(visibility,library.id).run();
      const kp=socket(creatorId,roomId,"kp"),watch=socket(creatorId,roomId,"spectator");
      const state={storage:{get:async()=>[],put:async()=>{}},getWebSockets:()=>[watch]} as unknown as DurableObjectState;
      const hub=new RoomHub(state,env);
      const send=async(event:object,actor=watch,commandId:string=crypto.randomUUID())=>{
        actor.messages.length=0;
        await hub.webSocketMessage(actor as unknown as WebSocket,JSON.stringify({
          type:"room:command",commandId,expectedRevision:0,event}));
        return actor.messages[0];
      };
      await send({kind:"board-character:upsert",character:{id,roomId,libraryCharacterId:library.id,
        secretPresentation:presentation,displayNameOverride:null,revision:library.revision}},kp);
      await env.DB.prepare("UPDATE room_players SET role='spectator' WHERE room_id=? AND player_id=?").bind(roomId,creatorId).run();
      const palette={kind:"board-character:set-palette",boardCharacterId:id,expectedBoardRevision:1,text:"判定 1D6"};
      expect(await send(palette,watch,"save")).toMatchObject({type:"room:ack",result:"changed",revision:2});
      expect(await send(palette,watch,"save")).toMatchObject({result:"changed",revision:2});
      expect(await send({...palette,expectedBoardRevision:2})).toMatchObject({result:"noop"});
      expect(await send({...palette,expectedBoardRevision:2,text:"|"})).toMatchObject({code:"INVALID_PALETTE"});
      for(const event of [
        {kind:"board-character:update-values",patch:{currentValues:{hp:1}},logValues:false},
        {kind:"board-character:update-statuses",patch:{maxOverrides:{hp:1}},logValues:false},
        {kind:"board-character:set-presentation",secretPresentation:"anonymous"},
        {kind:"board-character:remove"},{kind:"board-character:move"},
        {kind:"board-character:sync-preview",direction:"to-board"},
        {kind:"dice:roll",expression:"1D6"},
      ])expect(await send({...event,boardCharacterId:id,expectedBoardRevision:2})).toMatchObject({code:"FORBIDDEN"});
      expect(await send({kind:"log:append",log:{id:"chat",type:"chat",boardCharacterId:id,content:"発言",
        visibility:"everyone",visibleToPlayerIds:[],payload:{}}})).toMatchObject({code:"FORBIDDEN"});
      const snapshot=await hub["snapshot"](await hub["getRoom"](roomId),creatorId,"spectator");
      expect(snapshot.boardCharacters[id]).toMatchObject({boardRevision:2,additionalPalette:[{name:"判定",expression:"1D6"}]});
      expect(snapshot.logs).toEqual([]);
      // A stale socket must not be able to replay even a previously accepted save.
      await env.DB.prepare("DELETE FROM room_players WHERE room_id=? AND player_id=?").bind(roomId,creatorId).run();
      expect(await send(palette,watch,"save")).toMatchObject({code:"FORBIDDEN"});
      expect(await send({...palette,expectedBoardRevision:2,text:""})).toMatchObject({code:"FORBIDDEN"});
    });

  it("upgrades existing board rows with an empty palette and preserves their sheet and revision",async()=>{
    const library=await createLibraryCharacter(),id=crypto.randomUUID();
    const actor=socket(creatorId,roomId,"kp");
    const hub=new RoomHub({storage:{get:async()=>[],put:async()=>{}},
      getWebSockets:()=>[actor]} as unknown as DurableObjectState,env);
    await hub.webSocketMessage(actor as unknown as WebSocket,JSON.stringify({
      type:"room:command",commandId:"put",expectedRevision:0,event:{kind:"board-character:upsert",
        character:{id,roomId,libraryCharacterId:library.id,displayNameOverride:null,revision:library.revision}}
    }));
    await env.DB.prepare("ALTER TABLE board_characters DROP COLUMN additional_palette_json").run();
    const row=()=>env.DB.prepare("SELECT * FROM board_characters WHERE id=?").bind(id).first();
    const before=await row();
    expect(before).toMatchObject({id,board_revision:1});
    await applyMigrations(env.DB,name=>name.startsWith("0019_"));
    expect(await row()).toEqual({...before,additional_palette_json:"[]"});
    expect((await hub["getRoom"](roomId)).boardCharacters[id]).toMatchObject({additionalPalette:[]});
  });

  async function boardWithAudience(visibility:string,presentation:string){
    const library=await createLibraryCharacter(),id=crypto.randomUUID();
    const kp=socket(creatorId,roomId,"kp"),pl=socket("pl",roomId,"player"),watch=socket("watch",roomId,"spectator");
    const visible=visibility==="everyone"&&presentation==="name-and-portrait";
    await env.DB.batch([
      env.DB.prepare("UPDATE library_characters SET visibility=? WHERE id=?").bind(visibility,library.id),
      ...[pl,watch].flatMap(peer=>{
        const {playerId,role}=peer.deserializeAttachment();
        return [env.DB.prepare("INSERT INTO players VALUES(?,?,0,'now','now')").bind(playerId,playerId),
          env.DB.prepare("INSERT INTO room_players VALUES(?,?,?,'now')").bind(roomId,playerId,role)];
      }),
    ]);
    const hub=new RoomHub({storage:{get:async()=>[],put:async()=>{}},
      getWebSockets:()=>[kp,pl,watch]} as unknown as DurableObjectState,env);
    const send=async(actor:typeof kp,event:object,expectedRevision=0,commandId:string=crypto.randomUUID())=>{
      for(const peer of [kp,pl,watch])peer.messages.length=0;
      await hub.webSocketMessage(actor as unknown as WebSocket,JSON.stringify({
        type:"room:command",commandId,expectedRevision,event}));
      return actor.messages[0];
    };
    const card=async(peer:typeof kp)=>{
      const {playerId,role}=peer.deserializeAttachment();
      return (await hub["snapshot"](await hub["getRoom"](roomId),playerId,role)).boardCharacters[id];
    };
    const upsert={kind:"board-character:upsert",character:{id,roomId,libraryCharacterId:library.id,
      secretPresentation:presentation,displayNameOverride:null,revision:library.revision}};
    expect((await send(kp,upsert)).event.character.additionalPalette).toEqual([]);
    return {library,id,kp,pl,watch,visible,upsert,send,card};
  }

  it.each([
    ["everyone","name-and-portrait"],["creator","name-and-portrait"],["everyone","anonymous"],
  ])("applies status commands once and protects %s / %s",async(visibility,presentation)=>{
    const {id,kp,pl,watch,visible,send,card}=await boardWithAudience(visibility,presentation);
    const event=(text:string,expectedBoardRevision=1)=>({
      kind:"board-character:status-command",boardCharacterId:id,text,expectedBoardRevision});
    const cmd=event(":SAN=2d1+40 ダメージ");
    expect((await send(watch,cmd)).code).toBe("FORBIDDEN");
    if(!visible)expect((await send(pl,event(":unknown"))).code).toBe("FORBIDDEN");
    expect((await send(kp,{...cmd,logValues:true})).code).toBe("INVALID_STATUS_COMMAND");
    expect((await send(kp,event(":SAN=10d0"))).code).toBe("INVALID_STATUS_COMMAND");
    expect((await send(kp,event(":SAN=1000000001"))).code).toBe("STATUS_OUT_OF_RANGE");
    const ack=await send(kp,cmd,1,"san-roll");
    expect(ack).toMatchObject({type:"room:ack",result:"changed",revision:2});
    expect(watch.messages.some(m=>m.event?.kind==="log:append")).toBe(visible);
    for(const peer of [kp,pl,watch])expect(JSON.stringify(peer.messages).includes("ダメージ")).toBe(visible);
    expect(await send(kp,cmd,1,"san-roll")).toEqual(ack);
    expect((await send(kp,event(":SAN-1d6"),1,"san-roll")).code).toBe("COMMAND_ID_REUSE");
    expect((await send(kp,event(":SAN-1d6"))).code).toBe("BOARD_REVISION_CONFLICT");
    expect((await send(kp,event(":SAN=42 同値",2))).result).toBe("noop");
    expect(await card(kp)).toMatchObject({boardRevision:2,snapshot:{derived:{san:{current:42}}}});
    expect((await send(kp,{kind:"board-character:update-statuses",boardCharacterId:id,expectedBoardRevision:2,
      patch:{additionalStatuses:[{op:"add",label:"侵蝕率",currentValue:3,maxValue:null}]},logValues:false})).result).toBe("changed");
    expect((await send(kp,event(":侵蝕率+12　増加",3))).result).toBe("changed");
    expect(await card(kp)).toMatchObject({boardRevision:4,statusSettings:{additionalStatuses:[{label:"侵蝕率",currentValue:15}]}});
    const logs=(await env.DB.prepare("SELECT content FROM logs ORDER BY sequence").all()).results;
    expect(logs).toEqual(visible?[{content:expect.stringContaining("→ 42（2D1[1,1]） ダメージ")},{content:"侵蝕率: 3 → 15 増加"}]:[]);
    if(!visible){
      expect(JSON.stringify(pl.messages)).not.toContain("侵蝕率");
      expect(await card(pl)).not.toHaveProperty("statusSettings");
    }
  });

  it("keeps pasted commands local until an explicit save and round trips only the converted rows",async()=>{
    const {id,kp,pl,send,card}=await boardWithAudience("everyone","name-and-portrait");
    const save=(text:string,expectedBoardRevision:number)=>send(kp,{
      kind:"board-character:set-palette",boardCharacterId:id,expectedBoardRevision,text});
    const current="既存 1D4";
    expect((await save(current,1)).result).toBe("changed");
    const previous=[{name:"既存",expression:"1D4"}];
    const bad=previewCcfoliaPalette(current,"S1D6 秘密\n//HP=5");
    expect(bad).toMatchObject({ok:false,errors:[{line:2,input:"//HP=5"}]});
    const pasted=previewCcfoliaPalette(current,JSON.stringify({kind:"character",data:{
      name:"取り込まない名前",commands:"S1D6 秘密\n:SAN-1d6 ダメージ\n様子 を見る"
    }}));
    if(!pasted.ok)throw new Error(JSON.stringify(pasted.errors));
    expect(await card(kp)).toMatchObject({boardRevision:2,additionalPalette:previous});
    expect((await save(pasted.draft,2)).result).toBe("changed");
    const after=await card(pl);
    expect(after).toMatchObject({boardRevision:3,additionalPalette:[
      ...previous,{name:"秘密",expression:"S1D6"},{name:"ダメージ",expression:":SAN-1d6"},
      {name:"",expression:"様子 を見る"}
    ]});
    expect(JSON.stringify(after)).not.toContain("取り込まない名前");
    expect((await save(current,2)).code).toBe("BOARD_REVISION_CONFLICT");
    expect(await card(kp)).toEqual(after);
    for(const table of ["logs","dice_commands","room_variables"]){
      expect(await env.DB.prepare("SELECT count(*) n FROM "+table).first("n")).toBe(0);
    }
  });

  it.each([
    ["everyone","name-and-portrait"],["creator","name-and-portrait"],["everyone","anonymous"],
  ])("stores additional palette rows only on this board and filters %s / %s",async(visibility,presentation)=>{
    const {library,id,kp,pl,watch,visible,upsert,send,card}=await boardWithAudience(visibility,presentation);
    const palette=(text:string,expectedBoardRevision=1)=>({
      kind:"board-character:set-palette",boardCharacterId:id,text,expectedBoardRevision});
    const text="秘密の行　S1D6+{攻撃力}\n秘密の行\tchoice A  B\nこんにちは";
    const rows=[{name:"秘密の行",expression:"S1D6+{攻撃力}"},{name:"秘密の行",expression:"choice A  B"},{name:"",expression:"こんにちは"}];
    const editor=visible?pl:kp;
    expect((await send(watch,palette(text))).code).toBe("FORBIDDEN");
    if(!visible)expect((await send(pl,palette("invalid"))).code).toBe("FORBIDDEN");
    const saved=await send(editor,palette(text),1,"save");
    expect(saved).toMatchObject({type:"room:ack",revision:2,result:"changed"});
    expect(JSON.stringify(watch.messages)).not.toContain("秘密の行");
    expect(await send(editor,palette(text),2,"save")).toEqual(saved);
    expect((await send(editor,palette("",2),2,"save")).code).toBe("COMMAND_ID_REUSE");
    expect((await send(editor,palette(text,2))).result).toBe("noop");
    expect((await send(editor,palette(""))).code).toBe("BOARD_REVISION_CONFLICT");
    const invalid=await send(editor,palette("修正 1D6\n\n | \na\u00a0b 1D6",2));
    expect(invalid).toMatchObject({code:"INVALID_PALETTE",errors:[
      {line:3,input:" | ",reason:expect.any(String)},{line:4,input:"a\u00a0b 1D6",reason:expect.any(String)}]});
    expect(watch.messages).toEqual([]);
    expect(await card(kp)).toMatchObject({boardRevision:2,additionalPalette:rows});
    for(const peer of [pl,watch]){
      if(visible)expect(await card(peer)).toMatchObject({additionalPalette:rows});
      else expect(await card(peer)).not.toHaveProperty("additionalPalette");
    }
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM logs").first("n")).toBe(0);
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM dice_commands").first("n")).toBe(0);
    const stored=await env.DB.prepare("SELECT * FROM library_characters WHERE id=?").bind(library.id).first();
    expect(JSON.stringify(stored)).not.toContain("秘密の行");
    const renamed={...upsert,character:{...upsert.character,displayNameOverride:"通称"}};
    expect((await send(kp,renamed,2)).event.character.additionalPalette).toEqual(rows);
    if(!visible)expect(JSON.stringify(pl.messages)).not.toContain("秘密の行");
    await send(kp,{kind:"board-character:remove",boardCharacterId:id},3);
    expect(await card(kp)).toBeUndefined();
    expect((await send(kp,palette(text,3))).code).toBe("FORBIDDEN");
    expect((await send(kp,upsert,4)).event.character.additionalPalette).toEqual([]);
    expect(await card(kp)).toMatchObject({additionalPalette:[]});
    expect((await send(editor,palette(text,4))).result).toBe("changed");
    expect((await send(editor,palette("  ",5))).result).toBe("changed");
    expect(await card(kp)).toMatchObject({additionalPalette:[]});
  });

  it("initializes maxima in the entry write, preserves edits and recalculates only on re-entry",async()=>{
    const library=await createLibraryCharacter(), id=crypto.randomUUID();
    await env.DB.prepare(`UPDATE library_characters SET data_json=json_set(data_json,
      '$.abilities.con.base',10,'$.abilities.siz.base',10,'$.derived.hp.max.modifier',2,
      '$.derived.hp.current',12,'$.derived.mp.current',7,'$.derived.san.current',65) WHERE id=?`)
      .bind(library.id).run();
    const actor=socket(creatorId,roomId,"kp");
    const state={getWebSockets:()=>[actor],storage:{get:async()=>[],put:async()=>undefined}} as unknown as DurableObjectState;
    const hub=new RoomHub(state,env);
    const send=async(event:object,expectedRevision:number)=>{
      actor.messages.length=0;
      await hub.webSocketMessage(actor as unknown as WebSocket,JSON.stringify({
        type:"room:command",commandId:crypto.randomUUID(),expectedRevision,event
      }));
      return actor.messages[0];
    };
    const upsert={kind:"board-character:upsert",character:{id,roomId,libraryCharacterId:library.id,displayNameOverride:null,revision:1}};
    const read=()=>env.DB.prepare("SELECT * FROM board_characters WHERE id=?").bind(id).first<any>();
    const entry=await send(upsert,0);
    expect(entry.event.character.boardRevision).toBe(1);
    expect(entry.event.character.statusSettings.maxOverrides).toEqual({mp:7,san:65});
    const before=await read();
    expect(JSON.parse(before.status_settings_json)).toEqual(entry.event.character.statusSettings);
    expect(JSON.parse(before.sync_baseline_json)).toEqual(JSON.parse(before.snapshot_json));
    expect(JSON.parse(before.snapshot_json).derived.san.max.automatic).toBe(99);
    await send({kind:"board-character:update-statuses",boardCharacterId:id,expectedBoardRevision:1,
      patch:{maxOverrides:{mp:null,san:80}},logValues:true},1);
    await send({...upsert,character:{...upsert.character,displayNameOverride:"別名"}},2);
    const edited=await read();
    expect(edited.board_revision).toBe(3);
    expect(JSON.parse(edited.status_settings_json).maxOverrides).toEqual({san:80});
    await send({kind:"board-character:remove",boardCharacterId:id},3);
    expect((await read()).status_settings_json).toBe(edited.status_settings_json);
    await env.DB.prepare("UPDATE library_characters SET data_json=json_set(data_json,'$.derived.san.current',55),revision=2 WHERE id=?").bind(library.id).run();
    await send({...upsert,character:{...upsert.character,revision:2}},4);
    expect(JSON.parse((await read()).status_settings_json).maxOverrides).toEqual({mp:7,san:55});
    expect(await env.DB.prepare("SELECT COUNT(*) FROM logs WHERE room_id=?").bind(roomId).first("COUNT(*)")).toBe(0);
  });

  it("commits statuses and values once, protects private edits and resets on re-entry",async()=>{
    const library=await createLibraryCharacter(),boardCharacterId=crypto.randomUUID();
    const actor=socket(creatorId,roomId,"kp");
    const state={getWebSockets:()=>[actor],storage:{get:async()=>[],put:async()=>undefined}} as unknown as DurableObjectState;
    const hub=new RoomHub(state,env);
    const send=async(event:object,expectedRevision=0,commandId:string=crypto.randomUUID())=>{
      actor.messages.length=0;
      await hub.webSocketMessage(actor as unknown as WebSocket,JSON.stringify({type:"room:command",commandId,expectedRevision,event}));
      return actor.messages[0];
    };
    const upsert={kind:"board-character:upsert",character:{id:boardCharacterId,roomId,libraryCharacterId:library.id,displayNameOverride:null,revision:1}};
    await send(upsert);
    const read=()=>env.DB.prepare("SELECT * FROM board_characters WHERE id=?").bind(boardCharacterId).first<any>();
    const patch=(expectedBoardRevision:number,patch:object,logValues=true)=>({kind:"board-character:update-statuses",boardCharacterId,expectedBoardRevision,patch,logValues});
    const add=patch(1,{maxOverrides:{hp:10},additionalStatuses:[{op:"add",label:"気力",currentValue:3,maxValue:null}]});
    expect(await send(add,0,"add")).toMatchObject({result:"changed",revision:2});
    expect(await send(add,0,"add")).toMatchObject({result:"changed",revision:2});
    const before=await read();
    const id=JSON.parse(before.status_settings_json).additionalStatuses[0].id;
    const change={currentValues:{hp:-2},maxOverrides:{hp:15},additionalStatuses:[{op:"update",id,currentValue:9}]};
    expect(await send(patch(2,{...change,maxOverrides:{hp:0}}))).toMatchObject({code:"INVALID_BOARD_VALUES_PATCH"});
    expect(await send(patch(1,change))).toMatchObject({code:"BOARD_REVISION_CONFLICT"});
    expect(actor.messages[1].state.boardCharacters[boardCharacterId].statusSettings.maxOverrides.hp).toBe(10);
    expect(await read()).toEqual(before);
    expect(await send(patch(2,change))).toMatchObject({result:"changed",revision:3});
    const after=await read();
    expect(after.board_revision).toBe(3);
    expect(JSON.parse(after.snapshot_json).derived.hp.current).toBe(-2);
    expect(after.sync_baseline_json).toBe(before.sync_baseline_json);
    expect(JSON.parse(after.status_settings_json).maxOverrides.hp).toBe(15);
    expect(await send(patch(3,change))).toMatchObject({result:"noop",revision:3});
    expect(await send(patch(3,{currentValues:{hp:2}},false))).toMatchObject({revision:4});
    await send({kind:"board-character:set-presentation",boardCharacterId,expectedBoardRevision:4,secretPresentation:"anonymous"});
    expect(await send(patch(5,{additionalStatuses:[{op:"update",id,currentValue:10}]}))).toMatchObject({revision:6});
    const logs=await env.DB.prepare("SELECT content FROM logs WHERE room_id=?").bind(roomId).all();
    expect(logs.results).toEqual([{content:"HP: 未設定 → -2\n気力: 3 → 9"}]);
    await send({kind:"board-character:remove",boardCharacterId},6);
    expect(JSON.parse((await read()).status_settings_json).additionalStatuses[0].currentValue).toBe(10);
    await send(upsert,7);
    expect(JSON.parse((await read()).status_settings_json)).toEqual({maxOverrides:{},additionalStatuses:[],displayedStatusIds:["hp","mp","san"]});
  });
  it("keeps private SAN maxima and extra statuses off the wire and out of library sync (#65)",async()=>{
    const library=await createLibraryCharacter(),boardCharacterId=crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare("UPDATE library_characters SET visibility='creator' WHERE id=?").bind(library.id),
      env.DB.prepare("INSERT INTO players VALUES('other','Other',0,'now','now')"),
      env.DB.prepare("INSERT INTO room_players VALUES(?,'other','player','now')").bind(roomId),
    ]);
    const actor=socket(creatorId,roomId,"kp"),other=socket("other",roomId,"player");
    const state={getWebSockets:()=>[actor,other],storage:{get:async()=>undefined,put:async()=>undefined}} as unknown as DurableObjectState;
    const hub=new RoomHub(state,env);
    const send=async(event:object)=>{
      actor.messages.length=0;
      await hub.webSocketMessage(actor as unknown as WebSocket,JSON.stringify({type:"room:command",commandId:crypto.randomUUID(),expectedRevision:0,event}));
      expect(actor.messages.some(m=>m.type==="room:event" || (m.type==="room:ack" && m.result==="changed"))).toBe(true);
    };
    const readLibrary=async()=>JSON.parse((await env.DB.prepare("SELECT data_json FROM library_characters WHERE id=?").bind(library.id).first<string>("data_json"))!);
    const expected=await readLibrary();
    await send({kind:"board-character:upsert",character:{id:boardCharacterId,roomId,libraryCharacterId:library.id,
      secretPresentation:"name-and-portrait",displayNameOverride:null,revision:library.revision}});
    await send({kind:"board-character:update-statuses",boardCharacterId,expectedBoardRevision:1,logValues:true,
      patch:{currentValues:{san:80},maxOverrides:{san:12345},additionalStatuses:[{op:"add",label:"秘密の気力",currentValue:3,maxValue:7}]}});
    expect(await readLibrary()).toEqual(expected);
    await send({kind:"board-character:sync",boardCharacterId,direction:"to-library",categories:["currentValues"],
      expectedBoardRevision:2,expectedLibraryRevision:library.revision});
    expected.derived.san.current=80;
    expect(await readLibrary()).toEqual(expected);
    const room=(await hub["getRoom"](roomId))!;
    const mine=await hub["snapshot"](room,creatorId,"kp");
    expect(mine.boardCharacters[boardCharacterId]).toMatchObject({statusSettings:{
      maxOverrides:{san:12345},additionalStatuses:[{label:"秘密の気力",currentValue:3,maxValue:7}]},
    });
    const theirs=await hub["snapshot"](room,"other","player");
    expect(theirs.boardCharacters[boardCharacterId]).toBeDefined();
    expect(other.messages.length).toBeGreaterThan(0);
    for(const payload of [theirs,other.messages]){
      expect(JSON.stringify(payload)).not.toMatch(/秘密の気力|"san":12345/);
    }
  });

  it("logs a renamed status under its new label in the same log as HP (#77 Minor)",async()=>{
    const library=await createLibraryCharacter(),boardCharacterId=crypto.randomUUID();
    const actor=socket(creatorId,roomId,"kp");
    const state={getWebSockets:()=>[actor],storage:{get:async()=>[],put:async()=>undefined}} as unknown as DurableObjectState;
    const hub=new RoomHub(state,env);
    const send=async(event:object,expectedRevision=0)=>{
      actor.messages.length=0;
      await hub.webSocketMessage(actor as unknown as WebSocket,JSON.stringify({type:"room:command",commandId:crypto.randomUUID(),expectedRevision,event}));
      return actor.messages[0];
    };
    await send({kind:"board-character:upsert",character:{id:boardCharacterId,roomId,libraryCharacterId:library.id,displayNameOverride:null,revision:1}});
    const statuses=(expectedBoardRevision:number,patch:object)=>({kind:"board-character:update-statuses",boardCharacterId,expectedBoardRevision,patch,logValues:true});
    expect(await send(statuses(1,{additionalStatuses:[{op:"add",label:"気力",currentValue:3,maxValue:5}]}))).toMatchObject({result:"changed"});
    const row=await env.DB.prepare("SELECT status_settings_json FROM board_characters WHERE id=?").bind(boardCharacterId).first<{status_settings_json:string}>();
    const id=JSON.parse(row!.status_settings_json).additionalStatuses[0].id;
    expect(await send(statuses(2,{currentValues:{hp:4},additionalStatuses:[{op:"update",id,label:"精神力",currentValue:1}]}))).toMatchObject({result:"changed"});
    const logs=await env.DB.prepare("SELECT content FROM logs WHERE room_id=? AND board_character_id=?").bind(roomId,boardCharacterId).all();
    expect(logs.results).toEqual([{content:"HP: 未設定 → 4\n精神力: 3 → 1"}]);
  });
  it("enforces the visibility, presentation, and role permission matrix",async()=>{
    const actors=[
      {id:creatorId,role:"kp" as const,creator:true},
      {id:crypto.randomUUID(),role:"player" as const,creator:false},
      {id:crypto.randomUUID(),role:"kp" as const,creator:false},
      {id:crypto.randomUUID(),role:"spectator" as const,creator:false},
    ];
    for(const actor of actors.slice(1)){
      await env.DB.prepare("INSERT INTO players(id,display_name,is_kp,created_at,updated_at) VALUES(?,?,?, ?,?)")
        .bind(actor.id,actor.role,actor.role==="kp"?1:0,new Date().toISOString(),new Date().toISOString()).run();
      await env.DB.prepare("INSERT INTO room_players(room_id,player_id,role,joined_at) VALUES(?,?,?,?)")
        .bind(roomId,actor.id,actor.role,new Date().toISOString()).run();
    }
    const sockets=actors.map(actor=>({actor,socket:socket(actor.id,roomId,actor.role)}));
    const state={storage:{get:async()=>undefined,put:async()=>undefined},getWebSockets:()=>sockets.map(item=>item.socket)} as unknown as DurableObjectState;
    const hub=new RoomHub(state,{DB:env.DB,SESSION_SECRET:env.SESSION_SECRET} as never);
    for(const visibility of ["everyone","creator"] as const){
      for(const presentation of ["name-and-portrait","anonymous"] as const){
        const library=await createLibraryCharacter();
        await env.DB.prepare("UPDATE library_characters SET visibility=? WHERE id=?").bind(visibility,library.id).run();
        const boardId=crypto.randomUUID();
        const roomRevision=await env.DB.prepare("SELECT revision FROM rooms WHERE id=?").bind(roomId).first<{revision:number}>();
        await hub.webSocketMessage(sockets[0].socket as unknown as WebSocket,JSON.stringify({type:"room:command",commandId:`matrix-upsert-${visibility}-${presentation}`,expectedRevision:Number(roomRevision?.revision??0),event:{kind:"board-character:upsert",character:{id:boardId,roomId,libraryCharacterId:library.id,secretPresentation:presentation,displayNameOverride:null,revision:library.revision}}}));
        for(const {actor,socket:actorSocket} of sockets){
          const allowed=actor.creator||(actor.role!=="spectator"&&visibility==="everyone"&&presentation==="name-and-portrait");
          const row=await env.DB.prepare("SELECT board_revision,snapshot_json FROM board_characters WHERE id=?").bind(boardId).first<{board_revision:number;snapshot_json:string}>();
          await hub.webSocketMessage(actorSocket as unknown as WebSocket,JSON.stringify({type:"room:command",commandId:crypto.randomUUID(),expectedRevision:0,
            event:{kind:"board-character:update-statuses",boardCharacterId:boardId,expectedBoardRevision:row!.board_revision,patch:{maxOverrides:{hp:null}},logValues:true}}));
          expect(actorSocket.messages.at(-1)).toMatchObject(allowed?{result:"noop"}:{code:"FORBIDDEN"});
          const previous=JSON.parse(row!.snapshot_json).derived.hp.current;
          const next=previous===7?8:7;
          const commandId=`matrix-${visibility}-${presentation}-${actor.role}-${actor.id}`;
          for(const kind of ["board-character:sync-preview","board-character:sync"]){
            const request={kind,boardCharacterId:boardId,direction:"to-library",...(kind.endsWith("preview")?{}:
              {expectedBoardRevision:0,expectedLibraryRevision:0})};
            await hub.webSocketMessage(actorSocket as unknown as WebSocket,JSON.stringify({type:"room:command",commandId:crypto.randomUUID(),expectedRevision:0,event:request}));
            if(!allowed)expect(actorSocket.messages.at(-1)).toMatchObject({code:"FORBIDDEN"});
            else if(kind.endsWith("preview"))expect(actorSocket.messages.at(-1)?.type).toBe("room:sync-preview");
            else expect(actorSocket.messages.at(-2)?.code).toBe("SYNC_REVISION_CONFLICT");
          }
          const start=actorSocket.messages.length;
          await hub.webSocketMessage(actorSocket as unknown as WebSocket,JSON.stringify({type:"room:command",commandId,expectedRevision:0,event:{kind:"board-character:update-values",boardCharacterId:boardId,expectedBoardRevision:row!.board_revision,patch:{currentValues:{hp:next}},logValues:false}}));
          const response=actorSocket.messages.slice(start).find(message=>message.type==="room:ack"||message.type==="room:error");
          expect(response?.type==="room:ack").toBe(allowed);
          if(!allowed&&actor.role==="spectator")expect(response).toMatchObject({type:"room:error",code:"FORBIDDEN",message:"Spectators cannot modify the room."});
          else if(!allowed)expect(response).toMatchObject({type:"room:error",code:"FORBIDDEN",message:"You are not allowed to modify this character."});
        }
      }
    }
  });

  it("does not log opted-out or secret value changes and guards no-op receipts against Library races",async()=>{
    const library=await createLibraryCharacter();
    const actor=socket(creatorId,roomId,"kp");
    const state={storage:{get:async()=>undefined,put:async()=>undefined},getWebSockets:()=>[actor]} as unknown as DurableObjectState;
    const boardId=crypto.randomUUID();
    const hub=new RoomHub(state,{DB:env.DB,SESSION_SECRET:env.SESSION_SECRET} as never);
    await hub.webSocketMessage(actor as unknown as WebSocket,JSON.stringify({type:"room:command",commandId:"logging-upsert",expectedRevision:0,event:{kind:"board-character:upsert",character:{id:boardId,roomId,libraryCharacterId:library.id,secretPresentation:"name-and-portrait",displayNameOverride:null,revision:library.revision}}}));
    const countLogs=async()=>Number((await env.DB.prepare("SELECT COUNT(*) AS count FROM logs WHERE room_id=?").bind(roomId).first<{count:number}>())?.count??0);
    const initialCount=await countLogs();
    await hub.webSocketMessage(actor as unknown as WebSocket,JSON.stringify({type:"room:command",commandId:"logging-opt-out",expectedRevision:0,event:{kind:"board-character:update-values",boardCharacterId:boardId,expectedBoardRevision:1,patch:{currentValues:{hp:7}},logValues:false}}));
    expect(await countLogs()).toBe(initialCount);
    await hub.webSocketMessage(actor as unknown as WebSocket,JSON.stringify({type:"room:command",commandId:"logging-anonymous",expectedRevision:0,event:{kind:"board-character:set-presentation",boardCharacterId:boardId,expectedBoardRevision:2,secretPresentation:"anonymous"}}));
    await hub.webSocketMessage(actor as unknown as WebSocket,JSON.stringify({type:"room:command",commandId:"logging-secret-value",expectedRevision:0,event:{kind:"board-character:update-values",boardCharacterId:boardId,expectedBoardRevision:3,patch:{currentValues:{hp:8}},logValues:true}}));
    expect(await countLogs()).toBe(initialCount);

    await env.DB.prepare("UPDATE library_characters SET visibility='everyone' WHERE id=?").bind(library.id).run();
    await env.DB.prepare("UPDATE board_characters SET secret_presentation='name-and-portrait' WHERE id=?").bind(boardId).run();
    const inventorySnapshot=JSON.parse((await env.DB.prepare("SELECT snapshot_json FROM board_characters WHERE id=?").bind(boardId).first<{snapshot_json:string}>())!.snapshot_json);
    inventorySnapshot.inventory=[{id:"item-a",name:"Potion A",quantity:1},{id:"item-b",name:"Potion B",quantity:2}];
    await env.DB.prepare("UPDATE board_characters SET snapshot_json=? WHERE id=?").bind(JSON.stringify(inventorySnapshot),boardId).run();
    const inventoryChange={type:"room:command",commandId:"inventory-only",expectedRevision:0,event:{kind:"board-character:update-values",boardCharacterId:boardId,expectedBoardRevision:4,patch:{inventory:[{id:"item-a",quantity:3},{id:"item-b",quantity:4}]},logValues:true}};
    await hub.webSocketMessage(actor as unknown as WebSocket,JSON.stringify(inventoryChange));
    expect(await countLogs()).toBe(initialCount);
    const reordered={...inventoryChange,event:{...inventoryChange.event,patch:{inventory:[{id:"item-b",quantity:4},{id:"item-a",quantity:3}]}}};
    actor.messages.length=0;
    await hub.webSocketMessage(actor as unknown as WebSocket,JSON.stringify(reordered));
    expect(actor.messages[0]).toMatchObject({type:"room:ack",commandId:"inventory-only",result:"changed"});
    await env.DB.prepare("UPDATE library_characters SET visibility='creator',revision=revision+1 WHERE id=?").bind(library.id).run();
    await hub.webSocketMessage(actor as unknown as WebSocket,JSON.stringify({type:"room:command",commandId:"creator-only-value",expectedRevision:0,event:{kind:"board-character:update-values",boardCharacterId:boardId,expectedBoardRevision:5,patch:{currentValues:{hp:7}},logValues:true}}));
    expect(await countLogs()).toBe(initialCount);

    const raceDB=new Proxy(env.DB,{get(target,property){
      if(property==="batch")return async(statements:D1PreparedStatement[])=>{
        await target.prepare("UPDATE library_characters SET revision=revision+1 WHERE id=?").bind(library.id).run();
        return target.batch(statements);
      };
      const value=Reflect.get(target,property);
      return typeof value==="function"?value.bind(target):value;
    }});
    const raceHub=new RoomHub(state,{DB:raceDB,SESSION_SECRET:env.SESSION_SECRET} as never);
    actor.messages.length=0;
    await raceHub.webSocketMessage(actor as unknown as WebSocket,JSON.stringify({type:"room:command",commandId:"changed-library-race",expectedRevision:0,event:{kind:"board-character:update-values",boardCharacterId:boardId,expectedBoardRevision:6,patch:{currentValues:{hp:8}},logValues:false}}));
    expect(actor.messages[0]).toMatchObject({type:"room:error",code:"LIBRARY_VISIBILITY_CONFLICT"});
    await raceHub.webSocketMessage(actor as unknown as WebSocket,JSON.stringify({type:"room:command",commandId:"noop-library-race",expectedRevision:0,event:{kind:"board-character:update-values",boardCharacterId:boardId,expectedBoardRevision:6,patch:{currentValues:{hp:7}},logValues:false}}));
    expect(actor.messages[2]).toMatchObject({type:"room:error",code:"LIBRARY_VISIBILITY_CONFLICT"});
    const receipt=await env.DB.prepare("SELECT command_id FROM room_command_receipts WHERE room_id=? AND command_id IN ('changed-library-race','noop-library-race')").bind(roomId).first();
    expect(receipt).toBeNull();
  });
  it("previews and applies selected categories with revision guards and idempotent receipts",async()=>{
    const library=await createLibraryCharacter(),boardId=crypto.randomUUID();
    const actor=socket(creatorId,roomId,"kp"),outsider=socket("unknown",roomId,"player");
    const state={getWebSockets:()=>[actor,outsider],storage:{get:async()=>[],put:async()=>undefined}} as unknown as DurableObjectState;
    const hub=new RoomHub(state,{DB:env.DB,SESSION_SECRET:env.SESSION_SECRET} as never);
    const send=async(id:string,event:Record<string,unknown>,who=actor)=>{
      who.messages.length=0;
      await hub.webSocketMessage(who as unknown as WebSocket,JSON.stringify({type:"room:command",commandId:id,expectedRevision:0,event}));
      return who.messages[0];
    };
    await send("sync-upsert",{kind:"board-character:upsert",character:{id:boardId,roomId,libraryCharacterId:library.id,
      secretPresentation:"name-and-portrait",displayNameOverride:null,revision:library.revision}});
    const palette=JSON.stringify([{name:"盤面限定",expression:"CCB<={SAN}"}]);
    await env.DB.prepare("UPDATE board_characters SET additional_palette_json=? WHERE id=?").bind(palette,boardId).run();
    await send("sync-edit",{kind:"board-character:update-values",boardCharacterId:boardId,expectedBoardRevision:1,
      patch:{currentValues:{hp:7},status:"dead"},logValues:false});
    await env.DB.prepare("UPDATE library_characters SET status='missing',revision=revision+1 WHERE id=?").bind(library.id).run();
    const preview=await send("sync-preview",{kind:"board-character:sync-preview",boardCharacterId:boardId,direction:"to-library"});
    expect(preview).toMatchObject({type:"room:sync-preview",boardRevision:2,libraryRevision:library.revision+1,
      preview:{categories:{currentValues:{changed:true},status:{bothChanged:true,before:{status:"missing"},after:{status:"dead"}}}}});
    const event={kind:"board-character:sync",boardCharacterId:boardId,direction:"to-library",categories:["currentValues"],
      expectedBoardRevision:2,expectedLibraryRevision:library.revision+1};
    expect(await send("sync-apply",event)).toMatchObject({type:"room:ack",result:"changed"});
    expect(await send("sync-apply",event)).toMatchObject({type:"room:ack",result:"changed"});
    const stored=await env.DB.prepare("SELECT status,revision,data_json FROM library_characters WHERE id=?").bind(library.id).first<{status:string;revision:number;data_json:string}>();
    expect(stored?.status).toBe("missing");
    expect(JSON.parse(stored!.data_json).derived.hp.current).toBe(7);
    const next=await send("sync-preview-2",{kind:"board-character:sync-preview",boardCharacterId:boardId,direction:"to-board"});
    expect(next).toMatchObject({boardRevision:3,libraryRevision:library.revision+2,
      preview:{categories:{currentValues:{changed:false},status:{bothChanged:true}}}});
    expect(await send("sync-stale",event)).toMatchObject({type:"room:error",code:"SYNC_REVISION_CONFLICT"});
    expect(await send("sync-forbidden",{kind:"board-character:sync-preview",boardCharacterId:boardId,direction:"to-board"},outsider))
      .toMatchObject({type:"room:error",code:"FORBIDDEN"});
    expect(await send("sync-back",{...event,direction:"to-board",categories:["status"],expectedBoardRevision:3,
      expectedLibraryRevision:library.revision+2})).toMatchObject({type:"room:ack",result:"changed"});
    const final=await env.DB.prepare("SELECT snapshot_json FROM board_characters WHERE id=?").bind(boardId).first<{snapshot_json:string}>();
    expect(JSON.parse(final!.snapshot_json).status).toBe("missing");
    expect(stored?.data_json).not.toContain("盤面限定");
    expect(JSON.stringify(preview)).not.toContain("盤面限定");
    expect(await env.DB.prepare("SELECT additional_palette_json FROM board_characters WHERE id=?")
      .bind(boardId).first("additional_palette_json")).toBe(palette);
  });

  it("鍵開けのその他−5と合計16が取り込み・保存・再読込・駒の投入を通じて残る",async()=>{
    const library=await createLibraryCharacter();
    const url="https://api.example.test/api/characters/"+library.id;
    const headers={authorization:`Bearer ${creatorToken}`,"content-type":"application/json"};
    const read=async()=>{
      const response=await worker.fetch(new Request(url,{headers}),env,{} as ExecutionContext);
      expect(response.status).toBe(200);
      return (await response.json() as {data:LibraryCharacter}).data;
    };
    const sheet=iachara.parseIacharaHtml(locksmithHtml());
    expect(sheet.skills[0]).toMatchObject({name:"鍵開け",base:1,occupation:20,other:-5,total:16});
    const base=await read(),work=clone(base);
    applyIacharaImport(work,sheet,new Map(),false,()=>crypto.randomUUID());
    const saved=await worker.fetch(new Request(url,{method:"PATCH",headers,
      body:JSON.stringify({revision:base.revision,patch:buildPatch(base,work)})}),env,{} as ExecutionContext);
    expect(saved.status).toBe(200);
    const reread=await read();
    const actor=socket(creatorId,roomId,"kp"),boardId=crypto.randomUUID();
    const state={getWebSockets:()=>[actor],storage:{get:async()=>[],put:async()=>undefined}} as unknown as DurableObjectState;
    await new RoomHub(state,env).webSocketMessage(actor as unknown as WebSocket,JSON.stringify({
      type:"room:command",commandId:"place",expectedRevision:0,event:{kind:"board-character:upsert",
        character:{id:boardId,roomId,libraryCharacterId:library.id,displayNameOverride:null,revision:reread.revision}},
    }));
    const json=await env.DB.prepare("SELECT snapshot_json FROM board_characters WHERE id=?").bind(boardId).first<string>("snapshot_json");
    expect(json).not.toBeNull();
    const snapshot=JSON.parse(json!) as BoardCharacterSnapshot;
    for(const data of [work.data,reread.data,snapshot]){
      const skill=data.skills.find(s=>s.key==="locksmith")!;
      expect(skill).toMatchObject({baseValue:1,occupationPoints:20,otherPoints:-5});
      expect(skillCurrentValue(skill)).toBe(16);
    }
  });

  it("古い駒からこぶしをキャラ庫に同期しても再保存できる",async()=>{
    const library=await createLibraryCharacter(),boardCharacterId=crypto.randomUUID();
    const actor=socket(creatorId,roomId,"kp");
    const state={getWebSockets:()=>[actor],storage:{get:async()=>[],put:async()=>undefined}} as unknown as DurableObjectState;
    const hub=new RoomHub(state,env);
    const send=async(commandId:string,event:object)=>{
      actor.messages.length=0;
      await hub.webSocketMessage(actor as unknown as WebSocket,JSON.stringify({type:"room:command",commandId,expectedRevision:0,event}));
      return actor.messages[0];
    };
    await send("put",{kind:"board-character:upsert",character:{id:boardCharacterId,roomId,libraryCharacterId:library.id,displayNameOverride:null,revision:1}});
    await env.DB.prepare("UPDATE board_characters SET snapshot_json=json_set(snapshot_json,'$.skills',json(?)) WHERE id=?")
      .bind(JSON.stringify([legacyFighting()]),boardCharacterId).run();
    expect(await send("sync",{kind:"board-character:sync",boardCharacterId,direction:"to-library",categories:["skills"],
      expectedBoardRevision:1,expectedLibraryRevision:1})).toMatchObject({result:"changed"});
    const result=await worker.fetch(new Request("https://api.example.test/api/characters/"+library.id,{
      method:"PATCH",headers:{authorization:`Bearer ${creatorToken}`,"content-type":"application/json"},
      body:JSON.stringify({revision:2,patch:{name:"同期後"}}),
    }),env,{} as ExecutionContext);
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({data:{data:{skills:[{key:"fighting",specialty:null,baseValue:50,occupationPoints:20}]}}});
  });

  it("converges after default sync of negative resources and a pending HP modifier",async()=>{
    const library=await createLibraryCharacter(),boardCharacterId=crypto.randomUUID();
    const actor=socket(creatorId,roomId,"kp");
    const state={getWebSockets:()=>[actor],storage:{get:async()=>[],put:async()=>undefined}} as unknown as DurableObjectState;
    const hub=new RoomHub(state,env);
    const send=async(commandId:string,event:object)=>{
      actor.messages.length=0;
      await hub.webSocketMessage(actor as unknown as WebSocket,JSON.stringify({type:"room:command",commandId,expectedRevision:0,event}));
      return actor.messages[0];
    };
    await send("put",{kind:"board-character:upsert",character:{id:boardCharacterId,roomId,libraryCharacterId:library.id,displayNameOverride:null,revision:1}});
    await env.DB.prepare("UPDATE library_characters SET data_json=json_set(data_json,'$.abilities.con.base',10,'$.abilities.siz.base',10),revision=2 WHERE id=?").bind(library.id).run();
    await env.DB.prepare("UPDATE board_characters SET snapshot_json=json_set(snapshot_json,'$.derived.hp.max.legacyPendingValue',12) WHERE id=?").bind(boardCharacterId).run();
    await send("edit",{kind:"board-character:update-values",boardCharacterId,expectedBoardRevision:1,patch:{currentValues:{hp:-1,mp:-2,san:-3}},logValues:false});
    const sync={kind:"board-character:sync",boardCharacterId,direction:"to-library",expectedBoardRevision:2,expectedLibraryRevision:2};
    expect(await send("apply",sync)).toMatchObject({result:"changed"});
    const preview=await send("preview",{kind:"board-character:sync-preview",boardCharacterId,direction:"to-library"});
    const values={hp:-1,mp:-2,san:-3,hpMax:{modifier:2,legacyPendingValue:null}};
    expect(preview.preview.categories.currentValues).toMatchObject({changed:false,bothChanged:false,board:values,library:values,baseline:values});
    const repeat={...sync,expectedBoardRevision:3,expectedLibraryRevision:3};
    expect(await send("same",repeat)).toMatchObject({result:"noop"});
    expect(await send("same",repeat)).toMatchObject({result:"noop"});
    expect(await send("same",{...repeat,direction:"to-board"})).toMatchObject({code:"COMMAND_ID_REUSE"});
  });

  describe("trigger writes do not turn a committed change into a conflict",()=>{
    async function portraitBoard(){
      const library=await createLibraryCharacter(),assetId=crypto.randomUUID(),id=crypto.randomUUID();
      await env.DB.batch([
        env.DB.prepare("INSERT INTO player_assets(id,owner_player_id,object_key,filename,content_type,size_bytes,original_size_bytes,created_at) VALUES(?,?,?,'portrait.png','image/png',1,1,'now')")
          .bind(assetId,creatorId,assetId),
        env.DB.prepare("UPDATE library_characters SET data_json=json_set(data_json,'$.portraitAssetId',?) WHERE id=?").bind(assetId,library.id),
      ]);
      const kp=socket(creatorId,roomId,"kp"),pl=socket("pl",roomId,"player");
      await env.DB.batch([
        env.DB.prepare("INSERT INTO players VALUES('pl','PL',0,'now','now')"),
        env.DB.prepare("INSERT INTO room_players VALUES(?,'pl','player','now')").bind(roomId),
      ]);
      const hub=new RoomHub({storage:{get:async()=>[],put:async()=>{}},getWebSockets:()=>[kp,pl]} as unknown as DurableObjectState,env);
      const send=async(event:object)=>{
        kp.messages.length=pl.messages.length=0;
        await hub.webSocketMessage(kp as unknown as WebSocket,JSON.stringify({
          type:"room:command",commandId:crypto.randomUUID(),expectedRevision:(await hub["getRoom"](roomId)).revision,event}));
        return kp.messages[0];
      };
      const upsert={kind:"board-character:upsert",character:{id,roomId,libraryCharacterId:library.id,displayNameOverride:null as string|null,revision:library.revision}};
      const placed={type:"room:event",event:{kind:"board-character:upsert",character:{id,portraitAssetId:assetId}}};
      const references=()=>env.DB.prepare("SELECT asset_id FROM asset_references WHERE target_type='board_character' AND target_id=?").bind(id).all();
      return {library,assetId,id,pl,hub,send,upsert,placed,references};
    }

    it("delivers a portrait character on first entry, rename and re-entry",async()=>{
      const {assetId,id,pl,send,upsert,placed,references}=await portraitBoard();
      expect(await send(upsert)).toMatchObject(placed);
      expect(pl.messages[0]).toMatchObject(placed);
      expect((await references()).results).toEqual([{asset_id:assetId}]);

      const renamed={...upsert,character:{...upsert.character,displayNameOverride:"別名"}};
      expect(await send(renamed)).toMatchObject(placed);
      expect(pl.messages[0]).toMatchObject(placed);

      expect(await send({kind:"board-character:remove",boardCharacterId:id})).toMatchObject({type:"room:event"});
      expect((await references()).results).toEqual([]);
      expect(await send(upsert)).toMatchObject(placed);
      expect(pl.messages[0]).toMatchObject(placed);
      expect((await references()).results).toEqual([{asset_id:assetId}]);
    });

    it("still rejects an entry when the Library changes before the write",async()=>{
      const {library,id,pl,hub,send,upsert}=await portraitBoard();
      const db=env.DB,revision=(await hub["getRoom"](roomId)).revision;
      env.DB=new Proxy(db,{get(target,key){
        if(key==="batch")return async(statements:D1PreparedStatement[])=>{
          await target.prepare("UPDATE library_characters SET revision=revision+1 WHERE id=?").bind(library.id).run();
          return target.batch(statements);
        };
        const value=Reflect.get(target,key);
        return typeof value==="function"?value.bind(target):value;
      }});
      try{expect(await send(upsert)).toMatchObject({type:"room:error",code:"CHARACTER_REVISION_CONFLICT"});}
      finally{env.DB=db;}
      expect(pl.messages).toEqual([]);
      expect(await db.prepare("SELECT id FROM board_characters WHERE id=?").bind(id).first()).toBeNull();
      expect((await hub["getRoom"](roomId)).revision).toBe(revision);
    });

    it("changes the presentation while a dice preview is waiting",async()=>{
      const {id,send,upsert}=await portraitBoard();
      await send(upsert);
      await env.DB.batch([
        env.DB.prepare("INSERT INTO dice_commands(id,room_id,actor,command_id,fingerprint,revision,state,data,created_at) VALUES('roll',?,?,'roll','f',0,'noop',?,'now')")
          .bind(roomId,creatorId,JSON.stringify({characterId:id})),
        env.DB.prepare("INSERT INTO dice_tokens VALUES('token',?,?,'preview','roll',9999999999999)").bind(roomId,creatorId),
      ]);
      expect(await send({kind:"board-character:set-presentation",boardCharacterId:id,expectedBoardRevision:1,secretPresentation:"anonymous"}))
        .toMatchObject({type:"room:ack",result:"changed"});
      expect(await env.DB.prepare("SELECT token FROM dice_tokens").first()).toBeNull();
    });

    it("reports and broadcasts the deletion of a portrait character",async()=>{
      const {library,send,upsert}=await portraitBoard();
      await send(upsert);
      const published:unknown[]=[];
      env.ROOM_HUB={idFromName:(name:string)=>name,get:()=>({fetch:async(_url:string,init:RequestInit)=>{
        published.push(JSON.parse(String(init.body)));return new Response(null,{status:204});
      }})} as unknown as DurableObjectNamespace;
      const response=await worker.fetch(new Request("https://api.example.test/api/characters/"+library.id,{
        method:"DELETE",headers:{authorization:`Bearer ${creatorToken}`}}),env,{} as ExecutionContext);
      expect(await response.json()).toMatchObject({ok:true,data:{id:library.id,deleted:true}});
      expect(published).toHaveLength(1);
    });
  });

});

it("migration 0010 preserves the snapshot of an existing board as its baseline",async()=>{
 const mf=new Miniflare({modules:true,script:"export default {fetch(){return new Response()}}",d1Databases:{DB:"migration-0010"}});
 try{
  const db=await mf.getD1Database("DB");
  await db.prepare("CREATE TABLE board_characters(snapshot_json TEXT NOT NULL)").run();
  const snapshot=JSON.stringify({derived:{hp:{current:-7}}});
  await db.prepare("INSERT INTO board_characters VALUES (?)").bind(snapshot).run();
  await db.exec(readFileSync("migrations/0010_board_sync_baseline.sql","utf8").replace(/^--.*$/gm,"").replace(/\n+/g,"\n").trim());
  expect(await db.prepare("SELECT * FROM board_characters").first()).toEqual({snapshot_json:snapshot,sync_baseline_json:snapshot});
 }finally{await mf.dispose();}
});
