import { createApi } from "../src/ui/images/api";
import { createNotesSync } from "../src/ui/board/notes";
import { afterEach,beforeEach,expect,it,vi } from "vitest";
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

it("does not overwrite another tab when it wins the revision expected on pagehide",async()=>{
  let resume!:()=>void;
  const delayed=new Promise<void>(resolve=>{resume=resolve;});
  const requests:Promise<void>[]=[];
  const sync=createNotesSync({
    load:async()=>(await call(path,kp)).data,
    save:(body,{keepalive})=>{
      const result=(async()=>{
        if(!keepalive)await delayed;
        const response=await save(kp,body);
        if(!response.ok)throw response.error;
        return response.data;
      })();
      requests.push(result.catch(()=>{}));
      return result;
    },
    onChange:()=>{},
  });
  try {
    await sync.start();
    sync.addStep("廊下");
    sync.setMemo("離脱直前の追記");
    const other=await save(kp,{...blank,memo:"別端末の編集"});
    expect(other.status).toBe(200);
    expect(await sync.flush({keepalive:true})).toBe(false);
    expect(requests).toHaveLength(2);
    await requests[1];
    expect((await call(path,kp)).data).toEqual(other.data);
    resume();
    await sync.flush();
    await expect.poll(()=>sync.view().latest).toEqual(other.data);
    expect(sync.view()).toMatchObject({phase:"conflict",content:{memo:"離脱直前の追記",steps:[{s:"廊下",d:false}]}});
  } finally {
    sync.dispose();
    resume();
    await Promise.all(requests);
  }
});

it("accepts a guarded pagehide save after commit even if the first response is late",async()=>{
  let release!:()=>void,committed!:()=>void;
  const delayed=new Promise<void>(resolve=>{release=resolve;});
  const firstCommit=new Promise<void>(resolve=>{committed=resolve;});
  const api=createApi("https://api.test",kp,()=>{});
  const writes:boolean[]=[];
  const http=vi.spyOn(globalThis,"fetch").mockImplementation(async(url,init)=>{
    const response=await worker.fetch(new Request(url,init),env,{} as ExecutionContext);
    if(init?.method==="PATCH"){
      writes.push(!!init.keepalive);
      if(writes.length===1){committed();await delayed;}
    }
    return response;
  });
  const sync=createNotesSync({
    load:()=>api.privateNotes(roomId),
    save:(body,{keepalive})=>api.savePrivateNotes(roomId,body,keepalive),
    onChange:()=>{},
  });
  try {
    await sync.start();
    sync.addStep("鍵");
    await firstCommit;
    sync.setMemo("第二幕");
    await sync.flush({keepalive:true});
    await expect.poll(()=>writes.length).toBe(2);
    const expected={revision:2,memo:"第二幕",steps:[{s:"鍵",d:false}]};
    expect(await api.privateNotes(roomId)).toEqual(expected);
    release();
    expect(await sync.flush()).toBe(true);
    expect(writes).toEqual([false,true]);
    expect(sync.hasUnsaved()).toBe(false);
  } finally {
    release();
    sync.dispose();
    http.mockRestore();
  }
});

it("checks the exact previous save, rejects replay, and clears the ID on legacy writes",async()=>{
  const saveId=crypto.randomUUID();
  for(const body of [{...note,saveId:"bad"},{...note,previousSaveId:saveId},{...note,revision:1,previousSaveId:null}]){
    expect((await save(kp,body)).status).toBe(400);
  }
  const extra={...note,revision:1,memo:"更新",previousSaveId:saveId};
  expect((await save(kp,extra)).status).toBe(409);
  expect((await save(kp,{...note,saveId})).data).toEqual({...note,revision:1});
  expect((await save(kp,{...extra,previousSaveId:crypto.randomUUID()})).error.code).toBe("NOTES_REVISION_CONFLICT");
  const followups=await Promise.all([save(kp,extra),save(kp,extra)]);
  expect(followups.map(r=>r.status).sort()).toEqual([200,409]);
  expect((await call(path,kp)).data).toEqual({...note,revision:2,memo:"更新"});
  expect((await save(kp,{...extra,revision:2})).status).toBe(409);
  expect((await save(kp,{...note,revision:2,saveId})).status).toBe(200);
  expect((await save(kp,{...blank,revision:3})).status).toBe(200);
  expect((await save(kp,{...extra,revision:4})).status).toBe(409);
  expect((await call(path,kp)).data).toEqual({...blank,revision:4});
});

it("preserves existing notes across 0018 without authorizing an unconfirmed follow-up",async()=>{
  await env.DB.prepare("ALTER TABLE room_private_notes DROP COLUMN last_save_id").run();
  await env.DB.prepare(`INSERT INTO room_private_notes(room_id,player_id,memo,steps_json,revision)
    SELECT room_id,player_id,?,?,7 FROM room_players WHERE room_id=?`)
    .bind(note.memo,JSON.stringify(note.steps),roomId).run();
  await applyMigrations(env.DB,name=>name.startsWith("0018_"));
  expect((await save(kp,{...blank,revision:7,previousSaveId:crypto.randomUUID()})).status).toBe(409);
  expect((await call(path,kp)).data).toEqual({...note,revision:7});
  expect((await save(kp,{...note,revision:7,saveId:crypto.randomUUID()})).data).toEqual({...note,revision:8});
});
