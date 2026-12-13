import { authenticate, handleAuth, type Env } from "./auth";
export { RoomHub } from "./room-hub";

function cors(response:Response,request:Request,env:Env):Response{
 const origin=request.headers.get("Origin");
 const headers=new Headers(response.headers);
 if(origin&&origin===env.APP_ORIGIN) {
  headers.set("Access-Control-Allow-Origin",origin);
  headers.set("Vary","Origin");
  headers.set("Access-Control-Allow-Methods","GET,POST,PATCH,DELETE,OPTIONS");
  headers.set("Access-Control-Allow-Headers","Authorization,Content-Type,x-bootstrap-secret");
  headers.set("Access-Control-Max-Age","86400");
 }
 return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
}
export default {
 async fetch(request:Request,env:Env,ctx:ExecutionContext):Promise<Response>{
  const origin=request.headers.get("Origin");
  if(request.method==="OPTIONS"){
   if(!origin||origin!==env.APP_ORIGIN)return new Response(null,{status:403});
   return cors(new Response(null,{status:204}),request,env);
  }
  const authResponse=await handleAuth(request,env);
  if(authResponse)return cors(authResponse,request,env);
  const url=new URL(request.url);
  if(url.pathname.startsWith("/api/rooms/")&&url.pathname.endsWith("/socket")){
   const roomId=url.pathname.split("/")[3],ticket=url.searchParams.get("ticket");
   if(request.headers.get("Upgrade")?.toLowerCase()!=="websocket"||!ticket)return cors(Response.json({ok:false,error:{code:"INVALID_TICKET",message:"A one-time socket ticket is required."}},{status:401}),request,env);
   const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(ticket));
   const tokenHash=[...new Uint8Array(hash)].map(b=>b.toString(16).padStart(2,"0")).join("");
   const row=await env.DB.prepare("DELETE FROM socket_tickets WHERE token_hash=? AND room_id=? AND expires_at>? RETURNING player_id,role").bind(tokenHash,roomId,new Date().toISOString()).first<{player_id:string;role:string}>();
   if(!row)return cors(Response.json({ok:false,error:{code:"INVALID_TICKET",message:"Socket ticket is invalid or expired."}},{status:401}),request,env);
   const id=env.ROOM_HUB.idFromName(roomId);
   const headers=new Headers();
   headers.set("Upgrade","websocket");headers.set("x-room-id",roomId);
   headers.set("x-player-id",row.player_id);headers.set("x-player-role",row.role);
   return env.ROOM_HUB.get(id).fetch(new Request("https://room-hub/socket",{method:"GET",headers}));
  }
  if(url.pathname==="/api/health")return cors(Response.json({ok:true,data:{status:"ok"}}),request,env);
  return cors(Response.json({ok:false,error:{code:"NOT_FOUND",message:"Not found."}},{status:404}),request,env);
 }
};
