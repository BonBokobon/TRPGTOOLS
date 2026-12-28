import { changeRows } from "../src/ui/board/manual-sync";
import { describe, expect, it } from "vitest";
import type { BoardCharacterSnapshot } from "../src/shared/models";
import { copySyncCategories, previewSync } from "../src/worker/manual-sync";

function snapshot():BoardCharacterSnapshot{
 const n=()=>({automatic:10,modifier:0,legacyPendingValue:null});
 const r=()=>({current:10,max:n()});
 return {abilities:{} as BoardCharacterSnapshot["abilities"],derived:{hp:r(),mp:r(),san:r(),idea:n(),luck:n(),knowledge:n(),
  damageBonus:{automatic:"",modifier:"",legacyOverride:null}},skills:[],nativeLanguageName:"日本語",
  inventory:[],weapons:[],scars:[],insanityRecords:[],status:"alive"};
}
describe("manual synchronization",()=>{
 it("detects both-side changes and keeps direction and overwritten values",()=>{
  const base=snapshot(),board=snapshot(),library=snapshot();
  board.derived.hp.current=3;library.derived.hp.current=7;
  board.status="missing";
  const preview=previewSync(base,board,library,3,5,"to-library");
  expect(preview).toMatchObject({sourceRevision:3,targetRevision:5,categories:{
   currentValues:{bothChanged:true,boardChanged:true,libraryChanged:true,before:{hp:7},after:{hp:3}},
   status:{bothChanged:false,boardChanged:true,libraryChanged:false}}});
 });
 it("advances only selected baseline categories",()=>{
  const base=snapshot(),board=snapshot(),library=snapshot();
  board.derived.hp.current=2;board.status="dead";
  const next=copySyncCategories(library,board,["currentValues"]);
  const baseline=copySyncCategories(base,board,["currentValues"]);
  const preview=previewSync(baseline,board,next,2,2,"to-library");
  expect(preview.categories.currentValues.changed).toBe(false);
  expect(preview.categories.status).toMatchObject({changed:true,boardChanged:true,libraryChanged:false});
  expect(base.derived.hp.current).toBe(10);
 });
});

it("keeps weapon maxima local and previews complete added and removed rows",()=>{
 const base=snapshot(),board=snapshot(),library=snapshot();
 const gun={id:"a",name:"拳銃",memo:"予備",skill:"",damage:"",range:"",attacksPerRound:"",malfunctionNumber:"",
  ammunition:{current:4,max:6},durability:{current:3,max:8}};
 board.weapons=[gun];
 library.weapons=[{...gun,ammunition:{current:4,max:9},durability:{current:3,max:10}}];
 const diff=()=>previewSync(base,board,library,1,1,"to-library").categories.inventory;
 expect(diff()).toMatchObject({changed:false,bothChanged:false});
 gun.ammunition.current=1;
 gun.durability.current=2;
 expect(copySyncCategories(library,board,["inventory"]).weapons[0]).toMatchObject({
  ammunition:{current:1,max:9},durability:{current:2,max:10}});
 library.weapons[0].id="b";
 expect(diff().weaponChanges).toEqual({added:[gun],removed:library.weapons});
});

it("同名の武器を入れ替えたときも、消えるメモと最大値を確認できる", () => {
  const board=snapshot(), library=snapshot();
  const gun={id:"a",name:"拳銃",memo:"予備",skill:"",damage:"",range:"",attacksPerRound:"",malfunctionNumber:"",
    ammunition:{current:4,max:6},durability:{current:3,max:8}};
  board.weapons=[gun];
  library.weapons=[{...gun,id:"b",memo:"形見",ammunition:{current:2,max:9}}];
  const review={boardCharacterId:"bc",direction:"to-board" as const,boardRevision:1,libraryRevision:2,
    preview:previewSync(snapshot(),board,library,1,2,"to-board")};
  const rows=changeRows(review,"inventory");
  expect(rows).toContainEqual({label:"武器 1 拳銃",before:"あり",after:"削除"});
  expect(rows).toContainEqual({label:"武器 1 拳銃 メモ",before:"予備",after:"—"});
  expect(rows).toContainEqual({label:"武器 1 拳銃 装弾数 最大",before:"6",after:"—"});
  expect(rows).toContainEqual({label:"武器 1 拳銃 メモ",before:"—",after:"形見"});
  expect(changeRows(review,"skills")).toEqual([]);
});

