import type { BoardCharacterSnapshot, LibraryCharacterData, CharacterStatus, SyncCategory, SyncPreview } from "../shared/models";

export const syncCategories:SyncCategory[]=["currentValues","skills","inventory","status"];
const clone=<T>(value:T):T=>structuredClone(value);
export function librarySnapshot(data:LibraryCharacterData,status:CharacterStatus):BoardCharacterSnapshot{
 return {abilities:clone(data.abilities),derived:clone(data.derived),skills:clone(data.skills),
  nativeLanguageName:data.nativeLanguageName,inventory:clone(data.inventory),weapons:clone(data.weapons),
  scars:clone(data.scars),insanityRecords:clone(data.insanityRecords),status};
}
function numbers(s:BoardCharacterSnapshot){
 const d=s.derived;
 const modifier=(v:typeof d.idea)=>({modifier:v.modifier,legacyPendingValue:v.legacyPendingValue});
 return {hp:d.hp.current,mp:d.mp.current,san:d.san.current,
  hpMax:modifier(d.hp.max),mpMax:modifier(d.mp.max),idea:modifier(d.idea),luck:modifier(d.luck),
  knowledge:modifier(d.knowledge),damageBonus:{modifier:d.damageBonus.modifier,legacyOverride:d.damageBonus.legacyOverride}};
}
export function syncValue(s:BoardCharacterSnapshot,category:SyncCategory):unknown{
 switch(category){
  case "currentValues":return numbers(s);
  case "skills":return {skills:s.skills,nativeLanguageName:s.nativeLanguageName};
  case "inventory":return {inventory:s.inventory,weapons:s.weapons.map(w=>({id:w.id,ammunition:w.ammunition.current,durability:w.durability.current}))};
  case "status":return {status:s.status,scars:s.scars,insanityRecords:s.insanityRecords};
 }
}
function stable(v:unknown):string{
 if(Array.isArray(v))return "["+v.map(stable).join(",")+"]";
 if(v&&typeof v==="object")return "{"+Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>JSON.stringify(k)+":"+stable(x)).join(",")+"}";
 return JSON.stringify(v)??"null";
}
const equal=(a:unknown,b:unknown)=>stable(a)===stable(b);
export interface SyncDifference {
 weaponChanges?:{added:BoardCharacterSnapshot["weapons"];removed:BoardCharacterSnapshot["weapons"]};
 baseline:unknown; board:unknown; library:unknown; changed:boolean;
 boardChanged:boolean; libraryChanged:boolean; bothChanged:boolean;
}
export interface ManualSyncPreview extends SyncPreview {
 categories:Record<SyncCategory,SyncDifference & {before:unknown;after:unknown}>;
}
export function previewSync(baseline:BoardCharacterSnapshot,board:BoardCharacterSnapshot,library:BoardCharacterSnapshot,
 boardRevision:number,libraryRevision:number,direction:"to-board"|"to-library"):ManualSyncPreview{
 const categories={} as ManualSyncPreview["categories"];
 for(const key of syncCategories){
  const base=syncValue(baseline,key),b=syncValue(board,key),l=syncValue(library,key);
  const boardChanged=!equal(base,b),libraryChanged=!equal(base,l);
  categories[key]={baseline:base,board:b,library:l,changed:!equal(b,l),boardChanged,libraryChanged,
   bothChanged:boardChanged&&libraryChanged&&!equal(b,l),before:direction==="to-board"?b:l,after:direction==="to-board"?l:b};
 }
 const [from,to]=direction==="to-board"?[library,board]:[board,library];
 const missing=(a:BoardCharacterSnapshot,b:BoardCharacterSnapshot)=>{
  const ids=new Set(b.weapons.map(w=>w.id));
  return a.weapons.filter(w=>!ids.has(w.id));
 };
 categories.inventory.weaponChanges={added:missing(from,to),removed:missing(to,from)};
 return {sourceRevision:direction==="to-board"?libraryRevision:boardRevision,
  targetRevision:direction==="to-board"?boardRevision:libraryRevision,categories};
}
export function copySyncCategories(target:BoardCharacterSnapshot,source:BoardCharacterSnapshot,keys:SyncCategory[]):BoardCharacterSnapshot{
 const out=clone(target);
 for(const key of keys){
  if(key==="currentValues"){
   for(const k of ["hp","mp","san"] as const)out.derived[k].current=source.derived[k].current;
   for(const k of ["hp","mp"] as const)Object.assign(out.derived[k].max,{modifier:source.derived[k].max.modifier,legacyPendingValue:source.derived[k].max.legacyPendingValue});
   for(const k of ["idea","luck","knowledge"] as const)Object.assign(out.derived[k],{modifier:source.derived[k].modifier,legacyPendingValue:source.derived[k].legacyPendingValue});
   Object.assign(out.derived.damageBonus,{modifier:source.derived.damageBonus.modifier,legacyOverride:source.derived.damageBonus.legacyOverride});
  }else if(key==="skills"){out.skills=clone(source.skills);out.nativeLanguageName=source.nativeLanguageName;}
  else if(key==="inventory"){
   out.inventory=clone(source.inventory);
   // Weapon rows retain the destination's descriptive fields where possible.
   out.weapons=source.weapons.map(w=>{
    const existing=out.weapons.find(x=>x.id===w.id);
    if(!existing)return clone(w);
    existing.ammunition.current=w.ammunition.current;
    existing.durability.current=w.durability.current;
    return existing;
   });
  }else{out.status=source.status;out.scars=clone(source.scars);out.insanityRecords=clone(source.insanityRecords);}
 }
 return out;
}

// Old or damaged rows must not prevent the room snapshot from loading.
export function isSyncSnapshot(value:unknown):value is BoardCharacterSnapshot{
 if(!value||typeof value!=="object")return false;
 const s=value as BoardCharacterSnapshot,d=s.derived;
 return !!d&&["hp","mp","san"].every(k=>!!d[k as "hp"|"mp"|"san"]?.max)&&
  ["idea","luck","knowledge","damageBonus"].every(k=>!!d[k as "idea"|"luck"|"knowledge"|"damageBonus"])&&
  Array.isArray(s.skills)&&Array.isArray(s.inventory)&&Array.isArray(s.weapons)&&Array.isArray(s.scars)&&Array.isArray(s.insanityRecords);
}
