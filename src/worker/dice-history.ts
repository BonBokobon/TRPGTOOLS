import type { Log } from "../shared/models";
import type { DiceFailure } from "../shared/dice-notices";
import type { Detail } from "./dice-engine";
import { authenticate, type Env } from "./auth";

export interface RollData {
  members:string[];
  viewers:string[];
  restricted:boolean;
  characterId:string|null;
  referenced:boolean;
  creator:string|null;
  speakerDisplayName:string;
  isAnonymous:boolean;
  detail:Detail;
  dice:number[];
  outcome:string;
  code?:DiceFailure;
}
export interface Receipt {
  chat_tab_id?:string|null;
  tab_viewers?:string|null;
  id:string;
  room_id:string;
  actor:string;
  fingerprint:string;
  state:"pending"|"success"|"failed"|"interrupted"|"changed"|"noop"|"skipped";
  data:string;
  stage:number;
  revision:number;
  published_by:string|null;
  created_at:string;
  creator?:string;
  removed?:number;
  drawing:number;
  deadline:number;
  generation:string|null;
  open_values?:number;
}

// Use the library authority, not the cached visibility on a board row.
export const selectRoll = `SELECT d.*,bc.is_removed AS removed,lc.creator_player_id AS creator,
 (bc.is_removed=0 AND (lc.visibility='everyone' OR lc.spoiler_guard=1) AND bc.secret_presentation='name-and-portrait') AS open_values,
 (SELECT json_group_array(m.player_id) FROM chat_tabs t
    JOIN json_each(t.viewers) v JOIN room_players m ON m.room_id=t.room_id AND m.player_id=v.value
    WHERE t.room_id=d.room_id AND t.id=d.chat_tab_id AND t.deleted=0 AND m.role!='spectator') AS tab_viewers
 FROM dice_commands d LEFT JOIN board_characters bc
 ON bc.room_id=d.room_id AND bc.id=json_extract(d.data,'$.characterId')
 LEFT JOIN library_characters lc ON lc.id=bc.library_character_id`;

export function publicationOwner(row:Receipt, data:RollData) {
  if (data.referenced && row.removed===1) return row.creator===data.creator ? data.creator : null;
  return row.actor;
}

function inRollTab(row:Receipt, player:string):boolean {
  return row.chat_tab_id==null || JSON.parse(row.tab_viewers??"[]").includes(player);
}

export function project(row:Receipt, player:string) {
  if (!row.data || !inRollTab(row,player)) return null;
  const data:RollData=JSON.parse(row.data);
  const originalCreator=data.creator===player && row.creator===player;
  const removedReference=data.referenced && row.removed===1;
  const authorized=removedReference ? originalCreator : ((!data.restricted && (row.state==="success" || !!row.chat_tab_id)) || data.viewers.includes(player)) &&
    (!data.referenced || row.open_values===1 || originalCreator);
  const common={...(row.chat_tab_id?{chatTabId:row.chat_tab_id}:{}),id:row.id,createdAt:row.created_at,speakerDisplayName:data.speakerDisplayName,isAnonymous:data.isAnonymous};
  const identified=!data.isAnonymous || originalCreator;
  const detail=authorized && identified ? data.detail : undefined;
  if (row.state!=="success") {
    if (!row.chat_tab_id && !data.members.includes(player)) return null;
    if (!authorized || !identified) return {code:"DICE_ROLL_FAILED"};
    return {...common,state:row.state,detail,code:data.code ?? "DICE_EVALUATION_FAILED",stage:row.stage,
      stageExpression:detail?.activeExpression ?? detail?.expanded,
      resultUnknown:row.state==="interrupted" && row.drawing===1};
  }
  if (data.restricted && !row.published_by && !authorized) return null;
  const visibility=row.published_by?"published":data.restricted?"restricted":"public";
  return {...common,state:"success",visibility,detail,dice:data.dice,outcome:data.outcome,
    canPublish:visibility==="restricted" && (data.dice.length>0 || !!data.outcome) && authorized && publicationOwner(row,data)===player};
}

export function rollLog(row:Receipt, player:string, sequence:number):Log|null {
  const view=project(row,player);
  if (!view) {
    // Chat only. A missing projection can also mean that the tab is inaccessible.
    if (row.state!=="success" || row.actor===player || !row.data || row.published_by || !inRollTab(row,player)) return null;
    const data:RollData=JSON.parse(row.data);
    if (!data.restricted) return null;
    return {...(row.chat_tab_id?{chatTabId:row.chat_tab_id}:{}),id:row.id,roomId:row.room_id,
      createdAt:row.created_at,sequence,type:"dice",playerId:null,boardCharacterId:null,
      visibility:"players",visibleToPlayerIds:[],content:"シークレットダイス",
      speakerDisplayName:data.isAnonymous?"？？？":data.speakerDisplayName,isAnonymous:data.isAnonymous,
      payload:{secretPlaceholder:true}};
  }
  if (!("dice" in view) || !view.dice) return null;
  const result=view.detail?.finalText ?? [...view.dice,view.outcome].filter(String).join(" ・ ");
  const data:RollData=JSON.parse(row.data);
  const boardCharacterId=!data.isAnonymous && view.detail ? data.characterId : null;
  const command=view.detail?.original ?? "ダイス";
  // 公開後も本人のcontentには元式が残る。配布用の結果は公開確認と同じ範囲に限る。
  const sharedDice=view.visibility==="restricted" ? {} :
    view.visibility==="public" && !data.isAnonymous && !data.referenced
      ? {shareFullDice:true}
      : {sharedDiceResult:[...view.dice,view.outcome].filter(String).join(" ・ ")};
  return {...(row.chat_tab_id?{chatTabId:row.chat_tab_id}:{}),id:row.id,roomId:row.room_id,createdAt:row.created_at,sequence,type:"dice",playerId:null,boardCharacterId,
    visibility:view.visibility==="restricted"?"players":"everyone",visibleToPlayerIds:[],
    content:command+"\n"+result,speakerDisplayName:view.speakerDisplayName!,isAnonymous:!!view.isAnonymous,
    payload:{...sharedDice,canPublish:view.canPublish,dice:{rolls:view.dice}}};
}

