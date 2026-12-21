import { describe, expect, it, vi } from "vitest";
import { diceFailureCodes } from "../src/shared/dice-notices";
import { evaluateForAudience } from "../src/worker/dice-notices";

const roomId = "room", revision = 12, commandId = "roll";
const visible = { roomId, creatorPlayerId: "pl", libraryVisibility: "everyone", secretPresentation: "name-and-portrait" } as const;
const hidden = { ...visible, secretPresentation: "anonymous" } as const;
const privateSheet = { ...visible, libraryVisibility: "creator" } as const;
const envelope = (event: unknown) => ({ type: "room:event", commandId, revision, event });
const restriction = envelope({ kind: "dice:visibility-restricted" });
const error = (code: string) => envelope({ kind: "dice:error", code });
const generic = error("DICE_ROLL_FAILED");
const fail = () => ({ ok: false, code: "DICE_SIDES_INVALID" } as const);
function setup() {
  const sockets = new Map<Pick<WebSocket, "send">, { roomId: string; playerId: string }>();
  const add = (playerId: string, room = roomId) => {
    const messages: unknown[] = [];
    const socket = { send: (raw: string) => { messages.push(JSON.parse(raw)); }, messages };
    sockets.set(socket, { roomId: room, playerId });
    return socket;
  };
  const sender = add("kp"), otherTab = add("kp"), player = add("pl"), spectator = add("watch");
  const outsider = add("former"), otherRoom = add("pl", "other");
  const members = new Set(["kp", "pl", "watch", "offline"]);
  const ctx = { roomId, commandId, revision, sender, sockets, members, references: [visible], secret: false, notifySoloSecret: false };
  return { ctx, sender, otherTab, player, spectator, outsider, otherRoom };
}

describe("dice notice delivery (Issue #69)", () => {
  it.each(diceFailureCodes)("delivers only %s to the eligible room, never raw fields", code => {
    const { ctx, sender, otherTab, player, spectator, outsider, otherRoom } = setup();
    evaluateForAudience(ctx, () => ({ ok: false, code, expression: "secret", rolls: [4] }));
    for (const socket of [sender, otherTab, player, spectator]) expect(socket.messages).toEqual([error(code)]);
    expect(outsider.messages).toEqual([]);
    expect(otherRoom.messages).toEqual([]);
  });

  it.each([hidden, privateSheet])("filters a restricted reference even for the KP", reference => {
    const { ctx, sender, otherTab, player, spectator, outsider, otherRoom } = setup();
    evaluateForAudience({ ...ctx, references: [visible, reference] }, fail);
    expect(sender.messages).toEqual([restriction, generic]);
    expect(otherTab.messages).toEqual([generic]);
    expect(spectator.messages).toEqual([generic]);
    expect(player.messages).toEqual([error("DICE_SIDES_INVALID")]);
    expect(outsider.messages).toEqual([]);
    expect(otherRoom.messages).toEqual([]);
  });

  it("sends the restriction only to the initiating socket before a secret roll", () => {
    const { ctx, sender, otherTab, player } = setup();
    const start = vi.fn(() => { const before = [...sender.messages]; return { ok: true, result: before } as const; });
    expect(evaluateForAudience({ ...ctx, secret: true }, start)).toEqual({
      kind: "success", viewers: new Set(["kp"]), result: [restriction],
    });
    expect(start).toHaveBeenCalledTimes(1);
    expect(otherTab.messages).toEqual([]);
    expect(player.messages).toEqual([]);
  });

  it("does not consume randomness when restrictions have no common viewer", () => {
    for (const options of [
      { references: [hidden, { ...hidden, creatorPlayerId: "kp" }] },
      { references: [privateSheet], secret: true },
      { references: [{ ...visible, roomId: "other" }] },
    ]) {
      const { ctx, sender, otherTab, player, spectator } = setup();
      const evaluate = vi.fn(fail);
      expect(evaluateForAudience({ ...ctx, ...options }, evaluate)).toEqual({ kind: "skipped" });
      expect(evaluate).not.toHaveBeenCalled();
      expect(sender.messages).toEqual([restriction]);
      for (const socket of [otherTab, player, spectator]) expect(socket.messages).toEqual([]);
    }
  });

  it("masks exceptions and continues after a disconnected socket", () => {
    const { ctx, sender, otherTab, player, spectator } = setup();
    otherTab.send = () => { throw new Error("gone"); };
    evaluateForAudience({ ...ctx, secret: true }, () => { throw new Error("1D6 private result"); });
    expect(sender.messages).toEqual([restriction, error("DICE_EVALUATION_FAILED")]);
    expect(player.messages).toEqual([generic]);
    expect(spectator.messages).toEqual([generic]);
  });

  it("uses membership including offline viewers, not just live sockets", () => {
    const { ctx, sender } = setup();
    ctx.members = new Set(["kp", "offline"]);
    const result = evaluateForAudience({ ...ctx, references: [] }, () => ({ ok: true, result: 1 }));
    expect(result).toEqual({ kind: "success", viewers: ctx.members, result: 1 });
    expect(sender.messages).toEqual([]);
    evaluateForAudience({ ...ctx, secret: true }, fail);
    expect(sender.messages).toEqual([restriction, error("DICE_SIDES_INVALID")]);
  });

  it("rejects a sender outside the room before evaluation", () => {
    const { ctx, outsider, otherRoom } = setup();
    const evaluate = vi.fn(fail);
    for (const sender of [outsider, otherRoom]) {
      expect(() => evaluateForAudience({ ...ctx, sender }, evaluate)).toThrow("ROOMHUB:FORBIDDEN");
      expect(sender.messages).toEqual([]);
    }
    expect(evaluate).not.toHaveBeenCalled();
  });
});

it.each([true, false])("isolates the one-member S notice policy (%s) from roll visibility", notifySoloSecret => {
  const { ctx, sender, otherTab } = setup();
  const members = new Set(["kp"]);
  const result = evaluateForAudience({ ...ctx, members, secret: true, notifySoloSecret }, fail);
  expect(result).toMatchObject({ kind: "failure", viewers: members });
  const detail = error("DICE_SIDES_INVALID");
  expect(sender.messages).toEqual(notifySoloSecret ? [restriction, detail] : [detail]);
  expect(otherTab.messages).toEqual([detail]);
});
