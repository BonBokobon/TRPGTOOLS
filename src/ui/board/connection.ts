import type { PaletteLineError } from "../../shared/board-palette";
// 部屋への WebSocket 接続（docs/REALTIME.md の手順どおり）。
// 1. socket-ticket を取る → 2. ticket 付きで接続 → 3. room:snapshot を受ける → 4. room:command を送る（expectedRevision 付き）。
// 送る操作は1つずつ順番に送り、ほかの人の操作と重なった（REVISION_CONFLICT）ときは、最新のスナップショットを受けてから送り直す。場面変更・駒移動・変数変更は自動再送せず再確認する。
import { categories } from "./manual-sync";
import { diceNoticeText } from "./dice-notices";
import type { ManualSyncPreview } from "../../worker/manual-sync";
import type { SyncCategory } from "../../shared/models";
import type { ClientRoomEvent } from "../../worker/room-protocol";
import type { BoardValuesEvent } from "./values";
import { applyRoomEvent, asParticipants, fromSnapshot, type BoardState, type SnapshotMessage } from "./state";

export type ConnectionStatus = "connecting" | "open" | "reconnecting" | "closed";
export class RoomCommandError extends Error {
  constructor(readonly code: string, message: string, readonly errors: PaletteLineError[] = []) { super(message); }
}
export interface ConnectionHandlers {
  onDiceUnconfirmed?(retry: (()=>void) | null): void;
  onDiceInvalidate?(): void;
  onDiceNotice?(commandId: string, text: string): void;
  onState(state: BoardState): void;
  onStatus(status: ConnectionStatus, detail?: string): void;
  onPresence(playerIds: string[]): void;
  /** 招待が無効になった・ログインが切れたなど、もう入れないとき。 */
  onRevoked(message: string): void;
  /** この部屋にいられなくなったとき（抜けた・部屋が削除された）。ログインは続いているので、全タブのログアウトにはしない。 */
  onRoomClosed?(): void;
}
export type SyncDirection = "to-board" | "to-library";
export interface SyncReview {
  boardCharacterId: string;
  direction: SyncDirection;
  boardRevision: number;
  libraryRevision: number;
  preview: ManualSyncPreview;
}
type PreviewRequest = Pick<SyncReview, "boardCharacterId" | "direction"> & { kind: "board-character:sync-preview" };
export type OutgoingEvent = Exclude<ClientRoomEvent, {kind:"board-character:sync-preview" | "board-character:sync"}> | BoardValuesEvent
  | { kind:"board-character:sync"; boardCharacterId:string; direction:SyncDirection; categories:SyncCategory[];
      expectedBoardRevision:number; expectedLibraryRevision:number }
  | {kind:"dice:roll"; expression:string; boardCharacterId:string|null; speakerName?:string; chatTabId?:string}
  | {kind:"dice:publish"; rollId:string; previewId:string};
export interface Connection {
  refreshSnapshot(): void;
  previewSync(boardCharacterId: string, direction: SyncDirection): Promise<SyncReview>;
  send(event: OutgoingEvent): Promise<void>;
  close(): void;
}

interface Pending { fixedRevision?: number; failed?:boolean; commandId: string; event: OutgoingEvent | PreviewRequest; attempts: number; resolve(review?: SyncReview): void; reject(error: Error): void }
const MAX_ATTEMPTS = 3;
const RECONNECT_DELAYS = [1000, 2000, 5000, 10000];