it("状態と技能分類は画面の表記を使い、未知の項目も内部名を出さずに値を残す",()=>{
  const preview=previewSync(snapshot(),snapshot(),snapshot(),1,2,"to-library");
  const review={boardCharacterId:"bc",direction:"to-library" as const,boardRevision:1,libraryRevision:2,preview};
  preview.categories.status.before={status:"alive",newField:1};
  preview.categories.status.after={status:"missing",newField:3,constructor:4};
  expect(changeRows(review,"status")).toEqual([
    {label:"状態",before:"生存",after:"行方不明"},
    {label:"その他の項目 1",before:"1",after:"3"},
    {label:"その他の項目 2",before:"—",after:"4"},
  ]);
  preview.categories.skills.before={skills:[{id:"a",name:"技能A",category:"combat",memo:"alive"}]};
  preview.categories.skills.after={skills:[{id:"a",name:"技能A",category:"action",memo:"missing"}]};
  expect(changeRows(review,"skills")).toEqual([
    {label:"技能 1 技能A 分類",before:"戦闘技能",after:"行動技能"},
    {label:"技能 1 技能A メモ",before:"alive",after:"missing"},
  ]);
});

it("現在値の分類は「補正値」「最大値増減」の呼び名で出す（キャラクター管理画面の編集欄と同じ。夏目さんの指定）",()=>{
  const board=snapshot(),library=snapshot();
  board.derived.hp.max.modifier=2;
  board.derived.mp.max.modifier=-1;
  board.derived.idea.modifier=5;
  const review={boardCharacterId:"bc",direction:"to-library" as const,boardRevision:1,libraryRevision:2,
    preview:previewSync(snapshot(),board,library,1,2,"to-library")};
  expect(changeRows(review,"currentValues")).toEqual([
    {label:"HP 最大値増減",before:"0",after:"2"},
    {label:"MP 最大値増減",before:"0",after:"-1"},
    {label:"アイデア 補正値",before:"0",after:"5"},
  ]);
});

it("技能を1つ消すと「削除」の1行だけになり、繰り上がりでは並び順の行を出さない（見直し5-1・5-3）",()=>{
  const preview=previewSync(snapshot(),snapshot(),snapshot(),1,2,"to-board");
  const review={boardCharacterId:"bc",direction:"to-board" as const,boardRevision:1,libraryRevision:2,preview};
  const sk=(id:string,name:string,key:string|null)=>({id,key,name,category:"exploration",specialty:null,baseValue:25,baseValueAdjustment:0,
    occupationPoints:0,interestPoints:0,growthPoints:0,otherPoints:0,growthChecked:false,isCustom:false});
  const a=sk("a","聞き耳","listen"),b=sk("b","図書館","libraryUse"),c=sk("c","目星","spotHidden");
  preview.categories.skills.before={skills:[a,b,c]};
  preview.categories.skills.after={skills:[a,c]};
  expect(changeRows(review,"skills")).toEqual([{label:"技能 2 図書館",before:"あり",after:"削除"}]);
  preview.categories.skills.after={skills:[c,a,{...sk("d","独自",null),isCustom:true,specialty:""}]};
  expect(changeRows(review,"skills")).toEqual([
    {label:"技能 2 図書館",before:"あり",after:"削除"},
    {label:"技能 3 独自",before:"—",after:"追加"},
    {label:"技能 並び順",before:"—",after:"変わります"},
  ]);
  preview.categories.skills.after={skills:[a,b,{...c,key:null,specialty:"",growthChecked:true}]};
  expect(changeRows(review,"skills")).toEqual([
    {label:"技能 3 目星 標準技能",before:"目星",after:"—"},
    {label:"技能 3 目星 成長チェック",before:"なし",after:"あり"},
  ]);
});
