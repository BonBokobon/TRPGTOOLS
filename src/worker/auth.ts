import { lifecycle, returnToRoom } from "./room-lifecycle";
import { googleLogin, hasGoogleLink } from "./google-login";
import { playerName } from "../shared/player-name";
import type { RoomInvite, Player, RoomRole, AccountIdentity } from "../shared/models";

export interface BrowserRunBinding {
  quickAction(action: "content", options: {
    url: string;
    waitForTimeout?: number;
    actionTimeout?: number;
    allowRequestPattern?: string[];
  }): Promise<Response>;
}
export interface Env {
  GOOGLE_CLIENT_ID?:string; GOOGLE_KP_EMAIL?:string;
  DB: D1Database; APP_ORIGIN: string; SESSION_SECRET: string; BOOTSTRAP_SECRET: string;
  ROOM_HUB: DurableObjectNamespace; ASSETS: R2Bucket; BROWSER?: BrowserRunBinding;
}
interface SessionClaims {
  sub: string; roomId: string|null; role: RoomRole|null; iat: number; exp: number;
  inviteId?: string; inviteVersion?: number; googleLinkId?:string;
}
const encoder=new TextEncoder();
const b64url=(bytes:Uint8Array)=>btoa(String.fromCharCode(...bytes)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const fromB64url=(value:string)=>Uint8Array.from(atob(value.replace(/-/g,"+").replace(/_/g,"/")),c=>c.charCodeAt(0));
const fail=(status:number,code:string,message:string)=>new Response(JSON.stringify({ok:false,error:{code,message}}),{status,headers:{"content-type":"application/json; charset=utf-8"}});
const ok=<T>(data:T,status=200)=>new Response(JSON.stringify({ok:true,data}),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
const id=()=>crypto.randomUUID(), now=()=>new Date().toISOString();
const randomToken=()=>b64url(crypto.getRandomValues(new Uint8Array(32)));
// The landing page routes #invite= links to the board. Keep the token first.
function inviteUrl(appOrigin:string,requestUrl:URL,token:string):string{
 const fragment=new URLSearchParams({invite:token,api:requestUrl.origin});
 return `${appOrigin.replace(/\/$/,"")}/#${fragment}`;
}
async function digest(value:string):Promise<string>{
 const hash=await crypto.subtle.digest("SHA-256",encoder.encode(value));
 return [...new Uint8Array(hash)].map(b=>b.toString(16).padStart(2,"0")).join("");
}
async function hmac(secret:string,data:string):Promise<Uint8Array>{
 const key=await crypto.subtle.importKey("raw",encoder.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 return new Uint8Array(await crypto.subtle.sign("HMAC",key,encoder.encode(data)));
}
async function issueSession(env:Env,claims:Omit<SessionClaims,"iat"|"exp">):Promise<string>{
 const sec=Math.floor(Date.now()/1000),payload=b64url(encoder.encode(JSON.stringify({...claims,iat:sec,exp:sec+60*60*24*30})));
 const signed=`v1.${payload}`; return `${signed}.${b64url(await hmac(env.SESSION_SECRET,signed))}`;
}
async function verifySession(env:Env,token:string):Promise<SessionClaims|null>{
 try{
  const [version,payload,signature,...extra]=token.split(".");
  if(version!=="v1"||!payload||!signature||extra.length)return null;
  const expected=await hmac(env.SESSION_SECRET,`${version}.${payload}`),actual=fromB64url(signature);
  if(expected.length!==actual.length)return null;
  let diff=0;for(let i=0;i<expected.length;i++)diff|=expected[i]^actual[i];if(diff!==0)return null;
  const c=JSON.parse(new TextDecoder().decode(fromB64url(payload))) as SessionClaims;
  if(!c.sub||(!c.roomId&&!c.inviteId&&!c.googleLinkId)||c.exp<=Math.floor(Date.now()/1000))return null;
  return c;
 }catch{return null;}
}
async function principal(request:Request,env:Env):Promise<{claims:SessionClaims;player:Player}|null>{
 const token=request.headers.get("authorization")?.replace(/^Bearer\s+/i,"");if(!token)return null;
 const claims=await verifySession(env,token);if(!claims)return null;
 const row=await env.DB.prepare("SELECT id,display_name,is_kp,created_at,updated_at FROM players WHERE id=?").bind(claims.sub).first<any>();
 if(!row)return null;
 if(claims.inviteId){
  const invite=await env.DB.prepare("SELECT version,revoked_at,expires_at,player_id FROM invites WHERE id=?").bind(claims.inviteId).first<any>();
  if(!invite||invite.revoked_at||invite.version!==claims.inviteVersion||invite.player_id!==claims.sub||(invite.expires_at&&invite.expires_at<=now()))return null;
  if(!claims.roomId){
   const only=await env.DB.prepare(`SELECT room_id,role FROM room_players WHERE player_id=?
    UNION ALL SELECT room_id,role FROM room_departures WHERE player_id=? LIMIT 2`).bind(claims.sub,claims.sub).all<{room_id:string;role:RoomRole}>();
   if(only.results.length===1){claims.roomId=only.results[0].room_id;claims.role=only.results[0].role;}
  }
 }else if(claims.googleLinkId){
  if(!await hasGoogleLink(env,claims.googleLinkId,claims.sub))return null;
 }else if(!row.is_kp)return null;
 return {claims,player:{id:row.id,displayName:row.display_name,isKp:!!row.is_kp,createdAt:row.created_at,updatedAt:row.updated_at}};
}
type Principal = NonNullable<Awaited<ReturnType<typeof principal>>>;
async function inRoom(env:Env,actor:Principal,roomId:string){
 const {claims}=actor;
 if(!claims.googleLinkId && claims.roomId!==roomId)return null;
 const room=await env.DB.prepare(`SELECT m.role,r.name FROM room_players m JOIN rooms r ON r.id=m.room_id
  WHERE m.room_id=? AND m.player_id=? AND r.is_archived=0`).bind(roomId,claims.sub).first<{role:RoomRole;name:string}>();
 if(!room || (!claims.googleLinkId && room.role!==claims.role))return null;
 return {...actor,claims:{...claims,roomId,role:room.role},roomName:room.name};
}
export async function authenticateRoom(request:Request,env:Env,roomId:string){
 const actor=await principal(request,env);
 if(!actor)return fail(401,"UNAUTHENTICATED","Session expired.");
 return await inRoom(env,actor,roomId) ?? fail(403,"FORBIDDEN","Room access denied.");
}
export async function authenticate(request:Request,env:Env){
 const actor=await principal(request,env);
 return actor&&defaultRoom(env,actor);
}
async function defaultRoom(env:Env,actor:Principal){
 const current=actor.claims.roomId?await inRoom(env,actor,actor.claims.roomId):null;
 if(current)return current;
 const outside={...actor,claims:{...actor.claims,roomId:null,role:null},roomName:undefined};
 if(!actor.claims.googleLinkId)return actor.claims.inviteId?outside:null;
 const next=await env.DB.prepare(`SELECT m.room_id FROM room_players m JOIN rooms r ON r.id=m.room_id
  WHERE m.player_id=? AND r.is_archived=0 ORDER BY m.joined_at,m.room_id LIMIT 1`).bind(actor.player.id).first<string>("room_id");
 return next?inRoom(env,actor,next):outside;
}
// Characters and images belong to the player, not to a room. The room the player
// is in now (?roomId=) decides whether they may be changed. Without a room, or
// with one the player is no longer in, only people who just watch are refused.
async function isViewOnly(env:Env,auth:Pick<Principal,"claims">,chosen:boolean){
 if(auth.claims.role!=="spectator")return false;
 if(chosen||!auth.claims.googleLinkId)return true;
 return !await env.DB.prepare(`SELECT 1 FROM room_players m JOIN rooms r ON r.id=m.room_id
  WHERE m.player_id=? AND m.role<>'spectator' AND r.is_archived=0 LIMIT 1`).bind(auth.claims.sub).first();
}
export async function authenticateEditor(request:Request,env:Env){
 const actor=await principal(request,env);
 if(!actor)return fail(401,"UNAUTHENTICATED","Session expired.");
 const room=new URL(request.url).searchParams.get("roomId");
 const chosen=room===null?null:await inRoom(env,actor,room);
 const auth=chosen??await defaultRoom(env,actor);
 if(!auth)return fail(401,"UNAUTHENTICATED","Session expired.");
 if(await isViewOnly(env,auth,!!chosen))return fail(403,"FORBIDDEN","Spectators cannot modify characters or images.");
 return auth;
}
// A player name is shared by every room the player belongs to. Hubs read
// current names inside their queue so late notifications cannot undo a rename.
async function refreshPlayerNames(env:Env,rooms:{room_id:string}[]){
 await Promise.all(rooms.map(async ({room_id})=>{
  try{
   const hub=env.ROOM_HUB.get(env.ROOM_HUB.idFromName(room_id));
   const res=await hub.fetch("https://internal/internal/refresh-participants",{
    method:"POST",headers:{"x-internal-secret":env.SESSION_SECRET,"x-room-id":room_id}
   });
   if(res.ok)return;
  }catch{}
  // Already committed. The next room snapshot will also carry the latest name.
  console.error("[auth] Participant refresh failed",{roomId:room_id});
 }));
}

async function invalidatePlayerSockets(env:Env,playerId:string,inviteId:string):Promise<void>{
 const rows=await env.DB.prepare("SELECT room_id FROM room_players WHERE player_id=?").bind(playerId).all<{room_id:string}>();
 await Promise.all((rows.results??[]).map(async row=>{
  const stub=env.ROOM_HUB.get(env.ROOM_HUB.idFromName(row.room_id));
  try{
   const response=await stub.fetch("https://internal/internal/revoke-player",{method:"POST",headers:{"x-internal-secret":env.SESSION_SECRET,"content-type":"application/json"},body:JSON.stringify({playerId,inviteId})});
   if(!response.ok){
    console.error("[auth] RoomHub socket invalidation returned a non-2xx response",{
     roomId:row.room_id,playerId,inviteId,status:response.status
    });
   }
  }catch(error){
   console.error("[auth] RoomHub socket invalidation request failed",{
    roomId:row.room_id,playerId,inviteId,error
   });
  }
 }));
}
// Only the Cloudflare operator can issue a link. Recheck ownership and spend
// the link in one statement even if two tabs submit it at the same time.
async function consumeRecovery(env:Env,token:string,roomId:unknown):Promise<Response>{
 const invalid=()=>fail(401,"INVITE_INVALID","This invite link is invalid or expired.");
 if(!/^kp1\.[A-Za-z0-9_-]{43}$/.test(token)||(roomId!=null&&typeof roomId!=="string"))return invalid();
 const grant=await env.DB.prepare(`
  DELETE FROM kp_recovery WHERE singleton=1 AND token_hash=? AND expires_at>unixepoch()
    AND room_id=COALESCE(?,room_id)
    AND EXISTS (SELECT 1 FROM kp_recovery_owner o
                WHERE o.player_id=kp_recovery.player_id AND o.room_id=kp_recovery.room_id)
  RETURNING player_id,room_id
 `).bind(await digest(token),roomId??null).first<{player_id:string;room_id:string}>();
 if(!grant)return invalid();
 const member=await env.DB.prepare("SELECT display_name,created_at,updated_at FROM players WHERE id=? AND is_kp=1")
  .bind(grant.player_id).first<{display_name:string;created_at:string;updated_at:string}>();
 if(!member)return invalid();
 const player:Player={id:grant.player_id,displayName:member.display_name,isKp:true,createdAt:member.created_at,updatedAt:member.updated_at};
 const sessionToken=await issueSession(env,{sub:player.id,roomId:grant.room_id,role:"kp"});
 const response=ok({sessionToken,identity:{player,roomId:grant.room_id,role:"kp"} satisfies AccountIdentity});
 response.headers.set("Cache-Control","no-store");
 return response;
}

function revokePersonal(env:Env,player:string,room:string,stamp:string){
 return env.DB.prepare(`UPDATE invites SET revoked_at=?,version=version+1,updated_at=?,retired=1
   WHERE player_id=? AND retired=0
   AND EXISTS(SELECT 1 FROM room_players WHERE room_id=? AND player_id=?) RETURNING id`)
   .bind(stamp,stamp,player,room,player);
}
async function closeInvites(env:Env,player:string,rows:Record<string,unknown>[]){
 for(const row of rows)await invalidatePlayerSockets(env,player,String(row.id));
}

const inviteInvalid=()=>fail(404,"INVITE_INVALID","Room invitation unavailable.");
async function joinRoom(request:Request,env:Env){
 const actor=await principal(request,env);
 if(!actor)return fail(401,"UNAUTHENTICATED","Session expired.");
 const link=actor.claims.googleLinkId;
 if(!link)return fail(403,"GOOGLE_REQUIRED","Sign in with Google.");
 const body=await request.json().catch(()=>null) as {token?:unknown}|null;
 if(typeof body?.token!=="string"||!/^rm1\.[A-Za-z0-9_-]{43}$/.test(body.token))return inviteInvalid();
 const hash=await digest(body.token),db=env.DB,player=actor.player.id;
 const room=await db.prepare("SELECT room_id FROM room_invites WHERE token_hash=?").bind(hash).first<string>("room_id");
 if(!room)return inviteInvalid();
 const existing=await inRoom(env,actor,room);
 if(existing)return ok({id:room,name:existing.roomName,role:existing.claims.role});
 if(await returnToRoom(env,room,player,closeInvites)){
  const returned=await inRoom(env,actor,room);
  return returned?ok({id:room,name:returned.roomName,role:returned.claims.role}):inviteInvalid();
 }
 const stamp=now();
 const [claimed,,revoked]=await db.batch([
  db.prepare(`UPDATE room_invites SET claimed_by_player_id=?,claimed_at=?,updated_at=?
    WHERE token_hash=? AND revoked_at IS NULL AND claimed_at IS NULL
    AND EXISTS(SELECT 1 FROM rooms WHERE id=? AND is_archived=0)
    AND EXISTS(SELECT 1 FROM google_links WHERE id=? AND player_id=?)
    AND NOT EXISTS(SELECT 1 FROM room_players WHERE room_id=? AND player_id=?) RETURNING id`)
    .bind(player,stamp,stamp,hash,room,link,player,room,player),
  db.prepare(`INSERT INTO room_players(room_id,player_id,role,joined_at)
    SELECT room_id,claimed_by_player_id,'player',claimed_at FROM room_invites
    WHERE token_hash=? AND claimed_by_player_id=? AND changes()=1`).bind(hash,player),
  revokePersonal(env,player,room,stamp)
 ]);
 await closeInvites(env,player,revoked.results as {id:string}[]);
 if(claimed.results.length)await refreshPlayerNames(env,[{room_id:room}]);
 const joined=await inRoom(env,actor,room);
 return joined?ok({id:room,name:joined.roomName,role:joined.claims.role}):inviteInvalid();
}

async function manageRoomInvites(request:Request,env:Env,room:string,key?:string,action?:string){
 const auth=await authenticateRoom(request,env,room);
 if(auth instanceof Response)return auth;
 if(auth.claims.role!=="kp")return fail(403,"FORBIDDEN","KP only.");
 const db=env.DB;
 if(!key&&request.method==="GET"){
  const rows=await db.prepare(`SELECT i.id,i.display_name AS displayName,i.version,i.created_at AS createdAt,
    CASE WHEN i.claimed_at IS NOT NULL THEN 'claimed' WHEN i.revoked_at IS NOT NULL THEN 'revoked' ELSE 'active' END AS status,
    p.id AS claimant,p.display_name AS label FROM room_invites i LEFT JOIN players p ON p.id=i.claimed_by_player_id
    WHERE i.room_id=? ORDER BY i.created_at DESC,i.id`).bind(room).all<{claimant:string|null;label:string|null}>();
  return ok(rows.results.map(({claimant,label,...fields})=>({...fields,claimedBy:claimant?{id:claimant,displayName:label}:null})));
 }
 if(request.method!=="POST")return fail(405,"METHOD_NOT_ALLOWED","Unsupported method.");
 const body=await request.json().catch(()=>null) as {displayName?:unknown;expectedVersion?:unknown}|null;
 const token="rm1."+randomToken(),hash=await digest(token),stamp=now();
 const url=inviteUrl(env.APP_ORIGIN,new URL(request.url),token);
 if(!key){
  const name=playerName(body?.displayName);
  if(!name)return fail(400,"INVALID_INPUT","Invalid display name.");
  const invite=id();
  await db.prepare("INSERT INTO room_invites(id,room_id,display_name,token_hash,created_at,updated_at) VALUES(?,?,?,?,?,?)")
    .bind(invite,room,name,hash,stamp,stamp).run();
  return ok({id:invite,url},201);
 }
 if(!Number.isSafeInteger(body?.expectedVersion))return fail(400,"INVALID_INPUT","Expected version required.");
 const rotate=action==="reissue";
 const changed=await db.prepare(`UPDATE room_invites SET version=version+1,updated_at=?,revoked_at=?,
    token_hash=COALESCE(?,token_hash) WHERE id=? AND room_id=? AND version=? AND claimed_at IS NULL RETURNING version`)
   .bind(stamp,rotate?null:stamp,rotate?hash:null,key,room,body!.expectedVersion).first<{version:number}>();
 if(changed)return ok({id:key,version:changed.version,...(rotate?{url}:{})});
 const row=await db.prepare("SELECT claimed_at FROM room_invites WHERE id=? AND room_id=?").bind(key,room).first();
 if(!row)return inviteInvalid();
 return fail(409,row.claimed_at?"INVITE_CLAIMED":"INVITE_CHANGED","Invitation unavailable.");
}

export async function handleAuth(request:Request,env:Env):Promise<Response|null>{
 const url=new URL(request.url),path=url.pathname,method=request.method;
 if(method==="POST"&&(path==="/api/google/login"||path==="/api/google/link")){
  return googleLogin(request,env,path.endsWith("/link")?"link":"login",{
   authenticate:async()=> (await authenticate(request,env))?.claims,
   notify:room=>refreshPlayerNames(env,[{room_id:room}]),
   sign:claims=>issueSession(env,claims),digest,mac:async text=>b64url(await hmac(env.SESSION_SECRET,text))
  });
 }
 if(path==="/api/bootstrap"&&method==="POST"){
  if(!env.BOOTSTRAP_SECRET||request.headers.get("x-bootstrap-secret")!==env.BOOTSTRAP_SECRET)return fail(403,"FORBIDDEN","Bootstrap is not authorized.");
  const body=await request.json().catch(()=>null) as {roomName?:string;displayName?:string}|null;
  if(!body?.roomName?.trim()||!body?.displayName?.trim())return fail(400,"INVALID_INPUT","roomName and displayName are required.");
  if(await env.DB.prepare("SELECT singleton FROM bootstrap_state WHERE singleton=1").first()||
   await env.DB.prepare("SELECT id FROM players WHERE is_kp=1 LIMIT 1").first())
   return fail(409,"ALREADY_BOOTSTRAPPED","A KP already exists.");
  const playerId=id(),roomId=id(),timestamp=now(),displayName=body.displayName.trim();
  try{
   await env.DB.batch([
    env.DB.prepare("INSERT INTO players(id,display_name,is_kp,created_at,updated_at) VALUES(?,?,1,?,?)").bind(playerId,displayName,timestamp,timestamp),
    env.DB.prepare("INSERT INTO rooms(id,name,created_by_player_id,created_at,updated_at) VALUES(?,?,?,?,?)").bind(roomId,body.roomName.trim(),playerId,timestamp,timestamp),
    env.DB.prepare("INSERT INTO bootstrap_state(singleton,player_id,room_id,created_at) VALUES(1,?,?,?)").bind(playerId,roomId,timestamp),
    env.DB.prepare("INSERT INTO room_players(room_id,player_id,role,joined_at) VALUES(?,?,'kp',?)").bind(roomId,playerId,timestamp)
   ]);
  }catch(error){
   const existing=await env.DB.prepare("SELECT singleton FROM bootstrap_state WHERE singleton=1").first();
   if(existing)return fail(409,"ALREADY_BOOTSTRAPPED","A KP already exists.");
   throw error;
  }
  const player:Player={id:playerId,displayName,isKp:true,createdAt:timestamp,updatedAt:timestamp};
  const sessionToken=await issueSession(env,{sub:playerId,roomId,role:"kp"});
  return ok({sessionToken,identity:{player,roomId,role:"kp"} satisfies AccountIdentity},201);
 }
 if(path==="/api/invites/consume"&&method==="POST"){
  const body=await request.json().catch(()=>null) as {token?:string;roomId?:string}|null;
  if(typeof body?.token!=="string"||!body.token||body.token.length>256)return fail(400,"INVALID_TOKEN","A valid invite token is required.");
  if(body.token.startsWith("kp1."))return consumeRecovery(env,body.token,body.roomId);
  const invite=await env.DB.prepare("SELECT id,player_id,version,revoked_at,expires_at FROM invites WHERE token_hash=?").bind(await digest(body.token)).first<any>();
  if(!invite||invite.revoked_at||(invite.expires_at&&invite.expires_at<=now()))return fail(401,"INVITE_INVALID","This invite link is invalid or expired.");
  const memberships=await env.DB.prepare("SELECT room_id,role FROM room_players JOIN rooms ON rooms.id=room_id WHERE player_id=? AND is_archived=0 ORDER BY joined_at").bind(invite.player_id).all<{room_id:string;role:RoomRole}>();
  const available=memberships.results??[];
  const selected=body.roomId?available.find(x=>x.room_id===body.roomId):available.length===1?available[0]:null;
  if(!selected&&available.length)return fail(409,available.length>1?"ROOM_REQUIRED":"NO_ROOM_MEMBERSHIP",available.length>1?"Choose a room before entering.":"This player has no active room membership.");
  const member=await env.DB.prepare("SELECT id,display_name,is_kp,created_at,updated_at FROM players WHERE id=?").bind(invite.player_id).first<any>();
  if(!member)return fail(401,"INVITE_INVALID","The invited player no longer exists.");
  const sessionToken=await issueSession(env,{sub:member.id,roomId:selected?.room_id??null,role:selected?.role??null,inviteId:invite.id,inviteVersion:invite.version});
  const player:Player={id:member.id,displayName:member.display_name,isKp:!!member.is_kp,createdAt:member.created_at,updatedAt:member.updated_at};
  return ok({sessionToken,identity:{player,roomId:selected?.room_id??null,role:selected?.role??null} satisfies AccountIdentity});
 }
 if(path==="/api/session"&&method==="GET"){
  const room=url.searchParams.get("roomId");
  const auth=room===null?await authenticate(request,env):await authenticateRoom(request,env,room);
  if(auth instanceof Response)return auth;
  if(!auth)return fail(401,"UNAUTHENTICATED","Please open a valid invite link.");
  const canLinkGoogle=env.GOOGLE_CLIENT_ID && env.GOOGLE_KP_EMAIL && (auth.claims.role==="player"||auth.claims.role===null) &&
   auth.claims.inviteId && !auth.player.isKp && !await env.DB.prepare("SELECT 1 FROM google_links WHERE player_id=?").bind(auth.player.id).first();
  const viewOnly=await isViewOnly(env,auth,room!==null);
  return ok({...(room===null?{}:{roomName:auth.roomName}),player:auth.player,roomId:auth.claims.roomId,role:auth.claims.role,...(viewOnly?{viewOnly:true}:{}),...(canLinkGoogle?{canLinkGoogle:true}:{}),...(auth.claims.googleLinkId?{viaGoogle:true}:{})} satisfies AccountIdentity);
 }
 if(path==="/api/me"&&method==="PATCH"){
  const auth=await authenticate(request,env);if(!auth)return fail(401,"UNAUTHENTICATED","Session expired.");
  const body=await request.json().catch(()=>null) as {displayName?:unknown}|null;
  const displayName=playerName(body?.displayName);
  if(!displayName)return fail(400,"INVALID_INPUT","displayName must be 1–40 characters.");
  const updatedAt=now();
  const [,rooms]=await env.DB.batch([
   env.DB.prepare("UPDATE players SET display_name=?,updated_at=? WHERE id=?").bind(displayName,updatedAt,auth.player.id),
   env.DB.prepare("SELECT room_id FROM room_players WHERE player_id=?").bind(auth.player.id)
  ]);
  await refreshPlayerNames(env,rooms.results as {room_id:string}[]);
  return ok({...auth.player,displayName,updatedAt});
 }
 if(path==="/api/rooms/join"&&method==="POST")return joinRoom(request,env);
 const share=path.match(/^\/api\/rooms\/([^/]+)\/room-invites(?:\/([^/]+)\/(reissue|revoke))?$/);
 if(share)return manageRoomInvites(request,env,share[1],share[2],share[3]);
 const manage=path.match(/^\/api\/rooms\/([^/]+)(?:\/(leave|restore))?$/);
 if(manage){
  const [,room,op]=manage;
  const action=op?(method==="POST"?op:null):room==="deleted"&&method==="GET"?"deleted":method==="DELETE"?"delete":null;
  if(action){
   const actor=await principal(request,env);
   if(!actor)return fail(401,"UNAUTHENTICATED","Session expired.");
   if(action==="leave"&&!actor.claims.googleLinkId&&actor.claims.roomId!==room)return fail(403,"FORBIDDEN","Room access denied.");
   return lifecycle(env,action,room,actor.player.id,!!actor.claims.googleLinkId);
  }
 }
 const enter=path.match(/^\/api\/rooms\/([^/]+)\/enter$/);
 if(path==="/api/rooms"||enter){
  const actor=await principal(request,env);
  if(!actor)return fail(401,"UNAUTHENTICATED","Session expired.");
  const {claims}=actor;
  if(enter&&method==="POST"){
   let room=await inRoom(env,actor,enter[1]);
   if(!room&&(claims.googleLinkId||claims.roomId===enter[1])){
    await returnToRoom(env,enter[1],claims.sub,closeInvites);
    // Another enter may have restored the membership in the meantime.
    room=await inRoom(env,actor,enter[1]);
   }
   return room?ok({id:enter[1],name:room.roomName,role:room.claims.role}):fail(404,"ROOM_NOT_FOUND","Room not found.");
  }
  if(!enter&&method==="GET"){
   const rows=await env.DB.prepare(`SELECT r.id,r.name,m.role,p.display_name AS kpName,r.updated_at AS updatedAt
    FROM rooms r JOIN room_players m ON m.room_id=r.id JOIN players p ON p.id=r.created_by_player_id
    WHERE m.player_id=?1 AND r.is_archived=0 AND (?2=1 OR r.id=?3)
    UNION ALL SELECT r.id,r.name,d.role,p.display_name,d.left_at
    FROM room_departures d JOIN rooms r ON r.id=d.room_id JOIN players p ON p.id=r.created_by_player_id
    WHERE d.player_id=?1 AND r.is_archived=0 AND (?2=1 OR r.id=?3) ORDER BY updatedAt DESC,1`)
    .bind(claims.sub,claims.googleLinkId?1:0,claims.roomId).all();
   return ok(rows.results);
  }
  if(!enter&&method==="POST"){
   if(!claims.googleLinkId)return fail(403,"GOOGLE_REQUIRED","Sign in with Google.");
   const body=await request.json().catch(()=>null) as {name?:unknown}|null;
   const name=playerName(body?.name);
   if(!name)return fail(400,"INVALID_INPUT","Room name must be 1–40 characters.");
   const room=id(),stamp=now(),player=claims.sub;
   const [created,,revoked]=await env.DB.batch([
    env.DB.prepare(`INSERT INTO rooms(id,name,created_by_player_id,created_at,updated_at)
      SELECT ?,?,?,?,? WHERE (SELECT COUNT(*) FROM rooms WHERE created_by_player_id=? AND is_archived=0)<10
      AND EXISTS(SELECT 1 FROM google_links WHERE id=? AND player_id=?) RETURNING id`)
      .bind(room,name,player,stamp,stamp,player,claims.googleLinkId,player),
    env.DB.prepare(`INSERT INTO room_players(room_id,player_id,role,joined_at)
      SELECT id,created_by_player_id,'kp',? FROM rooms WHERE id=?`).bind(stamp,room),
    revokePersonal(env,player,room,stamp)
   ]);
   if(!created.results.length)return fail(409,"ROOM_LIMIT_REACHED","Room limit reached.");
   await closeInvites(env,player,revoked.results as {id:string}[]);
   return ok({id:room,name,role:"kp"},201);
  }
  return fail(405,"METHOD_NOT_ALLOWED","Unsupported method.");
 }
 const roomInvites=path.match(/^\/api\/rooms\/([^/]+)\/invites$/);
 if(roomInvites&&(method==="GET"||method==="POST")){
  const auth=await authenticateRoom(request,env,roomInvites[1]);if(auth instanceof Response)return auth;
  if(auth.claims.role!=="kp"||roomInvites[1]!==auth.claims.roomId)return fail(403,"FORBIDDEN","Only the KP of this room can issue invites.");
  if(method==="GET"){
   const rows=await env.DB.prepare(`SELECT i.id,p.display_name AS displayName,i.version,i.created_at AS createdAt,
    CASE WHEN i.revoked_at IS NOT NULL THEN 'revoked' WHEN i.expires_at<=? THEN 'expired' ELSE 'active' END AS status
    FROM invites i JOIN players p ON p.id=i.player_id AND p.is_kp=0
    JOIN room_players rp ON rp.player_id=p.id AND rp.room_id=? AND rp.role='player'
    WHERE i.retired=0 ORDER BY i.created_at DESC,i.id`).bind(now(),auth.claims.roomId).all<RoomInvite>();
   return ok(rows.results);
  }
  const body=await request.json().catch(()=>null) as {playerId?:string;displayName?:string;role?:string;expiresAt?:string|null}|null;
  if(body?.role!=="player")return fail(400,"INVALID_INPUT","role=player is required.");
  if("playerId" in body)return fail(400,"INVALID_INPUT","Expected a new player.");
  const timestamp=now(),name=playerName(body.displayName);
  if(!name)return fail(400,"INVALID_INPUT","displayName is required for a new player.");
  const playerId=id(),inviteId=id(),token=randomToken(),expiresAt=body.expiresAt??null;
  const statements=[];
  statements.push(env.DB.prepare("INSERT INTO players(id,display_name,is_kp,created_at,updated_at) VALUES(?,?,0,?,?)").bind(playerId,name,timestamp,timestamp));
  statements.push(env.DB.prepare("INSERT OR IGNORE INTO room_players(room_id,player_id,role,joined_at) VALUES(?,?,'player',?)").bind(roomInvites[1],playerId,timestamp));
  statements.push(env.DB.prepare("INSERT INTO invites(id,player_id,token_hash,version,expires_at,created_at,updated_at) VALUES(?,?,?,1,?,?,?)").bind(inviteId,playerId,await digest(token),expiresAt,timestamp,timestamp));
  await env.DB.batch(statements);
  return ok({invite:{id:inviteId,playerId,tokenHash:"",version:1,revokedAt:null,expiresAt,createdAt:timestamp,updatedAt:timestamp},url:inviteUrl(env.APP_ORIGIN,url,token)},201);
 }
 const socketTicket=path.match(/^\/api\/rooms\/([^/]+)\/socket-ticket$/);
 if(socketTicket&&method==="POST"){
  const auth=await authenticateRoom(request,env,socketTicket[1]);if(auth instanceof Response)return auth;
  if(socketTicket[1]!==auth.claims.roomId)return fail(403,"FORBIDDEN","Room access denied.");
  const token=randomToken(),ticketHash=await digest(token),expiresAt=new Date(Date.now()+30_000).toISOString();
  await env.DB.prepare("INSERT INTO socket_tickets(token_hash,room_id,player_id,role,invite_id,invite_version,expires_at,google_link_id) VALUES(?,?,?,?,?,?,?,?)").bind(ticketHash,auth.claims.roomId,auth.player.id,auth.claims.role,auth.claims.inviteId??null,auth.claims.inviteVersion??null,expiresAt,auth.claims.googleLinkId??null).run();
  return ok({ticket:token,expiresAt});
 }
 const inviteAction=path.match(/^\/api\/invites\/([^/]+)\/(reissue|revoke)$/);
 if(inviteAction&&method==="POST"){
  const raw=await request.text();
  let body:unknown={};
  try{if(raw)body=JSON.parse(raw);}catch{return fail(400,"INVALID_INPUT","Invalid request.");}
  if(!body||typeof body!=="object"||Array.isArray(body))return fail(400,"INVALID_INPUT","Invalid request.");
  const auth="roomId" in body?await authenticateRoom(request,env,String(body.roomId)):await authenticate(request,env);
  if(auth instanceof Response)return auth;
  if(!auth)return fail(401,"UNAUTHENTICATED","Session expired.");
  if(auth.claims.role!=="kp")return fail(403,"FORBIDDEN","Only the KP can manage invites.");
  const inviteId=inviteAction[1],action=inviteAction[2];
  const current=await env.DB.prepare("SELECT i.id,i.player_id,i.version,i.expires_at,i.created_at FROM invites i JOIN room_players rp ON rp.player_id=i.player_id AND rp.room_id=? JOIN players p ON p.id=i.player_id WHERE i.id=? AND p.is_kp=0 AND rp.role='player' AND i.retired=0").bind(auth.claims.roomId,inviteId).first<any>();
  // A leaked link of someone in several rooms can still be revoked, but no KP can issue it again.
  const several=action==="reissue"&&current&&await env.DB.prepare(`SELECT 1 FROM room_players WHERE player_id=?1 AND room_id<>?2
   UNION ALL SELECT 1 FROM room_departures WHERE player_id=?1 LIMIT 1`).bind(current.player_id,auth.claims.roomId).first();
  if(!current||several)return fail(404,"NOT_FOUND","Invite not found.");
  const conflict=()=>fail(409,"INVITE_CHANGED","This invitation has changed.");
  if("expectedVersion" in body && body.expectedVersion!==current.version)return conflict();
  const timestamp=now();
  if(action==="revoke"){
   const changed=await env.DB.prepare("UPDATE invites SET version=version+1,revoked_at=?,updated_at=? WHERE id=? AND version=? RETURNING id").bind(timestamp,timestamp,inviteId,current.version).first();
   if(!changed)return conflict();
   await invalidatePlayerSockets(env,current.player_id,inviteId);
   return ok({id:current.id,playerId:current.player_id,tokenHash:"",version:current.version+1,revokedAt:timestamp,expiresAt:current.expires_at,createdAt:current.created_at,updatedAt:timestamp});
  }
  const token=randomToken(),nextVersion=current.version+1;
  const changed=await env.DB.prepare("UPDATE invites SET token_hash=?,version=?,revoked_at=NULL,expires_at=NULL,updated_at=? WHERE id=? AND version=? AND retired=0 AND NOT EXISTS(SELECT 1 FROM room_players o WHERE o.player_id=invites.player_id AND o.room_id<>?) AND NOT EXISTS(SELECT 1 FROM room_departures d WHERE d.player_id=invites.player_id) RETURNING id").bind(await digest(token),nextVersion,timestamp,inviteId,current.version,auth.claims.roomId).first();
  if(!changed)return conflict();
  await invalidatePlayerSockets(env,current.player_id,inviteId);
  return ok({invite:{id:current.id,playerId:current.player_id,tokenHash:"",version:nextVersion,revokedAt:null,expiresAt:null,createdAt:current.created_at,updatedAt:timestamp},url:inviteUrl(env.APP_ORIGIN,url,token)});
 }
 return null;
}
