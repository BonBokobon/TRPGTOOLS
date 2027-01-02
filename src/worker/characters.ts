import { publicSheet, sheetVisibility, storedVisibility } from "../shared/spoiler";
import { imageForm, insertImage, prepareImage, putImage, type PreparedImage } from "./assets";
import { CHARACTER_CHANGE_PATH } from "./room-protocol";
import { validResourceCurrent } from "../shared/resource-current";
import { librarySnapshot, syncCategories, syncValue } from "./manual-sync";
import type {
  AbilityKey, AbilityScores, CharacterFieldKey, CharacterStatus, CharacterTemplate, CoC6Derived, LibraryCharacter,
  LibraryCharacterData, OccupationPointsFormula, Skill, SkillCategory
} from "../shared/models";
import { calculateDerivedEffective, calculateKnowledgeAutomatic } from "../shared/derived-values";
import { isValidDamageBonusModifier } from "../shared/damage-bonus";
import { STANDARD_SKILL_BY_KEY, STANDARD_SKILL_BY_NAME, normalizeSkillName, skillCurrentValue, standardSkillBaseValue } from "../shared/skills";
import { authenticate, authenticateRoom, type Env } from "./auth";

type Row = {
  id:string; owner_player_id:string; creator_player_id:string; name:string; status:CharacterStatus;
  tags_json:string; template_json:string; spoiler_guard:number; visibility:"everyone"|"creator"; data_json:string; is_draft:number;
  revision:number; created_at:string; updated_at:string; last_used_at:string|null;
};
const columns = "id,owner_player_id,creator_player_id,name,status,tags_json,template_json,visibility,spoiler_guard,data_json,is_draft,revision,created_at,updated_at,last_used_at";
const ok = <T>(data:T,status=200,meta?:unknown) => Response.json({ok:true,data,...(meta?{meta}:{})},{status});
const fail = (status:number,code:string,message:string,fields?:unknown) =>
  Response.json({ok:false,error:{code,message,...(fields?{fields}:{})}},{status});
