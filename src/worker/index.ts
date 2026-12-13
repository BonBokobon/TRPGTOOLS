import { authenticate, handleAuth, type Env } from "./auth";

export { RoomHub } from "./room-hub";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const authResponse = await handleAuth(request, env);
    if (authResponse) return authResponse;
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/rooms/") && url.pathname.endsWith("/socket")) {
      const auth = await authenticate(request, env);
      if (!auth) return Response.json({ok:false,error:{code:"UNAUTHENTICATED",message:"Session expired."}},{status:401});
      const roomId = url.pathname.split("/")[3];
      if (roomId !== auth.claims.roomId) return Response.json({ok:false,error:{code:"FORBIDDEN",message:"Room access denied."}},{status:403});
      const id = env.ROOM_HUB.idFromName(roomId);
      return env.ROOM_HUB.get(id).fetch(new Request(request, { headers: {
        ...Object.fromEntries(request.headers),
        "x-room-id": roomId,
        "x-player-id": auth.player.id,
        "x-player-role": auth.claims.role
      }}));
    }
    if (url.pathname === "/api/health") return Response.json({ok:true,data:{status:"ok"}});
    return Response.json({ok:false,error:{code:"NOT_FOUND",message:"Not found."}},{status:404});
  }
};
