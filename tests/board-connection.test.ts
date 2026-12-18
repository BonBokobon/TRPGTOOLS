import { afterEach, describe, expect, it, vi } from "vitest";
import { connectRoom, RoomCommandError } from "../src/ui/board/connection";

class FakeSocket {
  static OPEN = 1;
  static last: FakeSocket | null = null;
  readyState = 0;
  sent: string[] = [];
  onmessage: ((m: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  constructor(readonly url: string) { FakeSocket.last = this; }
  send(data: string) { this.sent.push(data); }
  close() { /* テストでは閉じない */ }
  receive(data: unknown) { this.onmessage?.({ data: JSON.stringify(data) }); }
}

afterEach(() => { vi.unstubAllGlobals(); FakeSocket.last = null; });

const open = async () => {
  vi.stubGlobal("WebSocket", FakeSocket);
  const connection = connectRoom("https://api.example", "room-1", async () => "ticket", { onState() {}, onStatus() {}, onPresence() {}, onRevoked() {} });
  await vi.waitFor(() => expect(FakeSocket.last).not.toBeNull());
  const socket = FakeSocket.last!;
  socket.readyState = FakeSocket.OPEN;
  socket.receive({ type: "room:snapshot", revision: 1, state: { roomId: "room-1", revision: 1, scene: {}, boardCharacters: {}, variables: {}, logs: [] } });
  return { connection, socket };
};

describe("room connection", () => {
  it("fails the command in flight when the server cannot read it (an error with no commandId), and keeps sending the next one", async () => {
    const { connection, socket } = await open();
    const first = connection.send({ kind: "board-character:set-presentation", boardCharacterId: "bc-1", secretPresentation: "anonymous" });
    const second = connection.send({ kind: "board-character:remove", boardCharacterId: "bc-1" });
    expect(socket.sent).toHaveLength(1);
    socket.receive({ type: "room:error", code: "INVALID_MESSAGE", message: "Malformed or unsupported room command." });
    await expect(first).rejects.toEqual(new RoomCommandError("INVALID_MESSAGE", "Malformed or unsupported room command."));
    expect(socket.sent).toHaveLength(2);
    const { commandId } = JSON.parse(socket.sent[1]!) as { commandId: string };
    socket.receive({ type: "room:ack", commandId, revision: 2 });
    await expect(second).resolves.toBeUndefined();
  });
  it("ignores an error that names another command", async () => {
    const { connection, socket } = await open();
    const pending = connection.send({ kind: "board-character:remove", boardCharacterId: "bc-1" });
    socket.receive({ type: "room:error", code: "FORBIDDEN", message: "", commandId: "someone-else" });
    const { commandId } = JSON.parse(socket.sent[0]!) as { commandId: string };
    socket.receive({ type: "room:ack", commandId, revision: 2 });
    await expect(pending).resolves.toBeUndefined();
  });
});
