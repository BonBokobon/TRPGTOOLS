import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Miniflare } from "miniflare";
import type { Env } from "../src/worker/auth";
import worker from "../src/worker/index";
import { applyMigrations } from "./helpers/migrations";

const BASE="https://api.example.test";
describe("Library character contract API",()=>{
 let miniflare:Miniflare;let env:Env;let token:string;let playerId:string;let roomId:string;
 const call=async(path:string,init:RequestInit={})=>{
  const response=await worker.fetch(new Request(BASE+path,{...init,headers:{...(token?{authorization:`Bearer ${token}`}:{}),...init.headers as Record<string,string>}}),env,{} as ExecutionContext);
  return {status:response.status,body:await response.json() as any};
 };
 beforeEach(async()=>{
  miniflare=new Miniflare({modules:true,script:"export default { fetch() { return new Response('ok'); } };",d1Databases:{DB:"character-contract"},r2Buckets:{ASSETS:"character-contract-assets"}});
  const DB=await miniflare.getD1Database("DB");await applyMigrations(DB as unknown as D1Database);
  env={DB:DB as unknown as D1Database,ASSETS:await miniflare.getR2Bucket("ASSETS") as unknown as R2Bucket,APP_ORIGIN:"https://app.example.test",SESSION_SECRET:"contract-secret",BOOTSTRAP_SECRET:"boot",ROOM_HUB:{} as DurableObjectNamespace};
  const boot=await call("/api/bootstrap",{method:"POST",headers:{"x-bootstrap-secret":"boot","content-type":"application/json"},body:JSON.stringify({roomName:"test",displayName:"KP"})});
  token=boot.body.data.sessionToken;playerId=boot.body.data.identity.player.id;roomId=boot.body.data.identity.roomId;
 });
 afterEach(async()=>{await miniflare.dispose();});
 it("creates the complete normalized character from the minimal payload",async()=>{
  const created=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"探索者"})});
  expect(created.status).toBe(201);
  expect(created.body.data).toMatchObject({name:"探索者",ownerPlayerId:playerId,creatorPlayerId:playerId,revision:1,visibility:"everyone",isDraft:true,status:"alive",tags:[]});
  expect(created.body.data.data).toMatchObject({occupation:"",occupationPointsFormula:{type:"edu20"},scars:[],insanityRecords:[],abilities:{str:{base:null,increase:0,temporaryChanges:[]}}});
 });
 it("requires revision, applies nested object merge and replaces arrays",async()=>{
  const created=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"探索者"})});
  const id=created.body.data.id;
  const missing=await call(`/api/characters/${id}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({patch:{name:"変更"}})});
  expect(missing.status).toBe(400);
  const updated=await call(`/api/characters/${id}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({revision:1,patch:{data:{occupation:"探偵",skills:[]}}})});
  expect(updated.status).toBe(200);
  expect(updated.body.data).toMatchObject({revision:2,data:{occupation:"探偵",skills:[]}});
  const conflict=await call(`/api/characters/${id}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({revision:1,patch:{name:"古い更新"}})});
  expect(conflict.status).toBe(409);
  expect(conflict.body.error.code).toBe("CHARACTER_REVISION_CONFLICT");
 });
 it("rejects one of two concurrent PATCH requests using the same revision",async()=>{
  const created=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"探索者"})});
  const id=created.body.data.id;
  const patch=(value:unknown)=>call(`/api/characters/${id}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({revision:1,patch:value})});
  const [first,second]=await Promise.all([patch({name:"先行更新"}),patch({status:"dead"})]);
  expect([first.status,second.status].sort()).toEqual([200,409]);
  const current=await call(`/api/characters/${id}`);
  expect(current.body.data.revision).toBe(2);
  expect(current.body.data.name==="先行更新"||current.body.data.status==="dead").toBe(true);
  expect(current.body.data.name==="探索者"||current.body.data.status==="alive").toBe(true);
 });
 it("rejects server-computed fields and unknown keys",async()=>{
  const created=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"探索者"})});
  const id=created.body.data.id;
  const response=await call(`/api/characters/${id}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({revision:1,patch:{data:{derived:{idea:{automatic:99}}}}})});
  expect(response.status).toBe(400);
  expect(response.body.error.code).toBe("UNKNOWN_FIELD");
 });
 it("rejects malformed nested data and server-managed create fields without returning 500",async()=>{
  const invalidBodies=[
   {name:"skills",data:{skills:"x"}},
   {name:"derived",data:{derived:{hp:null}}},
   {name:"display settings",data:{displaySettings:null}},
   {name:"formula",data:{occupationPointsFormula:null}},
   {name:"invalid ability bounds",data:{abilities:{str:{base:0},siz:{base:0}}}},
   {name:"server automatic",data:{derived:{hp:{max:{automatic:10}}}}},
  ];
  for(const item of invalidBodies){
   const response=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"探索者",data:item.data})});
   expect(response.status,item.name).toBe(item.name==="server automatic"?400:422);
   expect(response.status,item.name).not.toBe(500);
  }
  const unknown=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"探索者",ownerPlayerId:"spoof"})});
  expect(unknown.status).toBe(400);
  expect(unknown.body.error.code).toBe("UNKNOWN_FIELD");
 });
 it("keeps an explicitly cleared resource current null across unrelated PATCHes and uses manual max on initialization",async()=>{
  const created=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
   name:"探索者",
   data:{abilities:{con:{base:10},siz:{base:10}},derived:{hp:{max:{manualOverride:15}}}}
  })});
  expect(created.status).toBe(201);
  const id=created.body.data.id;
  expect(created.body.data.data.derived.hp.current).toBe(15);
  const cleared=await call(`/api/characters/${id}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({revision:1,patch:{data:{derived:{hp:{current:null}}}}})});
  expect(cleared.status).toBe(200);
  expect(cleared.body.data.data.derived.hp.current).toBeNull();
  const unrelated=await call(`/api/characters/${id}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({revision:2,patch:{name:"探索者・更新"}})});
  expect(unrelated.status).toBe(200);
  expect(unrelated.body.data.data.derived.hp.current).toBeNull();
 });
 it("does not allow the Cthulhu Mythos skill to be removed",async()=>{
  const skill={id:crypto.randomUUID(),key:"cthulhuMythos",name:"クトゥルフ神話",category:"knowledge",specialty:null,baseValue:0,occupationPoints:0,interestPoints:0,growthPoints:0,otherPoints:0,growthChecked:false,isCustom:false};
  const created=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"探索者",data:{skills:[skill]}})});
  expect(created.status).toBe(201);
  const id=created.body.data.id;
  const removed=await call(`/api/characters/${id}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({revision:1,patch:{data:{skills:[]}}})});
  expect(removed.status).toBe(422);
  expect(removed.body.error.fields[0].code).toBe("REQUIRED_SKILL");
  const current=await call(`/api/characters/${id}`);
  expect(current.body.data.data.skills).toHaveLength(1);
 });
 it("deletes Board references and history while retaining the historical log row",async()=>{
  const created=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"ログ保持の探索者"})});
  const id=created.body.data.id;
  const boardId=crypto.randomUUID(),logId=crypto.randomUUID(),historyBoardId=crypto.randomUUID(),historyLibraryId=crypto.randomUUID(),at=new Date().toISOString();
  await env.DB.prepare(
   "INSERT INTO board_characters(id,room_id,library_character_id,name,snapshot_json,creator_player_id,library_revision,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
  ).bind(boardId,roomId,id,"ログ保持の探索者","{}",playerId,1,at,at).run();
  await env.DB.prepare(
   "INSERT INTO logs(id,room_id,sequence,type,player_id,board_character_id,content,visibility,visible_to_player_ids_json,payload_json,created_at,speaker_display_name,is_anonymous) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
  ).bind(logId,roomId,1,"chat",playerId,boardId,"これは保持するログ","everyone","[]","{}",at,"ログ保持の探索者",0).run();
  await env.DB.prepare(
   "INSERT INTO history(id,entity_type,entity_id,actor_player_id,action,before_json,after_json,created_at) VALUES(?,?,?,?,?,?,?,?)",
  ).bind(historyBoardId,"boardCharacter",boardId,playerId,"create",null,"{}",at).run();
  await env.DB.prepare(
   "INSERT INTO history(id,entity_type,entity_id,actor_player_id,action,before_json,after_json,created_at) VALUES(?,?,?,?,?,?,?,?)",
  ).bind(historyLibraryId,"libraryCharacter",id,playerId,"create",null,"{}",at).run();
  const before=await env.DB.prepare("SELECT revision FROM rooms WHERE id=?").bind(roomId).first<{revision:number}>();
  const notifications:Record<string,unknown>[]=[];
  env.ROOM_HUB={
   idFromName:(name:string)=>name,
   get:()=>({fetch:async(_url:RequestInfo|URL,init?:RequestInit)=>{
    notifications.push(JSON.parse(String(init?.body)) as Record<string,unknown>);
    return new Response(null,{status:204});
   }}),
  } as unknown as DurableObjectNamespace;

  const removed=await call(`/api/characters/${id}`,{method:"DELETE"});
  expect(removed.status).toBe(200);
  expect(removed.body.data).toMatchObject({id,deleted:true,affectedRoomRevisions:{[roomId]:(before?.revision??0)+1}});
  const board=await env.DB.prepare("SELECT id FROM board_characters WHERE id=?").bind(boardId).first();
  const library=await env.DB.prepare("SELECT id FROM library_characters WHERE id=?").bind(id).first();
  const history=await env.DB.prepare("SELECT id FROM history WHERE entity_id IN (?,?)").bind(boardId,id).all();
  const log=await env.DB.prepare("SELECT board_character_id,content,speaker_display_name,is_anonymous FROM logs WHERE id=?")
   .bind(logId).first<{board_character_id:string|null;content:string;speaker_display_name:string;is_anonymous:number}>();
  expect(board).toBeNull();
  expect(library).toBeNull();
  expect(history.results).toHaveLength(0);
  expect(log).toEqual({board_character_id:null,content:"これは保持するログ",speaker_display_name:"ログ保持の探索者",is_anonymous:0});
  expect(notifications).toHaveLength(1);
  expect(notifications[0]).toMatchObject({type:"character.deleted",roomId,roomRevisions:{[roomId]:(before?.revision??0)+1}});
 });

 it("rejects every character and portrait write from a spectator session",async()=>{
  const created=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"観戦拒否テスト"})});
  const id=created.body.data.id;
  const invite=await call(`/api/rooms/${roomId}/invites`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({displayName:"観戦者",role:"player"})});
  expect(invite.status).toBe(201);
  const player=invite.body.data.invite.playerId as string;
  await env.DB.prepare("UPDATE room_players SET role='spectator' WHERE room_id=? AND player_id=?").bind(roomId,player).run();
  const consumed=await worker.fetch(new Request(BASE+"/api/invites/consume",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token:decodeURIComponent(invite.body.data.url.split("#invite=")[1])})}),env,{} as ExecutionContext);
  expect(consumed.status).toBe(200);
  const session=await consumed.json() as {data:{sessionToken:string}};
  const write=async(path:string,init:RequestInit={})=>{
   const response=await worker.fetch(new Request(BASE+path,{...init,headers:{authorization:"Bearer "+session.data.sessionToken,...init.headers as Record<string,string>}}),env,{} as ExecutionContext);
   return response.status;
  };
  expect(await write("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"不可"})})).toBe(403);
  expect(await write(`/api/characters/${id}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({revision:1,patch:{name:"不可"}})})).toBe(403);
  expect(await write(`/api/characters/${id}`,{method:"DELETE"})).toBe(403);
  expect(await write("/api/assets",{method:"POST",headers:{"content-type":"multipart/form-data"},body:new FormData()})).toBe(403);
  expect(await write("/api/assets/"+crypto.randomUUID(),{method:"DELETE"})).toBe(403);
  expect(await write("/api/assets/"+crypto.randomUUID()+"/references",{method:"DELETE"})).toBe(403);
 });
 it("deletes a character and preserves no dangling history or board row",async()=>{
  const created=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"探索者"})});
  const id=created.body.data.id;
  const removed=await call(`/api/characters/${id}`,{method:"DELETE"});
  expect(removed.status).toBe(200);
  expect(removed.body.data).toMatchObject({id,deleted:true,affectedRoomRevisions:{}});
  const get=await call(`/api/characters/${id}`);
  expect(get.status).toBe(404);
 });
});