const now=()=>new Date().toISOString();
const uniqueTimestamp=()=>new Date().toISOString().replace(/\.(\d{3})Z$/u,(_match,ms:string)=>{
 const suffix=String(Number.parseInt(crypto.randomUUID().replace(/-/g,"").slice(0,8),16)%1_000_000_000).padStart(9,"0");
 return `.${ms}${suffix}Z`;
});
const own=(o:object,k:string)=>Object.prototype.hasOwnProperty.call(o,k);
const isObject=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const imageColorPattern=/^#[0-9a-f]{6}$/i;
function isValidImageColor(value:unknown):value is string{
 return typeof value==="string"&&value.length===7&&imageColorPattern.test(value);
}
function canonicalImageColor(value:unknown):string|null{
 return isValidImageColor(value)?value.toUpperCase():null;
}
function hasInvalidImageColorInput(data:unknown):boolean{
 return isObject(data)&&own(data,"imageColor")&&data.imageColor!==null&&!isValidImageColor(data.imageColor);
}
const idPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const nameSegmenter=new Intl.Segmenter("ja",{granularity:"grapheme"});
function normalizedCharacterName(value:unknown):string|null{
 if(typeof value!=="string")return null;
 const name=value.trim();
 return name&&Array.from(nameSegmenter.segment(name)).length<=120?name:null;
}
function normalizedNativeLanguageName(value:unknown):string|null{
 if(typeof value!=="string")return null;
 const name=value.trim();
 return name&&Array.from(name).length<=64?name:null;
}
const abilityKeys:AbilityKey[]=["str","con","pow","dex","app","siz","int","edu"];
const fieldKeys:CharacterFieldKey[]=["furigana","occupation","age","gender","height","weight","origin","hairColor","eyeColor","skinColor","birthday","personality","abilities","derived","skills","inventory","weapons","assets","income","cash","realEstate","appearance","familyAndFriends","backstory","spells","mythosEncounters","mythosItems","scars","insanityRecords","memo"];
const alwaysVisible:CharacterFieldKey[]=["occupation","abilities","derived","skills"];
const defaults=():LibraryCharacterData=>{
 const abilities={} as AbilityScores;
 for(const key of abilityKeys)abilities[key]={base:null,increase:0,temporaryChanges:[]};
 const number=()=>({automatic:null,modifier:0,legacyPendingValue:null});
 const resource=()=>({current:null,max:number()});
 const derived:CoC6Derived={hp:resource(),mp:resource(),san:resource(),idea:number(),luck:number(),knowledge:number(),damageBonus:{automatic:"",modifier:"",legacyOverride:null}};
 return {
  furigana:"",occupation:"",age:null,gender:"",height:"",weight:"",origin:"",hairColor:"",eyeColor:"",skinColor:"",birthday:null,personality:"",
  abilities,derived,skills:[],nativeLanguageName:"日本語",occupationPointsFormula:{type:"edu20"},inventory:[],weapons:[],
  assets:"",income:"",cash:"",realEstate:[],appearance:"",familyAndFriends:"",backstory:"",spells:[],mythosEncounters:[],
  mythosItems:[],scars:[],insanityRecords:[],freeFields:[],displaySettings:{hiddenFields:[],hiddenFreeFieldIds:[]},memo:"",portraitAssetId:null,imageColor:null
 };
};
function numeric(v:unknown,min=0,max=Number.MAX_SAFE_INTEGER):v is number{return typeof v==="number"&&Number.isFinite(v)&&v>=min&&v<=max;}
function currentValue(s:Skill):number{return skillCurrentValue(s);}
function damageBonus(total:number):string{
 if(total<2)throw new Error("DB_RANGE");
 if(total<=12)return "-1D6";if(total<=16)return "-1D4";if(total<=24)return "0";
 if(total<=32)return "+1D4";if(total<=40)return "+1D6";if(total<=56)return "+2D6";
 if(total<=72)return "+3D6";if(total<=88)return "+4D6";
 return `+${5+Math.floor((total-89)/16)}D6`;
}
function effective(v:LibraryCharacterData["abilities"][AbilityKey]):number|null{
 return v.base===null?null:v.base+v.increase+v.temporaryChanges.reduce((n,x)=>n+x.amount,0);
}
function effectiveDerivedNumber(value:LibraryCharacterData["derived"]["hp"]["max"],capAt99=false):number|null{
 return calculateDerivedEffective(value.automatic,value.modifier,capAt99);
}
function setDerivedNumber(target:LibraryCharacterData["derived"]["hp"]["max"],automatic:number|null,capAt99=false):number|null{
 target.automatic=automatic;
 if(target.legacyPendingValue!==null&&automatic!==null){
  target.modifier=target.legacyPendingValue-automatic;
  target.legacyPendingValue=null;
 }
 return effectiveDerivedNumber(target,capAt99);
}
function setFixedDerivedNumber(target:LibraryCharacterData["derived"]["hp"]["max"],automatic:number|null):number|null{
 target.automatic=automatic;
 target.modifier=0;
 target.legacyPendingValue=null;
 return automatic===null?null:Math.max(0,automatic);
}
function recompute(data:LibraryCharacterData,previous?:LibraryCharacterData):void{
 const a=data.abilities, e=(k:AbilityKey)=>effective(a[k]);
 const str=e("str"),con=e("con"),pow=e("pow"),siz=e("siz"),int=e("int"),edu=e("edu");
 const mythos=data.skills.find(s=>s.key==="cthulhuMythos");
 const maxHp=con===null||siz===null?null:Math.ceil((con+siz)/2);
 const maxMp=pow;
 const maxSan=Math.max(0,99-(mythos?currentValue(mythos):0));
 const effectiveValues=abilityKeys.map(key=>effective(a[key]));
 const calculatedValues=[
  ...effectiveValues,str===null||siz===null?null:str+siz,
  maxHp,maxMp,maxSan,int===null?null:int*5,pow===null?null:pow*5,
  edu===null?null:Math.min(edu*5,99)
 ];
 if(calculatedValues.some(value=>value!==null&&(!Number.isFinite(value)||Math.abs(value)>Number.MAX_SAFE_INTEGER)))
  throw new Error("CALCULATED_VALUE_RANGE");
 const setMax=(key:"hp"|"mp",value:number|null)=>{
  const r=data.derived[key];
  const previousAutomatic=previous?.derived[key].max.automatic??null;
  const effectiveMax=setDerivedNumber(r.max,value);
  const firstAvailableMaximum=previous===undefined||(previous!==data&&previousAutomatic===null);
  if(r.current===null&&effectiveMax!==null&&firstAvailableMaximum)r.current=effectiveMax;
 };
 setMax("hp",maxHp);
 setMax("mp",maxMp);
 const effectiveSanMax=setFixedDerivedNumber(data.derived.san.max,maxSan);
 const previousSanAutomatic=previous?.derived.san.max.automatic??null;
 const firstSanMaximum=previous===undefined||(previous!==data&&previousSanAutomatic===null);
 if(data.derived.san.current===null&&effectiveSanMax!==null&&firstSanMaximum&&pow!==null)
  data.derived.san.current=Math.min(pow*5,effectiveSanMax);
 setDerivedNumber(data.derived.idea,int===null?null:int*5,true);
 setDerivedNumber(data.derived.luck,pow===null?null:pow*5,true);
 setDerivedNumber(data.derived.knowledge,calculateKnowledgeAutomatic(edu),true);
 data.derived.damageBonus.automatic=str===null||siz===null?"":damageBonus(str+siz);
}
function stableLegacyId(seed:string):string{
 const hashes:number[]=[];
 for(let round=0;round<4;round++){
  let hash=(0x811c9dc5^(round*0x9e3779b9))>>>0;
  for(let i=0;i<seed.length;i++){hash^=seed.charCodeAt(i);hash=Math.imul(hash,0x01000193)>>>0;}
  hashes.push(hash);
 }
 const hex=hashes.map(x=>x.toString(16).padStart(8,"0")).join("").split("");
 hex[12]="5";
 hex[16]=((parseInt(hex[16],16)&3)|8).toString(16);
 const value=hex.join("");
 return `${value.slice(0,8)}-${value.slice(8,12)}-${value.slice(12,16)}-${value.slice(16,20)}-${value.slice(20)}`;
}
const standardSkillByName:Record<string,{key:string;category:SkillCategory}>={
 "クトゥルフ神話":{key:"cthulhuMythos",category:"knowledge"},
 "目星":{key:"spotHidden",category:"exploration"},"聞き耳":{key:"listen",category:"exploration"},"図書館":{key:"libraryUse",category:"knowledge"},
 "回避":{key:"dodge",category:"combat"},"応急手当":{key:"firstAid",category:"knowledge"},"医学":{key:"medicine",category:"knowledge"},
 "鍵開け":{key:"locksmith",category:"action"},"隠す":{key:"conceal",category:"exploration"},"隠れる":{key:"hide",category:"exploration"},
 "忍び歩き":{key:"stealth",category:"exploration"},"追跡":{key:"track",category:"exploration"},"登攀":{key:"climb",category:"exploration"},
 "跳躍":{key:"jump",category:"action"},"水泳":{key:"swim",category:"action"},"ナビゲート":{key:"navigate",category:"exploration"},"乗馬":{key:"ride",category:"action"},
 "信用":{key:"creditRating",category:"social"},"説得":{key:"persuade",category:"social"},"言いくるめ":{key:"fastTalk",category:"social"},"値切り":{key:"bargain",category:"social"},
 "変装":{key:"disguise",category:"social"},"心理学":{key:"psychology",category:"knowledge"},"オカルト":{key:"occult",category:"knowledge"},"歴史":{key:"history",category:"knowledge"},
 "法律":{key:"law",category:"knowledge"},"経理":{key:"accounting",category:"knowledge"},"生物学":{key:"biology",category:"knowledge"},"化学":{key:"chemistry",category:"knowledge"},
 "地質学":{key:"geology",category:"knowledge"},"天文学":{key:"astronomy",category:"knowledge"},"考古学":{key:"archaeology",category:"knowledge"},"人類学":{key:"anthropology",category:"knowledge"},
 "博物学":{key:"naturalHistory",category:"knowledge"},"精神分析":{key:"psychoanalysis",category:"knowledge"},"機械修理":{key:"mechanicalRepair",category:"action"},"電気修理":{key:"electricalRepair",category:"action"},
 "重機械操作":{key:"operateHeavyMachinery",category:"action"},"写真術":{key:"photography",category:"action"},"運転":{key:"driveAuto",category:"action"},"操縦":{key:"pilot",category:"action"},
 "製作":{key:"craft",category:"action"},"コンピューター":{key:"computer",category:"knowledge"},"電子工学":{key:"electronics",category:"knowledge"},"物理学":{key:"physics",category:"knowledge"},
 "薬学":{key:"pharmacy",category:"knowledge"},"他の言語":{key:"otherLanguage",category:"knowledge"},"母国語":{key:"nativeLanguage",category:"knowledge"},"芸術":{key:"art",category:"knowledge"},
 "拳銃":{key:"handgun",category:"combat"},"ライフル":{key:"rifle",category:"combat"},"ショットガン":{key:"shotgun",category:"combat"},"サブマシンガン":{key:"submachineGun",category:"combat"},
 "マシンガン":{key:"machineGun",category:"combat"},"投擲":{key:"throw",category:"combat"},"格闘":{key:"fighting",category:"combat"},"こぶし":{key:"fighting",category:"combat"},
 "キック":{key:"kick",category:"combat"},"頭突き":{key:"headbutt",category:"combat"},"組み付き":{key:"grapple",category:"combat"},"マーシャルアーツ":{key:"martialArts",category:"combat"}
};
function normalizeLegacy(raw:unknown,stableKey="legacy"):LibraryCharacterData{
 const d=defaults();
 if(!isObject(raw))return d;
 const legacy=raw as Record<string,any>;
 const text=(v:unknown,fallback="")=>typeof v==="string"?v:fallback;
 const nullableText=(v:unknown)=>typeof v==="string"?v:null;
 const nullableNum=(v:unknown)=>numeric(v)?v:null;
 const list=(v:unknown)=>Array.isArray(v)?v:[];
 const itemId=(item:any,kind:string,index:number)=>typeof item?.id==="string"&&idPattern.test(item.id)?item.id:stableLegacyId(`${stableKey}:${kind}:${index}`);
 const oldNativeSkill=list(legacy.skills).find((source:any)=>isObject(source)&&(source.key==="nativeLanguage"||source.name==="母国語"||typeof source.name==="string"&&/^母国語[（(].+[）)]$/u.test(source.name)));
 const oldNativeNameFromLabel=typeof oldNativeSkill?.name==="string"?oldNativeSkill.name.match(/^母国語[（(](.+)[）)]$/u)?.[1]:null;
 d.nativeLanguageName=normalizedNativeLanguageName(legacy.nativeLanguageName)??normalizedNativeLanguageName(oldNativeSkill?.specialty)??normalizedNativeLanguageName(oldNativeNameFromLabel)??"日本語";
 const normalizeDerivedNumber=(v:any)=>{
  const automatic=nullableNum(v?.automatic);
  if(isObject(v)&&own(v,"modifier"))return {
   automatic,modifier:numeric(v.modifier,-Number.MAX_SAFE_INTEGER)?v.modifier:0,
   legacyPendingValue:nullableNum(v.legacyPendingValue)
  };
  return {automatic,modifier:0,legacyPendingValue:nullableNum(v?.manualOverride)};
 };
 const normalizePair=(v:any)=>{
  const rawMax=isObject(v?.max)?v.max:typeof v?.max==="number"?{automatic:v.max}:{};
  return {current:validResourceCurrent(v?.current)?v.current:null,max:normalizeDerivedNumber(rawMax)};
 };
 const oldAbilities=isObject(legacy.abilities)?legacy.abilities:{};
 for(const key of abilityKeys){
  const value=oldAbilities[key];
  if(typeof value==="number"||value===null)d.abilities[key]={base:nullableNum(value),increase:0,temporaryChanges:[]};
  else if(isObject(value)){
   d.abilities[key]={
    base:nullableNum(value.base),increase:numeric(value.increase,0)?value.increase:0,
    temporaryChanges:list(value.temporaryChanges).filter(isObject).map((item:any,index:number)=>({
     id:itemId(item,`ability-${key}-temporary`,index),label:text(item.label),amount:numeric(item.amount,-Number.MAX_SAFE_INTEGER)?item.amount:0
    }))
   };
  }
 }
 const oldDerived=isObject(legacy.derived)?legacy.derived:{};
 for(const key of ["hp","mp","san"] as const)d.derived[key]=normalizePair(oldDerived[key]);
 // SAN maximum is fixed by 99 - Cthulhu Mythos; legacy manual overrides are intentionally discarded.
 d.derived.san.max.modifier=0;
 d.derived.san.max.legacyPendingValue=null;
 for(const key of ["idea","luck","knowledge"] as const){
  const value=oldDerived[key];
  if(typeof value==="number"||value===null)d.derived[key]={automatic:nullableNum(value),modifier:0,legacyPendingValue:null};
  else if(isObject(value))d.derived[key]=normalizeDerivedNumber(value);
 }
 const oldDamage=oldDerived.damageBonus;
 d.derived.damageBonus=typeof oldDamage==="string"?{automatic:oldDamage,modifier:"",legacyOverride:null}:
  isObject(oldDamage)?{automatic:text(oldDamage.automatic),modifier:typeof oldDamage.modifier==="string"?oldDamage.modifier:"",legacyOverride:nullableText(oldDamage.legacyOverride??oldDamage.manualOverride)}:
  {automatic:"",modifier:"",legacyOverride:null};

 const stringFields=["furigana","occupation","gender","height","weight","origin","hairColor","eyeColor","skinColor","personality","assets","income","cash","appearance","familyAndFriends","backstory","memo"] as const;
 for(const key of stringFields)(d as any)[key]=text(legacy[key]);
 d.spells=typeof legacy.spells==="string"?(legacy.spells?[{id:stableLegacyId(`${stableKey}:spell:0`),name:"",rulebookPage:"",cost:"",range:"",rounds:"",effect:legacy.spells}]:[]):list(legacy.spells).map((source:any,index:number)=>{const x=isObject(source)?source:{};return {id:itemId(x,"spell",index),name:text(x.name),rulebookPage:text(x.rulebookPage),cost:text(x.cost),range:text(x.range),rounds:text(x.rounds),effect:text(x.effect)};});
 const legacyEncounters=legacy.mythosEncounters??legacy.mythosKnowledge;
 d.mythosEncounters=typeof legacyEncounters==="string"?(legacyEncounters?[{id:stableLegacyId(`${stableKey}:mythos-encounter:0`),scenario:"",creature:legacyEncounters}]:[]):list(legacyEncounters).map((source:any,index:number)=>{const x=isObject(source)?source:{};return {id:itemId(x,"mythosEncounter",index),scenario:text(x.scenario),creature:text(x.creature)};});
 d.age=legacy.age===null?null:(typeof legacy.age==="number"&&Number.isInteger(legacy.age)&&numeric(legacy.age,0,3000)?legacy.age:null);
 d.birthday=legacy.birthday===null?null:nullableText(legacy.birthday);
 d.portraitAssetId=legacy.portraitAssetId===null?null:typeof legacy.portraitAssetId==="string"&&idPattern.test(legacy.portraitAssetId)?legacy.portraitAssetId:null;
 d.imageColor=canonicalImageColor(legacy.imageColor);

 d.skills=list(legacy.skills).map((source:any,index:number)=>{
  const item=isObject(source)?source:{};
  const sourceName=text(item.name);
  // 標準技能の正式名に含まれる括弧（こぶし（パンチ））を旧形式の分野に変換しない。
  const definition=typeof item.key==="string"&&!item.isCustom?STANDARD_SKILL_BY_KEY.get(item.key):undefined;
  const canonicalName=definition&&definition.name.normalize("NFKC")===sourceName.normalize("NFKC");
  const specialtyMatch=canonicalName?null:sourceName.match(/^(.+?)[（(](.+?)[）)]$/u);
  const name=specialtyMatch?.[1]?.trim()||sourceName;
  const standard=standardSkillByName[name]??STANDARD_SKILL_BY_NAME.get(name);
  const key=typeof item.key==="string"&&item.key.trim()?item.key:(!item.isCustom&&standard?standard.key:null);
  const specialty=key==="nativeLanguage"?null:(nullableText(item.specialty)??(specialtyMatch?.[2]?.trim()||null));
  const current=numeric(item.currentValue)?item.currentValue:0;
  const baseValue=numeric(item.baseValue)?item.baseValue:0;
  const occupationPoints=numeric(item.occupationPoints)?item.occupationPoints:0;
  const interestPoints=numeric(item.interestPoints)?item.interestPoints:0;
  const growthPoints=numeric(item.growthPoints)?item.growthPoints:0;
  const otherPoints=typeof item.otherPoints==="number"&&Number.isSafeInteger(item.otherPoints)?item.otherPoints:Math.max(0,current-baseValue-occupationPoints-interestPoints-growthPoints);
  return {
   id:itemId(item,"skill",index),key,name,
   category:(categoriesValid(item.category)?item.category:standard?.category??"knowledge") as SkillCategory,
   specialty,baseValue,baseValueAdjustment:typeof item.baseValueAdjustment==="number"&&Number.isSafeInteger(item.baseValueAdjustment)?item.baseValueAdjustment:0,occupationPoints,interestPoints,growthPoints,otherPoints,
   growthChecked:typeof item.growthChecked==="boolean"?item.growthChecked:false,
   isCustom:typeof item.isCustom==="boolean"?item.isCustom:!standard&&!(typeof item.key==="string"&&item.key.trim())
  };
 });
 d.inventory=list(legacy.inventory).map((source:any,index:number)=>{
  const x=isObject(source)?source:{};
  return {id:itemId(x,"inventory",index),name:text(x.name),quantity:numeric(x.quantity)?x.quantity:0,memo:text(x.memo)};
 });
 d.weapons=list(legacy.weapons).map((source:any,index:number)=>{
  const x=isObject(source)?source:{};
  let ammunition=isObject(x.ammunition)?{current:nullableNum(x.ammunition.current),max:nullableNum(x.ammunition.max)}:{current:null,max:null};
  let memo=text(x.memo);
  if(!isObject(x.ammunition)&&x.ammunition!==undefined&&x.ammunition!==null){
   const original=String(x.ammunition);
   const numericAmmo=original.trim()===""?null:Number(original);
   if(numericAmmo!==null&&Number.isFinite(numericAmmo)&&numericAmmo>=0)ammunition={current:numericAmmo,max:null};
   else if(original.trim()!=="")memo=[memo,`旧弾薬数: ${original}`].filter(Boolean).join("\n");
  }
  const pair=(v:any)=>({current:nullableNum(v?.current),max:nullableNum(v?.max)});
  return {id:itemId(x,"weapon",index),name:text(x.name),skill:text(x.skill),damage:text(x.damage),range:text(x.range),
   attacksPerRound:text(x.attacksPerRound),durability:isObject(x.durability)?pair(x.durability):{current:null,max:null},
   ammunition,malfunctionNumber:text(x.malfunctionNumber),memo};
 });
 d.realEstate=list(legacy.realEstate).map((source:any,index:number)=>{
  const x=isObject(source)?source:{};
  const memo=text(x.memo),oldValue=text(x.value);
  const legacyNote=oldValue?"旧『価値』欄: "+oldValue:"";
  return {
   id:itemId(x,"realEstate",index),name:text(x.name),address:text(x.address),
   memo:legacyNote&&!memo.includes(legacyNote)?[memo,legacyNote].filter(Boolean).join("\n"):memo
  };
 });
 d.mythosItems=list(legacy.mythosItems).map((source:any,index:number)=>{const x=isObject(source)?source:{};return {id:itemId(x,"mythosItem",index),name:text(x.name),type:x.type==="spellbook"?"spellbook":"artifact",memo:text(x.memo)};});
 d.scars=typeof legacy.scars==="string"?(legacy.scars?[{id:stableLegacyId(`${stableKey}:scar:0`),description:legacy.scars,createdAt:null,memo:""}]:[]):list(legacy.scars).map((source:any,index:number)=>{const x=isObject(source)?source:{};return {id:itemId(x,"scar",index),description:text(x.description),createdAt:nullableText(x.createdAt),memo:text(x.memo)};});
 d.insanityRecords=typeof legacy.insanityRecords==="string"?(legacy.insanityRecords?[{id:stableLegacyId(`${stableKey}:insanity:0`),type:"",description:legacy.insanityRecords,startedAt:null,endedAt:null,memo:""}]:[]):list(legacy.insanityRecords).map((source:any,index:number)=>{const x=isObject(source)?source:{};return {id:itemId(x,"insanity",index),type:text(x.type),description:text(x.description),startedAt:nullableText(x.startedAt),endedAt:nullableText(x.endedAt),memo:text(x.memo)};});
 d.freeFields=list(legacy.freeFields).map((source:any,index:number)=>{const x=isObject(source)?source:{};return {id:itemId(x,"freeField",index),label:text(x.label),value:text(x.value)};});
 const display=isObject(legacy.displaySettings)?legacy.displaySettings:{};
 const hiddenSource=list(display.hiddenFields??legacy.hiddenFields);
 const hiddenFields=hiddenSource.filter((v:any)=>typeof v==="string"&&(fieldKeys.includes(v as CharacterFieldKey)||v==="mythosKnowledge")).map((v:any)=>v==="mythosKnowledge"?"mythosEncounters":v) as CharacterFieldKey[];
 const oldFreeIds=hiddenSource.filter((v:any)=>typeof v==="string"&&!fieldKeys.includes(v as CharacterFieldKey)&&idPattern.test(v)) as string[];
 const explicitFreeIds=list(display.hiddenFreeFieldIds).filter((v:any)=>typeof v==="string"&&idPattern.test(v)) as string[];
 d.displaySettings={hiddenFields:[...new Set(hiddenFields)],hiddenFreeFieldIds:[...new Set([...explicitFreeIds,...oldFreeIds])]};
 const formula=legacy.occupationPointsFormula;
 if(isObject(formula)&&formula.type==="ability10Edu10"&&abilityKeys.includes(formula.ability as AbilityKey)&&formula.ability!=="edu")d.occupationPointsFormula={type:"ability10Edu10",ability:formula.ability as Exclude<AbilityKey,"edu">};
 else if(isObject(formula)&&formula.type==="manual"&&numeric(formula.value,0))d.occupationPointsFormula={type:"manual",value:formula.value};
 else d.occupationPointsFormula={type:"edu20"};
 const normalizedLegacy=structuredClone(d);
 if(normalizeSkillData(normalizedLegacy,normalizedLegacy.skills)===null)d.skills=normalizedLegacy.skills;
 try{recompute(d,d);}catch(error){
  if(error instanceof Error&&error.message==="DB_RANGE")d.derived.damageBonus.automatic="";
  else if(error instanceof Error&&error.message==="CALCULATED_VALUE_RANGE"){
   for(const key of ["hp","mp","san"] as const)d.derived[key].max.automatic=null;
   for(const key of ["idea","luck","knowledge"] as const)d.derived[key].automatic=null;
   d.derived.damageBonus.automatic="";
  }else throw error;
 }
 return d;
}
function categoriesValid(value:unknown):value is SkillCategory{
 return ["combat","exploration","action","social","knowledge"].includes(String(value));
}
export function normalizeLegacyCharacterData(raw:unknown,stableKey:string):LibraryCharacterData{
 return normalizeLegacy(raw,stableKey);
}
function readSheet(row:Row, viewer:string):LibraryCharacter{
 const sheet=fromRow(row);
 if(sheet.visibility==="spoiler" && sheet.creatorPlayerId!==viewer) sheet.data=publicSheet(sheet.data);
 return sheet;
}
function fromRow(r:Row):LibraryCharacter{
 return {id:r.id,ownerPlayerId:r.owner_player_id,creatorPlayerId:r.creator_player_id,name:r.name,status:r.status,tags:JSON.parse(r.tags_json),template:JSON.parse(r.template_json) as CharacterTemplate,visibility:sheetVisibility(r.visibility,r.spoiler_guard),data:normalizeLegacy(JSON.parse(r.data_json),r.id),isDraft:!!r.is_draft,revision:r.revision,createdAt:r.created_at,updatedAt:r.updated_at,lastUsedAt:r.last_used_at};
}
function parseCharacterTemplate(value:unknown):CharacterTemplate|null{
 if(!isObject(value))return null;
 if(value.type==="general")return Object.keys(value).length===1?{type:"general"}:null;
 if(value.type!=="tosuzu"||Object.keys(value).length!==3)return null;
 if(![1,2,3].includes(value.grade as number)||!["A","B","C","D","E"].includes(value.class as string))return null;
 return {type:"tosuzu",grade:value.grade as 1|2|3,class:value.class as "A"|"B"|"C"|"D"|"E"};
}
function ensureTosuzuSkills(data:LibraryCharacterData):boolean{
 if(!Array.isArray(data.skills)||!isObject(data.abilities)||!isObject(data.abilities.dex)||!isObject(data.abilities.edu))return false;
 for(const key of ["dodge","hide","stealth"]){
  const existing=data.skills.find(skill=>isObject(skill)&&skill.key===key);
  if(existing){if(!isObject(existing)||existing.otherPoints!==15)return false;continue;}
  const definition=STANDARD_SKILL_BY_KEY.get(key);
  if(!definition)return false;
  data.skills.push({id:crypto.randomUUID(),key:definition.key,name:definition.name,category:definition.category,specialty:null,
   baseValue:standardSkillBaseValue(definition,data.abilities)??0,baseValueAdjustment:0,occupationPoints:0,interestPoints:0,growthPoints:0,
   otherPoints:15,growthChecked:false,isCustom:false});
 }
 return true;
}
const allowedTop=new Set(["name","status","tags","visibility","isDraft","data"]);
const forbidden=new Set(["ownerPlayerId","creatorPlayerId","revision","createdAt","updatedAt","lastUsedAt","automatic"]);
function deepMerge(target:any,patch:any):any{
 if(Array.isArray(patch))return patch;
 if(!isObject(patch))return patch;
 const out=isObject(target)?{...target}:{};
 for(const [k,v] of Object.entries(patch))out[k]=k==="occupationPointsFormula"||Array.isArray(v)?v:isObject(v)?deepMerge(out[k],v):v;
 return out;
}
function clearPendingLegacyValueForExplicitModifier(data:LibraryCharacterData,patchData:unknown):void{
 if(!isObject(patchData)||!isObject(patchData.derived))return;
 for(const key of ["hp","mp","san"] as const){
  const item=patchData.derived[key];
  if(isObject(item)&&isObject(item.max)&&own(item.max,"modifier"))data.derived[key].max.legacyPendingValue=null;
 }
 for(const key of ["idea","luck","knowledge"] as const){
  const item=patchData.derived[key];
  if(isObject(item)&&own(item,"modifier"))data.derived[key].legacyPendingValue=null;
 }
 const damageBonus=patchData.derived.damageBonus;
 if(isObject(damageBonus)&&own(damageBonus,"modifier"))data.derived.damageBonus.legacyOverride=null;
}
function validateIds(data:LibraryCharacterData):{code:string;path:string;itemId?:string}|null{
 const arrays:[string,any[]][]=[
  ["skills",data.skills],["inventory",data.inventory],["weapons",data.weapons],["realEstate",data.realEstate],
  ["mythosItems",data.mythosItems],["spells",data.spells],["mythosEncounters",data.mythosEncounters],["scars",data.scars],["insanityRecords",data.insanityRecords],["freeFields",data.freeFields],
  ...abilityKeys.map(k=>[`abilities.${k}.temporaryChanges`,data.abilities[k].temporaryChanges] as [string,any[]])
 ];
 const ids=new Set<string>();
 for(const [path,items] of arrays){
  if(!Array.isArray(items))return {code:"INVALID_ARRAY",path};
  for(const item of items){
   if(!isObject(item)||typeof item.id!=="string"||!idPattern.test(item.id))return {code:"INVALID_ITEM_ID",path};
   if(ids.has(item.id))return {code:"DUPLICATE_ITEM_ID",path,itemId:item.id};
   ids.add(item.id);
  }
 }
 const skillIdentities=new Set<string>();
 for(const s of data.skills){
  const normalized=normalizeSkillName(s.name,s.specialty);
  const identity=s.key!==null?`standard:${s.key}:${normalized.specialty??""}`:`custom:${normalized.name}:${normalized.specialty??""}`;
  if(skillIdentities.has(identity))return {code:s.key!==null?"DUPLICATE_SKILL_KEY":"DUPLICATE_CUSTOM_SKILL",path:"skills",itemId:s.id};
  skillIdentities.add(identity);
 }
 if(alwaysVisible.some(k=>data.displaySettings.hiddenFields.includes(k)))return {code:"ALWAYS_VISIBLE_FIELD",path:"displaySettings.hiddenFields"};
 return null;
}
function unknownDataField(data:unknown):string|null{
 if(!isObject(data))return "data";
 const root=new Set(Object.keys(defaults()));
 const check=(value:unknown,allowed:string[],path:string):string|null=>{
  if(!isObject(value))return null;
  for(const key of Object.keys(value))if(!allowed.includes(key))return `${path}.${key}`;
  return null;
 };
 for(const key of Object.keys(data))if(!root.has(key))return `data.${key}`;
 let bad=check(data.abilities,abilityKeys,"data.abilities");if(bad)return bad;
 if(isObject(data.abilities))for(const key of abilityKeys){
  const v=data.abilities[key];bad=check(v,["base","increase","temporaryChanges"],`data.abilities.${key}`);if(bad)return bad;
  if(isObject(v)&&Array.isArray(v.temporaryChanges))for(let i=0;i<v.temporaryChanges.length;i++){bad=check(v.temporaryChanges[i],["id","label","amount"],`data.abilities.${key}.temporaryChanges[${i}]`);if(bad)return bad;}
 }
 bad=check(data.derived,["hp","mp","san","idea","luck","knowledge","damageBonus"],"data.derived");if(bad)return bad;
 if(isObject(data.derived))for(const [key,value] of Object.entries(data.derived)){
  const resource=["hp","mp","san"].includes(key);
  const allowed=resource?["current","max"]:key==="damageBonus"?["automatic","modifier","legacyOverride"]:["automatic","modifier","legacyPendingValue"];
  bad=check(value,allowed,`data.derived.${key}`);if(bad)return bad;
  if(resource&&isObject(value)){bad=check(value.max,["automatic","modifier","legacyPendingValue"],`data.derived.${key}.max`);if(bad)return bad;}
 }
 const arrayShapes:Record<string,string[]>={skills:["id","key","name","category","specialty","baseValue","baseValueAdjustment","occupationPoints","interestPoints","growthPoints","otherPoints","growthChecked","isCustom"],inventory:["id","name","quantity","memo"],weapons:["id","name","skill","damage","range","attacksPerRound","durability","ammunition","malfunctionNumber","memo"],realEstate:["id","name","address","memo"],mythosItems:["id","name","type","memo"],spells:["id","name","rulebookPage","cost","range","rounds","effect"],mythosEncounters:["id","scenario","creature"],scars:["id","description","createdAt","memo"],insanityRecords:["id","type","description","startedAt","endedAt","memo"],freeFields:["id","label","value"]};
 for(const [key,allowed] of Object.entries(arrayShapes))if(Array.isArray(data[key]))for(let i=0;i<(data[key] as unknown[]).length;i++){bad=check((data[key] as unknown[])[i],allowed,`data.${key}[${i}]`);if(bad)return bad;}
 if(Array.isArray(data.weapons))for(let i=0;i<data.weapons.length;i++){
  const weapon=data.weapons[i];
  if(isObject(weapon))for(const field of ["durability","ammunition"]){
   bad=check(weapon[field],["current","max"],`data.weapons[${i}].${field}`);if(bad)return bad;
  }
 }
 bad=check(data.displaySettings,["hiddenFields","hiddenFreeFieldIds"],"data.displaySettings");if(bad)return bad;
 bad=check(data.occupationPointsFormula,["type","ability","value"],"data.occupationPointsFormula");if(bad)return bad;
 return null;
}
function normalizeSkillData(data:LibraryCharacterData,previousSkills:Skill[]=[]):string|null {
 if(!Array.isArray(data.skills))return "skills";
 if(!isObject(data.abilities)||!isObject(data.abilities.dex)||!isObject(data.abilities.edu))return "skills.abilities";
 const seen=new Set<string>();
 const normalized:Skill[]=[];
 for(const source of data.skills){
  if(!isObject(source))return "skills";
  const skill=source as Skill;
  if(typeof skill.name!=="string"||!(skill.specialty===null||typeof skill.specialty==="string"))return "skills.shape";
  if(!(skill.key===null||typeof skill.key==="string")||typeof skill.isCustom!=="boolean")return "skills.identity";
  const normalizedName=normalizeSkillName(skill.name,skill.specialty);
  let specialty=normalizedName.specialty;
  skill.specialty=specialty;
  if(skill.baseValueAdjustment===undefined)skill.baseValueAdjustment=0;
  else if(!Number.isSafeInteger(skill.baseValueAdjustment))return "skills.adjustment";
  if(skill.key!==null&&!skill.isCustom){
   const definition=STANDARD_SKILL_BY_KEY.get(skill.key);
   if(!definition)return "skills.identity";
   // 旧形式の駒で分割された正式名だけを戻す。任意の分野を黙って落とさない。
   if(specialty!==null&&`${normalizedName.name}(${specialty})`===definition.name.normalize("NFKC")){
    specialty=null;
    skill.specialty=null;
   }
   if(specialty!==null&&!["driveAuto","craft","pilot","otherLanguage","art"].includes(skill.key))return "skills.specialty";
   const canonical=normalizeSkillName(definition.name,specialty);
   skill.name=canonical.name;
   skill.category=definition.category;
   skill.baseValue=standardSkillBaseValue(definition,data.abilities)??0;
   skill.isCustom=false;
   const identity=`standard:${skill.key}:${specialty??""}`;
   if(seen.has(identity))return "skills.duplicate";
   seen.add(identity);
   const hasMeaning=skill.baseValueAdjustment!==0||skill.occupationPoints!==0||skill.interestPoints!==0||
    skill.growthPoints!==0||skill.otherPoints!==0||skill.growthChecked||specialty!==null;
   if(hasMeaning||(skill.key==="cthulhuMythos"&&previousSkills.some(previous=>previous.key==="cthulhuMythos")))normalized.push(skill);
  }else if(skill.key===null&&skill.isCustom){
   const canonical=normalizeSkillName(skill.name,specialty);
   if(!canonical.name)return "skills.name";
   skill.name=canonical.name;
   const identity=`custom:${canonical.name}:${canonical.specialty??""}`;
   if(seen.has(identity))return "skills.duplicateCustom";
   seen.add(identity);
   normalized.push(skill);
  }else return "skills.identity";
 }
 data.skills=normalized;
 return null;
}
function validCurrents(data:LibraryCharacterData):boolean{
 return (["hp","mp","san"] as const).every(key=>validResourceCurrent(data.derived[key].current));
}
function validateData(data:LibraryCharacterData):string|null{
 const nullableNumber=(v:unknown,min=0)=>v===null||numeric(v,min);
 const validDerivedNumber=(v:unknown)=>isObject(v)&&nullableNumber(v.automatic)&&
  numeric(v.modifier,-Number.MAX_SAFE_INTEGER)&&nullableNumber(v.legacyPendingValue);
 const stringOrNull=(v:unknown)=>v===null||typeof v==="string";
 if(!isObject(data)||!isObject(data.abilities)||!isObject(data.derived))return "data";
 for(const key of abilityKeys){
  const value=data.abilities[key];
  if(!isObject(value)||(value.base!==null&&!numeric(value.base,0))||!numeric(value.increase,0)||!Array.isArray(value.temporaryChanges))return `abilities.${key}`;
  for(let i=0;i<value.temporaryChanges.length;i++){
   const item=value.temporaryChanges[i];
   if(!isObject(item)||typeof item.label!=="string"||!numeric(item.amount,-Number.MAX_SAFE_INTEGER))return `abilities.${key}.temporaryChanges[${i}]`;
  }
 }
 const textFields=["furigana","occupation","gender","height","weight","origin","hairColor","eyeColor","skinColor","personality","assets","income","cash","appearance","familyAndFriends","backstory","memo"];
 for(const key of textFields)if(typeof (data as any)[key]!=="string")return key;
 if(!Array.isArray(data.spells))return "spells";
 for(let i=0;i<data.spells.length;i++){const item=data.spells[i] as unknown;if(!isObject(item)||["name","rulebookPage","cost","range","rounds","effect"].some(k=>typeof item[k]!=="string"))return `spells[${i}]`;}
 if(!Array.isArray(data.mythosEncounters))return "mythosEncounters";
 for(let i=0;i<data.mythosEncounters.length;i++){const item=data.mythosEncounters[i] as unknown;if(!isObject(item)||typeof item.scenario!=="string"||typeof item.creature!=="string")return `mythosEncounters[${i}]`;}
 if(data.age!==null&&(!Number.isInteger(data.age)||!numeric(data.age,0,3000)))return "age";
 if(data.birthday!==null&&typeof data.birthday!=="string")return "birthday";
 if(data.portraitAssetId!==null&&(typeof data.portraitAssetId!=="string"||!idPattern.test(data.portraitAssetId)))return "portraitAssetId";
 if(data.imageColor!==null&&!isValidImageColor(data.imageColor))return "imageColor";
 if(normalizedNativeLanguageName(data.nativeLanguageName)!==data.nativeLanguageName)return "nativeLanguageName";
 for(const key of ["hp","mp","san"] as const){
  const resource=data.derived[key];
  if(!isObject(resource)||!validResourceCurrent(resource.current)||!validDerivedNumber(resource.max))return `derived.${key}`;
  if(key==="san"&&(resource.max.modifier!==0||resource.max.legacyPendingValue!==null))return "derived.san.max";
 }
 for(const key of ["idea","luck","knowledge"] as const){
  const value=data.derived[key];
  if(!validDerivedNumber(value))return `derived.${key}`;
 }
 if(!isObject(data.derived.damageBonus)||typeof data.derived.damageBonus.automatic!=="string"||typeof data.derived.damageBonus.modifier!=="string"||data.derived.damageBonus.legacyOverride!==null&&!stringOrNull(data.derived.damageBonus.legacyOverride))return "derived.damageBonus";
  if(!isValidDamageBonusModifier(data.derived.damageBonus.modifier))return "derived.damageBonus.modifier";
 if(!Array.isArray(data.skills))return "skills";
 const categories=["combat","exploration","action","social","knowledge"];
 for(let i=0;i<data.skills.length;i++){
  const skill=data.skills[i] as unknown;
  if(!isObject(skill)||!(skill.key===null||typeof skill.key==="string")||typeof skill.name!=="string"||!categories.includes(String(skill.category))||!stringOrNull(skill.specialty)||!Number.isSafeInteger(skill.baseValue)||!numeric(skill.baseValue)||!Number.isSafeInteger(skill.baseValueAdjustment)||!Number.isSafeInteger(skill.occupationPoints)||!numeric(skill.occupationPoints)||!Number.isSafeInteger(skill.interestPoints)||!numeric(skill.interestPoints)||!Number.isSafeInteger(skill.growthPoints)||!numeric(skill.growthPoints)||!Number.isSafeInteger(skill.otherPoints)||typeof skill.growthChecked!=="boolean"||typeof skill.isCustom!=="boolean")return `skills[${i}]`;
 }
 if(!Array.isArray(data.inventory))return "inventory";
 for(let i=0;i<data.inventory.length;i++){
  const item=data.inventory[i] as unknown;
  if(!isObject(item)||typeof item.name!=="string"||!numeric(item.quantity)||typeof item.memo!=="string")return `inventory[${i}]`;
 }
 if(!Array.isArray(data.weapons))return "weapons";
 for(let i=0;i<data.weapons.length;i++){
  const item=data.weapons[i] as unknown;
  if(!isObject(item)||["name","skill","damage","range","attacksPerRound","malfunctionNumber","memo"].some(k=>typeof item[k]!=="string"))return `weapons[${i}]`;
  for(const field of ["durability","ammunition"]){
   const value=item[field];
   if(!isObject(value)||!nullableNumber(value.current)||!nullableNumber(value.max))return `weapons[${i}].${field}`;
  }
 }
 if(!Array.isArray(data.realEstate))return "realEstate";
 for(let i=0;i<data.realEstate.length;i++){
  const item=data.realEstate[i] as unknown;
  if(!isObject(item)||typeof item.name!=="string"||typeof item.address!=="string"||/[\r\n\u2028\u2029]/u.test(item.address)||typeof item.memo!=="string")return `realEstate[${i}]`;
 }
 if(!Array.isArray(data.mythosItems))return "mythosItems";
 for(let i=0;i<data.mythosItems.length;i++){
  const item=data.mythosItems[i] as unknown;
  if(!isObject(item)||typeof item.name!=="string"||!["spellbook","artifact"].includes(String(item.type))||typeof item.memo!=="string")return `mythosItems[${i}]`;
 }
 if(!Array.isArray(data.scars))return "scars";
 for(let i=0;i<data.scars.length;i++){
  const item=data.scars[i] as unknown;
  if(!isObject(item)||typeof item.description!=="string"||!stringOrNull(item.createdAt)||typeof item.memo!=="string")return `scars[${i}]`;
 }
 if(!Array.isArray(data.insanityRecords))return "insanityRecords";
 for(let i=0;i<data.insanityRecords.length;i++){
  const item=data.insanityRecords[i] as unknown;
  if(!isObject(item)||typeof item.type!=="string"||typeof item.description!=="string"||!stringOrNull(item.startedAt)||!stringOrNull(item.endedAt)||typeof item.memo!=="string")return `insanityRecords[${i}]`;
 }
 if(!Array.isArray(data.freeFields))return "freeFields";
 for(let i=0;i<data.freeFields.length;i++){
  const item=data.freeFields[i] as unknown;
  if(!isObject(item)||typeof item.label!=="string"||typeof item.value!=="string")return `freeFields[${i}]`;
 }
 if(!isObject(data.displaySettings)||!Array.isArray(data.displaySettings.hiddenFields)||!Array.isArray(data.displaySettings.hiddenFreeFieldIds))return "displaySettings";
 if(!data.displaySettings.hiddenFields.every((v:unknown)=>typeof v==="string"&&fieldKeys.includes(v as CharacterFieldKey)))return "displaySettings.hiddenFields";
 if(!data.displaySettings.hiddenFreeFieldIds.every((v:unknown)=>typeof v==="string"&&idPattern.test(v)))return "displaySettings.hiddenFreeFieldIds";
 const formula=data.occupationPointsFormula as unknown;
 if(!isObject(formula))return "occupationPointsFormula";
 if(formula.type==="edu20"){
  if(Object.keys(formula).some(k=>k!=="type"))return "occupationPointsFormula";
 }else if(formula.type==="ability10Edu10"){
  if(!abilityKeys.includes(formula.ability as AbilityKey)||formula.ability==="edu"||Object.keys(formula).some(k=>k!=="type"&&k!=="ability"))return "occupationPointsFormula";
 }else if(formula.type==="manual"){
  if(!numeric(formula.value,0)||Object.keys(formula).some(k=>k!=="type"&&k!=="value"))return "occupationPointsFormula";
 }else return "occupationPointsFormula";
 return null;
}
async function publishCharacterChange(env:Env,roomIds:string[],event:Record<string,unknown>):Promise<void>{
 // Durable Objects are notified only after D1 commits. A missed notification is repaired by room snapshot resync.
 await Promise.all(roomIds.map(async roomId=>{
  try{
   const hub=env.ROOM_HUB.get(env.ROOM_HUB.idFromName(roomId));
   const response=await hub.fetch(`https://internal${CHARACTER_CHANGE_PATH}`,{
    method:"POST",headers:{"x-internal-secret":env.SESSION_SECRET,"content-type":"application/json"},
    body:JSON.stringify({...event,roomId})
   });
   if(!response.ok)throw new Error("RoomHub notification status "+response.status);
  }catch(error){console.error("[characters] notification deferred to reconnect sync",{roomId,error});}
 }));
}
export async function handleCharacters(request:Request,env:Env):Promise<Response|null>{
 const url=new URL(request.url),path=url.pathname;
 const detachMatch=path.match(/^\/api\/assets\/([^/]+)\/references$/);
 if(detachMatch&&request.method==="DELETE"){
  const auth=await authenticate(request,env);
  if(!auth)return fail(401,"UNAUTHENTICATED","Session expired.");
  if(auth.claims.role==="spectator")return fail(403,"FORBIDDEN","Spectators cannot modify characters.");
  let assetId:string;
  try{assetId=decodeURIComponent(detachMatch[1]);}catch{return fail(400,"INVALID_INPUT","Asset ID encoding is invalid.");}
  if(!idPattern.test(assetId))return fail(400,"INVALID_INPUT","Asset ID is invalid.");
  const asset=await env.DB.prepare("SELECT id FROM player_assets WHERE id=? AND owner_player_id=?").bind(assetId,auth.player.id).first();
  if(!asset)return fail(404,"ASSET_REFERENCE_NOT_FOUND","No removable reference was found.");
  const rows=await env.DB.prepare("SELECT id,revision FROM library_characters WHERE json_extract(data_json,'$.portraitAssetId')=? AND visibility='creator' AND spoiler_guard=0 AND creator_player_id<>?")
   .bind(assetId,auth.player.id).all<{id:string;revision:number}>();
  const targets=rows.results??[];
  if(!targets.length)return fail(404,"ASSET_REFERENCE_NOT_FOUND","No removable reference was found.");
  const ids=targets.map(x=>x.id),placeholders=ids.map(()=>"?").join(",");
  const boardRows=await env.DB.prepare(`SELECT id,room_id,library_character_id,board_revision FROM board_characters WHERE portrait_asset_id=? AND library_character_id IN (${placeholders})`)
   .bind(assetId,...ids).all<{id:string;room_id:string;library_character_id:string;board_revision:number}>();
  const boards=boardRows.results??[],rooms=[...new Set(boards.map(x=>x.room_id))],timestamp=now();
  const libraryRevisionMatches=targets.map(()=>"(id=? AND revision=?)").join(" OR ");
  const boardRevisionMatches=boards.length?boards.map(()=>"(id=? AND board_revision=?)").join(" OR "):"0";
  const guardSql=`UPDATE player_assets SET filename=CASE WHEN
   (SELECT COUNT(*) FROM library_characters WHERE json_extract(data_json,'$.portraitAssetId')=? AND visibility='creator' AND spoiler_guard=0 AND creator_player_id<>?)=?
   AND (SELECT COUNT(*) FROM library_characters WHERE json_extract(data_json,'$.portraitAssetId')=? AND visibility='creator' AND spoiler_guard=0 AND creator_player_id<>? AND (${libraryRevisionMatches}))=?
   AND (SELECT COUNT(*) FROM board_characters WHERE portrait_asset_id=? AND library_character_id IN (${placeholders}))=?
   AND (SELECT COUNT(*) FROM board_characters WHERE portrait_asset_id=? AND library_character_id IN (${placeholders}) AND (${boardRevisionMatches}))=?
   THEN filename ELSE NULL END WHERE id=? AND owner_player_id=?`;
  const guardBindings:any[]=[
   assetId,auth.player.id,targets.length,
   assetId,auth.player.id,...targets.flatMap(x=>[x.id,x.revision]),targets.length,
   assetId,...ids,boards.length,
   assetId,...ids,...boards.flatMap(x=>[x.id,x.board_revision]),boards.length,
   assetId,auth.player.id
  ];
  const statements:any[]=[env.DB.prepare(guardSql).bind(...guardBindings)];
  for(const target of targets)statements.push(env.DB.prepare(
   "UPDATE library_characters SET data_json=json_set(data_json,'$.portraitAssetId',NULL),revision=revision+1,updated_at=? WHERE id=? AND revision=? AND visibility='creator' AND spoiler_guard=0 AND creator_player_id<>? AND json_extract(data_json,'$.portraitAssetId')=? AND EXISTS (SELECT 1 FROM player_assets WHERE id=? AND owner_player_id=?)"
  ).bind(timestamp,target.id,target.revision,auth.player.id,assetId,assetId,auth.player.id));
  for(const board of boards)statements.push(env.DB.prepare(
   "UPDATE board_characters SET portrait_asset_id=NULL,board_revision=board_revision+1,updated_at=? WHERE id=? AND portrait_asset_id=? AND board_revision=? AND library_character_id=? AND EXISTS (SELECT 1 FROM player_assets WHERE id=? AND owner_player_id=?)"
  ).bind(timestamp,board.id,assetId,board.board_revision,board.library_character_id,assetId,auth.player.id));
  for(const roomId of rooms)statements.push(env.DB.prepare(
   `UPDATE rooms SET revision=revision+1,updated_at=? WHERE id=? AND EXISTS (SELECT 1 FROM player_assets WHERE id=? AND owner_player_id=?) AND EXISTS (SELECT 1 FROM board_characters WHERE room_id=? AND library_character_id IN (${placeholders}) AND portrait_asset_id IS NULL AND updated_at=?)`
  ).bind(timestamp,roomId,assetId,auth.player.id,roomId,...ids,timestamp));
  try{
   const batchResults=await env.DB.batch(statements);
   if(batchResults[0]?.meta?.changes!==1)return fail(409,"CHARACTER_REVISION_CONFLICT","The image or a character changed before references could be removed. Retry.");
  }catch(error){
   if(error instanceof Error&&/NOT NULL constraint failed:\s*player_assets\.filename/i.test(error.message))
    return fail(409,"CHARACTER_REVISION_CONFLICT","A character changed while its image reference was being removed. No references were changed. Retry.");
   throw error;
  }
  const revisions:Record<string,number>={};
  for(const roomId of rooms){const r=await env.DB.prepare("SELECT revision FROM rooms WHERE id=?").bind(roomId).first<{revision:number}>();if(r)revisions[roomId]=r.revision;}
  await publishCharacterChange(env,rooms,{type:"character.portrait-removed",roomRevisions:revisions});
  return ok({detached:true});
 }
 const collection=path==="/api/characters";
 const otherRooms=path.match(/^\/api\/characters\/([^/]+)\/other-rooms$/);
 const item=path.match(/^\/api\/characters\/([^/]+)$/);
 if(!collection&&!item&&!otherRooms)return null;
 if(collection&&request.method!=="GET"&&request.method!=="POST")return null;
 if(item&&!["GET","PATCH","DELETE"].includes(request.method))return null;
 if(otherRooms&&request.method!=="GET")return null;
 const requested=otherRooms?new URL(request.url).searchParams.get("roomId"):null;
 const auth=requested===null?await authenticate(request,env):await authenticateRoom(request,env,requested);
 if(auth instanceof Response)return auth;
 if(!auth)return fail(401,"UNAUTHENTICATED","Session expired.");
 if(auth.claims.role==="spectator"&&request.method!=="GET")return fail(403,"FORBIDDEN","Spectators cannot modify characters.");
 if(collection){
  if(request.method==="GET"){
   const rows=await env.DB.prepare(`SELECT ${columns} FROM library_characters WHERE visibility='everyone' OR spoiler_guard=1 OR creator_player_id=? ORDER BY updated_at DESC,id ASC`).bind(auth.player.id).all<Row>();
   const data=(rows.results??[]).map(row=>readSheet(row,auth.player.id));return ok(data);
  }
  const body=await request.json().catch(()=>null);
  if(!isObject(body))return fail(400,"INVALID_INPUT","A JSON object is required.");
  const allowedPostKeys=["name","data","status","tags","visibility","isDraft","template"];
  const unknownPostKey=Object.keys(body).find(key=>!allowedPostKeys.includes(key));
  if(unknownPostKey)return fail(400,"UNKNOWN_FIELD",`Unknown field: ${unknownPostKey}.`);
  const name=normalizedCharacterName(body.name);
  if(name===null)return fail(422,"VALIDATION_ERROR","name must contain 1 to 120 grapheme clusters after trimming.");
  const template=body.template===undefined?{type:"general"} as CharacterTemplate:parseCharacterTemplate(body.template);
  if(!template)return fail(422,"VALIDATION_ERROR","template must be general or a valid tosuzu grade and class.");
  const timestamp=now(),id=crypto.randomUUID(),data=defaults();
  if(body.data!==undefined){
   if(!isObject(body.data))return fail(422,"VALIDATION_ERROR","data must be an object.");
   if(hasInvalidImageColorInput(body.data))return fail(400,"INVALID_INPUT","data.imageColor must be null or a #RRGGBB hex color.");
   const scan=(v:unknown,p="data"):string|null=>{if(!isObject(v))return null;for(const [k,x] of Object.entries(v)){if(k==="automatic"||k==="legacyPendingValue"||k==="legacyOverride"||k==="manualOverride")return `${p}.${k}`;const n=scan(x,`${p}.${k}`);if(n)return n;}return null;};
   const forbiddenPath=scan(body.data);if(forbiddenPath)return fail(400,"UNKNOWN_FIELD",`${forbiddenPath} is server-managed.`);
   const candidate=deepMerge(data,body.data);
   candidate.imageColor=canonicalImageColor(candidate.imageColor);
   const nativeLanguageName=normalizedNativeLanguageName(candidate.nativeLanguageName);
   if(nativeLanguageName===null)return fail(422,"VALIDATION_ERROR","data.nativeLanguageName must contain 1 to 64 characters after trimming.");
   candidate.nativeLanguageName=nativeLanguageName;
   const skillError=normalizeSkillData(candidate);if(skillError)return fail(422,skillError==="skills.identity"?"INVALID_SKILL_IDENTITY":skillError==="skills.specialty"?"INVALID_SKILL_SPECIALTY":skillError==="skills.adjustment"?"INVALID_SKILL_ADJUSTMENT":skillError==="skills.duplicate"?"DUPLICATE_SKILL_KEY":skillError==="skills.duplicateCustom"?"DUPLICATE_CUSTOM_SKILL":"VALIDATION_ERROR","Skill data is invalid.");
   const unknown=unknownDataField(candidate);if(unknown)return fail(400,"UNKNOWN_FIELD",`Unknown field: ${unknown}.`);
   const invalid=validateData(candidate);if(invalid)return fail(422,"VALIDATION_ERROR","Character data is invalid.",[{path:invalid,code:"INVALID_VALUE",message:"Invalid field."}]);
   Object.assign(data,candidate);
  }
  try{recompute(data);}catch(error){
   if(error instanceof Error&&error.message==="DB_RANGE")return fail(422,"VALIDATION_ERROR","STR + SIZ must be at least 2.");
   if(error instanceof Error&&error.message==="CALCULATED_VALUE_RANGE")return fail(422,"VALIDATION_ERROR","A calculated value exceeds the supported numeric range.");
   throw error;
  }
  if(!validCurrents(data))return fail(422,"VALIDATION_ERROR","Invalid resource current value.");
  if(template.type==="tosuzu"){
   data.occupation="学生";
   if(!ensureTosuzuSkills(data))return fail(422,"TOSUZU_TEMPLATE_CONSTRAINT","戸鈴高校の探索者は、職業「学生」と固定技能のその他 +15 が必要です。");
   const skillError=normalizeSkillData(data);if(skillError)return fail(422,skillError==="skills.identity"?"INVALID_SKILL_IDENTITY":skillError==="skills.specialty"?"INVALID_SKILL_SPECIALTY":skillError==="skills.adjustment"?"INVALID_SKILL_ADJUSTMENT":skillError==="skills.duplicate"?"DUPLICATE_SKILL_KEY":skillError==="skills.duplicateCustom"?"DUPLICATE_CUSTOM_SKILL":"VALIDATION_ERROR","Skill data is invalid.");
  }
  const status=body.status??"alive",tags=body.tags??[],visibility=body.visibility??"everyone",isDraft=body.isDraft??true;
  if(!["alive","dead","retired","missing"].includes(status as string)||!Array.isArray(tags)||!tags.every(t=>typeof t==="string")||!["everyone","spoiler","creator"].includes(visibility as string)||typeof isDraft!=="boolean")return fail(422,"VALIDATION_ERROR","Character metadata is invalid.");
  const initialTags=template.type==="tosuzu"?[...new Set([...tags,"戸鈴高校",`${template.grade}年${template.class}組`])]:tags;
  const dup=validateIds(data);if(dup)return fail(422,dup.code,"Character contains duplicate or invalid item IDs.",[{path:dup.path,code:dup.code,message:"Invalid or duplicate item ID.",...(dup.itemId?{itemId:dup.itemId}:{})}]);
  if(data.portraitAssetId){const asset=await env.DB.prepare("SELECT id FROM player_assets WHERE id=? AND owner_player_id=?").bind(data.portraitAssetId,auth.player.id).first();if(!asset)return fail(404,"ASSET_NOT_FOUND","Image not found in your image library.");}
  await env.DB.prepare(`INSERT INTO library_characters(id,owner_player_id,creator_player_id,name,status,tags_json,template_json,visibility,spoiler_guard,data_json,is_draft,revision,created_at,updated_at,last_used_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,1,?,?,?)`)
   .bind(id,auth.player.id,auth.player.id,name,status,JSON.stringify(initialTags),JSON.stringify(template),storedVisibility(visibility as LibraryCharacter["visibility"]),visibility==="spoiler"?1:0,JSON.stringify(data),isDraft?1:0,timestamp,timestamp,timestamp).run();
  const row=await env.DB.prepare(`SELECT ${columns} FROM library_characters WHERE id=?`).bind(id).first<Row>();
  return row?ok(fromRow(row),201):fail(500,"INTERNAL_ERROR","Character could not be loaded after creation.");
 }
 let characterId:string;
 try{characterId=decodeURIComponent((otherRooms??item)![1]);}catch{return fail(400,"INVALID_INPUT","Character ID encoding is invalid.");}
 if(!idPattern.test(characterId))return fail(400,"INVALID_INPUT","Character ID is invalid.");
 if(otherRooms){
  const library=await env.DB.prepare("SELECT id,visibility,spoiler_guard,creator_player_id FROM library_characters WHERE id=?").bind(characterId).first<{id:string;visibility:"everyone"|"creator";spoiler_guard:number;creator_player_id:string}>();
  if(!library||library.visibility!=="everyone"&&!library.spoiler_guard&&library.creator_player_id!==auth.player.id)return fail(404,"CHARACTER_NOT_FOUND","Character not found.");
  if(library.visibility!=="everyone")return ok({count:null});
  const result=await env.DB.prepare("SELECT COUNT(DISTINCT room_id) AS count FROM board_characters JOIN rooms r ON r.id=room_id AND r.is_archived=0 WHERE library_character_id=? AND room_id<>? AND is_removed=0 AND library_visibility='everyone' AND secret_presentation='name-and-portrait'").bind(characterId,auth.claims.roomId).first<{count:number}>();
  return ok({count:Number(result?.count??0)});
 }
 const existing=await env.DB.prepare(`SELECT ${columns} FROM library_characters WHERE id=?`).bind(characterId).first<Row>();
 if(!existing)return fail(404,"CHARACTER_NOT_FOUND","Character not found.");
 const visible=existing.visibility==="everyone"||existing.creator_player_id===auth.player.id;
 if(request.method==="GET")return visible||existing.spoiler_guard===1?ok(readSheet(existing,auth.player.id)):fail(404,"CHARACTER_NOT_FOUND","Character not found.");
 if(existing.spoiler_guard===1&&existing.creator_player_id!==auth.player.id)return fail(403,"FORBIDDEN","Only the creator can modify this character.");
 if(request.method==="DELETE"){
  if(existing.owner_player_id!==auth.player.id&&existing.creator_player_id!==auth.player.id)return fail(403,"FORBIDDEN","Only the owner or creator can delete this character.");
  const timestamp=uniqueTimestamp();
  const libraryGuard="EXISTS(SELECT 1 FROM library_characters WHERE id=? AND revision=? AND owner_player_id=? AND creator_player_id=?)";
  const guard=[characterId,existing.revision,existing.owner_player_id,existing.creator_player_id];
  const statements=[
   env.DB.prepare(`SELECT DISTINCT room_id FROM board_characters WHERE library_character_id=? AND ${libraryGuard}`).bind(characterId,...guard),
   env.DB.prepare(`UPDATE logs SET board_character_id=NULL WHERE board_character_id IN (SELECT id FROM board_characters WHERE library_character_id=?) AND ${libraryGuard}`).bind(characterId,...guard),
   env.DB.prepare(`DELETE FROM history WHERE entity_type='boardCharacter' AND entity_id IN (SELECT id FROM board_characters WHERE library_character_id=?) AND ${libraryGuard}`).bind(characterId,...guard),
   env.DB.prepare(`DELETE FROM history WHERE entity_type='libraryCharacter' AND entity_id=? AND ${libraryGuard}`).bind(characterId,...guard),
   env.DB.prepare(`UPDATE rooms SET revision=revision+1,updated_at=? WHERE id IN (SELECT room_id FROM board_characters WHERE library_character_id=?) AND ${libraryGuard}`).bind(timestamp,characterId,...guard),
   env.DB.prepare(`DELETE FROM board_characters WHERE library_character_id=? AND ${libraryGuard}`).bind(characterId,...guard),
   env.DB.prepare("DELETE FROM library_characters WHERE id=? AND revision=? AND owner_player_id=? AND creator_player_id=?")
    .bind(characterId,existing.revision,existing.owner_player_id,existing.creator_player_id)
  ];
  const results=await env.DB.batch(statements);
  // meta.changes also counts rows deleted by triggers (portrait references), so only 0 means the guard failed.
  if(!results[results.length-1]?.meta?.changes)return fail(409,"CHARACTER_REVISION_CONFLICT","Character changed while it was being deleted. Reload and retry.");
  const roomRows=(results[0]?.results??[]) as Array<{room_id:string}>;
  const rooms=[...new Set(roomRows.map(row=>row.room_id))];
  const revisions:Record<string,number>={};
  for(const roomId of rooms){const r=await env.DB.prepare("SELECT revision FROM rooms WHERE id=?").bind(roomId).first<{revision:number}>();if(r)revisions[roomId]=r.revision;}
  await publishCharacterChange(env,rooms,{type:"character.deleted",roomRevisions:revisions});
  return ok({id:characterId,deleted:true,affectedRoomRevisions:revisions});
 }
 if(!visible)return fail(404,"CHARACTER_NOT_FOUND","Character not found.");
 let rawBody: unknown;
 let imported: PreparedImage | undefined;
 if(request.headers.get("content-type")?.toLowerCase().startsWith("multipart/form-data")){
  if(existing.owner_player_id!==auth.player.id && existing.creator_player_id!==auth.player.id)
   return fail(404,"CHARACTER_NOT_FOUND","Character not found.");
  const form=await imageForm(request);
  if(form instanceof Response)return form;
  const payload=form.get("character");
  if(typeof payload!=="string" || form.getAll("character").length!==1 || form.getAll("image").length!==1)
   return fail(400,"INVALID_INPUT","One character and image are required.");
  try{rawBody=JSON.parse(payload);}catch{return fail(400,"INVALID_INPUT","Invalid character JSON.");}
  if(!isObject(rawBody)||!isObject(rawBody.patch))return fail(400,"INVALID_INPUT","Invalid patch.");
  const image=await prepareImage(env,auth.player.id,form.get("image"));
  if(image instanceof Response)return image;
  imported=image;
  const patch=rawBody.patch;
  if(patch.data!==undefined&&!isObject(patch.data))return fail(422,"VALIDATION_ERROR","data must be an object.");
  patch.data={...patch.data,portraitAssetId:image.id};
 }else rawBody=await request.json().catch(()=>null);
 if(!isObject(rawBody)||!Number.isSafeInteger(rawBody.revision)||Number(rawBody.revision)<0||!isObject(rawBody.patch)||Object.keys(rawBody.patch).length===0)return fail(400,"INVALID_INPUT","revision and a non-empty patch object are required.");
 const body=rawBody as {revision:number;patch:Record<string,any>};
 for(const key of Object.keys(body.patch)){if(forbidden.has(key))return fail(400,"UNKNOWN_FIELD",`Field ${key} is server-managed.`);if(!allowedTop.has(key))return fail(400,"UNKNOWN_FIELD",`Unknown field: ${key}.`);}
 if(body.patch.data!==undefined&&!isObject(body.patch.data))return fail(422,"VALIDATION_ERROR","data must be an object.");
 if(hasInvalidImageColorInput(body.patch.data))return fail(400,"INVALID_INPUT","data.imageColor must be null or a #RRGGBB hex color.");
 if(isObject(body.patch.data)){
  const scan=(v:unknown,p="data"):string|null=>{if(!isObject(v))return null;for(const [k,x] of Object.entries(v)){if(k==="automatic"||k==="legacyPendingValue"||k==="legacyOverride"||k==="manualOverride")return `${p}.${k}`;const n=scan(x,`${p}.${k}`);if(n)return n;}return null;};
  const forbiddenPath=scan(body.patch.data);if(forbiddenPath)return fail(400,"UNKNOWN_FIELD",`${forbiddenPath} is server-managed.`);
 }
 if(body.patch.visibility!==undefined&&!["everyone","spoiler","creator"].includes(body.patch.visibility))return fail(422,"VALIDATION_ERROR","visibility is invalid.");
 if(body.patch.visibility==="spoiler"&&existing.creator_player_id!==auth.player.id)return fail(403,"FORBIDDEN","Only the creator can enable spoiler protection.");
 const before=fromRow(existing);
 if(Number(body.revision)!==existing.revision)return fail(409,"CHARACTER_REVISION_CONFLICT","Character changed. Reload and retry.");
 const patchedName=body.patch.name===undefined?undefined:normalizedCharacterName(body.patch.name);
 if(body.patch.name!==undefined&&patchedName===null)return fail(422,"VALIDATION_ERROR","name must contain 1 to 120 grapheme clusters after trimming.");
 const next={...before,...body.patch,...(patchedName!==undefined?{name:patchedName}:{}),data:body.patch.data?deepMerge(before.data,body.patch.data):before.data} as LibraryCharacter;
 if(before.data.skills.some(skill=>skill.key==="cthulhuMythos")&&(!Array.isArray(next.data.skills)||!next.data.skills.some(skill=>skill.key==="cthulhuMythos")))return fail(422,"CTHULHU_MYTHOS_SKILL_REQUIRED","The Cthulhu Mythos skill cannot be removed.");
 next.data.imageColor=canonicalImageColor(next.data.imageColor);
 const nativeLanguageName=normalizedNativeLanguageName(next.data.nativeLanguageName);
 if(nativeLanguageName===null)return fail(422,"VALIDATION_ERROR","data.nativeLanguageName must contain 1 to 64 characters after trimming.");
 next.data.nativeLanguageName=nativeLanguageName;
 if(before.template.type==="tosuzu"){
  if(next.data.occupation!=="学生"||!ensureTosuzuSkills(next.data))return fail(422,"TOSUZU_TEMPLATE_CONSTRAINT","戸鈴高校の探索者は、職業「学生」と回避・隠れる・忍び歩きのその他 +15 を変更できません。");
 }
 const skillError=normalizeSkillData(next.data,before.data.skills);if(skillError)return fail(422,skillError==="skills.identity"?"INVALID_SKILL_IDENTITY":skillError==="skills.specialty"?"INVALID_SKILL_SPECIALTY":skillError==="skills.adjustment"?"INVALID_SKILL_ADJUSTMENT":skillError==="skills.duplicate"?"DUPLICATE_SKILL_KEY":skillError==="skills.duplicateCustom"?"DUPLICATE_CUSTOM_SKILL":"VALIDATION_ERROR","Skill data is invalid.");
 if(body.patch.data)clearPendingLegacyValueForExplicitModifier(next.data,body.patch.data);
 if(body.patch.status!==undefined&&!["alive","dead","retired","missing"].includes(body.patch.status))return fail(422,"VALIDATION_ERROR","status is invalid.");
 if(body.patch.tags!==undefined&&(!Array.isArray(body.patch.tags)||!body.patch.tags.every((x:unknown)=>typeof x==="string")))return fail(422,"VALIDATION_ERROR","tags must be strings.");
 if(body.patch.isDraft!==undefined&&typeof body.patch.isDraft!=="boolean")return fail(422,"VALIDATION_ERROR","isDraft must be boolean.");
 const unknown=unknownDataField(next.data);if(unknown)return fail(400,"UNKNOWN_FIELD",`Unknown field: ${unknown}.`);
 const dataError=validateData(next.data);if(dataError)return fail(422,"VALIDATION_ERROR","Character data is invalid.",[{path:dataError,code:"INVALID_VALUE",message:"Invalid field."}]);
 const idsError=validateIds(next.data);if(idsError)return fail(422,idsError.code,"Character contains duplicate or invalid item IDs.",[{path:idsError.path,code:idsError.code,message:"Invalid or duplicate item ID.",...(idsError.itemId?{itemId:idsError.itemId}:{})}]);
 try{recompute(next.data,before.data);}catch(error){
  if(error instanceof Error&&error.message==="DB_RANGE")return fail(422,"VALIDATION_ERROR","STR + SIZ must be at least 2.");
  if(error instanceof Error&&error.message==="CALCULATED_VALUE_RANGE")return fail(422,"VALIDATION_ERROR","A calculated value exceeds the supported numeric range.");
  throw error;
 }
 if(!validCurrents(next.data))return fail(422,"VALIDATION_ERROR","Invalid resource current value.");
 const portraitChanged=next.data.portraitAssetId!==before.data.portraitAssetId;
 if(before.data.skills.some(skill=>skill.key==="cthulhuMythos")&&!next.data.skills.some(skill=>skill.key==="cthulhuMythos"))
  return fail(422,"VALIDATION_ERROR","The Cthulhu Mythos skill cannot be removed.",[{path:"data.skills",code:"REQUIRED_SKILL",message:"cthulhuMythos must be retained."}]);
 if(!imported&&portraitChanged&&next.data.portraitAssetId){const asset=await env.DB.prepare("SELECT id FROM player_assets WHERE id=? AND owner_player_id=?").bind(next.data.portraitAssetId as string,auth.player.id).first();if(!asset)return fail(404,"ASSET_NOT_FOUND","Image not found in your image library.");}
 const nextVisibility=next.visibility;
 const timestamp=uniqueTimestamp();
  const same=JSON.stringify({...next,revision:before.revision,updatedAt:before.updatedAt})===JSON.stringify(before);
 if(same){
  const usedAt=uniqueTimestamp();
  const used=await env.DB.prepare(`UPDATE library_characters SET last_used_at=? WHERE id=? AND revision=? AND (visibility='everyone' OR creator_player_id=?) RETURNING ${columns}`)
   .bind(usedAt,characterId,existing.revision,auth.player.id).first<Row>();
  return used?ok(fromRow(used)):fail(409,"CHARACTER_REVISION_CONFLICT","Character changed. Reload and retry.");
 }
 const foreignPortrait=nextVisibility==="creator"&&before.visibility!=="creator"&&!!next.data.portraitAssetId&&
  (imported ? imported.playerId!==existing.creator_player_id :
   !!(await env.DB.prepare("SELECT id FROM player_assets WHERE id=? AND owner_player_id<>?").bind(next.data.portraitAssetId,existing.creator_player_id).first()));
 const visibilityChanged=nextVisibility!==before.visibility;
  const nameChanged=next.name!==before.name;
  const profileChanged=nameChanged||next.data.occupation!==before.data.occupation||next.data.imageColor!==before.data.imageColor;
  const boardPresentationChanged=visibilityChanged||portraitChanged||profileChanged;
  // Removed characters read the current profile on return. Keep the existing
  // tombstone handling for visibility and portrait references.
  const liveRowsOnly=profileChanged&&!visibilityChanged&&!portraitChanged;
  const liveFilter=liveRowsOnly?" AND is_removed=0":"";
  const statements:any[]=[
   env.DB.prepare(`SELECT DISTINCT room_id FROM board_characters WHERE library_character_id=?${liveFilter}`).bind(characterId),
   env.DB.prepare(`UPDATE library_characters SET name=?,status=?,tags_json=?,visibility=?,spoiler_guard=?,data_json=?,is_draft=?,revision=revision+1,updated_at=?,last_used_at=? WHERE id=? AND revision=? AND (visibility='everyone' OR creator_player_id=?)${imported ? ' AND EXISTS(SELECT 1 FROM player_assets WHERE id=?)' : ''} RETURNING ${columns}`)
    .bind(next.name,next.status,JSON.stringify(next.tags),storedVisibility(next.visibility),next.visibility==="spoiler"?1:0,JSON.stringify(next.data),next.isDraft?1:0,timestamp,timestamp,characterId,Number(body.revision),auth.player.id,...(imported?[imported.id]:[]))
  ];
  if(boardPresentationChanged){
   const assignments:string[]=[];
   const bindings:any[]=[];
   if(nameChanged){assignments.push("name=?");bindings.push(next.name);}
   if(visibilityChanged){assignments.push("library_visibility=?");bindings.push(storedVisibility(nextVisibility));}
   if(portraitChanged){assignments.push("portrait_asset_id=?");bindings.push(next.data.portraitAssetId as string|null);}
   assignments.push("board_revision=board_revision+1","updated_at=?");
   bindings.push(timestamp,characterId,characterId,Number(body.revision)+1,timestamp);
   statements.push(env.DB.prepare(`UPDATE board_characters SET ${assignments.join(",")} WHERE library_character_id=?${liveFilter} AND EXISTS (SELECT 1 FROM library_characters WHERE id=? AND revision=? AND updated_at=?)`).bind(...bindings));
   statements.push(env.DB.prepare(
    `UPDATE rooms SET revision=revision+1,updated_at=? WHERE id IN (SELECT room_id FROM board_characters WHERE library_character_id=? AND updated_at=?${liveFilter}) AND EXISTS (SELECT 1 FROM library_characters WHERE id=? AND revision=? AND updated_at=?)`
   ).bind(timestamp,characterId,timestamp,characterId,Number(body.revision)+1,timestamp));
  }
  // Read affected room IDs inside the same D1 batch as the Library and Board updates.
  // The upload and character reference become visible together, only for the expected revision.
  if(imported)statements.splice(1,0,insertImage(env.DB,imported,{characterId,revision:body.revision}));
  let batchResults;
  try {
   if(imported)await putImage(env,imported);
   batchResults=await env.DB.batch(statements);
  } catch(error) {
   if(!imported)throw error;
   // A lost D1 response may follow a successful commit. Never delete a referenced object.
   await discardUncommittedImage(env,imported);
   if(error instanceof Error && error.message.includes("PLAYER_QUOTA_EXCEEDED"))
    return fail(413,"PLAYER_QUOTA_EXCEEDED","Image quota exceeded.");
   return fail(503,"IMPORT_SAVE_FAILED","Check the saved character before trying again.");
  }
  // A later edit can commit before a separate SELECT, masking this write and suppressing its resync.
  const update=batchResults[imported?2:1].results[0] as Row | undefined;
  if(!update){
   if(imported)await discardUncommittedImage(env,imported);
   return fail(409,"CHARACTER_REVISION_CONFLICT","Character changed. Reload and retry.");
  }
  const roomRows=(batchResults[0]?.results??[]) as Array<{room_id:string}>;
  const rooms=[...new Set(roomRows.map(row=>row.room_id))];
  const revisions:Record<string,number>={};
  if(boardPresentationChanged)for(const roomId of rooms){const r=await env.DB.prepare("SELECT revision FROM rooms WHERE id=?").bind(roomId).first<{revision:number}>();if(r)revisions[roomId]=r.revision;}
  // Library edits can change the manual-sync preview even when the board snapshot stays unchanged.
  const beforeSync=librarySnapshot(before.data,before.status),afterSync=librarySnapshot(next.data,next.status);
  const syncChanged=syncCategories.some(key=>JSON.stringify(syncValue(beforeSync,key))!==JSON.stringify(syncValue(afterSync,key)));
  if(rooms.length&&(boardPresentationChanged||syncChanged))await publishCharacterChange(env,rooms,{type:visibilityChanged?"character.visibility-changed":"character.updated",characterId,roomRevisions:revisions});
 const meta=visibilityChanged&&nextVisibility==="creator"?{visibilityUpdate:{visibility:"creator",...(foreignPortrait?{warning:"FOREIGN_ASSET_WILL_BE_HIDDEN"}:{})}}:undefined;
 if(visibilityChanged&&nextVisibility==="creator"&&auth.player.id!==existing.creator_player_id)return ok({id:characterId,visibility:"creator"},200,meta);
 return ok(fromRow(update),200,meta);
}

// Validate a manual synchronization through the same derived-value rules as Library edits.
export function prepareSyncedCharacterData(data:LibraryCharacterData,previous:LibraryCharacterData):LibraryCharacterData|null{
 try{
  recompute(data,previous);
  return validateData(data)===null?data:null;
 }catch{return null;}
}

async function discardUncommittedImage(env:Env,image:PreparedImage){
 try{
  const found=await env.DB.prepare("SELECT id FROM player_assets WHERE id=?").bind(image.id).first();
  if(!found)await env.ASSETS.delete(image.key);
 }catch{console.error("[assets] verify uncommitted image",image.id);}
}
