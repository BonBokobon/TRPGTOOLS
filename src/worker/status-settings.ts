import type { BoardCharacterStatusSettings as Settings, BuiltinStatusId, CoC6Derived } from "../shared/models";
import { calculateDerivedEffective } from "../shared/derived-values";
import { validResourceCurrent } from "../shared/resource-current";
import { isRecord } from "./room-protocol";

const builtin: BuiltinStatusId[] = ["hp","mp","san"];
export function defaultSettings(): Settings {
  return {maxOverrides:{},additionalStatuses:[],displayedStatusIds:[...builtin]};
}

// Use normalized Library values only on first entry or ordinary re-entry.
export function entrySettings(derived: Pick<CoC6Derived, BuiltinStatusId>): Settings {
  const settings = defaultSettings();
  for (const key of builtin) {
    const { current, max } = derived[key];
    if (current === null || !validResourceCurrent(current) || current <= 0) continue;
    if (current !== calculateDerivedEffective(max.automatic, max.modifier)) {
      settings.maxOverrides[key] = current;
    }
  }
  return settings;
}

const only = (value:Record<string,unknown>, keys:string[]) =>
  Object.keys(value).length > 0 && Object.keys(value).every(k=>keys.includes(k));
const validMax = (v:unknown):v is number|null => v===null || (validResourceCurrent(v) && v>0);
function validLabel(v:unknown):v is string {
  return typeof v==="string" && v.trim().length>0 && Array.from(v.trim()).length<=20 &&
    !["HP","MP","SAN"].includes(v.trim());
}

export function applySettings(before:Settings, patch:unknown):Settings|null {
  if(!isRecord(patch)||!only(patch,["currentValues","maxOverrides","additionalStatuses","displayedStatusIds"]))return null;
  if("currentValues" in patch && (!isRecord(patch.currentValues)||!only(patch.currentValues,builtin)))return null;
  const next=structuredClone(before);
  if("maxOverrides" in patch){
    const overrides=patch.maxOverrides;
    if(!isRecord(overrides)||!only(overrides,builtin))return null;
    for(const key of builtin){
      if(!(key in overrides))continue;
      const value=overrides[key];
      if(!validMax(value))return null;
      if(value===null)delete next.maxOverrides[key];
      else next.maxOverrides[key]=value;
    }
  }
  const existing=new Set<string>([...builtin,...before.additionalStatuses.map(s=>s.id)]);
  const touched=new Set<string>();
  const added:string[]=[];
  if("additionalStatuses" in patch){
    const ops=patch.additionalStatuses;
    if(!Array.isArray(ops)||!ops.length||ops.length>10)return null;
    for(const op of ops){
      if(!isRecord(op))return null;
      if(op.op==="add"){
        if(!only(op,["op","label","currentValue","maxValue"])||!validLabel(op.label)||
          !validResourceCurrent(op.currentValue)||op.currentValue===null||!validMax(op.maxValue))return null;
        const id=crypto.randomUUID();
        next.additionalStatuses.push({id,label:op.label.trim(),currentValue:op.currentValue,maxValue:op.maxValue});
        added.push(id);
        continue;
      }
      const id=op.id;
      if(typeof id!=="string"||!existing.has(id)||touched.has(id))return null;
      touched.add(id);
      const item=next.additionalStatuses.find(s=>s.id===id);
      if(!item)return null;
      if(op.op==="remove"&&only(op,["op","id"])){
        next.additionalStatuses=next.additionalStatuses.filter(s=>s.id!==id);
        next.displayedStatusIds=next.displayedStatusIds.filter(x=>x!==id);
        continue;
      }
      if(op.op!=="update"||!only(op,["op","id","label","currentValue","maxValue"])||Object.keys(op).length<3)return null;
      if("label" in op){
        if(!validLabel(op.label))return null;
        item.label=op.label.trim();
      }
      if("currentValue" in op){
        if(!validResourceCurrent(op.currentValue)||op.currentValue===null)return null;
        item.currentValue=op.currentValue;
      }
      if("maxValue" in op){
        if(!validMax(op.maxValue))return null;
        item.maxValue=op.maxValue;
      }
    }
  }
  const items=next.additionalStatuses;
  if(items.length>5||new Set(items.map(s=>s.label)).size!==items.length)return null;
  if("displayedStatusIds" in patch){
    const ids=patch.displayedStatusIds;
    const remaining=new Set<string>([...builtin,...items.map(s=>s.id)]);
    if(!Array.isArray(ids)||ids.length>8||new Set(ids).size!==ids.length||
      ids.some(id=>!existing.has(id)||!remaining.has(id)))return null;
    next.displayedStatusIds=[...ids];
  }else{
    for(const id of added)if(next.displayedStatusIds.length<8)next.displayedStatusIds.push(id);
  }
  return next;
}
