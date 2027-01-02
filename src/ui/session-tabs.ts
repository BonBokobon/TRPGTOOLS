import type { AccountIdentity } from "../shared/models";
import { askConfirm, closeConfirms } from "./confirm";

export const SESSION_KEY = "trpgtools.images.session";
/** 盤面の送り先と書きかけ。別の画面へ移っても同じタブなら戻せるように、ログインと同じ場所・同じ長さだけ残す。 */
export const BOARD_DRAFT_KEY = "trpgtools.board.draft";
/** 部屋一覧へ移ったときに一度だけ出す知らせ（current-room.ts）。 */
export const ROOMS_NOTICE_KEY = "trpgtools.rooms.notice";
/** 退出・期限切れ・新しい招待で、このタブに残したログインと盤面の書きかけを消す。 */
export function forgetSession() {
  closeConfirms();
  sessionStorage.removeItem(SESSION_KEY);
  sessionStorage.removeItem(BOARD_DRAFT_KEY);
  sessionStorage.removeItem(ROOMS_NOTICE_KEY);
}
type Stamp = { key: string; epoch: string };
type Saved = { api: string; session: string; google?: Stamp };

function keyFor(api: string, playerId: string) {
  return "trpgtools.google.logout." + JSON.stringify([api, playerId]);
}
function epoch(key: string) {
  try { return localStorage.getItem(key) ?? ""; } catch { return ""; }
}
function read(): Saved | null {
  try { return JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? "null"); } catch { return null; }
}

export function saveGoogleSession(api: string, session: string, playerId: string) {
  const key = keyFor(api, playerId);
  sessionStorage.setItem(SESSION_KEY, JSON.stringify({api, session, google: {key, epoch: epoch(key)}}));
}

// Keep credentials in this tab. Only a logout marker crosses tab boundaries.
export function sessionTabs(onExit: () => void) {
  let current: Saved | null = null;
  let channel: BroadcastChannel | undefined;
  function clear() {
    current = null;
    channel?.close();
    channel = undefined;
  }
  function validate() {
    if (!current) return;
    const saved = read();
    if (saved?.session !== current.session || saved.api !== current.api) {
      // Back/forward cache can restore a screen for a previous player.
      clear();
      location.reload();
      return;
    }
    if (current.google && epoch(current.google.key) !== current.google.epoch) onExit();
  }
  window.addEventListener("storage", e => {
    if (current?.google && (e.key === null || e.key === current.google.key)) validate();
  });
  window.addEventListener("pageshow", validate);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) validate(); });
  return {
    clear,
    enter(api: string, session: string, identity: AccountIdentity) {
      clear();
      const saved = read();
      if (!saved || saved.api !== api || saved.session !== session) return false;
      current = {api,session};
      if (!identity.viaGoogle) return true;
      const key = keyFor(api,identity.player.id);
      const value = epoch(key);
      if (saved.google && (saved.google.key !== key || saved.google.epoch !== value)) {
        onExit();
        return false;
      }
      current.google = {key, epoch:value};
      if (!saved.google) sessionStorage.setItem(SESSION_KEY,JSON.stringify(current));
      try {
        channel = new BroadcastChannel(key);
        channel.onmessage = e => { if (current?.google?.key === key && e.data === "exit") onExit(); };
      } catch { /* Storage events still work without BroadcastChannel. */ }
      return true;
    },
    /** 退出してよいか。確かめることがなければすぐ true。Googleで入ったときは他のタブも退出するので、いつも確かめる。 */
    confirmLogout(dirty = false): true | Promise<boolean> {
      if (!current?.google) {
        return !dirty || askConfirm({ title: "保存していない変更があります。", cancel: "編集に戻る", ok: "保存せずにログアウト" });
      }
      return askConfirm({
        title: "ログアウトしますか？",
        body: dirty ? "Googleで入った他のタブもログアウトします。この画面と他のタブの未保存の編集は消えます。"
          : "Googleで入った他のタブもログアウトし、未保存の編集は消えます。",
        cancel: "やめる", ok: "ログアウト",
      });
    },
    logout() {
      if (current?.google) {
        try { localStorage.setItem(current.google.key, crypto.randomUUID()); } catch { /* private storage */ }
        channel?.postMessage("exit");
      }
      clear();
    },
  };
}
