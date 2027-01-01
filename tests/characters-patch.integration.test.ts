import type { BoardCharacter, LibraryCharacter } from "../src/shared/models";
import { skillCurrentValue } from "../src/shared/skills";
import { viewerPreview } from "../src/ui/characters/viewer";
import { chatPalette } from "../src/ui/board/palette";
import { expand } from "../src/worker/dice-engine";
import { legacyFighting } from "./helpers/fighting";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Miniflare } from "miniflare";
import type { Env } from "../src/worker/auth";
import worker from "../src/worker/index";
import { applyMigrations } from "./helpers/migrations";
import { normalizeLegacyCharacterData } from "../src/worker/characters";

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
 it("旧形式のこぶしを読み直して改名・技能変更でき、正式名と異なる分野は拒否する",async()=>{
  const headers={"content-type":"application/json"};
  const {id}=(await call("/api/characters",{method:"POST",headers,body:JSON.stringify({name:"旧形式"})})).body.data;
  const old=legacyFighting();
  await env.DB.prepare("UPDATE library_characters SET data_json=json_set(data_json,'$.skills',json(?)) WHERE id=?")
   .bind(JSON.stringify([old]),id).run();
  const path="/api/characters/"+id;
  const patch=(revision:number,patch:object)=>call(path,{method:"PATCH",headers,body:JSON.stringify({revision,patch})});
  const read=async()=> (await call(path)).body.data.data.skills[0];
  expect(await read()).toMatchObject({key:"fighting",specialty:null,baseValue:50,occupationPoints:20});
  expect((await patch(1,{name:"改名"})).status).toBe(200);
  expect((await patch(2,{data:{skills:[{...old,specialty:"ﾊﾟﾝﾁ",growthPoints:3}]}})).status).toBe(200);
  expect(await read()).toMatchObject({key:"fighting",specialty:null,baseValue:50,occupationPoints:20,growthPoints:3});
  for(const change of [{specialty:"キック"},{name:"別名"}]){
   const result=await patch(3,{data:{skills:[{...old,...change}]}});
   expect(result.status).toBe(422);
   expect(result.body.error.code).toBe("INVALID_SKILL_SPECIALTY");
  }
 });

 it("その他の負数を保ち、DEX低下後の回避と神話技能の下限を0にする",async()=>{
  const headers={"content-type":"application/json"};
  const skill={id:crypto.randomUUID(),key:"dodge",name:"回避",category:"combat",specialty:null,baseValue:20,
   baseValueAdjustment:0,occupationPoints:0,interestPoints:0,growthPoints:0,otherPoints:-5,growthChecked:false,isCustom:false};
  const mythos={...skill,id:crypto.randomUUID(),key:"cthulhuMythos",name:"クトゥルフ神話",category:"knowledge",baseValue:0};
  const created=await call("/api/characters",{method:"POST",headers,body:JSON.stringify({name:"下限",
   data:{abilities:{dex:{base:10}},skills:[skill,mythos]}})});
  expect(created.status).toBe(201);
  const path="/api/characters/"+created.body.data.id;
  const patch=(data:object)=>call(path,{method:"PATCH",headers,body:JSON.stringify({revision:1,patch:{data}})});
  expect(skillCurrentValue(created.body.data.data.skills[0])).toBe(15);
  for(const change of [{occupationPoints:-1},{interestPoints:-1},{growthPoints:-1},{otherPoints:-0.5}]){
   expect((await patch({skills:[{...skill,...change},mythos]})).status).toBe(422);
  }
  expect((await patch({abilities:{dex:{base:2}}})).status).toBe(200);
  const character=(await call(path)).body.data as LibraryCharacter;
  const data=character.data;
  expect(data.derived.san.max.automatic).toBe(99);
  expect(data.skills.map(s=>[s.key,s.baseValue,s.otherPoints,skillCurrentValue(s)]))
   .toEqual([["dodge",4,-5,0],["cthulhuMythos",0,-5,0]]);
  const table=viewerPreview(character).sections.find(s=>s.title==="技能")!.table!;
  expect(table.rows).toContainEqual(["回避","4","","","","-5","0"]);
  const snapshot:BoardCharacter["snapshot"]={...data,status:character.status};
  expect(chatPalette(snapshot).map(line=>line.command)).toContain("CCB<=0 【回避】");
  const result=expand("1D100<={回避}",[],{snapshot} as BoardCharacter);
  expect(result.detail.expanded).toBe("1D100<=(0)");
  expect(result.detail.zeroReplacements).toEqual([]);
 });
 it("round trips signed current values and rejects fractional or out-of-range edits",async()=>{
  const headers={"content-type":"application/json"};
  const derived={hp:{current:-1_000_000_000},mp:{current:-2},san:{current:1_000_000_000}};
  const created=await call("/api/characters",{method:"POST",headers,body:JSON.stringify({name:"負数",data:{derived}})});
  expect(created.status).toBe(201);
  const path="/api/characters/"+created.body.data.id;
  expect((await call(path)).body.data.data.derived).toMatchObject(derived);
  const patch=(current:number)=>call(path,{method:"PATCH",headers,body:JSON.stringify({revision:1,patch:{data:{derived:{san:{current}}}}})});
  for(const n of [-1_000_000_001,1_000_000_001,-0.5])expect((await patch(n)).status).toBe(422);
  expect((await patch(-3)).status).toBe(200);
  expect((await call(path)).body.data.data.derived).toMatchObject({...derived,san:{current:-3}});
 });
 it("creates the complete normalized character from the minimal payload",async()=>{
  const created=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"探索者"})});
  expect(created.status).toBe(201);
  expect(created.body.data).toMatchObject({name:"探索者",ownerPlayerId:playerId,creatorPlayerId:playerId,revision:1,visibility:"everyone",isDraft:true,status:"alive",tags:[]});
  expect(created.body.data.data).toMatchObject({occupation:"",occupationPointsFormula:{type:"edu20"},scars:[],insanityRecords:[],imageColor:null,abilities:{str:{base:null,increase:0,temporaryChanges:[]}}});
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
 it("creates and replaces structured spells and mythos encounters as whole arrays",async()=>{
  const spellId=crypto.randomUUID(),encounterId=crypto.randomUUID();
  const created=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
   name:"探索者",
   data:{
    spells:[{id:spellId,name:"門の創造",rulebookPage:"p. 200",cost:"POW 1",range:"10m",rounds:"2",effect:"門を開く"}],
    mythosEncounters:[{id:encounterId,scenario:"深海の呼び声",creature:"深きもの"}]
   }
  })});
  expect(created.status).toBe(201);
  expect(created.body.data.data.spells).toEqual([{id:spellId,name:"門の創造",rulebookPage:"p. 200",cost:"POW 1",range:"10m",rounds:"2",effect:"門を開く"}]);
  expect(created.body.data.data.mythosEncounters).toEqual([{id:encounterId,scenario:"深海の呼び声",creature:"深きもの"}]);
  const id=created.body.data.id;
  const replaced=await call(`/api/characters/${id}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({
   revision:1,patch:{data:{spells:[],mythosEncounters:[]}}
  })});
  expect(replaced.status).toBe(200);
  expect(replaced.body.data.data.spells).toEqual([]);
  expect(replaced.body.data.data.mythosEncounters).toEqual([]);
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
   {name:"server migration marker",data:{derived:{hp:{max:{legacyPendingValue:20}}}}},
  ];
  for(const item of invalidBodies){
   const response=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"探索者",data:item.data})});
   expect(response.status,item.name).toBe(item.name==="server automatic"||item.name==="server migration marker"?400:422);
   expect(response.status,item.name).not.toBe(500);
  }
  const unknown=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"探索者",ownerPlayerId:"spoof"})});
  expect(unknown.status).toBe(400);
  expect(unknown.body.error.code).toBe("UNKNOWN_FIELD");
 });
 it("keeps an explicitly cleared resource current null across unrelated PATCHes and initializes from the adjusted maximum",async()=>{
  const created=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
   name:"探索者",
   data:{abilities:{con:{base:10},siz:{base:10}},derived:{hp:{max:{modifier:5}}}}
  })});
  expect(created.status).toBe(201);
  const id=created.body.data.id;
  expect(created.body.data.data.derived.hp).toMatchObject({
   current:15,max:{automatic:10,modifier:5,legacyPendingValue:null}
  });
  const cleared=await call(`/api/characters/${id}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({revision:1,patch:{data:{derived:{hp:{current:null}}}}})});
  expect(cleared.status).toBe(200);
  expect(cleared.body.data.data.derived.hp.current).toBeNull();
  const unrelated=await call(`/api/characters/${id}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({revision:2,patch:{name:"探索者・更新"}})});
  expect(unrelated.status).toBe(200);
  expect(unrelated.body.data.data.derived.hp.current).toBeNull();
 });
 it("migrates legacy character data on write and lets an explicit modifier replace an uncalculated legacy maximum",async()=>{
  const timestamp=new Date().toISOString();
  const legacyId=crypto.randomUUID();
  const estateId=crypto.randomUUID();
  const legacyData={
   abilities:{con:{base:10},siz:{base:10},pow:{base:12},int:{base:14},edu:{base:8}},
   derived:{
    hp:{current:6,max:{automatic:null,manualOverride:14}},
    mp:{current:5,max:{automatic:null,manualOverride:15}},
    san:{current:40,max:{automatic:null,manualOverride:70}},
    idea:{automatic:null,manualOverride:75},luck:{automatic:null,manualOverride:65},
    knowledge:{automatic:null,manualOverride:45}
   },
   realEstate:[{id:estateId,name:"自宅",value:"旧価格",memo:"既存メモ"}]
  };
  await env.DB.prepare(
   "INSERT INTO library_characters(id,owner_player_id,creator_player_id,name,status,tags_json,visibility,data_json,is_draft,revision,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)"
  ).bind(legacyId,playerId,playerId,"旧データ","alive","[]","everyone",JSON.stringify(legacyData),1,1,timestamp,timestamp).run();

  const fetched=await call("/api/characters/"+legacyId);
  expect(fetched.status).toBe(200);
  expect(fetched.body.data.data.derived.hp.max).toEqual({automatic:10,modifier:4,legacyPendingValue:null});
  expect(fetched.body.data.data.derived.san.max).toEqual({automatic:99,modifier:0,legacyPendingValue:null});
  expect(fetched.body.data.data.realEstate[0]).toMatchObject({
   id:estateId,address:"",memo:"既存メモ\n旧『価値』欄: 旧価格"
  });
  expect(fetched.body.data.data.derived.hp.current).toBe(6);

  const saved=await call("/api/characters/"+legacyId,{
   method:"PATCH",headers:{"content-type":"application/json"},
   body:JSON.stringify({revision:1,patch:{name:"旧データ・移行済み"}})
  });
  expect(saved.status).toBe(200);
  const stored=await env.DB.prepare("SELECT data_json FROM library_characters WHERE id=?").bind(legacyId).first<{data_json:string}>();
  const storedData=JSON.parse(stored!.data_json);
  expect(storedData.derived.hp.max).toEqual({automatic:10,modifier:4,legacyPendingValue:null});
  expect(storedData.realEstate[0]).toMatchObject({address:"",memo:"既存メモ\n旧『価値』欄: 旧価格"});
  expect(storedData.derived.hp.max).not.toHaveProperty("manualOverride");
  expect(storedData.realEstate[0]).not.toHaveProperty("value");

  const pendingId=crypto.randomUUID();
  const pendingData={derived:{hp:{current:null,max:{automatic:null,manualOverride:20}}}};
  await env.DB.prepare(
   "INSERT INTO library_characters(id,owner_player_id,creator_player_id,name,status,tags_json,visibility,data_json,is_draft,revision,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)"
  ).bind(pendingId,playerId,playerId,"未算出","alive","[]","everyone",JSON.stringify(pendingData),1,1,timestamp,timestamp).run();
  const pending=await call("/api/characters/"+pendingId);
  expect(pending.body.data.data.derived.hp.max).toEqual({automatic:null,modifier:0,legacyPendingValue:20});

  const edited=await call("/api/characters/"+pendingId,{
   method:"PATCH",headers:{"content-type":"application/json"},
   body:JSON.stringify({revision:1,patch:{data:{derived:{hp:{max:{modifier:2}}}}}})
  });
  expect(edited.status).toBe(200);
  expect(edited.body.data.data.derived.hp.max).toEqual({automatic:null,modifier:2,legacyPendingValue:null});
  const calculated=await call("/api/characters/"+pendingId,{
   method:"PATCH",headers:{"content-type":"application/json"},
   body:JSON.stringify({revision:2,patch:{data:{abilities:{con:{base:10},siz:{base:10}}}}})
  });
  expect(calculated.status).toBe(200);
  expect(calculated.body.data.data.derived.hp).toMatchObject({
   current:12,max:{automatic:10,modifier:2,legacyPendingValue:null}
  });
 });
 it("does not reduce current HP when a recalculated maximum becomes lower",async()=>{
  const created=await call("/api/characters",{
   method:"POST",headers:{"content-type":"application/json"},
   body:JSON.stringify({name:"現在値保持",data:{abilities:{con:{base:10},siz:{base:10}}}})
  });
  expect(created.status).toBe(201);
  expect(created.body.data.data.derived.hp.current).toBe(10);
  const updated=await call("/api/characters/"+created.body.data.id,{
   method:"PATCH",headers:{"content-type":"application/json"},
   body:JSON.stringify({revision:1,patch:{data:{abilities:{con:{base:2},siz:{base:2}}}}})
  });
  expect(updated.status).toBe(200);
  expect(updated.body.data.data.derived.hp).toMatchObject({
   current:10,max:{automatic:2,modifier:0,legacyPendingValue:null}
  });
 });
 it("allows negative modifiers but clamps effective derived values at zero",async()=>{
  const created=await call("/api/characters",{
   method:"POST",headers:{"content-type":"application/json"},
   body:JSON.stringify({
    name:"負の修整値",
    data:{abilities:{con:{base:10},siz:{base:10}},derived:{hp:{max:{modifier:-15}}}}
   })
  });
  expect(created.status).toBe(201);
  expect(created.body.data.data.derived.hp).toMatchObject({
   current:0,max:{automatic:10,modifier:-15,legacyPendingValue:null}
  });
 });
 it("keeps SAN maximum fixed and caps adjusted idea, luck, and knowledge at 99",async()=>{
  const created=await call("/api/characters",{
   method:"POST",headers:{"content-type":"application/json"},
   body:JSON.stringify({name:"上限検証",data:{
    abilities:{con:{base:10},siz:{base:10},pow:{base:20},int:{base:20},edu:{base:20}},
    skills:[{id:crypto.randomUUID(),key:"cthulhuMythos",name:"クトゥルフ神話",category:"knowledge",specialty:null,baseValue:0,occupationPoints:0,interestPoints:0,growthPoints:0,otherPoints:0,growthChecked:false,isCustom:false}],
    derived:{idea:{modifier:50},luck:{modifier:50},knowledge:{modifier:50},san:{max:{modifier:10}}}
   }})
  });
  expect(created.status).toBe(422);
  const valid=await call("/api/characters",{
   method:"POST",headers:{"content-type":"application/json"},
   body:JSON.stringify({name:"上限検証",data:{
    abilities:{con:{base:10},siz:{base:10},pow:{base:20},int:{base:20},edu:{base:20}},
    skills:[{id:crypto.randomUUID(),key:"cthulhuMythos",name:"クトゥルフ神話",category:"knowledge",specialty:null,baseValue:0,occupationPoints:0,interestPoints:0,growthPoints:0,otherPoints:0,growthChecked:false,isCustom:false}],
    derived:{idea:{modifier:50},luck:{modifier:50},knowledge:{modifier:50}}
   }})
  });
  expect(valid.status).toBe(201);
  expect(valid.body.data.data.derived.idea).toMatchObject({automatic:100,modifier:50});
  expect(Math.min(99,valid.body.data.data.derived.idea.automatic+valid.body.data.data.derived.idea.modifier)).toBe(99);
  expect(valid.body.data.data.derived.luck).toMatchObject({automatic:100,modifier:50});
  expect(valid.body.data.data.derived.knowledge).toMatchObject({automatic:99,modifier:50});
  expect(valid.body.data.data.derived.san.max).toEqual({automatic:99,modifier:0,legacyPendingValue:null});
 });
 it("rejects multi-line real-estate addresses",async()=>{
  const estate={id:crypto.randomUUID(),name:"家",address:"東京\n渋谷",memo:""};
  const response=await call("/api/characters",{
   method:"POST",headers:{"content-type":"application/json"},
   body:JSON.stringify({name:"住所検証",data:{realEstate:[estate]}})
  });
  expect(response.status).toBe(422);
 });
 it("uses canonical skill bases and signed base adjustments in derived SAN",async()=>{
  const mythos={id:crypto.randomUUID(),key:"cthulhuMythos",name:"偽の技能名",category:"combat",specialty:null,baseValue:999,baseValueAdjustment:10,occupationPoints:0,interestPoints:0,growthPoints:0,otherPoints:5,growthChecked:false,isCustom:false};
  const response=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"技能補正",data:{skills:[mythos]}})});
  expect(response.status).toBe(201);
  expect(response.body.data.data.skills[0]).toMatchObject({key:"cthulhuMythos",name:"クトゥルフ神話",category:"knowledge",baseValue:0,baseValueAdjustment:10});
  expect(response.body.data.data.derived.san.max.automatic).toBe(84);
 });
 it("rejects a non-integer base value adjustment",async()=>{
  const skill={id:crypto.randomUUID(),key:"spotHidden",name:"目星",category:"exploration",specialty:null,baseValue:25,baseValueAdjustment:1.5,occupationPoints:0,interestPoints:0,growthPoints:0,otherPoints:0,growthChecked:false,isCustom:false};
  const response=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"不正補正",data:{skills:[skill]}})});
  expect(response.status).toBe(422);
  expect(response.body.error.code).toBe("INVALID_SKILL_ADJUSTMENT");
 });
 it("does not allow the Cthulhu Mythos skill to be removed",async()=>{
  const skill={id:crypto.randomUUID(),key:"cthulhuMythos",name:"クトゥルフ神話",category:"knowledge",specialty:null,baseValue:0,baseValueAdjustment:0,occupationPoints:0,interestPoints:0,growthPoints:0,otherPoints:1,growthChecked:false,isCustom:false};
  const created=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"探索者",data:{skills:[skill]}})});
  expect(created.status).toBe(201);
  const id=created.body.data.id;
  const removed=await call(`/api/characters/${id}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({revision:1,patch:{data:{skills:[]}}})});
  expect(removed.status).toBe(422);
  expect(removed.body.error.code).toBe("CTHULHU_MYTHOS_SKILL_REQUIRED");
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
  const consumed=await worker.fetch(new Request(BASE+"/api/invites/consume",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token:new URLSearchParams(new URL(invite.body.data.url).hash.slice(1)).get("invite")!})}),env,{} as ExecutionContext);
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
 it("counts names by grapheme and applies the same trimmed 1-120 rule on POST and PATCH",async()=>{
  const family="👨‍👩‍👧‍👦";
  const tooLongPost=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:family.repeat(121)})});
  expect(tooLongPost.status).toBe(422);
  const created=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:`  ${family.repeat(120)}  `})});
  expect(created.status).toBe(201);
  expect(created.body.data.name).toBe(family.repeat(120));
  const id=created.body.data.id;
  const tooLongPatch=await call(`/api/characters/${id}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({revision:1,patch:{name:family.repeat(121)}})});
  expect(tooLongPatch.status).toBe(422);
  const trimmedPatch=await call(`/api/characters/${id}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({revision:1,patch:{name:"  更新後  "}})});
  expect(trimmedPatch.status).toBe(200);
  expect(trimmedPatch.body.data.name).toBe("更新後");
 });

 it("accepts only null or integer ages from 0 through 3000 on POST and PATCH",async()=>{
  for(const age of [3001,20.5,-1]){
   const invalid=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"探索者",data:{age}})});
   expect(invalid.status).toBe(422);
   expect(invalid.body.error.code).toBe("VALIDATION_ERROR");
  }
  const atZero=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"探索者",data:{age:0}})});
  expect(atZero.status).toBe(201);
  expect(atZero.body.data.data.age).toBe(0);
  const id=atZero.body.data.id;
  const atMax=await call(`/api/characters/${id}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({revision:1,patch:{data:{age:3000}}})});
  expect(atMax.status).toBe(200);
  expect(atMax.body.data.data.age).toBe(3000);
  for(const age of [3001,20.5,-1]){
   const invalid=await call(`/api/characters/${id}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({revision:2,patch:{data:{age}}})});
   expect(invalid.status).toBe(422);
   expect(invalid.body.error.code).toBe("VALIDATION_ERROR");
  }
  const backToZero=await call(`/api/characters/${id}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({revision:2,patch:{data:{age:0}}})});
  expect(backToZero.status).toBe(200);
  expect(backToZero.body.data.data.age).toBe(0);
  const atMaxPost=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"上限",data:{age:3000}})});
  expect(atMaxPost.status).toBe(201);
 });

 it("keeps legacy normalization readable when derived calculations overflow",()=>{
  const legacy=normalizeLegacyCharacterData({abilities:{pow:{base:Number.MAX_SAFE_INTEGER}}},"legacy-overflow");
  expect(legacy.abilities.pow.base).toBe(Number.MAX_SAFE_INTEGER);
  expect(legacy.derived.luck.automatic).toBeNull();
 });

 it("preserves numeric values above 999 across create, read and unrelated PATCH",async()=>{
  const overflow=await call("/api/characters",{
   method:"POST",headers:{"content-type":"application/json"},
   body:JSON.stringify({name:"探索者",data:{abilities:{pow:{base:Number.MAX_SAFE_INTEGER}}}})
  });
  expect(overflow.status).toBe(422);
  const temporaryId=crypto.randomUUID();
  const created=await call("/api/characters",{
   method:"POST",headers:{"content-type":"application/json"},
   body:JSON.stringify({
    name:"N".repeat(120),
    data:{
     age:3000,
     abilities:{
      str:{base:1000,increase:1000,temporaryChanges:[{id:temporaryId,label:"一時強化",amount:1000}]},
      con:{base:1000},pow:{base:1000},siz:{base:1000},int:{base:1000},edu:{base:1000}
     },
     derived:{hp:{max:{modifier:200}}},
     occupationPointsFormula:{type:"manual",value:120001}
    }
   })
  });
  expect(created.status).toBe(201);
  expect(created.body.data.name).toBe("N".repeat(120));
  expect(created.body.data.data).toMatchObject({
   age:3000,
   abilities:{str:{base:1000,increase:1000,temporaryChanges:[{id:temporaryId,amount:1000}]}},
   derived:{hp:{current:1200,max:{automatic:1000,modifier:200,legacyPendingValue:null}},mp:{current:1000},idea:{automatic:5000,modifier:0,legacyPendingValue:null},luck:{automatic:5000,modifier:0,legacyPendingValue:null},knowledge:{automatic:99,modifier:0,legacyPendingValue:null}},
   occupationPointsFormula:{type:"manual",value:120001}
  });
  const updated=await call(`/api/characters/${created.body.data.id}`,{
   method:"PATCH",headers:{"content-type":"application/json"},
   body:JSON.stringify({revision:1,patch:{name:"高数値を保持"}})
  });
  expect(updated.status).toBe(200);
  expect(updated.body.data.data).toMatchObject({
   abilities:{str:{base:1000,increase:1000,temporaryChanges:[{id:temporaryId,amount:1000}]}},
   derived:{hp:{current:1200,max:{automatic:1000,modifier:200,legacyPendingValue:null}},idea:{automatic:5000,modifier:0,legacyPendingValue:null},luck:{automatic:5000,modifier:0,legacyPendingValue:null}},
   occupationPointsFormula:{type:"manual",value:120001}
  });
 });

 it("rejects non-UUID client-generated array IDs",async()=>{
  const response=await call("/api/characters",{
   method:"POST",headers:{"content-type":"application/json"},
   body:JSON.stringify({name:"探索者",data:{skills:[{
    id:"skill-id",key:null,name:"自由技能",category:"knowledge",specialty:null,
    baseValue:0,occupationPoints:0,interestPoints:0,growthPoints:0,otherPoints:0,
    growthChecked:false,isCustom:true
   }]}})
  });
  expect(response.status).toBe(422);
  expect(response.body.error.code).toBe("INVALID_ITEM_ID");
 });

 it("rejects unknown keys inside weapon durability and ammunition pairs on create and patch",async()=>{
  const weapon={
   id:crypto.randomUUID(),name:"武器",skill:"拳銃",damage:"1D6",range:"10m",
   attacksPerRound:"1",durability:{current:5,max:10},ammunition:{current:6,max:12},
   malfunctionNumber:"100",memo:""
  };
  const invalidCreate=await call("/api/characters",{
   method:"POST",headers:{"content-type":"application/json"},
   body:JSON.stringify({name:"探索者",data:{weapons:[{
    ...weapon,durability:{...weapon.durability,unknownDurabilityFlag:true}
   }]}})
  });
  expect(invalidCreate.status).toBe(400);
  expect(invalidCreate.body.error.code).toBe("UNKNOWN_FIELD");

  const created=await call("/api/characters",{
   method:"POST",headers:{"content-type":"application/json"},
   body:JSON.stringify({name:"探索者",data:{weapons:[weapon]}})
  });
  expect(created.status).toBe(201);
  const invalidPatch=await call(`/api/characters/${created.body.data.id}`,{
   method:"PATCH",headers:{"content-type":"application/json"},
   body:JSON.stringify({revision:1,patch:{data:{weapons:[{
    ...weapon,ammunition:{...weapon.ammunition,unknownAmmoFlag:true}
   }]}}})
  });
  expect(invalidPatch.status).toBe(400);
  expect(invalidPatch.body.error.code).toBe("UNKNOWN_FIELD");
  const unchanged=await call(`/api/characters/${created.body.data.id}`);
  expect(unchanged.body.data.revision).toBe(1);
 });

 it("validates damage-bonus modifiers and clears the legacy override only on explicit modifier updates",async()=>{
  const timestamp=new Date().toISOString(),legacyId=crypto.randomUUID();
  const legacyData={abilities:{str:{base:13},siz:{base:12}},derived:{damageBonus:{automatic:"+1D4",manualOverride:"+2D6"}}};
  await env.DB.prepare("INSERT INTO library_characters(id,owner_player_id,creator_player_id,name,status,tags_json,visibility,data_json,is_draft,revision,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").bind(legacyId,playerId,playerId,"旧DB","alive","[]","everyone",JSON.stringify(legacyData),1,1,timestamp,timestamp).run();
  const legacy=await call(`/api/characters/${legacyId}`);
  expect(legacy.body.data.data.derived.damageBonus).toEqual({automatic:"+1D4",modifier:"",legacyOverride:"+2D6"});
  const unrelated=await call(`/api/characters/${legacyId}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({revision:1,patch:{name:"旧DB・更新"}})});
  expect(unrelated.body.data.data.derived.damageBonus.legacyOverride).toBe("+2D6");
  const changed=await call(`/api/characters/${legacyId}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({revision:2,patch:{data:{derived:{damageBonus:{modifier:"({STR}-10)/2"}}}}})});
  expect(changed.status).toBe(200);
  expect(changed.body.data.data.derived.damageBonus).toEqual({automatic:"+1D4",modifier:"({STR}-10)/2",legacyOverride:null});
  const invalid=await call(`/api/characters/${legacyId}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({revision:3,patch:{data:{derived:{damageBonus:{modifier:"2D6>=7"}}}}})});
  expect(invalid.status).toBe(422);
  expect(invalid.body.error.fields[0].path).toBe("derived.damageBonus.modifier");
  const spoof=await call(`/api/characters/${legacyId}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({revision:3,patch:{data:{derived:{damageBonus:{legacyOverride:"+9D6"}}}}})});
  expect(spoof.status).toBe(400);
 });


  it("stores imageColor as uppercase #RRGGBB, accepts null to clear, and initializes older records to null",async()=>{
   const created=await call("/api/characters",{
    method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({name:"色のある探索者",data:{imageColor:"#aBc123"}})
   });
   expect(created.status).toBe(201);
   expect(created.body.data.data.imageColor).toBe("#ABC123");
   const storedCreated=await env.DB.prepare("SELECT data_json FROM library_characters WHERE id=?").bind(created.body.data.id).first<{data_json:string}>();
   expect(JSON.parse(storedCreated!.data_json).imageColor).toBe("#ABC123");

   const changed=await call("/api/characters/"+created.body.data.id,{
    method:"PATCH",headers:{"content-type":"application/json"},
    body:JSON.stringify({revision:1,patch:{data:{imageColor:"#fF00aA"}}})
   });
   expect(changed.status).toBe(200);
   expect(changed.body.data.data.imageColor).toBe("#FF00AA");
   const storedChanged=await env.DB.prepare("SELECT data_json FROM library_characters WHERE id=?").bind(created.body.data.id).first<{data_json:string}>();
   expect(JSON.parse(storedChanged!.data_json).imageColor).toBe("#FF00AA");

   const cleared=await call("/api/characters/"+created.body.data.id,{
    method:"PATCH",headers:{"content-type":"application/json"},
    body:JSON.stringify({revision:2,patch:{data:{imageColor:null}}})
   });
   expect(cleared.status).toBe(200);
   expect(cleared.body.data.data.imageColor).toBeNull();

   const timestamp=new Date().toISOString(),legacyId=crypto.randomUUID();
   await env.DB.prepare(
    "INSERT INTO library_characters(id,owner_player_id,creator_player_id,name,status,tags_json,visibility,data_json,is_draft,revision,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)"
   ).bind(legacyId,playerId,playerId,"既存キャラ","alive","[]","everyone",JSON.stringify({occupation:"既存"}),1,1,timestamp,timestamp).run();
   const legacy=await call("/api/characters/"+legacyId);
   expect(legacy.status).toBe(200);
   expect(legacy.body.data.data.imageColor).toBeNull();
   const normalized=normalizeLegacyCharacterData({imageColor:"#a1B2c3"},"legacy-image-color");
   expect(normalized.imageColor).toBe("#A1B2C3");
   expect(normalizeLegacyCharacterData({imageColor:"red"},"legacy-invalid-image-color").imageColor).toBeNull();
  });

  it("rejects imageColor values that are not exactly #RRGGBB or null on POST and PATCH",async()=>{
   const invalidValues:unknown[]=["red","#12345","#1234567","#GGGGGG"," #123456","#123456\\n","#123456\\r\\n",123,{},false];
   for(const imageColor of invalidValues){
    const response=await call("/api/characters",{
     method:"POST",headers:{"content-type":"application/json"},
     body:JSON.stringify({name:"不正な色",data:{imageColor}})
    });
    expect(response.status,String(imageColor)).toBe(400);
    expect(response.body.error.code).toBe("INVALID_INPUT");
   }

   const created=await call("/api/characters",{
    method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({name:"PATCH検証"})
   });
   expect(created.status).toBe(201);
   for(const imageColor of invalidValues){
    const response=await call("/api/characters/"+created.body.data.id,{
     method:"PATCH",headers:{"content-type":"application/json"},
     body:JSON.stringify({revision:1,patch:{data:{imageColor}}})
    });
    expect(response.status,String(imageColor)).toBe(400);
    expect(response.body.error.code).toBe("INVALID_INPUT");
   }
   const unchanged=await call("/api/characters/"+created.body.data.id);
   expect(unchanged.body.data.revision).toBe(1);
   expect(unchanged.body.data.data.imageColor).toBeNull();
  });

  it("does not allow imageColor to be hidden through hiddenFields",async()=>{
   const response=await call("/api/characters",{
    method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({name:"表示設定",data:{displaySettings:{hiddenFields:["imageColor"]}}})
   });
   expect(response.status).toBe(422);
   expect(response.body.error.code).toBe("VALIDATION_ERROR");
  });

 it("stores a per-character native language label independently of the native-language skill",async()=>{
  const created=await call("/api/characters",{
   method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"母国語既定"})
  });
  expect(created.status).toBe(201);
  expect(created.body.data.data.nativeLanguageName).toBe("日本語");

  const changed=await call(`/api/characters/${created.body.data.id}`,{
   method:"PATCH",headers:{"content-type":"application/json"},
   body:JSON.stringify({revision:1,patch:{data:{nativeLanguageName:"アイヌ語"}}})
  });
  expect(changed.status).toBe(200);
  expect(changed.body.data.data.nativeLanguageName).toBe("アイヌ語");
  expect(changed.body.data.data.skills).toEqual([]);

  for(const invalidName of ["", "   ", "あ".repeat(65)]){
   const invalid=await call(`/api/characters/${created.body.data.id}`,{
    method:"PATCH",headers:{"content-type":"application/json"},
    body:JSON.stringify({revision:2,patch:{data:{nativeLanguageName:invalidName}}})
   });
   expect(invalid.status).toBe(422);
   expect(invalid.body.error.fields?.[0]?.path??invalid.body.error.message).toBeTruthy();
  }

  const legacy=normalizeLegacyCharacterData({skills:[{
   id:crypto.randomUUID(),key:"nativeLanguage",name:"母国語",category:"social",specialty:"英語",
   baseValue:85,baseValueAdjustment:0,occupationPoints:0,interestPoints:10,growthPoints:0,otherPoints:0,
   growthChecked:false,isCustom:false
  }]},"legacy-native-language");
  expect(legacy.nativeLanguageName).toBe("英語");
  expect(legacy.skills).toHaveLength(1);
  expect(legacy.skills[0]).toMatchObject({key:"nativeLanguage",specialty:null,name:"母国語"});
  expect(normalizeLegacyCharacterData({},"legacy-native-language-default").nativeLanguageName).toBe("日本語");
 });

 it("records last_used_at on successful saves without adding a revision for a no-op save",async()=>{
  const created=await call("/api/characters",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({name:"最終使用日時"})});
  expect(created.status).toBe(201);
  const id=created.body.data.id;
  expect(created.body.data.lastUsedAt).toBeTruthy();
  expect(created.body.data.lastUsedAt).toBe(created.body.data.createdAt);

  const original=await call("/api/characters/"+id);
  const noOp=await call("/api/characters/"+id,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({revision:1,patch:{name:"最終使用日時"}})});
  expect(noOp.status).toBe(200);
  expect(noOp.body.data.revision).toBe(1);
  expect(noOp.body.data.updatedAt).toBe(original.body.data.updatedAt);
  expect(noOp.body.data.lastUsedAt).toBeTruthy();
  expect(noOp.body.data.lastUsedAt).not.toBe(original.body.data.lastUsedAt);

  const changed=await call("/api/characters/"+id,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({revision:1,patch:{name:"保存後"}})});
  expect(changed.status).toBe(200);
  expect(changed.body.data.revision).toBe(2);
  expect(changed.body.data.lastUsedAt).toBe(changed.body.data.updatedAt);

  const forged=await call("/api/characters/"+id,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({revision:2,patch:{lastUsedAt:"2000-01-01T00:00:00.000Z"}})});
  expect(forged.status).toBe(400);
  expect(forged.body.error.code).toBe("UNKNOWN_FIELD");
  const current=await call("/api/characters/"+id);
  expect(current.body.data.lastUsedAt).toBe(changed.body.data.lastUsedAt);

  const failed=await call("/api/characters/"+id,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({revision:1,patch:{name:"古い保存"}})});
  expect(failed.status).toBe(409);
  expect((await call("/api/characters/"+id)).body.data.lastUsedAt).toBe(changed.body.data.lastUsedAt);
 });

});
