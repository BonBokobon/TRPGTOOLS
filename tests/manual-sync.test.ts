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
