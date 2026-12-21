import { expect, it } from "vitest";
import { applySettings,defaultSettings,entrySettings } from "../src/worker/status-settings";

const add=(label:string)=>({op:"add",label,currentValue:-1_000_000_000,maxValue:null});
it("validates final labels, bounds, count and display order",()=>{
 const initial=defaultSettings();
 const next=applySettings(initial,{additionalStatuses:[" hp ","ＨＰ","A","a","🎲".repeat(20)].map(add),maxOverrides:{hp:1,mp:1e9}})!;
 expect(next.displayedStatusIds).toHaveLength(8);
 expect(next.additionalStatuses[0].label).toBe("hp");
 expect(initial.additionalStatuses).toHaveLength(0);
 const id=next.additionalStatuses[0].id;
 const remove={op:"remove",id};
 const update={op:"update",id,currentValue:1e9};
 for(const patch of [
  {},{maxOverrides:{hp:0}},{maxOverrides:{san:1e9+1}},{currentValues:{}},
  {additionalStatuses:[add("six")]},{additionalStatuses:[remove,update]},
  {additionalStatuses:[remove],displayedStatusIds:[id]},{displayedStatusIds:["hp","hp"]},
  {displayedStatusIds:["missing"]},{additionalStatuses:[{...update,currentValue:null}]},
  {additionalStatuses:[{...update,currentValue:1.5}]},{additionalStatuses:[{...update,maxValue:0}]}
 ])expect(applySettings(next,patch)).toBeNull();
 for(const label of [" ","HP"," MP","SAN","A","🎲".repeat(21)])
  expect(applySettings(next,{additionalStatuses:[{...update,label}]})).toBeNull();
 const reset=applySettings(next,{additionalStatuses:[remove],maxOverrides:{hp:null},displayedStatusIds:["san","mp"]})!;
 expect(reset.maxOverrides).toEqual({mp:1e9});
 expect(reset.displayedStatusIds).toEqual(["san","mp"]);
 expect(applySettings(next,{additionalStatuses:[remove]})!.displayedStatusIds).not.toContain(id);
});

it("uses only valid positive entry currents that differ from effective maxima",()=>{
  const resource=(current:number|null)=>({current,max:{automatic:10,modifier:2,legacyPendingValue:null}});
  const settings=(hp:number|null,mp:number|null,san:number|null)=>entrySettings({
    hp:resource(hp),mp:resource(mp),san:resource(san),
  });
  expect(settings(null,0,-1)).toEqual(defaultSettings());
  expect(settings(12,1.5,1_000_000_001)).toEqual(defaultSettings());
  expect(settings(1,1_000_000_000,10).maxOverrides).toEqual({hp:1,mp:1_000_000_000,san:10});
});
