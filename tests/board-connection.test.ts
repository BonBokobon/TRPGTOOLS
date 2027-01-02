import { applyReview } from "../src/ui/board/manual-sync";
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

const open = async (onDiceNotice = vi.fn(), onState = vi.fn(), onDiceUnconfirmed=vi.fn(), onDiceInvalidate=vi.fn()) => {
  vi.stubGlobal("WebSocket", FakeSocket);
  const connection = connectRoom("https://api.example", "room-1", async () => "ticket", { onDiceInvalidate, onDiceUnconfirmed, onDiceNotice, onState, onStatus() {}, onPresence() {}, onRevoked() {} });
  await vi.waitFor(() => expect(FakeSocket.last).not.toBeNull());
  const socket = FakeSocket.last!;
  socket.readyState = FakeSocket.OPEN;
  socket.receive({ type: "room:snapshot", revision: 1, state: { roomId: "room-1", revision: 1, scene: {}, boardCharacters: {}, variables: {}, logs: [] } });
  return { connection, socket };
};

describe("room connection", () => {
  it.each(["NETWORK", "UNAUTHENTICATED"])("ignores a late ticket failure after leaving (%s)", async code => {
    let reject!: (reason: Error) => void;
    const ticket = new Promise<string>((_, fail) => { reject = fail; });
    const onStatus = vi.fn(), onRevoked = vi.fn();
    const connection = connectRoom("https://api.example", "room-1", () => ticket, {
      onStatus, onRevoked, onState() {}, onPresence() {},
    });
    connection.close();
    reject(Object.assign(new Error(code), { code }));
    await Promise.resolve();
    expect(onStatus.mock.calls.map(([status]) => status)).toEqual(["connecting", "closed"]);
    expect(onRevoked).not.toHaveBeenCalled();
  });

  it("fails the command in flight when the server cannot read it (an error with no commandId), and keeps sending the next one", async () => {
    const { connection, socket } = await open();
    const first = connection.send({ kind: "board-character:set-presentation", boardCharacterId: "bc-1", expectedBoardRevision: 1, secretPresentation: "anonymous" });
    const second = connection.send({ kind: "board-character:remove", boardCharacterId: "bc-1" });
    expect(socket.sent).toHaveLength(1);
    socket.receive({ type: "room:error", code: "INVALID_MESSAGE", message: "Malformed or unsupported room command." });
    await expect(first).rejects.toEqual(new RoomCommandError("INVALID_MESSAGE", "Malformed or unsupported room command."));
    expect(socket.sent).toHaveLength(2);
    const { commandId } = JSON.parse(socket.sent[1]!) as { commandId: string };
    socket.receive({ type: "room:ack", commandId, revision: 2 });
    await expect(second).resolves.toBeUndefined();
  });
  it("finishes a value change on the ack (changed or noop), then reconnects on room.sync-required without sending it again (API_CONTRACT_M2 13.5)", async () => {
    const { connection, socket } = await open();
    const changed = connection.send({ kind: "board-character:update-values", boardCharacterId: "bc-1", expectedBoardRevision: 1, patch: { currentValues: { hp: -2 } }, logValues: true });
    const { commandId } = JSON.parse(socket.sent[0]!) as { commandId: string };
    socket.receive({ type: "room:ack", commandId, revision: 2, result: "changed" });
    await expect(changed).resolves.toBeUndefined();
    socket.receive({ type: "room:event", revision: 2, commandId, event: { kind: "room.sync-required", eventId: "ev-2", type: "room.sync-required", roomId: "room-1", roomRevision: 2 } });
    await vi.waitFor(() => expect(FakeSocket.last).not.toBe(socket));
    expect(socket.sent).toHaveLength(1);
    expect(FakeSocket.last!.sent).toHaveLength(0);
    const next = FakeSocket.last!;
    next.readyState = FakeSocket.OPEN;
    next.receive({ type: "room:snapshot", revision: 2, state: { roomId: "room-1", revision: 2, scene: {}, boardCharacters: {}, variables: {}, logs: [] } });
    const noop = connection.send({ kind: "board-character:set-presentation", boardCharacterId: "bc-1", expectedBoardRevision: 2, secretPresentation: "name-and-portrait" });
    const second = JSON.parse(next.sent[0]!) as { commandId: string };
    next.receive({ type: "room:ack", commandId: second.commandId, revision: 2, result: "noop" });
    await expect(noop).resolves.toBeUndefined();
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

it("shows only local dice messages without acknowledging, resyncing or advancing the revision", async () => {
  const notice = vi.fn(), onState = vi.fn();
  const { connection, socket } = await open(notice, onState);
  const event = { kind: "room:patch" as const, patch: { name: "scene" } };
  const first = connection.send(event), second = connection.send(event);
  const { commandId } = JSON.parse(socket.sent[0]!);
  const receive = (event: unknown) => socket.receive({ type: "room:event", revision: 99, commandId, event });
  receive({ kind: "dice:visibility-restricted" });
  receive({ kind: "dice:error", code: "DICE_COUNT_INVALID" });
  receive({ kind: "dice:error", code: "DICE_ROLL_FAILED" });
  receive({ kind: "dice:error", code: "private", message: "secret" });
  expect(notice.mock.calls).toEqual([
    [commandId, "ダイスロールの公開範囲が制限されました。"],
    [commandId, "ダイスの個数は1〜200にしてください。割り算は割るたびに端数を切り捨てます。"],
    [commandId, "ダイスロールに失敗しました。"],
    [commandId, "ダイスロールに失敗しました。"],
  ]);
  expect(socket.sent).toHaveLength(1);
  expect(onState).toHaveBeenCalledTimes(1);
  socket.receive({ type: "room:ack", commandId });
  await first;
  const next = JSON.parse(socket.sent[1]!);
  expect(next.expectedRevision).toBe(1);
  socket.receive({ type: "room:ack", commandId: next.commandId, revision: 2 });
  await second;
  connection.close();
  receive({ kind: "dice:error", code: "DICE_COUNT_INVALID" });
  expect(notice).toHaveBeenCalledTimes(4);
});

it("applies a dice result once without advancing revision or consuming the ACK", async()=>{
  const onState=vi.fn();
  const {connection,socket}=await open(vi.fn(),onState);
  const first=connection.send({kind:"dice:roll",expression:"1D6",boardCharacterId:null});
  const commandId=JSON.parse(socket.sent[0]).commandId;
  const next=connection.send({kind:"dice:roll",expression:"1D4",boardCharacterId:null});
  const result={type:"room:event",commandId,revision:123,event:{kind:"dice:result",
    roll:{visibility:"public"},log:{id:"one",type:"dice",sequence:0}}};
  socket.receive(result);
  socket.receive(result);
  expect(onState.mock.calls.at(-1)?.[0].logs).toHaveLength(1);
  expect(socket.sent).toHaveLength(1);
  socket.receive({type:"room:ack",commandId,result:"processed",revision:123});
  await first;
  const sent=JSON.parse(socket.sent[1]);
  expect(sent.expectedRevision).toBe(1);
  socket.receive({type:"dice:status",state:"skipped",commandId:sent.commandId});
  await expect(next).rejects.toMatchObject({code:'DICE_NOT_ROLLED'});
  connection.close();
});

it("holds the original command after five polls and honors the retry interval",async()=>{
  const manual=vi.fn();
  const {connection,socket}=await open(vi.fn(),vi.fn(),manual);
  vi.useFakeTimers();
  try {
    const done=connection.send({kind:"dice:roll",expression:"1D6",boardCharacterId:null});
    const commandId=JSON.parse(socket.sent[0]).commandId;
    await vi.advanceTimersByTimeAsync(1000);
    socket.receive({type:"dice:status",state:"pending",retryAfterMs:4000,commandId});
    await vi.advanceTimersByTimeAsync(3000);
    expect(socket.sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(10000);
    expect(socket.sent).toHaveLength(6);
    expect(manual).toHaveBeenLastCalledWith(expect.any(Function));
    expect(socket.sent.every(raw=>JSON.parse(raw).commandId===commandId)).toBe(true);
    socket.receive({type:"room:ack",commandId,result:"processed",revision:0});
    await done;
  } finally {connection.close();vi.useRealTimers();}
});

it("refreshes a publication without waiting for a lost ACK",async()=>{
  const {connection,socket}=await open();
  const done=connection.send({kind:"dice:publish",rollId:"roll",previewId:"preview"});
  const {commandId}=JSON.parse(socket.sent[0]);
  socket.receive({type:"room:event",commandId,event:{kind:"dice:result",roll:{visibility:"published"},log:{id:"roll"}}});
  await vi.waitFor(()=>expect(FakeSocket.last).not.toBe(socket));
  const next=FakeSocket.last!;
  next.readyState=FakeSocket.OPEN;
  next.receive({type:"room:snapshot",revision:4,state:{roomId:"room-1",scene:{},boardCharacters:{},variables:{},logs:[]}});
  expect(JSON.parse(next.sent[0]).commandId).toBe(commandId);
  next.receive({type:"room:ack",commandId,result:"changed",revision:1});
  await done;
  connection.close();
});

it("clears dice details immediately on a Library visibility resync",async()=>{
  const invalidate=vi.fn();
  const {connection,socket}=await open(vi.fn(),vi.fn(),vi.fn(),invalidate);
  socket.receive({type:"room:event",revision:2,event:{
    kind:"room.sync-required",type:"character.visibility-changed",roomId:"room-1",roomRevision:2
  }});
  expect(invalidate).toHaveBeenCalledOnce();
  connection.close();
});

describe("手動反映", () => {
  const same = { changed: false, bothChanged: false, before: {}, after: {} };
  const preview = { sourceRevision: 7, targetRevision: 3, categories: {
    currentValues: { changed: true, bothChanged: false, before: { san: 60 }, after: { san: 58 } },
    skills: same, inventory: same, status: same,
  }};
  const response = { type: "room:sync-preview", boardCharacterId: "bc", direction: "to-library",
    boardRevision: 7, libraryRevision: 3, preview };

  it("差分の応答で送信待ちを解消し、選んだ分類と確認した版だけで反映する", async () => {
    const { connection, socket } = await open();
    const pending = connection.previewSync("bc", "to-library");
    const next = connection.send({kind:"board-character:remove",boardCharacterId:"other"});
    const command = JSON.parse(socket.sent[0]);
    expect(command.event).toEqual({kind:"board-character:sync-preview",boardCharacterId:"bc",direction:"to-library"});
    socket.receive({...response, commandId: "other"});
    expect(socket.sent).toHaveLength(1);
    socket.receive({...response, commandId: command.commandId});
    const review = await pending;
    expect(review.preview).toEqual(preview);
    expect(JSON.parse(socket.sent[1]).expectedRevision).toBe(1);
    socket.receive({type:"room:ack", commandId:JSON.parse(socket.sent[1]).commandId, revision:2});
    await next;
    expect(() => applyReview(connection, review, [])).toThrow();
    const save = applyReview(connection, review, ["currentValues"]);
    const sent = JSON.parse(socket.sent[2]);
    expect(sent.event).toEqual({kind:"board-character:sync",boardCharacterId:"bc",direction:"to-library",
      categories:["currentValues"],expectedBoardRevision:7,expectedLibraryRevision:3});
    socket.receive({type:"room:error",commandId:sent.commandId,code:"SYNC_REVISION_CONFLICT"});
    await expect(save).rejects.toMatchObject({code:"SYNC_REVISION_CONFLICT"});
    expect(socket.sent).toHaveLength(3);
    connection.close();
  });

  it("別の対象や向きの応答を反映に使わない", async () => {
    const {connection, socket} = await open();
    const pending = connection.previewSync("bc", "to-board");
    socket.receive({...response,commandId:JSON.parse(socket.sent[0]).commandId});
    await expect(pending).rejects.toMatchObject({code:"INVALID_SYNC"});
    connection.close();
  });
});

it("庫から盤面へ反映する際、切断後も同じIDと両revisionを維持する", async () => {
  const {connection, socket} = await open();
  const pending = connection.previewSync("bc", "to-board");
  const same = {changed:false,bothChanged:false,before:{},after:{}};
  socket.receive({type:"room:sync-preview",commandId:JSON.parse(socket.sent[0]).commandId,
    boardCharacterId:"bc",direction:"to-board",boardRevision:2,libraryRevision:8,
    preview:{sourceRevision:8,targetRevision:2,categories:{
      currentValues:same,skills:same,inventory:same,
      status:{changed:true,bothChanged:true,before:{status:"dead"},after:{status:"missing"}},
    }}});
  const review = await pending;
  const action = applyReview(connection, review, ["status"]);
  const original = JSON.parse(socket.sent[1]);
  socket.receive({type:"room:event",revision:3,event:{kind:"room.sync-required"}});
  await vi.waitFor(() => expect(FakeSocket.last).not.toBe(socket));
  const next = FakeSocket.last!;
  next.readyState = FakeSocket.OPEN;
  next.receive({type:"room:snapshot",revision:3,state:{roomId:"room-1",scene:{},boardCharacters:{},variables:{},logs:[]}});
  expect(JSON.parse(next.sent[0])).toEqual({...original,expectedRevision:3});
  expect(original.event).toMatchObject({direction:"to-board",categories:["status"],expectedBoardRevision:2,expectedLibraryRevision:8});
  next.receive({type:"room:ack",commandId:original.commandId,result:"changed",revision:3});
  await expect(action).resolves.toBeUndefined();
  connection.close();
});

it.each([
  {kind:"room:patch",patch:{name:"夜"}},
  {kind:"room-variable:upsert",variable:{id:"v",name:"目標値",expression:"10"}},
  {kind:"room-variable:remove",variableId:"v"},
  {kind:"room-variable:reorder",variableIds:["b","a"] as string[]},
  {kind:"room-variable:remove-many",variableIds:["a","b"] as string[]},
] as const)("$kind は待ち行列でも確認時の版を使い、競合後に自動で上書きしない", async event => {
  const { connection, socket } = await open();
  const first = connection.send({ kind: "room:patch", patch: { name: "朝" } });
  const next = connection.send(event);
  const command = JSON.parse(socket.sent[0]);
  socket.receive({ type: "room:event", commandId: command.commandId, revision: 2, event: command.event });
  await first;
  const waiting = JSON.parse(socket.sent[1]);
  expect(waiting.expectedRevision).toBe(1);
  socket.receive({ type: "room:error", commandId: waiting.commandId, code: "REVISION_CONFLICT" });
  socket.receive({ type: "room:snapshot", revision: 2, state: {
    roomId: "room-1", scene: { name: "朝" }, boardCharacters: {}, variables: {}, logs: [],
  } });
  await expect(next).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
  expect(socket.sent).toHaveLength(2);
  connection.close();
});

it("passes every palette line error to the editor for the matching command",async()=>{
  const {connection,socket}=await open();
  const done=connection.send({kind:"board-character:set-palette",boardCharacterId:"c",expectedBoardRevision:1,text:"A\nB"});
  const {commandId}=JSON.parse(socket.sent[0]);
  const errors=["A","B"].map((input,i)=>({line:i+1,input,reason:"式が必要です"}));
  socket.receive({type:"room:error",commandId,code:"INVALID_PALETTE",errors});
  await expect(done).rejects.toMatchObject({code:"INVALID_PALETTE",errors});
  connection.close();
});

describe("ダイスのログがある部屋で駒を出し入れしたとき", () => {
  const snapshot = (revision: number, boardCharacters = {}) => ({ type: "room:snapshot", revision, state: {
    roomId: "room-1", revision, scene: {}, boardCharacters, variables: {},
    logs: [{ id: "d-1", roomId: "room-1", sequence: 1, type: "dice", payload: {} }],
  } });
  const character = { id: "bc-1", libraryCharacterId: "lc-1" };
  const removed = () => ({ kind: "board-character:remove" as const, boardCharacterId: "bc-1" });

  it("新しいスナップショットを渡してから完了にし、操作は送り直さない", async () => {
    const order: string[] = [];
    const onState = vi.fn((state: { characters: unknown[] }) => { order.push(`state:${state.characters.length}`); });
    const { connection, socket } = await open(vi.fn(), onState);
    socket.receive(snapshot(1, { "bc-1": character }));
    order.length = 0;
    const done = connection.send(removed()).then(() => { order.push("done"); });
    const { commandId } = JSON.parse(socket.sent[0]!) as { commandId: string };
    socket.receive({ type: "room:event", revision: 2, commandId, event: removed() });
    await vi.waitFor(() => expect(FakeSocket.last).not.toBe(socket));
    expect(order).toEqual([]);
    const next = FakeSocket.last!;
    next.readyState = FakeSocket.OPEN;
    next.receive(snapshot(2));
    await done;
    expect(order).toEqual(["state:0", "done"]);
    expect(next.sent).toHaveLength(0);
    connection.close();
  });

  it("つなぎ直しを待つ間に退出しても、サーバーで済んだ操作は失敗にしない", async () => {
    const { connection, socket } = await open();
    socket.receive(snapshot(1, { "bc-1": character }));
    const done = connection.send(removed());
    const { commandId } = JSON.parse(socket.sent[0]!) as { commandId: string };
    socket.receive({ type: "room:event", revision: 2, commandId, event: removed() });
    connection.close();
    await expect(done).resolves.toBeUndefined();
  });
});
