/**
 * いあきゃらの描画済み閲覧ページを一時解析する。
 * HTML本文・画像URL・個人情報はログやDBへ保存しない。
 */
export interface IacharaSkill {
  name: string;
  specialty: string | null;
  base: number;
  occupation: number;
  interest: number;
  growth: number;
  other: number;
  total: number;
}
export interface IacharaSheet {
  name: string;
  info: [string, string][];
  abilities: Record<"str"|"con"|"pow"|"dex"|"app"|"siz"|"int"|"edu", number>;
  derived: { san: number; hp: number; mp: number; damageBonus: string; idea: number; luck: number; knowledge: number };
  skills: IacharaSkill[];
  portraitUrl: string | null;
}
export class IacharaParseError extends Error {
  constructor(message = "The character sheet structure was not recognized.") { super(message); this.name = "IacharaParseError"; }
}
const ABILITY_LABELS: Record<string, keyof IacharaSheet["abilities"]> = {
  STR:"str", 筋力:"str", CON:"con", 体力:"con", POW:"pow", 精神力:"pow",
  DEX:"dex", 敏捷:"dex", 敏捷性:"dex", APP:"app", 外見:"app",
  SIZ:"siz", 体格:"siz", INT:"int", 知性:"int", EDU:"edu", 教育:"edu",
};
const DERIVED_LABELS: Record<string, keyof IacharaSheet["derived"]> = {
  SAN:"san", 正気度:"san", HP:"hp", MP:"mp", DB:"damageBonus", ダメージボーナス:"damageBonus",
  アイデア:"idea", 幸運:"luck", 知識:"knowledge",
};
const INFO_LABELS = new Set(["ふりがな","職業","年齢","性別","身長","体重","出身","誕生日","髪の色","瞳の色","肌の色"]);
function decodeText(value: string): string {
  return value.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi," ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi," ")
    .replace(/<[^>]+>/g," ")
    .replace(/&nbsp;|&#160;/gi," ")
    .replace(/&amp;/gi,"&").replace(/&lt;/gi,"<").replace(/&gt;/gi,">")
    .replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'")
    .replace(/&#(\d+);/g,(_,n:string)=>String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi,(_,n:string)=>String.fromCodePoint(parseInt(n,16)))
    .replace(/[\u3000\s]+/g," ").trim();
}
function cellRows(table: string): string[][] {
  return [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(row =>
    [...row[1].matchAll(/<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi)].map(cell=>decodeText(cell[1]))
  ).filter(row=>row.length>0);
}
function numeric(value: string, blankAsZero = false): number | null {
  if(!value.trim())return blankAsZero?0:null;
  const match=value.replace(/,/g,"").match(/-?\d+/);
  if(!match)return null;
  const n=Number(match[0]);
  return Number.isSafeInteger(n)&&n>=0&&n<=10000?n:null;
}
function splitSkillName(value:string):{name:string;specialty:string|null}{
  const m=value.match(/^(.+?)[（(](.+?)[）)]$/)??value.match(/^(.+?)〈(.+?)〉$/);
  return m?{name:m[1].trim(),specialty:m[2].trim()||null}:{name:value.trim(),specialty:null};
}
export function parseIacharaRenderedHtml(html: string): IacharaSheet {
  if(!html||html.length>4_000_000)throw new IacharaParseError();
  const tables=[...html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)].map(m=>cellRows(m[1]));
  const pairs = new Map<string,string>();
  const skillHeaders=["初期","職業","興味","成長","他","合計"];
  for(const rows of tables){
    const isSkillTable=rows.some(row=>skillHeaders.every(h=>row.some(cell=>cell===h||cell.startsWith(h+"値"))));
    if(isSkillTable)continue;
    for(const row of rows){
    if(row.length===2&&row[0])pairs.set(row[0].replace(/[：:]$/,"").trim(),row[1]);
    if(row.length>=4){
      for(let i=0;i+1<row.length;i+=2)if(row[i])pairs.set(row[i].replace(/[：:]$/,"").trim(),row[i+1]);
    }
  }}
  const heading=html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1]??html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]??"";
  const name=pairs.get("名前")?.trim()||decodeText(heading).replace(/\s*[-|｜].*$/,"").trim();
  const abilities={} as IacharaSheet["abilities"];
  for(const [label,key] of Object.entries(ABILITY_LABELS)){
    const value=pairs.get(label);
    if(value!==undefined){const n=numeric(value);if(n!==null)abilities[key]=n;}
  }
  const abilityKeys=["str","con","pow","dex","app","siz","int","edu"] as const;
  if(!name||abilityKeys.some(k=>!Number.isSafeInteger(abilities[k])))throw new IacharaParseError("Required character information or ability values are missing.");

  const derived={} as IacharaSheet["derived"];
  for(const [label,key] of Object.entries(DERIVED_LABELS)){
    const value=pairs.get(label);
    if(value!==undefined){
      if(key==="damageBonus")derived.damageBonus=value.trim();
      else {const n=numeric(value);if(n!==null)derived[key]=n;}
    }
  }
  const derivedKeys=["san","hp","mp","idea","luck","knowledge"] as const;
  if(derivedKeys.some(k=>!Number.isSafeInteger(derived[k]))||typeof derived.damageBonus!=="string")
    throw new IacharaParseError("Required derived values are missing.");

  const info:[string,string][]=[];
  for(const label of INFO_LABELS){const value=pairs.get(label);if(value!==undefined&&value.trim())info.push([label,value.trim()]);}

  let skills:IacharaSkill[]=[];
  const headers=skillHeaders;
  for(const rows of tables){
    const headerIndex=rows.findIndex(row=>headers.every(h=>row.some(cell=>cell===h||cell.startsWith(h+"値"))));
    if(headerIndex<0)continue;
    const parsed:IacharaSkill[]=[];
    for(const row of rows.slice(headerIndex+1)){
      if(row.length<7)continue;
      const rawName=row[0].trim();
      if(!rawName||/^(合計|合 計|ポイント|職業P|興味P)$/.test(rawName))continue;
      const nums=row.slice(1,7).map(value=>numeric(value,true));
      if(nums.some(n=>n===null))throw new IacharaParseError("A skill row contains an unreadable value.");
      const split=splitSkillName(rawName);
      parsed.push({name:split.name,specialty:split.specialty,base:nums[0]!,occupation:nums[1]!,interest:nums[2]!,growth:nums[3]!,other:nums[4]!,total:nums[5]!});
    }
    if(parsed.length){skills=parsed;break;}
  }
  if(!skills.length)throw new IacharaParseError("The skill table was not found or contained no readable rows.");
  // The image URL is deliberately never returned or retained by the preview API.
  return {name,info,abilities,derived,skills,portraitUrl:null};
}
