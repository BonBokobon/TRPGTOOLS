import { forgetSession, SESSION_KEY, sessionTabs } from "../session-tabs";
import { googleEntry } from "../google";
import { isRoomInvite, isViewOnly, openAccount, routeRoomInvite, setCurrentRoom, toRoomInvite } from "../current-room";
import { initialApiUrl, rememberApiUrl, setupApiField, setupReveal } from "../login-api";
import { setupMenu } from "../menu";
import type { AccountIdentity } from "../../shared/models";
import { ApiFailure, consumeInvite, createApi, type Api } from "../images/api";
import { createLock } from "../images/lock";
import { serverMessage } from "../images/logic";
import "../images/picker.css";
import { createUrlCache, type UrlCache } from "../images/url-cache";
import "./characters.css";
import { askConfirm } from "../confirm";
import { openEditor, type Editor } from "./editor";
import { clearListSearch, openList } from "./list";

const byId = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;
/** 画像ライブラリと同じ保存先。同じタブなら行き来してもログインを引き継ぐ。タブを閉じると消える。 */
const tabs = sessionTabs(() => {
  document.querySelectorAll<HTMLDialogElement>("dialog[open]").forEach(dialog => dialog.close());
  showLogin("別のタブでログアウトしました。");
});
function logoutSession() {
  tabs.logout();
  showLogin("ログアウトしました。");
}

interface Session { base: string; api: Api; identity: AccountIdentity; urls: UrlCache }
let session: Session | null = null;
let view: { destroy(): void } | null = null;
let editor: Editor | null = null;
let notice: string | undefined;
let currentHash = "";
/** 一覧から編集画面へ移ったときのスクロール位置。一覧に戻ったら、読み込みのあとここへ戻す（夏目さんの指定 2026-12-19）。 */
let listScroll = 0;
const lock = createLock();

function showLogin(text: string) {
  tabs.clear();
  view?.destroy(); view = null; editor = null;
  byId("view").replaceChildren();
  session?.urls.clear(); session = null;
  forgetSession();
  clearListSearch();
  byId("app").hidden = true;
  byId("login").hidden = false;
  byId("message").textContent = text;
}

const route = () => {
  const match = location.hash.match(/^#\/c\/([0-9a-f-]{36})$/i);
  return match ? { kind: "edit" as const, id: match[1] } : { kind: "list" as const };
};
function render() {
  if (!session) return;
  const r = route();
  // 一覧から離れるときだけ位置を覚える（編集画面どうしの移動では変えない）。
  if (r.kind === "edit" && view && !editor) listScroll = window.scrollY;
  view?.destroy(); editor = null;
  const root = byId<HTMLElement>("view");
  currentHash = location.hash;
  if (r.kind === "edit") {
    editor = openEditor(root, r.id, { ...session, lock, back: (message) => { notice = message; editor = null; location.hash = "#/"; } });
    view = editor;
  } else {
    view = openList(root, { ...session, notice, restoreScroll: listScroll, open: (id) => { location.hash = `#/c/${id}`; } });
    notice = undefined;
    listScroll = 0;
  }
  window.scrollTo(0, 0);
}
window.addEventListener("hashchange", () => {
  if (!session || location.hash.startsWith("#invite=")) return;
  // 確認を出しているあいだの移動（戻るボタンなど）は受け付けず、編集中のアドレスに戻す。
  if (askingLeave) { history.replaceState(null, "", currentHash || "#/"); return; }
  if (!editor?.dirty) return render();
  void leaveEditor(location.hash);
});
let askingLeave = false;
/** 答えるまでは編集中のアドレスに戻しておき、「保存せずに移動」のときだけ行き先へ進む。 */
async function leaveEditor(target: string) {
  const from = editor;
  history.replaceState(null, "", currentHash || "#/");
  askingLeave = true;
  const leave = await askConfirm({ title: "保存していない変更があります。", cancel: "編集に戻る", ok: "保存せずに移動" });
  askingLeave = false;
  if (!leave || !session || editor !== from) return;
  history.replaceState(null, "", target || "#/");
  render();
}
window.addEventListener("beforeunload", (event) => { if (editor?.dirty) event.preventDefault(); });

async function open(base: string, token: string) {
  let expired = false;
  const api = createApi(base, token, () => { expired = true; showLogin(serverMessage("UNAUTHENTICATED", "")); });
  let identity: AccountIdentity;
  try {
    // 部屋に入れなくなっていても、キャラクター管理画面は使える。
    ({ identity } = await openAccount(api));
    if (!tabs.enter(base,token,identity)) return;
  } catch (error) {
    if (!expired) byId("message").textContent = `確認できません。${error instanceof Error ? error.message : ""} 再読み込みしてください。`;
    return;
  }
  setCurrentRoom(identity.roomId);
  session = { base, api, identity, urls: createUrlCache(api.content) };
  byId("who").textContent = `${identity.player.displayName}${isViewOnly(identity) ? "（観戦中）" : ""}`;
  byId("login").hidden = true;
  byId("app").hidden = false;
  render();
}

// 招待トークンはフラグメントから受け取り、すぐ URL から消す。
const invite = new URLSearchParams(location.hash.slice(1)).get("invite");
googleEntry(invite);
setupReveal(document.getElementById("token") as HTMLInputElement, document.querySelector<HTMLButtonElement>(".login-reveal"));
setupApiField(byId<HTMLInputElement>("api"), byId<HTMLDetailsElement>("api-field"), initialApiUrl(location.search, location.hash));
if (invite) history.replaceState(null, "", location.pathname + location.search);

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
  const ok = tabs.confirmLogout(editor?.dirty);
  if (ok !== true && !await ok) return;
  logoutSession();
};

// 部屋の招待（rm1.）は部屋一覧で受ける。ここのログインはそのまま残す。
if (isRoomInvite(invite)) toRoomInvite(invite);
else if (invite) {
  // 新しい招待を開いたときは、前のログインと検索の文字を引き継がない。
  forgetSession();
  clearListSearch();
  byId("token").value = invite;
}
try {
  const saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? "null") as { api: string; session: string } | null;
  if (saved) void open(saved.api, saved.session);
} catch {
  forgetSession();
}