export async function expireDice(db:D1Database, roomId:string) {
  return db.prepare(`UPDATE dice_commands SET state='interrupted',generation=NULL,deadline=NULL
    WHERE room_id=? AND state='pending' AND deadline<=? RETURNING id,command_id`).bind(roomId,Date.now())
    .all<{id:string;command_id:string}>();
}

export async function token(db:D1Database,room:string,actor:string,purpose:string,value:string,tabViewers?:string|null) {
  const id=crypto.randomUUID();
  // A tab edit may commit between the REST read and issuing the confirmation.
  const args=[id,room,actor,purpose,value,Date.now()+300000];
  const insert=tabViewers==null
    ? db.prepare("INSERT INTO dice_tokens VALUES(?,?,?,?,?,?)").bind(...args)
    : db.prepare(`INSERT INTO dice_tokens SELECT ?,?,?,?,?,?
        WHERE EXISTS (SELECT 1 FROM (${selectRoll} WHERE d.room_id=? AND d.id=?) WHERE tab_viewers=?)`)
        .bind(...args,room,value,tabViewers);
  const [,issued]=await db.batch([
    db.prepare("DELETE FROM dice_tokens WHERE expires<=?").bind(Date.now()),
    insert
  ]);
  return issued.meta.changes===1 ? id : null;
}

export async function handleDice(request:Request,env:Env) {
  const url=new URL(request.url);
  const match=url.pathname.match(/^\/api\/rooms\/([^/]+)\/dice\/(history|preview)$/);
  if (!match) return null;
  const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
  const denied=()=>reply({ok:false,error:{code:"FORBIDDEN"}},403);
  const invalid=()=>reply({ok:false,error:{code:"INVALID_INPUT"}},400);
  const auth=await authenticate(request,env);
  if (!auth || auth.claims.roomId!==match[1]) return denied();
  const {roomId,sub,role}=auth.claims;
  const db=env.DB;
  const member=await db.prepare("SELECT role FROM room_players WHERE room_id=? AND player_id=?").bind(roomId,sub).first();
  if (!member || member.role!==role) return denied();
  if (match[2]==="preview") {
    if (request.method!=="POST" || role==="spectator") return denied();
    const row=await db.prepare(selectRoll+" WHERE d.room_id=? AND d.id=? AND d.state='success'")
      .bind(roomId,url.searchParams.get("id")).first<Receipt>();
    const view=row && project(row,sub);
    if (!row || !view || !("canPublish" in view) || !view.canPublish) return denied();
    const previewId=await token(db,roomId,sub,"preview",row.id,row.chat_tab_id ? row.tab_viewers : null);
    if (!previewId) return denied();
    return reply({ok:true,data:{previewId,...(row.chat_tab_id?{chatTabId:row.chat_tab_id}:{}),speaker:view.speakerDisplayName,dice:view.dice,outcome:view.outcome}});
  }
  if (request.method!=="GET") return invalid();
  const raw=url.searchParams.get("limit")??"50";
  if (!/^[1-9]\d{0,2}$/.test(raw) || Number(raw)>100) return invalid();
  let before=Number.MAX_SAFE_INTEGER;
  const cursor=url.searchParams.get("before");
  const purpose="history:"+raw;
  if (cursor!==null) {
    const value=await db.prepare("SELECT value FROM dice_tokens WHERE token=? AND room_id=? AND actor=? AND purpose=? AND expires>?")
      .bind(cursor,roomId,sub,purpose,Date.now()).first<string>("value");
    if (!value) return invalid();
    before=Number(value);
  }
  const items=[];
  const limit=Number(raw);
  let boundary=before;
  while (items.length<=limit) {
    const rows=await db.prepare(selectRoll.replace("SELECT d.*","SELECT d.rowid AS position,d.*")+
      ` WHERE d.room_id=? AND d.rowid<? AND d.data IS NOT NULL AND d.state IN ('success','failed','interrupted')
        AND (d.chat_tab_id IS NULL OR EXISTS (SELECT 1 FROM json_each(tab_viewers) WHERE value=?))
        ORDER BY d.rowid DESC LIMIT 100`)
      .bind(roomId,before,sub).all<Receipt & {position:number}>();
    for (const row of rows.results) {
      before=row.position;
      const item=project(row,sub);
      if (!item) continue;
      if (items.length===limit) return reply({ok:true,data:{items,nextCursor:await token(db,roomId,sub,purpose,String(boundary))}});
      items.push(item);
      boundary=before;
    }
    if (rows.results.length<100) break;
  }
  return reply({ok:true,data:{items,nextCursor:null}});
}
