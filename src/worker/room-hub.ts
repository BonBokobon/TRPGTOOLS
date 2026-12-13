import type { DurableObjectState } from "@cloudflare/workers-types";
import { applyEvent, initialRoomState, isRecord, parseCommand, snapshotOf, type RoomEvent, type StoredRoomState } from "./room-protocol";

interface SocketIdentity { playerId: string; role: "kp" | "player" | "spectator"; }
interface RoomHubEnv {}
const ATTACHMENT_VERSION = 1;

export class RoomHub {
  private state: DurableObjectState;
  private roomId = "";
  private commandQueue: Promise<void> = Promise.resolve();
  constructor(state: DurableObjectState, _env: RoomHubEnv) { this.state = state; }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("WebSocket upgrade required", {status:426});
    const roomId = request.headers.get("x-room-id");
    const playerId = request.headers.get("x-player-id");
    const role = request.headers.get("x-player-role");
    if (!roomId || !playerId || !["kp","player","spectator"].includes(role ?? "")) return new Response("Unauthorized", {status:401});
    this.roomId = roomId;
    const pair = new WebSocketPair();
    const client = pair[0], server = pair[1];
    this.state.acceptWebSocket(server);
    server.serializeAttachment({v:ATTACHMENT_VERSION,playerId,role} satisfies SocketIdentity & {v:number});
    const room = await this.getRoom();
    server.send(JSON.stringify({type:"room:snapshot",revision:room.revision,state:snapshotOf(room)}));
    await this.broadcastPresence();
    return new Response(null,{status:101,webSocket:client});
  }

  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    // Durable Object event handlers may interleave at await points. Serialize commands
    // explicitly so expectedRevision checks and writes form one ordered sequence.
    const task = this.commandQueue.then(() => this.processMessage(socket, message));
    this.commandQueue = task.catch(() => undefined);
    return task;
  }

  private async processMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const identity = this.identity(socket);
    if (!identity) { socket.close(1008,"Invalid session"); return; }
    if (typeof message !== "string") { socket.send(this.error("INVALID_MESSAGE","Binary messages are not supported.")); return; }
    const command = parseCommand(message);
    if (!command) { socket.send(this.error("INVALID_MESSAGE","Malformed or unsupported room command.")); return; }
    if (identity.role === "spectator") { socket.send(this.error("FORBIDDEN","Spectators cannot modify the room.",command.commandId)); return; }

    const room = await this.getRoom();
    if (room.recentCommandIds.includes(command.commandId)) {
      socket.send(JSON.stringify({type:"room:ack",commandId:command.commandId,revision:room.revision}));
      return;
    }
    if (command.expectedRevision !== room.revision) {
      socket.send(this.error("REVISION_CONFLICT","Room state changed; apply the latest snapshot and retry.",command.commandId));
      socket.send(JSON.stringify({type:"room:snapshot",revision:room.revision,state:snapshotOf(room)}));
      return;
    }
    if (identity.role !== "kp" && (command.event.kind === "room:patch" || command.event.kind.startsWith("room-variable:"))) {
      socket.send(this.error("FORBIDDEN","Only the KP can change scene settings or room variables.",command.commandId));
      return;
    }
    const next = applyEvent(room,command.event);
    next.recentCommandIds.push(command.commandId);
    if (next.recentCommandIds.length > 500) next.recentCommandIds.splice(0,next.recentCommandIds.length-500);
    await this.state.storage.put("room",next);
    const payload=JSON.stringify({type:"room:event",revision:next.revision,commandId:command.commandId,event:command.event});
    this.broadcast(payload);
  }

  async webSocketClose(_socket:WebSocket):Promise<void>{await this.broadcastPresence();}
  async webSocketError(_socket:WebSocket):Promise<void>{await this.broadcastPresence();}

  private identity(socket:WebSocket):SocketIdentity|null {
    try {
      const a=socket.deserializeAttachment() as (SocketIdentity & {v:number})|null;
      if(!a||a.v!==ATTACHMENT_VERSION||!a.playerId||!["kp","player","spectator"].includes(a.role)) return null;
      return a;
    } catch { return null; }
  }
  private async getRoom():Promise<StoredRoomState>{
    let room=await this.state.storage.get<StoredRoomState>("room");
    if(!room){room=initialRoomState(this.roomId);await this.state.storage.put("room",room);}
    return room;
  }
  private broadcast(payload:string):void {
    for(const socket of this.state.getWebSockets()) {
      try { socket.send(payload); } catch { /* a closing peer is removed by the runtime */ }
    }
  }
  private async broadcastPresence():Promise<void>{
    const playerIds=[...new Set(this.state.getWebSockets().map(s=>this.identity(s)?.playerId).filter((v):v is string=>!!v))];
    this.broadcast(JSON.stringify({type:"room:presence",playerIds}));
  }
  private error(code:string,message:string,commandId?:string):string{
    return JSON.stringify({type:"room:error",code,message,...(commandId?{commandId}:{})});
  }
}
