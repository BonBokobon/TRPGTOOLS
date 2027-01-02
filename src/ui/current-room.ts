// いま開いている部屋（複数部屋、TASKS 4-1）。
// 部屋はこのタブの URL（?room=）だけで決める。localStorage などには置かないので、ほかのタブの部屋選びとは混ざらず、再読み込みでも変わらない。
// 部屋での役割は、必ず GET /api/session?roomId=… の role を使う（player.isKp では決めない）。
import type { AccountIdentity, SessionIdentity } from "../shared/models";
import { ApiFailure, inviteCode, requestedRoom, type Api } from "./images/api";
import { ROOMS_NOTICE_KEY } from "./session-tabs";

export const isInRoom = (identity: AccountIdentity): identity is SessionIdentity => !!identity.roomId && !!identity.role;

/**
 * キャラと画像を変えられないか。今いる部屋で観戦中なら変えられない。
 * 部屋が決まっていないときは、観戦者としてしか部屋に入っていない人だけ（サーバーが viewOnly で返す）。
 */
export const isViewOnly = (identity: AccountIdentity): boolean => identity.viewOnly === true || identity.role === "spectator";

/** 今の部屋のまま別の画面へ移るリンク。 */
export function roomHref(page: string, params: Record<string, string> = {}, hash = ""): string {
  const room = requestedRoom();
  const query = new URLSearchParams({ ...(room ? { room } : {}), ...params }).toString();
  return page + (query ? "?" + query : "") + hash;
}

/** URL の部屋を今の部屋に合わせ、帯のリンクにも付ける。部屋にいないときは「盤面」のリンクを出さない。 */
export function setCurrentRoom(roomId: string | null) {
  const url = new URL(location.href);
  if (roomId) url.searchParams.set("room", roomId); else url.searchParams.delete("room");
  if (url.href !== location.href) history.replaceState(history.state, "", url.pathname + url.search + url.hash);
  for (const link of Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    const page = link.getAttribute("href")!.match(/^(board|characters|images)\.html(?:\?room=[^&#]*)?$/)?.[1];
    if (!page) continue;
    link.setAttribute("href", roomHref(page + ".html"));
    if (page === "board") link.hidden = !roomId;
  }
}

/**
 * ログインしている本人と、いま開いている部屋。部屋が決まらないときは roomId と role が null（ログインは有効）。
 * URL に部屋がなくても、入っている部屋が1つだけならその部屋にする。抜けた部屋へ勝手に戻すことはしない。
 * denied は、URL の部屋に入れなかったとき（抜けた・外れた・削除された）。
 */
export async function openAccount(api: Api): Promise<{ identity: AccountIdentity; denied: boolean }> {
  const outside = (identity: AccountIdentity): AccountIdentity => ({ ...identity, roomId: null, role: null, roomName: undefined });
  const requested = requestedRoom();
  if (requested) {
    try {
      return { identity: await api.session(requested), denied: false };
    } catch (error) {
      if (!(error instanceof ApiFailure && error.code === "FORBIDDEN")) throw error;
      return { identity: outside(await api.session()), denied: true };
    }
  }
  const account = await api.session();
  if (!account.roomId) return { identity: account, denied: false };
  if (account.viaGoogle) {
    const rooms = await api.rooms();
    if (rooms.length !== 1 || rooms[0]!.id !== account.roomId) return { identity: outside(account), denied: false };
  }
  return { identity: await api.session(account.roomId), denied: false };
}

/** 部屋一覧で一度だけ出す知らせ。 */
export type RoomsNotice = "denied" | "closed" | "left" | "deleted";
export function toRooms(notice?: RoomsNotice) {
  try { if (notice) sessionStorage.setItem(ROOMS_NOTICE_KEY, notice); } catch { /* 知らせが出ないだけ */ }
  // 入れない盤面へ「戻る」で戻らないよう、履歴を置き換える。
  location.replace("rooms.html");
}

/** 部屋の招待（rm1.）は、本人用の招待と違って部屋一覧で受ける。 */
export const isRoomInvite = (token: string | null): token is `rm1.${string}` => !!token && token.startsWith("rm1.");
export function toRoomInvite(token: string, page = "rooms.html", base?: string) {
  // 招待はフラグメントだけで渡す。サーバーへは送られず、受け取った画面がすぐ消す。
  // リンクに書かれた接続先、または貼り付けた画面の接続先も渡し、受け取った画面が照合する。違う接続先へは招待を送らない。
  const api = base || new URLSearchParams(location.hash.slice(1)).get("api");
  location.replace(page + "#" + new URLSearchParams({ invite: token, ...(api ? { api } : {}) }));
}
/** 入室画面に貼られたのが部屋の招待なら、部屋一覧へ送る。 */
export function routeRoomInvite(input: string, base: string, page?: string): boolean {
  const code = inviteCode(input, base);
  if (!isRoomInvite(code)) return false;
  toRoomInvite(code, page, base);
  return true;
}
