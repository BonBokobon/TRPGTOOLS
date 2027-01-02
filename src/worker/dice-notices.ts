import type { BoardCharacter } from "../shared/models";
import { isDiceFailure, type DiceFailure, type DiceNoticeEvent } from "../shared/dice-notices";

type Reference = Pick<BoardCharacter, "roomId" | "creatorPlayerId" | "libraryVisibility" | "secretPresentation">;
type Socket = Pick<WebSocket, "send">;
interface DiceContext {
  roomId: string;
  commandId: string;
  revision: number;
  // Server-side room_players membership, including offline members. Never client payload.
  members: ReadonlySet<string>;
  sockets: ReadonlyMap<Socket, { roomId: string; playerId: string }>;
  sender: Socket;
  secret: boolean;
  // Include all characters whose values are read, including indirect references.
  // Public room variables do not narrow the audience.
  references: readonly Reference[];
}

type Evaluation<T> = { ok: true; result: T } | { ok: false; code: DiceFailure };

function send(socket: Socket, { revision, commandId }: DiceContext, event: DiceNoticeEvent) {
  try {
    socket.send(JSON.stringify({ type: "room:event", revision, commandId, event }));
  } catch {
    // A disconnected peer must not prevent delivery to the remaining sockets.
  }
}

/** Run only after command validation, authorization and deduplication in the room queue.
 * The success path returns the audience for storage and delivery; never broadcast the result.
 */
export function diceAudience(ctx: DiceContext) {
  const { roomId, members, sender, sockets, references, secret } = ctx;
  const actor = sockets.get(sender);
  if (!actor || actor.roomId !== roomId || !members.has(actor.playerId)) {
    throw new Error("ROOMHUB:FORBIDDEN");
  }
  const viewers = new Set<string>();
  for (const id of members) {
    if (secret && id !== actor.playerId) continue;
    if (references.every(c => c.roomId === roomId && (c.creatorPlayerId === id ||
      ((c.libraryVisibility === "everyone" || c.libraryVisibility === "spoiler") && c.secretPresentation === "name-and-portrait")))) {
      viewers.add(id);
    }
  }
  return viewers;
}

export function notifyRestriction(ctx: DiceContext, viewers: Set<string>) {
  const {secret, members, sender} = ctx;
  if (secret || viewers.size < members.size) {
    send(sender, ctx, { kind: "dice:visibility-restricted" });
  }
}

export function evaluateForAudience<T>(ctx: DiceContext, evaluate: () => Evaluation<T>) {
  const {sockets, members,roomId}=ctx;
  const viewers=diceAudience(ctx);
  notifyRestriction(ctx,viewers);
  if (!viewers.size) return { kind: "skipped" } as const;

  let outcome: Evaluation<T>;
  try {
    outcome = evaluate();
  } catch {
    outcome = { ok: false, code: "DICE_EVALUATION_FAILED" };
  }
  if (outcome.ok) return { kind: "success", viewers, result: outcome.result } as const;

  const code = isDiceFailure(outcome.code) ? outcome.code : "DICE_EVALUATION_FAILED";
  for (const [socket, peer] of sockets) {
    if (peer.roomId !== roomId || !members.has(peer.playerId)) continue;
    send(socket, ctx, { kind: "dice:error", code: viewers.has(peer.playerId) ? code : "DICE_ROLL_FAILED" });
  }
  return { kind: "failure", viewers, code } as const;
}
