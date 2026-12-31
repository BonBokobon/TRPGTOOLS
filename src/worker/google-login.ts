import type { Env } from "./auth";
import { verifyGoogleId } from "./google-id";
import type { SessionIdentity } from "../shared/models";

export const activeGoogleLink = `
  SELECT g.id,g.role,g.room_id,g.player_id,p.display_name,p.created_at,p.updated_at
  FROM google_links g JOIN players p ON p.id=g.player_id
  JOIN room_players m ON m.room_id=g.room_id AND m.player_id=p.id AND m.role=g.role
  JOIN rooms r ON r.id=m.room_id AND r.is_archived=0
  WHERE ((g.role='player' AND p.is_kp=0) OR (g.role='kp' AND EXISTS (
    SELECT 1 FROM kp_recovery_owner k WHERE k.room_id=g.room_id AND k.player_id=g.player_id)))`;

export async function hasGoogleLink(env:Env,id:string,player:string,room:string,role:string) {
  return !!await env.DB.prepare(activeGoogleLink+" AND g.id=? AND g.player_id=? AND g.room_id=? AND g.role=?")
    .bind(id,player,room,role).first();
}

type Invited = {sub:string;roomId:string;role:string;inviteId?:string;inviteVersion?:number};
type Login = {sub:string;roomId:string;role:"kp"|"player";googleLinkId:string};
type Row = {id:string;role:Login["role"];room_id:string;player_id:string;display_name:string;created_at:string;updated_at:string};
type Helpers = {
  authenticate:()=>Promise<Invited|undefined>;
  sign:(claims:Login)=>Promise<string>;
  digest:(text:string)=>Promise<string>;
  mac:(text:string)=>Promise<string>;
};
const reply=(data:unknown,status=200)=>Response.json(status===200?{ok:true,data}:
  {ok:false,error:{code:data,message:"Google authentication failed."}},{status,headers:{"Cache-Control":"no-store"}});

export async function googleLogin(request:Request,env:Env,action:string,h:Helpers) {
  const client=env.GOOGLE_CLIENT_ID, owner=env.GOOGLE_KP_EMAIL?.trim().toLowerCase();
  if(!client || !owner || !/^[a-z0-9.]+@gmail\.com$/.test(owner))return reply("NOT_CONFIGURED",503);
  if(request.headers.get("Origin")!==env.APP_ORIGIN || !/^application\/json(?:;|$)/i.test(request.headers.get("Content-Type")??""))
    return reply("FORBIDDEN",403);
  const link=action==="link";
  const actor=link?await h.authenticate():undefined;
  if(link && (!actor?.inviteId || actor.role!=="player"))return reply("INVITE_REQUIRED",403);
  // Bind each nonce to the operation and, for linking, to this invite session.
  // No writes for anonymous challenges. Only verified attempts consume storage.
  const mac=(seed:string)=>h.mac(JSON.stringify(["google-v1",action,link?request.headers.get("Authorization"):null,seed]));
  const now=Math.floor(Date.now()/1000);
  const body=await request.json().catch(()=>null) as {credential?:unknown;challenge?:boolean}|null;
  if(body?.challenge===true) {
    const seed=now+"."+crypto.randomUUID();
    return reply({nonce:seed+"."+await mac(seed)});
  }
  const invalid=()=>reply("GOOGLE_INVALID",401);
  if(typeof body?.credential!=="string" || body.credential.length>8192)return invalid();
  const google=await verifyGoogleId(body.credential,client).catch(()=>null);
  if(!google)return invalid();
  const [time,random,tag,...extra]=google.nonce.split(".");
  if(extra.length || !random || !/^\d+$/.test(time) || +time>now || +time+3600<=now ||
    tag!==await mac(time+"."+random))return invalid();
  const db=env.DB;
  const [,used]=await db.batch([
    db.prepare("DELETE FROM google_used_nonces WHERE expires_at<=unixepoch()"),
    db.prepare("INSERT INTO google_used_nonces(nonce,expires_at) SELECT ?,? WHERE ?>unixepoch() ON CONFLICT DO NOTHING RETURNING nonce")
      .bind(google.nonce,+time+3600,+time+3600)
  ]);
  if(!used.results.length)return invalid();
  const subject=await h.digest(google.subject);
  if(actor) {
    if(google.email===owner)return reply("LINK_CONFLICT",409);
    const inserted=await db.prepare(`INSERT INTO google_links(id,subject_hash,player_id,room_id,role)
      SELECT ?,?,p.id,r.id,'player' FROM invites i JOIN players p ON p.id=i.player_id AND p.is_kp=0
      JOIN room_players m ON m.player_id=p.id AND m.role='player'
      JOIN rooms r ON r.id=m.room_id AND r.is_archived=0
      WHERE i.id=? AND i.version=? AND i.revoked_at IS NULL AND (i.expires_at IS NULL OR i.expires_at>?)
      AND p.id=? AND r.id=? ON CONFLICT DO NOTHING RETURNING id`)
      .bind(crypto.randomUUID(),subject,actor.inviteId!,actor.inviteVersion!,new Date().toISOString(),actor.sub,actor.roomId).first();
    return inserted?reply({linked:true}):reply("LINK_CONFLICT",409);
  }
  // Only the first KP association uses the verified Gmail address.
  if(google.email===owner) {
    await db.prepare(`INSERT INTO google_links(id,subject_hash,player_id,room_id,role)
      SELECT ?,?,player_id,room_id,'kp' FROM kp_recovery_owner WHERE TRUE ON CONFLICT DO NOTHING`)
      .bind(crypto.randomUUID(),subject).run();
  }
  const row=await db.prepare(activeGoogleLink+" AND g.subject_hash=?").bind(subject).first<Row>();
  if(!row)return reply("NOT_LINKED",403);
  const identity:SessionIdentity={roomId:row.room_id,role:row.role,player:{id:row.player_id,
    displayName:row.display_name,isKp:row.role==="kp",createdAt:row.created_at,updatedAt:row.updated_at}};
  const sessionToken=await h.sign({sub:row.player_id,roomId:row.room_id,role:row.role,googleLinkId:row.id});
  return reply({sessionToken,identity});
}
