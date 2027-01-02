import { purgeExpiredRoom } from "./room-lifecycle";
import { hasGoogleLink } from "./google-login";
import {handleDice} from "./dice-history";
import { handlePrivateNotes } from "./private-notes";
import { handleAuth, type Env } from "./auth";
import { handleAssets } from "./assets";
import { handleCharacters } from "./characters";
import { handleIacharaPreview } from "./iachara";
import type { RoomRole } from "../shared/models";
export { RoomHub } from "./room-hub";

function cors(response:Response,request:Request,env:Env):Response{
 const origin=request.headers.get("Origin"),headers=new Headers(response.headers);
 if(origin&&origin===env.APP_ORIGIN){
  headers.set("Access-Control-Allow-Origin",origin);headers.set("Vary","Origin");
  headers.set("Access-Control-Allow-Methods","GET,POST,PATCH,DELETE,OPTIONS");
  headers.set("Access-Control-Allow-Headers","Authorization,Content-Type,x-bootstrap-secret");
  headers.set("Access-Control-Max-Age","86400");
 }
 return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
}
async function sha256(value:string):Promise<string>{
 const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value));
 return [...new Uint8Array(hash)].map(b=>b.toString(16).padStart(2,"0")).join("");
}
const jsonError=(status:number,code:string,message:string)=>Response.json({ok:false,error:{code,message}},{status});
export default {
 async scheduled(_controller:ScheduledController,env:Env){await purgeExpiredRoom(env);},
 async fetch(request:Request,env:Env,ctx:ExecutionContext):Promise<Response>{
  const origin=request.headers.get("Origin");
  if(request.method==="OPTIONS"){
   if(!origin||origin!==env.APP_ORIGIN)return new Response(null,{status:403});
   return cors(new Response(null,{status:204}),request,env);
  }
  const authResponse=await handleAuth(request,env);
  if(authResponse)return cors(authResponse,request,env);
  const diceResponse=await handleDice(request,env);
  if(diceResponse)return cors(diceResponse,request,env);
  const notesResponse=await handlePrivateNotes(request,env);
  if(notesResponse)return cors(notesResponse,request,env);
  const assetResponse=await handleAssets(request,env);
  if(assetResponse)return cors(assetResponse,request,env);
  const iacharaResponse=await handleIacharaPreview(request,env);
  if(iacharaResponse)return cors(iacharaResponse,request,env);
  const characterResponse=await handleCharacters(request,env);
  if(characterResponse)return cors(characterResponse,request,env);
  const url=new URL(request.url);
  if(url.pathname.startsWith("/api/rooms/")&&url.pathname.endsWith("/socket")){
   const roomId=url.pathname.split("/")[3],ticket=url.searchParams.get("ticket");
   if(request.headers.get("Origin")!==env.APP_ORIGIN||request.headers.get("Upgrade")?.toLowerCase()!=="websocket"||!ticket)return cors(jsonError(401,"INVALID_TICKET","A one-time socket ticket is required."),request,env);
   const ticketRow=await env.DB.prepare("DELETE FROM socket_tickets WHERE token_hash=? AND room_id=? AND expires_at>? RETURNING player_id,role,invite_id,invite_version,google_link_id")
    .bind(await sha256(ticket),roomId,new Date().toISOString()).first<{player_id:string;role:RoomRole;invite_id:string|null;invite_version:number|null;google_link_id:string|null}>();
   if(!ticketRow)return cors(jsonError(401,"INVALID_TICKET","Socket ticket is invalid, expired or already used."),request,env);
   const membership=await env.DB.prepare("SELECT role FROM room_players JOIN rooms ON rooms.id=room_id WHERE room_id=? AND player_id=? AND is_archived=0").bind(roomId,ticketRow.player_id).first<{role:string}>();
   if(!membership||membership.role!==ticketRow.role)return cors(jsonError(403,"FORBIDDEN","Room membership is no longer valid."),request,env);
   if(ticketRow.google_link_id&&!await hasGoogleLink(env,ticketRow.google_link_id,ticketRow.player_id))
    return cors(jsonError(403,"FORBIDDEN","Room membership is no longer valid."),request,env);
   if(ticketRow.invite_id){
    const invite=await env.DB.prepare("SELECT version,revoked_at,expires_at,player_id FROM invites WHERE id=?").bind(ticketRow.invite_id).first<{version:number;revoked_at:string|null;expires_at:string|null;player_id:string}>();
    if(!invite||invite.revoked_at||invite.player_id!==ticketRow.player_id||invite.version!==ticketRow.invite_version||(invite.expires_at&&invite.expires_at<=new Date().toISOString()))
     return cors(jsonError(401,"INVITE_REVOKED","Invite is no longer valid."),request,env);
   }
   const stub=env.ROOM_HUB.get(env.ROOM_HUB.idFromName(roomId)),headers=new Headers();
   headers.set("Upgrade","websocket");headers.set("x-room-id",roomId);headers.set("x-player-id",ticketRow.player_id);headers.set("x-player-role",ticketRow.role);if(ticketRow.invite_id)headers.set("x-invite-id",ticketRow.invite_id);
   return stub.fetch(new Request("https://room-hub/socket",{method:"GET",headers}));
  }
  if(url.pathname==="/api/health")return cors(Response.json({ok:true,data:{status:"ok"}}),request,env);
  return cors(jsonError(404,"NOT_FOUND","Not found."),request,env);
 }
};
