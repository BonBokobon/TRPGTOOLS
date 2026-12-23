import { afterEach,beforeEach,expect,it } from "vitest";
import { Miniflare } from "miniflare";
import type { Env } from "../src/worker/auth";
import worker from "../src/worker/index";
import { applyMigrations } from "./helpers/migrations";

let mf:Miniflare,env:Env,kp:string,roomId:string,path:string;
async function call(url:string,token="",body?:unknown,method=body===undefined?"GET":"POST"){
  const response=await worker.fetch(new Request("https://api.test"+url,{
    method,headers:{"content-type":"application/json",authorization:"Bearer "+token,
      ...(url==="/api/bootstrap"?{"x-bootstrap-secret":"boot"}:{})},
    body:JSON.stringify(body)
  }),env,{} as ExecutionContext);
  return {status:response.status,cache:response.headers.get("Cache-Control"),...await response.json() as any};
}
async function join(role:"player"|"spectator"){
  const {data}=await call("/api/rooms/"+roomId+"/invites",kp,{role:"player",displayName:"PL"});
  if(role==="spectator")await env.DB.prepare("UPDATE room_players SET role='spectator' WHERE player_id=?").bind(data.invite.playerId).run();
  const result=await call("/api/invites/consume","",{token:new URLSearchParams(new URL(data.url).hash.slice(1)).get("invite")!});
  return result.data.sessionToken as string;
}
beforeEach(async()=>{
  mf=new Miniflare({modules:true,script:"export default {fetch(){return new Response()}}",d1Databases:{DB:"notes"}});
  env={DB:await mf.getD1Database("DB"),APP_ORIGIN:"https://app.test",SESSION_SECRET:"notes",BOOTSTRAP_SECRET:"boot"} as unknown as Env;
  await applyMigrations(env.DB);
  const {data}=await call("/api/bootstrap","",{roomName:"Room",displayName:"KP"});
  kp=data.sessionToken;
  roomId=data.identity.roomId;
  path="/api/rooms/"+roomId+"/private-notes";
});
afterEach(async()=>{await mf.dispose();});
const blank={revision:0,memo:"",steps:[]};
const note={revision:0,memo:"秘密\n第二幕",steps:[{s:"扉",d:false}]};
const save=(token:string,data:unknown)=>call(path,token,data,"PATCH");
it("isolates each participant's notes and never updates shared state",async()=>{
  const pl=await join("player"),other=await join("player");
  const room=()=>env.DB.prepare("SELECT revision,scene_json FROM rooms WHERE id=?").bind(roomId).first();
  const before=await room();
  expect(await save(kp,note)).toMatchObject({status:200,cache:"private, no-store"});
  expect((await call(path,pl)).data).toEqual(blank);
  const own={...note,memo:"PL",steps:[{s:"a",d:true}]};
  expect(await save(pl,own)).toMatchObject({status:200});
  expect((await call(path,pl)).data).toEqual({...own,revision:1});
  expect((await call(path,kp)).data).toEqual({...note,revision:1});
  expect((await call(path,other)).data).toEqual(blank);
  expect(await room()).toEqual(before);
  expect(await env.DB.prepare("SELECT id FROM logs").first()).toBeNull();
});
it("blocks spectators, forged owners, foreign rooms and invalid input",async()=>{
  const spectator=await join("spectator");
  expect((await call(path)).status).toBe(401);
  expect((await call(path,spectator)).status).toBe(403);
  expect((await save(spectator,note)).status).toBe(403);
  expect((await call("/api/rooms/other/private-notes",kp)).status).toBe(403);
  for(const invalid of [{...note,playerId:"x"},{...note,revision:-1},{...note,steps:[{s:" ",d:false}]},{...note,steps:[{s:"x",d:1}]}])
    expect((await save(kp,invalid)).status).toBe(400);
  expect((await save(kp,{...note,memo:"あ".repeat(180000)})).status).toBe(413);
  expect((await call(path,kp)).data).toEqual(blank);
});
it("prevents concurrent creation and stale overwrites including after clearing",async()=>{
  for(const revision of [0,1]){
    const results=await Promise.all(["a","b"].map(memo=>save(kp,{...note,memo,revision})));
    expect(results.map(r=>r.status).sort()).toEqual([200,409]);
    expect((await call(path,kp)).data).toEqual(results.find(r=>r.ok).data);
  }
  expect((await save(kp,{...blank,revision:2})).data).toEqual({...blank,revision:3});
  expect((await save(kp,note)).error.code).toBe("NOTES_REVISION_CONFLICT");
});