export function connectRoom(baseUrl: string, roomId: string, ticket: () => Promise<string>, handlers: ConnectionHandlers): Connection {
  let socket: WebSocket | null = null;
  let state: BoardState | null = null;
  let closed = false;
  let retry = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const queue: Pending[] = [];
  let inFlight: Pending | null = null;
  /** サーバーでは済んだが、画面の状態は次のスナップショットで新しくなる操作。送り直さず、スナップショットを渡してから完了にする。 */
  let awaitingSnapshot: Pending[] = [];
  const settleAwaiting = () => { for (const p of awaitingSnapshot.splice(0)) p.resolve(); };

  const wsUrl = (t: string) => `${baseUrl.replace(/^http/, "ws")}/api/rooms/${encodeURIComponent(roomId)}/socket?ticket=${encodeURIComponent(t)}`;

  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let checks = 0;
  function stopPolling() {
    clearTimeout(pollTimer);
    handlers.onDiceUnconfirmed?.(null);
  }
  function scheduleCheck(next: Pending, delay=1000) {
    clearTimeout(pollTimer);
    const ws=socket;
    pollTimer=setTimeout(()=>{
      if (closed || !ws || socket!==ws || inFlight!==next || ws.readyState!==WebSocket.OPEN) return;
      if (checks>=5) {
        // Keep the original command in flight. A manual retry reuses its ID.
        handlers.onDiceUnconfirmed?.(()=>{
          if (socket===ws && inFlight===next) reconnectNow();
        });
        return;
      }
      checks++;
      ws.send(JSON.stringify({type:"dice:status:get",commandId:next.commandId}));
      scheduleCheck(next);
    },Math.max(1000,delay));
  }

  const pump = () => {
    if (inFlight || !socket || socket.readyState !== WebSocket.OPEN || !state) return;
    const next = queue.shift();
    if (!next) return;
    inFlight = next;
    next.attempts += 1;
    if (next.event.kind.startsWith("dice:")) {
      checks=0;
      scheduleCheck(next);
    }
    socket.send(JSON.stringify({ type: "room:command", commandId: next.commandId, expectedRevision: next.fixedRevision ?? state.revision, event: next.event }));
  };
  const finish = (error?: Error, review?: SyncReview) => {
    stopPolling();
    const done = inFlight;
    inFlight = null;
    if (done) error ? done.reject(error) : done.resolve(review);
    pump();
  };

  const open = async () => {
    if (closed) return;
    handlers.onStatus(retry === 0 ? "connecting" : "reconnecting");
    let t: string;
    try {
      t = await ticket();
    } catch (error) {
      if (closed) return;
      if ((error as { code?: unknown } | null)?.code === "UNAUTHENTICATED") { handlers.onRevoked("ログインが切れました。招待リンクかGoogleで入り直してください。"); return; }
      if ((error as { code?: unknown } | null)?.code === "FORBIDDEN") { leaveRoom(); return; }
      scheduleReconnect(); return;
    }
    if (closed) return;
    const ws = new WebSocket(wsUrl(t));
    socket = ws;
    ws.onmessage = (message) => {
      if (closed || socket !== ws) return;
      let data: { type?: string } & Record<string, unknown>;
      try { data = JSON.parse(String(message.data)); } catch { return; }
      switch (data.type) {
        case "room:snapshot":
          retry = 0;
          if (state?.chatTabs.length) handlers.onDiceInvalidate?.();
          state = fromSnapshot(data.state as SnapshotMessage, Number(data.revision));
          handlers.onStatus("open");
          handlers.onState(state);
          settleAwaiting();
          // 送り直し待ち（REVISION_CONFLICT のあと）があれば、新しい revision で送る。
          pump();
          break;
        case "room:event": {
          if (!state) return;
          // Notices neither acknowledge a command nor advance the snapshot revision.
          const notice = diceNoticeText(data.event);
          if (notice !== null) {
            if (inFlight?.event.kind==="dice:roll" && data.commandId===inFlight.commandId &&
                (data.event as {kind:string}).kind==="dice:error") inFlight.failed=true;
            if (typeof data.commandId === "string" && data.commandId) handlers.onDiceNotice?.(data.commandId, notice);
            return;
          }
          const dice = data.event as {kind?:string;log?:BoardState["logs"][number];roll?:{visibility:string}};
          if (dice?.kind === "dice:result" && dice.log) {
            if (dice.roll?.visibility === "published") {
              // Publication inserts an old row at its original position.
              // An ACK can be delayed or lost. Snapshot then replay the same ID for its receipt.
              reconnectNow();
              return;
            }
            const updated = applyRoomEvent(state,{kind:"log:append",log:dice.log},state.revision);
            if (updated.kind === "applied") state = updated.state;
            handlers.onState(state);
            return;
          }
          const result = applyRoomEvent(state, data.event, Number(data.revision));
          if (result.kind === "resync") { reconnectNow(); return; }
          if (dice?.kind==="board-character:remove" || dice?.kind==="board-character:upsert") {
            if (state.logs.some(log=>log.type==="dice")) {
              // ここで完了にすると、呼んだ側がまだ古い状態で描き直してしまう（「連れてくる」の「▶」が残る）。
              if (inFlight && data.commandId===inFlight.commandId) {
                awaitingSnapshot.push(inFlight);
                inFlight=null;
              }
              reconnectNow();
              return;
            }
          }
          state = result.state;
          handlers.onState(state);
          if (inFlight && data.commandId === inFlight.commandId) finish();
          break;
        }
        case "room:sync-preview": {
          if (inFlight?.event.kind !== "board-character:sync-preview" || data.commandId !== inFlight.commandId) return;
          const { boardCharacterId, direction } = inFlight.event;
          const preview = data.preview as ManualSyncPreview | undefined;
          const boardRevision = data.boardRevision, libraryRevision = data.libraryRevision;
          if (data.boardCharacterId !== boardCharacterId || data.direction !== direction ||
              typeof boardRevision !== "number" || typeof libraryRevision !== "number" ||
              !Number.isSafeInteger(boardRevision) || !Number.isSafeInteger(libraryRevision) ||
              !preview?.categories || categories.some(key => {
                const diff = preview.categories[key];
                return !diff || typeof diff.changed !== "boolean" || typeof diff.bothChanged !== "boolean" ||
                  !diff.before || !diff.after;
              }) || preview.sourceRevision !== (direction === "to-board" ? libraryRevision : boardRevision) ||
              preview.targetRevision !== (direction === "to-board" ? boardRevision : libraryRevision)) {
            finish(new RoomCommandError("INVALID_SYNC", "差分を確認できませんでした。"));
            return;
          }
          finish(undefined, { boardCharacterId, direction, boardRevision, libraryRevision, preview });
          return;
        }
        case "dice:status":
          if (inFlight?.event.kind.startsWith("dice:") && data.commandId===inFlight.commandId) {
            if (data.state==="skipped") finish(new RoomCommandError("DICE_NOT_ROLLED","閲覧者がいません。"));
            if (data.state==="pending") scheduleCheck(inFlight,Number(data.retryAfterMs)||1000);
          }
          break;
        case "room:ack":
          if (inFlight?.event.kind.startsWith("dice:") && data.commandId === inFlight.commandId) {
            if (inFlight.failed) {
              finish(new RoomCommandError("DICE_NOT_ROLLED","ダイス評価に失敗しました。"));
              return;
            }
            stopPolling();
            const refresh = inFlight.event.kind === "dice:publish" && inFlight.attempts===1;
            inFlight.resolve();
            inFlight = null;
            if (refresh) reconnectNow();
            else pump();
            return;
          }
          if (data.result === "processed" || (data.commandId && data.commandId !== inFlight?.commandId)) return;
          if (state && Number.isSafeInteger(data.revision)) state = { ...state, revision: Number(data.revision) };
          if (inFlight && data.commandId === inFlight.commandId) finish();
          break;
        case "room:error": {
          const code = String(data.code ?? "UNKNOWN");
          // 読めない操作（サーバーが知らない種類など）への返事には commandId が付かない。送っているのは1つずつなので、送り中の操作への返事として扱う
          // （扱わないと、その操作の返事を待ち続けて、あとの発言も送れなくなる）。
          if (!inFlight || (data.commandId !== undefined && data.commandId !== inFlight.commandId)) return;
          if (code==="PERSISTENCE_ERROR" && inFlight.event.kind.startsWith("dice:")) {
            scheduleCheck(inFlight);
            return;
          }
          if (code === "REVISION_CONFLICT" && inFlight.fixedRevision === undefined && inFlight.attempts < MAX_ATTEMPTS) {
            // サーバーは続けて最新のスナップショットを送ってくる。受けたら pump で送り直す。
            queue.unshift(inFlight);
            inFlight = null;
            return;
          }
          finish(new RoomCommandError(code, String(data.message ?? ""),
            code === "INVALID_PALETTE" && Array.isArray(data.errors) ? data.errors : []));
          break;
        }
        case "room:presence":
          if (state && Array.isArray(data.participants)) {
            state = { ...state, participants: asParticipants(data.participants) };
            handlers.onState(state);
          }
          handlers.onPresence(Array.isArray(data.playerIds) ? data.playerIds.map(String) : []);
          break;
      }
    };
    ws.onclose = (event) => {
      if (socket !== ws) return;
      stopPolling();
      handlers.onDiceInvalidate?.();
      socket = null;
      if (inFlight) { queue.unshift(inFlight); inFlight = null; }
      if (closed) return;
      if (event.code === 4001) { handlers.onRevoked("この招待リンクは使えなくなりました。Googleで入るか、KPに新しいリンクをもらってください。"); return; }
      if (event.code === 4003) { leaveRoom(); return; }
      scheduleReconnect();
    };
  };
  const close = () => {
    closed = true;
    stopPolling();
    if (timer) clearTimeout(timer);
    try { socket?.close(1000, "leave"); } catch { /* 閉じ済み */ }
    socket = null;
    handlers.onStatus("closed");
    settleAwaiting();
    for (const p of [inFlight, ...queue.splice(0)]) p?.reject(new RoomCommandError("CLOSED", "ログアウトしました。"));
    inFlight = null;
  };
  /** この部屋の接続だけを終える。つなぎ直しもしない。 */
  const leaveRoom = () => { close(); handlers.onRoomClosed?.(); };
  const scheduleReconnect = () => {
    if (closed) return;
    handlers.onStatus("reconnecting");
    const delay = RECONNECT_DELAYS[Math.min(retry, RECONNECT_DELAYS.length - 1)]!;
    retry += 1;
    timer = setTimeout(() => { timer = null; void open(); }, delay);
  };
  /** 内容が足りないイベント（sync-required）を受けたので、つなぎ直してスナップショットを取り直す。 */
  const reconnectNow = () => {
    stopPolling();
    handlers.onDiceInvalidate?.();
    const ws = socket;
    socket = null;
    if (inFlight) { queue.unshift(inFlight); inFlight = null; }
    try { ws?.close(1000, "resync"); } catch { /* 閉じ済み */ }
    void open();
  };

  void open();
  return {
    refreshSnapshot() { if (!closed && socket) reconnectNow(); },
    previewSync(boardCharacterId, direction) {
      return new Promise<SyncReview>((resolve, reject) => {
        if (closed) { reject(new RoomCommandError("CLOSED", "接続が閉じています。")); return; }
        queue.push({
          commandId: crypto.randomUUID(), attempts: 0, reject,
          event: { kind: "board-character:sync-preview", boardCharacterId, direction },
          resolve: review => review ? resolve(review) : reject(new RoomCommandError("INVALID_SYNC", "差分を取得できませんでした。")),
        });
        pump();
      });
    },
    send(event) {
      return new Promise<void>((resolve, reject) => {
        if (closed) { reject(new RoomCommandError("CLOSED", "接続が閉じています。")); return; }
        // 場面と駒移動と変数は再接続や送信待ちの間に他の人が変更しても、確認した時点の版で送る。
        const fixedRevision = event.kind === "room:patch" || event.kind.startsWith("room-variable:") ? state?.revision : event.kind === "board-character:move" ? event.expectedRoomRevision : undefined;
        queue.push({ commandId: crypto.randomUUID(), event, fixedRevision, attempts: 0, resolve: () => resolve(), reject });
        pump();
      });
    },
    close,
  };
}
