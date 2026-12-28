import type { PrivateNotesWrite, PrivateRoomNotes } from "../shared/models";
import { authenticate, type Env } from "./auth";
import { isRecord } from "./room-protocol";

const headers = { "Cache-Control": "private, no-store" };
const fail = (status:number, code:string, message:string) =>
  Response.json({ok:false,error:{code,message}}, {status,headers});
const ok = (data:PrivateRoomNotes) => Response.json({ok:true,data},{headers});

const validSaveId = (id:unknown) => typeof id==="string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
function validNotes(v:unknown):v is PrivateNotesWrite {
  return isRecord(v) && Object.keys(v).every(k=>["revision","memo","steps","saveId","previousSaveId"].includes(k)) &&
    (v.saveId===undefined || validSaveId(v.saveId)) &&
    (v.previousSaveId===undefined || (validSaveId(v.previousSaveId) && v.revision!==0)) &&
    Number.isSafeInteger(v.revision) && Number(v.revision)>=0 &&
    typeof v.memo==="string" && Array.isArray(v.steps) &&
    v.steps.every(step=>isRecord(step) && Object.keys(step).length===2 &&
      typeof step.s==="string" && !!step.s.trim() && typeof step.d==="boolean");
}

export async function handlePrivateNotes(request:Request,env:Env):Promise<Response|null>{
  const match=new URL(request.url).pathname.match(/^\/api\/rooms\/([^/]+)\/private-notes$/);
  if(!match)return null;
  const auth=await authenticate(request,env);
  if(!auth)return fail(401,"UNAUTHENTICATED","Session expired.");
  const {roomId,role,sub}=auth.claims;
  if(match[1]!==roomId || role==="spectator")return fail(403,"FORBIDDEN","Notes are unavailable.");
  if(request.method==="GET"){
    const row=await env.DB.prepare("SELECT revision,memo,steps_json FROM room_private_notes WHERE room_id=? AND player_id=?")
      .bind(roomId,sub).first<{revision:number;memo:string;steps_json:string}>();
    return ok(row?{revision:row.revision,memo:row.memo,steps:JSON.parse(row.steps_json)}:{revision:0,memo:"",steps:[]});
  }
  if(request.method!=="PATCH")return fail(405,"METHOD_NOT_ALLOWED","Use GET or PATCH.");
  // Bound the complete JSON before parsing, including requests without Content-Length.
  const reader=request.body?.getReader();
  if(!reader)return fail(400,"INVALID_INPUT","Expected notes.");
  const decoder=new TextDecoder();
  let text="",size=0;
  for(;;){
    const {done,value}=await reader.read();
    if(done)break;
    size+=value.byteLength;
    if(size>512*1024){
      await reader.cancel();
      return fail(413,"NOTES_TOO_LARGE","Notes exceed 512 KiB.");
    }
    text+=decoder.decode(value,{stream:true});
  }
  let input:unknown;
  try{input=JSON.parse(text+decoder.decode());}catch{return fail(400,"INVALID_INPUT","Invalid JSON.");}
  if(!validNotes(input))return fail(400,"INVALID_INPUT","Expected revision, memo and steps.");
  const {revision,memo,steps,saveId=null,previousSaveId=null}=input;
  // A stale update must never recreate missing data. Only revision zero can insert.
  const result=revision===0
    ?await env.DB.prepare(`INSERT INTO room_private_notes(room_id,player_id,memo,steps_json,revision,last_save_id)
       SELECT room_id,player_id,?,?,1,? FROM room_players WHERE room_id=? AND player_id=? AND role=?
       ON CONFLICT(room_id,player_id) DO NOTHING`).bind(memo,JSON.stringify(steps),saveId,roomId,sub,role).run()
    // A different tab can win the same revision. Check the prior write in the UPDATE itself.
    :await env.DB.prepare(`UPDATE room_private_notes SET memo=?,steps_json=?,revision=revision+1,last_save_id=?
       WHERE room_id=? AND player_id=? AND revision=?
       AND (? IS NULL OR last_save_id=?)
       AND EXISTS(SELECT 1 FROM room_players WHERE room_id=? AND player_id=? AND role=?)`)
       .bind(memo,JSON.stringify(steps),saveId,roomId,sub,revision,previousSaveId,previousSaveId,roomId,sub,role).run();
  if(result.meta.changes!==1)return fail(409,"NOTES_REVISION_CONFLICT","Reload notes before saving.");
  return ok({revision:revision+1,memo,steps});
}
