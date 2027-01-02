import { forgetSession, SESSION_KEY, sessionTabs } from "../session-tabs";
import { googleEntry } from "../google";
import { isRoomInvite, isViewOnly, openAccount, routeRoomInvite, setCurrentRoom, toRoomInvite } from "../current-room";
import { initialApiUrl, rememberApiUrl, setupApiField, setupReveal } from "../login-api";
import { setupMenu } from "../menu";
import { ApiFailure, consumeInvite, createApi } from "./api";
import { serverMessage } from "./logic";
import { createLock } from "./lock";
import "../characters/characters.css";
import "./picker.css";
import { createImagePicker } from "./picker";
import { createPortrait, type Portrait } from "./portrait";
import { createPortraitView } from "./portrait-view";
import { createUrlCache } from "./url-cache";

const byId = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;
/** タブを閉じると消える。招待トークンは保存しない。 */
const tabs = sessionTabs(() => {
  document.querySelectorAll<HTMLDialogElement>("dialog[open]").forEach(dialog => dialog.close());
  showLogin("別のタブでログアウトしました。");
});
function logoutSession() {
  tabs.logout();
  showLogin("ログアウトしました。");
}
let close: (() => void) | null = null;

function showLogin(text: string) {
  tabs.clear();
  close?.();
  close = null;
  forgetSession();
  byId("app").hidden = true;
  byId("login").hidden = false;
  byId("message").textContent = text;
}

async function open(base: string, session: string) {
  let expired = false;
  const api = createApi(base, session, () => {
    expired = true;
    showLogin(serverMessage("UNAUTHENTICATED", ""));
  });
  let readOnly = false;
  try {
    const { identity } = await openAccount(api);
    if (!tabs.enter(base,session,identity)) return;
    setCurrentRoom(identity.roomId);
    readOnly = isViewOnly(identity);
    byId("who").textContent = `${identity.player.displayName}${readOnly ? "（観戦中）" : ""}`; // キャラクター管理画面と同じ
  } catch (error) {
    if (!expired) {
      byId("message").textContent = `確認できません。${error instanceof Error ? error.message : ""} 再読み込みしてください。`;
    }
    return;
  }
  byId("login").hidden = true;
  byId("app").hidden = false;

  const lock = createLock();
  const urls = createUrlCache(api.content);
  // キャラ編集の「画像ライブラリで変える」から開いたときだけ、そのキャラの立ち絵を付け替えられる（夏目さんの案 2026-12-24）。
  // キャラIDを手で打つ欄は出さない。新しく追加する画像は、キャラ編集と同じく 1:2 に切り抜く。
  if (!characterId) {
    const picker = createImagePicker(byId("picker"), { api, urls, lock, readOnly });
    close = () => picker.destroy();
    return;
  }
  byId("portrait-clear").hidden = readOnly;
  let portrait: Portrait;
  const view = createPortraitView(urls, () => portrait, characterId);
  let picker: ReturnType<typeof createImagePicker> | null = null;
  const render = () => { view.render(portrait.state, lock.busy); picker?.sync(); };
  portrait = createPortrait(api, lock, render);
  const unsubscribe = lock.subscribe(render);
  picker = createImagePicker(byId("picker"), {
    api, urls, lock, readOnly, cropAspect: 1 / 2,
    canSelect: () => portrait.canSave(),
    onSelect: (asset) => void portrait.save(asset.id),
  });
  render();
  void portrait.load(characterId);
  close = () => { unsubscribe(); picker?.destroy(); };
}

// 招待トークンはフラグメントから受け取り、すぐ URL から消す。
const invite = new URLSearchParams(location.hash.slice(1)).get("invite");
googleEntry(invite);
setupReveal(document.getElementById("token") as HTMLInputElement, document.querySelector<HTMLButtonElement>(".login-reveal"));
setupApiField(byId<HTMLInputElement>("api"), byId<HTMLDetailsElement>("api-field"), initialApiUrl(location.search, location.hash));
if (location.hash) history.replaceState(null, "", location.pathname + location.search);
const query = new URLSearchParams(location.search);
/** キャラ編集から開いたときの対象キャラ。 */
const characterId = query.get("character")?.trim() ?? "";

byId<HTMLFormElement>("login").onsubmit = async (event) => {
  event.preventDefault();
  const submit = byId<HTMLButtonElement>("enter");
  if (submit.disabled) return;
  submit.disabled = true;
  const base = byId("api").value.replace(/\/$/, "");
  byId("message").textContent = "確認しています…";
  try {
    if (routeRoomInvite(byId("token").value, base)) return;
    const { sessionToken } = await consumeInvite(base, byId("token").value.trim(), byId("room").value.trim() || undefined);
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ api: base, session: sessionToken }));
    rememberApiUrl(base);
    byId("token").value = "";
    byId("message").textContent = "";
    setCurrentRoom(null); // 前に開いていた部屋ではなく、この招待の部屋にする
    await open(base, sessionToken);
  } catch (error) {
    const failure = error instanceof ApiFailure ? error : new ApiFailure("UNKNOWN", "もう一度お試しください。");
    if (failure.code === "ROOM_REQUIRED") {
      byId<HTMLDetailsElement>("room-field").open = true;
      byId("message").textContent = byId("room").value.trim()
        ? "その部屋には参加していません。部屋IDを確認してください。"
        : "参加している部屋が複数あります。部屋IDを入力して、もう一度「入室」を押してください（KPに確認）。";
      byId("room").focus();
    } else {
      byId("message").textContent = `入室できません。${serverMessage(failure.code, failure.message)}`;
    }
  } finally {
    submit.disabled = false;
  }
};
setupMenu();
byId<HTMLButtonElement>("logout").onclick = async () => {
  const ok = tabs.confirmLogout();
  if (ok === true || await ok) logoutSession();
};

// 部屋の招待（rm1.）は部屋一覧で受ける。ここのログインはそのまま残す。
if (isRoomInvite(invite)) toRoomInvite(invite);
else if (invite) {
  // 新しい招待を開いたときは、前のログインを引き継がない。
  forgetSession();
  byId("token").value = invite;
}
try {
  const saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? "null") as { api: string; session: string } | null;
  if (saved) void open(saved.api, saved.session);
} catch {
  forgetSession();
}
