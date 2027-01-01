import type { SessionIdentity } from "../shared/models";

export const SESSION_KEY = "trpgtools.images.session";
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
    enter(api: string, session: string, identity: SessionIdentity) {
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
    confirmLogout(dirty = false) {
      if (!current?.google) return !dirty || window.confirm("保存していない変更があります。破棄して退出しますか？");
      const warning = "同じブラウザで同じGoogleアカウントを使っている他のタブも、この卓から退出します。";
      const loss = dirty ? "この画面と他のタブの未保存の編集は失われます。" : "他のタブの未保存の編集は失われます。";
      return window.confirm(warning + "\n" + loss + "\n退出しますか？");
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
