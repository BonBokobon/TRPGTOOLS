import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Miniflare } from "miniflare";
import type { Env } from "../src/worker/auth";
import worker from "../src/worker/index";
import { applyMigrations } from "./helpers/migrations";

const BASE="https://api.example.test";
describe("Library character contract API",()=>{
 let miniflare:Miniflare;let env:Env;let token:string;let playerId:string;
 const call=async(path:string,init:RequestInit={})=>{
  const response=await worker.fetch(new Request(BASE+path,{...init,headers:{...(token?{authorization:`Bearer ${token}`}:{}),...init.headers as Record<string,string>}}),env,{} as ExecutionContext);
  return {status:response.status,body:await response.json() as any};
 };
 beforeEach(async()=>{
  miniflare=new Miniflare({modules:true,script:"export default { fetch() { return new Response('ok'); } };",d1Databases:{DB:"character-contract"},r2Buckets:{ASSETS:"character-contract-assets"}});
  const DB=await miniflare.getD1Database("DB");await applyMigrations(DB as unknown as D1Database);
  env={DB:DB as unknown as D1Database,ASSETS:await miniflare.getR2Bucket("ASSETS") as unknown as R2Bucket,APP_ORIGIN:"https://app.example.test",SESSION_SECRET:"contract-secret",BOOTSTRAP_SECRET:"boot",ROOM_HUB:{} as DurableObjectNamespace};
  const boot=await call("/api/bootstrap",{method:"POST",headers:{"x-bootstrap-secret":"boot","content-type":"application/json"},body:JSON.stringify({roomName:"test",displayName:"KP"})});
  token=boot.body.data.sessionToken;playerId=boot.body.data.identity.player.id;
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
