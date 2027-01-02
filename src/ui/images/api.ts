import type { AccountIdentity, Id, RoomInvite, RoomRole, ApiFieldError, ApiResponse, LibraryCharacter, PrivateNotesWrite, PrivateRoomNotes, SessionIdentity } from "../../shared/models";
import type { IacharaSheet } from "../characters/iachara";
import type { CharacterTemplate } from "../../shared/models";

export interface AssetMeta {
  id: string; filename: string; contentType: string; sizeBytes: number;
  originalSizeBytes: number; optimized: boolean; createdAt: string;
}
/** 部屋一覧の1行。自分で抜けた部屋も同じ形で入る。 */
export interface RoomSummary { id: Id; name: string; role: RoomRole; kpName: string; updatedAt: string }
export type EnteredRoom = Pick<RoomSummary, "id" | "name" | "role">;
/** 削除して30日たっていない、自分がKPの部屋。 */
export interface DeletedRoom { id: Id; name: string; deleteAfter: string }
/** Googleで参加する部屋の招待（rm1.）。本人用の招待（RoomInvite）とは別のもの。 */
export interface RoomLink {
  id: Id; displayName: string; version: number; createdAt: string;
  status: "active" | "revoked" | "claimed"; claimedBy: { id: Id; displayName: string } | null;
}
const ROOM_TIMEOUT_MS = 15000;
/** ノートの読み込み・保存を打ち切るまでの時間。 */
export const NOTES_TIMEOUT_MS = 15000;
export class ApiFailure extends Error {
  constructor(readonly code: string, message: string, readonly fields: ApiFieldError[] = []) { super(message); }
}
type Meta = Extract<ApiResponse<unknown>, { ok: true }>["meta"];

async function send(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiFailure("NETWORK", "通信に失敗しました。接続を確認してください。");
  }
}
async function parseFull<T>(response: Response): Promise<{ data: T; meta: Meta }> {
  const body = await response.json().catch(() => null) as ApiResponse<T> | null;
  if (body?.ok) return { data: body.data, meta: body.meta };
  throw new ApiFailure(body?.error.code ?? "HTTP_" + response.status, body?.error.message ?? `エラー（${response.status}）`, body?.error.fields ?? []);
}
const parse = async <T>(response: Response): Promise<T> => (await parseFull<T>(response)).data;
/** 今いる部屋。このタブの URL（?room=）だけで決める。 */
export const requestedRoom = (): string | null =>
  typeof location === "undefined" ? null : new URLSearchParams(location.search).get("room")?.trim() || null;
/** キャラと画像を変えるときは、今いる部屋を付ける。変えられるかは、サーバーがその部屋での役割で決める（観戦中は変えられない）。 */
const inCurrentRoom = (path: string) => {
  const room = requestedRoom();
  return room ? `${path}?roomId=${encodeURIComponent(room)}` : path;
};
const trimBase = (url: string) => url.replace(/\/$/, "");

// 貼り付けたリンクからはコードだけを取り出す。送信先はフォームの設定を変えない。
export function inviteCode(input: string, baseUrl: string): string {
  const value = input.trim();
  if (/^[A-Za-z0-9_.-]+$/.test(value)) return value;
  const invalid = new ApiFailure("INVALID_TOKEN", "招待コードまたは招待リンクを確認してください。");
  let link: URL;
  try { link = new URL(value); } catch { throw invalid; }
  const params = new URLSearchParams(link.hash.slice(1));
  const codes = params.getAll("invite");
  const apis = params.getAll("api");
  if (link.origin !== location.origin || link.username || link.password || link.pathname !== "/" ||
      link.search || codes.length !== 1 || !/^[A-Za-z0-9_.-]+$/.test(codes[0]) || apis.length > 1) throw invalid;
  if (apis.length && trimBase(apis[0]) !== trimBase(baseUrl)) {
    throw new ApiFailure("INVITE_API_MISMATCH", "接続先が違うようです。KPに招待リンクを確認してください。");
  }
  return codes[0];
}

/** 招待トークンは本文だけに載せる（URLに入れない）。 */
export async function consumeInvite(baseUrl: string, input: string, roomId?: string) {
  const token = inviteCode(input, baseUrl);
  return parse<{ sessionToken: string; identity: AccountIdentity }>(await send(`${trimBase(baseUrl)}/api/invites/consume`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(roomId ? { token, roomId } : { token }),
  }));
}

