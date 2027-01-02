import type { Env } from "./auth";

const reply=(data:unknown)=>Response.json({ok:true,data},{headers:{"Cache-Control":"no-store"}});
const error=(status:number,code:string)=>Response.json({ok:false,error:{code,message:code}},{status});
const missing=()=>error(404,"ROOM_NOT_FOUND");

async function signal(env:Env,room:string,action:string,player?:string){
 const stub=env.ROOM_HUB.get(env.ROOM_HUB.idFromName(room));
 const response=await stub.fetch("https://internal/internal/"+action,{
  method:"POST",headers:{"x-internal-secret":env.SESSION_SECRET,"x-room-id":room,"content-type":"application/json"},
  body:JSON.stringify({playerId:player})
 });
 if(!response.ok)throw new Error("Room notification failed");
}

export async function returnToRoom(env:Env,room:string,player:string,
 closeInvites:(env:Env,player:string,rows:Record<string,unknown>[])=>Promise<void>){
 const stamp=new Date().toISOString();
 const db=env.DB;
 const result=await db.batch<{id:string}>([
  db.prepare(`INSERT INTO room_players(room_id,player_id,role,joined_at)
   SELECT d.room_id,d.player_id,d.role,d.joined_at FROM room_departures d JOIN rooms r ON r.id=d.room_id
   WHERE r.is_archived=0 AND d.room_id=? AND d.player_id=? ON CONFLICT DO NOTHING RETURNING room_id`).bind(room,player),
  db.prepare(`DELETE FROM room_departures WHERE room_id=? AND player_id=?
   AND EXISTS(SELECT 1 FROM room_players WHERE room_id=? AND player_id=?)`).bind(room,player,room,player),
  db.prepare(`UPDATE invites SET retired=1,revoked_at=?,updated_at=?,version=version+1
   WHERE changes()=1 AND player_id=? AND retired=0 AND (
    EXISTS(SELECT 1 FROM room_players WHERE player_id=? AND room_id<>?)
    OR EXISTS(SELECT 1 FROM room_departures WHERE player_id=?)) RETURNING id`)
   .bind(stamp,stamp,player,player,room,player)
 ]);
 await closeInvites(env,player,result[2].results);
 return result[0].results.length>0;
}

export async function lifecycle(env:Env,action:string,room:string,player:string,google:boolean){
 const db=env.DB,stamp=new Date().toISOString();
 if(action==="leave"){
  const member=await db.prepare(`SELECT m.role FROM room_players m JOIN rooms r ON r.id=m.room_id
   WHERE r.is_archived=0 AND m.room_id=? AND m.player_id=?`).bind(room,player).first();
  if(member?.role==="kp")return error(409,"KP_CANNOT_LEAVE");
  const [left]=await db.batch([
   db.prepare(`INSERT INTO room_departures(room_id,player_id,role,joined_at,left_at)
    SELECT room_id,player_id,role,joined_at,? FROM room_players JOIN rooms ON rooms.id=room_id
    WHERE room_id=? AND player_id=? AND role!='kp' AND is_archived=0
    ON CONFLICT DO NOTHING RETURNING room_id`).bind(stamp,room,player),
   db.prepare("DELETE FROM socket_tickets WHERE room_id=? AND player_id=? AND changes()=1").bind(room,player),
   db.prepare(`DELETE FROM room_players WHERE room_id=? AND player_id=? AND role!='kp'
    AND EXISTS(SELECT 1 FROM room_departures WHERE room_id=? AND player_id=? AND left_at=?)`)
    .bind(room,player,room,player,stamp)
  ]);
  if(!left.results.length&&!await db.prepare(`SELECT 1 FROM room_departures JOIN rooms ON rooms.id=room_id
   WHERE room_id=? AND player_id=? AND is_archived=0`).bind(room,player).first())return error(403,"FORBIDDEN");
  await signal(env,room,"revoke-player",player);
  return reply({left:true});
 }
 if(!google)return error(403,"GOOGLE_REQUIRED");
 const owner="EXISTS(SELECT 1 FROM room_players k WHERE k.room_id=rooms.id AND k.player_id=? AND k.role='kp')";
 if(action==="deleted"){
  const rows=await db.prepare(`SELECT id,name,delete_after AS deleteAfter FROM rooms
   WHERE is_archived=1 AND delete_after>? AND ${owner} ORDER BY delete_after,id`).bind(stamp,player).all();
  return reply(rows.results);
 }
 if(action==="restore"){
  const eligible=`id=? AND is_archived=1 AND delete_after>? AND ${owner}`;
  const restored=await db.prepare(`UPDATE rooms SET is_archived=0,delete_after=NULL,updated_at=?
   WHERE ${eligible} AND (SELECT COUNT(*) FROM rooms x
    WHERE x.created_by_player_id=rooms.created_by_player_id AND x.is_archived=0)<10 RETURNING id,name`)
    .bind(stamp,room,stamp,player).first();
  if(restored)return reply({...restored,role:"kp"});
  return await db.prepare("SELECT 1 FROM rooms WHERE "+eligible).bind(room,stamp,player).first()
   ?error(409,"ROOM_LIMIT_REACHED"):missing();
 }
 const deleteAfter=new Date(Date.parse(stamp)+30*86400000).toISOString();
 const [result]=await db.batch([
  db.prepare(`UPDATE rooms SET is_archived=1,delete_after=? WHERE id=? AND is_archived=0 AND ${owner} RETURNING id`)
   .bind(deleteAfter,room,player),
  db.prepare("DELETE FROM socket_tickets WHERE room_id=? AND changes()=1").bind(room)
 ]);
 if(!result.results.length)return error(403,"FORBIDDEN");
 await signal(env,room,"close-room");
 return reply({deleteAfter});
}

// One expired room per run. On interruption the next invocation resumes from D1.
export async function purgeExpiredRoom(env:Env){
 const db=env.DB,stamp=new Date().toISOString();
 const expired="is_archived=1 AND delete_after<=?";
 const room=await db.prepare(`SELECT id FROM rooms WHERE ${expired} ORDER BY delete_after,id LIMIT 1`)
  .bind(stamp).first<string>("id");
 if(!room)return;
 await signal(env,room,"purge-room");
 let remaining=5000;
 for(const table of ["logs","dice_commands"]){
  while(remaining>0){
   const limit=Math.min(1000,remaining);
   const deleted=await db.prepare(`DELETE FROM ${table} WHERE rowid IN
    (SELECT rowid FROM ${table} WHERE room_id=? LIMIT ?) AND EXISTS(SELECT 1 FROM rooms WHERE id=? AND ${expired})
    RETURNING rowid`).bind(room,limit,room,stamp).all();
   remaining-=deleted.results.length;
   if(deleted.results.length<limit)break;
  }
 }
 const done=`id=? AND ${expired} AND NOT EXISTS(SELECT 1 FROM logs WHERE room_id=rooms.id)
  AND NOT EXISTS(SELECT 1 FROM dice_commands WHERE room_id=rooms.id)`;
 await db.batch([
  db.prepare(`DELETE FROM participation_history WHERE room_id=? AND EXISTS(SELECT 1 FROM rooms WHERE ${done})`).bind(room,room,stamp),
  db.prepare(`DELETE FROM rooms WHERE ${done}`).bind(room,stamp)
 ]);
}