export function createApi(baseUrl: string, sessionToken: string, onUnauthenticated: () => void = () => {}) {
  const base = trimBase(baseUrl);
  const request = (path: string, init: RequestInit = {}) =>
    send(base + path, { ...init, headers: { ...init.headers as Record<string, string>, Authorization: `Bearer ${sessionToken}` } });
  const full = async <T>(path: string, init?: RequestInit): Promise<{ data: T; meta: Meta }> => {
    try {
      return await parseFull<T>(await request(path, init));
    } catch (error) {
      if (error instanceof ApiFailure && error.code === "UNAUTHENTICATED") onUnauthenticated();
      throw error;
    }
  };
  const json = async <T>(path: string, init?: RequestInit): Promise<T> => (await full<T>(path, init)).data;
  /** 決まった時間で打ち切る。止まった通信で退出などが待ち続けないように（ノートで使う）。打ち切ったら TIMEOUT。 */
  const timed = async <T>(path: string, init: RequestInit, ms: number): Promise<T> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
      return await json<T>(path, { ...init, signal: controller.signal });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") throw new ApiFailure("TIMEOUT", "通信が時間内に終わりませんでした。");
      throw error;
    } finally {
      clearTimeout(timer);
    }
  };
  const sendJson = (method: string, body: unknown): RequestInit =>
    ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const characterPath = (id: string) => `/api/characters/${encodeURIComponent(id)}`;
  const roomPath = (id: string) => `/api/rooms/${encodeURIComponent(id)}`;
  /** roomId を付けると、その部屋での本人（roomName と role）。付けなければアカウントだけで、部屋がなくても成功する。 */
  function session(roomId: string): Promise<SessionIdentity>;
  function session(): Promise<AccountIdentity>;
  function session(roomId?: string): Promise<AccountIdentity> {
    return json<AccountIdentity>("/api/session" + (roomId ? "?roomId=" + encodeURIComponent(roomId) : ""));
  }
  return {
    session,
    rooms: () => timed<RoomSummary[]>("/api/rooms", {}, ROOM_TIMEOUT_MS),
    createRoom: (name: string) => timed<EnteredRoom>("/api/rooms", sendJson("POST", { name }), ROOM_TIMEOUT_MS),
    /** 一覧の「入る」。自分で抜けた部屋には、この操作でだけ戻る。 */
    enterRoom: (id: string) => timed<EnteredRoom>(`${roomPath(id)}/enter`, { method: "POST" }, ROOM_TIMEOUT_MS),
    joinRoom: (token: string) => timed<EnteredRoom>("/api/rooms/join", sendJson("POST", { token }), ROOM_TIMEOUT_MS),
    leaveRoom: (id: string) => timed<{ left: true }>(`${roomPath(id)}/leave`, { method: "POST" }, ROOM_TIMEOUT_MS),
    deleteRoom: (id: string) => timed<{ deleteAfter: string }>(roomPath(id), { method: "DELETE" }, ROOM_TIMEOUT_MS),
    deletedRooms: () => timed<DeletedRoom[]>("/api/rooms/deleted", {}, ROOM_TIMEOUT_MS),
    restoreRoom: (id: string) => timed<EnteredRoom>(`${roomPath(id)}/restore`, { method: "POST" }, ROOM_TIMEOUT_MS),
    roomLinks: (room: string) => timed<RoomLink[]>(`${roomPath(room)}/room-invites`, {}, ROOM_TIMEOUT_MS),
    createRoomLink: (room: string, displayName: string) =>
      timed<{ id: string; url: string }>(`${roomPath(room)}/room-invites`, sendJson("POST", { displayName }), ROOM_TIMEOUT_MS),
    changeRoomLink: (room: string, link: RoomLink, action: "reissue" | "revoke") => timed<{ url?: string }>(
      `${roomPath(room)}/room-invites/${encodeURIComponent(link.id)}/${action}`, sendJson("POST", { expectedVersion: link.version }), ROOM_TIMEOUT_MS),
    roomInvites: (room: string) => timed<RoomInvite[]>(`/api/rooms/${encodeURIComponent(room)}/invites`, {}, 15000),
    invitePL: (room: string, displayName: string) => timed<{url:string}>(`/api/rooms/${encodeURIComponent(room)}/invites`,
      sendJson("POST", { role:"player", displayName }), 15000),
    changeInvite: (roomId: string, invite: RoomInvite, action: "reissue"|"revoke") => timed<{url?:string}>(
      `/api/invites/${encodeURIComponent(invite.id)}/${action}`, sendJson("POST",{roomId,expectedVersion:invite.version}),15000),
    renameMe: (displayName: string) => timed<SessionIdentity["player"]>("/api/me", sendJson("PATCH", { displayName }), 15000),
    list: () => json<AssetMeta[]>("/api/assets"),
    upload: (file: File, signal?: AbortSignal) => {
      const form = new FormData();
      form.append("image", file);
      return json<AssetMeta>(inCurrentRoom("/api/assets"), { method: "POST", body: form, signal });
    },
    /** 配信には認証ヘッダーが要るので <img src> に直接指定できない。 */
    content: async (id: string) => {
      const response = await request(`/api/assets/${encodeURIComponent(id)}/content`);
      if (!response.ok) {
        if (response.status === 401) onUnauthenticated();
        await parse(response);
      }
      return response.blob();
    },
    remove: (id: string) => json<unknown>(inCurrentRoom(`/api/assets/${encodeURIComponent(id)}`), { method: "DELETE" }),
    character: (id: string) => json<LibraryCharacter>(characterPath(id)),
    /** 今いる部屋のほかに、そのキャラがいる部屋の数。 */
    otherRooms: (id: string, roomId: string) =>
      json<{ count: number | null }>(`${characterPath(id)}/other-rooms?roomId=${encodeURIComponent(roomId)}`),
    characters: () => json<LibraryCharacter[]>("/api/characters"),
    /** template を付けると、その種類で作る（契約 5.1。戸鈴は学年・クラスを付ける。サーバーが職業・タグ・固定の +15 を同時に入れる）。 */
    createCharacter: (name: string, template?: CharacterTemplate) =>
      json<LibraryCharacter>(inCurrentRoom("/api/characters"), sendJson("POST", template ? { name, template } : { name })),
    /** いあきゃらの閲覧リンクを読んだ結果だけ返す。キャラは変えない（契約 5.7）。返ってくる形は画面側の案（IacharaSheet）。 */
    iacharaPreview: (id: string, url: string, includePortrait: boolean) =>
      json<IacharaSheet>(inCurrentRoom(`${characterPath(id)}/iachara-preview`), sendJson("POST", { url, includePortrait })),
    /** creator 以外が「作成者のみ」へ切り替えたときは data が { id, visibility } だけになる（契約 5.6）。 */
    patchCharacter: (id: string, revision: number, patch: unknown, portrait?: File) => {
      let init = sendJson("PATCH", { revision, patch });
      if (portrait) {
        const form = new FormData();
        form.append("character", JSON.stringify({ revision, patch }));
        form.append("image", portrait);
        init = { method: "PATCH", body: form };
      }
      return full<LibraryCharacter | { id: string; visibility: "creator" }>(inCurrentRoom(characterPath(id)), init);
    },
    deleteCharacter: (id: string) => json<{ id: string; deleted: true }>(inCurrentRoom(characterPath(id)), { method: "DELETE" }),
    setPortrait: async (id: string, portraitAssetId: string | null, revision: number) => {
      return json<LibraryCharacter>(inCurrentRoom(characterPath(id)), {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision, patch: { data: { portraitAssetId } } }),
      });
    },
    /** 盤面の WebSocket に入るための使い捨てチケット（30秒・1回だけ。docs/REALTIME.md）。 */
    diceHistory: (roomId: string, cursor: string | null) =>
      json<{items: {createdAt?:string;stageExpression?:string;resultUnknown?:boolean;speakerDisplayName?:string;state?:string;code?:string;dice?:number[];outcome?:string;
        detail?:{original:string;expanded:string;finalText?:string;zeroReplacements:{label:string}[];
          steps:{expression:string;dice:number[];total:number|null}[]}}[];nextCursor:string|null}>(
        `/api/rooms/${encodeURIComponent(roomId)}/dice/history${cursor ? "?before="+encodeURIComponent(cursor) : ""}`),
    dicePreview: (roomId: string, id: string) =>
      json<{previewId:string; speaker:string; dice:number[]; outcome:string}>(
        `/api/rooms/${encodeURIComponent(roomId)}/dice/preview?id=${encodeURIComponent(id)}`, {method:"POST"}),
    /** 自分だけのメモとチェックリスト（契約 M2 §15）。部屋と本人は認証済みセッションで決まる。 */
    privateNotes: (roomId: string) => timed<PrivateRoomNotes>(`/api/rooms/${encodeURIComponent(roomId)}/private-notes`, {}, NOTES_TIMEOUT_MS),
    /** keepalive はページを離れるときだけ（本文 64 KiB まで。超えると送れない。大きさは notes.ts で見る）。 */
    savePrivateNotes: (roomId: string, notes: PrivateNotesWrite, keepalive = false) =>
      timed<PrivateRoomNotes>(`/api/rooms/${encodeURIComponent(roomId)}/private-notes`, { ...sendJson("PATCH", notes), keepalive }, NOTES_TIMEOUT_MS),
    socketTicket: (roomId: string) =>
      json<{ ticket: string; expiresAt: string }>(`/api/rooms/${encodeURIComponent(roomId)}/socket-ticket`, { method: "POST" }),
  };
}
export type Api = ReturnType<typeof createApi>;
