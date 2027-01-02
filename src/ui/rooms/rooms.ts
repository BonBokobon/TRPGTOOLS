// 部屋一覧（TASKS 4-1）。入っている部屋の一覧・作成・入室、部屋の招待での参加、削除した部屋の復元。
// 部屋を切り替えるときは必ずページを移るので、前の部屋の接続・発言先・書きかけ・キャラ・ノート・未読は引き継がれない。
import { forgetSession, ROOMS_NOTICE_KEY, SESSION_KEY, sessionTabs } from "../session-tabs";
import { googleApi, googleEnabled, googleEntry, googleLink, renderGoogle } from "../google";
import { initialApiUrl, rememberApiUrl, revealField, setupApiField, setupReveal } from "../login-api";
import { setupMenu } from "../menu";
import { isRoomInvite, type RoomsNotice } from "../current-room";
import type { AccountIdentity } from "../../shared/models";
import { playerName } from "../../shared/player-name";
import { ApiFailure, consumeInvite, createApi, inviteCode, type Api, type RoomSummary } from "../images/api";
import { serverMessage } from "../images/logic";
import { button, h } from "../characters/dom";
import "../characters/characters.css";
import "./rooms.css";

const byId = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;
const openBoard = (roomId: string) => location.assign("board.html?room=" + encodeURIComponent(roomId));
const ROLE: Record<RoomSummary["role"], string> = { kp: "あなたがKP", player: "PLとして参加", spectator: "観戦者として参加" };
const NOTICES: Record<RoomsNotice, string> = {
  denied: "その部屋には入れませんでした。抜けた部屋なら、下の「入る」で戻れます。",
  closed: "部屋との接続が終わりました。部屋を抜けたか、KPが部屋を削除しました。",
  left: "部屋を抜けました。下の「入る」で、いつでも戻れます。",
  deleted: "部屋を削除しました。30日以内なら、下の「削除した部屋」から元に戻せます。",
};
const MULTI_ROOM = "2つ目の部屋に入ると、本人用の招待リンクは使えなくなります。次からもGoogleで入ってください。";

const WRONG_API = "招待の接続先が違うようです。KPに招待リンクを確認してください。";

interface Session { base: string; token: string; api: Api; identity: AccountIdentity }
let session: Session | null = null;
/** 受け取った部屋の招待。このページの中だけで持ち、保存はしない。 */
let pendingInvite: string | null = null;
let busy = false;

const tabs = sessionTabs(() => {
  document.querySelectorAll<HTMLDialogElement>("dialog[open]").forEach(dialog => dialog.close());
  showLogin("別のタブでログアウトしました。");
});
const failureOf = (error: unknown) => error instanceof ApiFailure ? error : new ApiFailure("UNKNOWN", "もう一度お試しください。");
function showNotice(text: string) {
  byId("rooms-notice").textContent = text;
  byId("rooms-notice").hidden = !text;
}
function showError(text: string) { byId("rooms-error").textContent = text; }

/** 出す画面を1つだけにする。 */
function show(view: "login" | "join" | "app") {
  for (const id of ["login", "join", "app"]) byId(id).hidden = id !== view;
}
function showLogin(text: string) {
  tabs.clear();
  session = null;
  forgetSession();
  document.getElementById("google-link-dialog")?.remove();
  document.getElementById("google-link")?.remove();
  for (const id of ["rooms-list", "deleted-list"]) byId(id).replaceChildren();
  byId("deleted").hidden = true;
  byId("who").textContent = "";
  showNotice("");
  showError("");
  if (pendingInvite) { showJoin(); byId("join-message").textContent = text; return; }
  show("login");
  byId("message").textContent = text;
}

async function open(base: string, token: string) {
  let expired = false;
  const api = createApi(base, token, () => { expired = true; if (!session || session.api === api) showLogin(serverMessage("UNAUTHENTICATED", "")); });
  let identity: AccountIdentity;
  try {
    identity = await api.session(); // 部屋がなくても（roomId と role が null でも）ログインは有効
    if (!tabs.enter(base, token, identity)) return;
  } catch (error) {
    if (expired) return;
    const text = `確認できません。${failureOf(error).message} 再読み込みしてください。`;
    byId(pendingInvite ? "join-message" : "message").textContent = text;
    if (pendingInvite) show("join");
    return;
  }
  session = { base, token, api, identity };
  byId("who").textContent = identity.player.displayName;
  googleLink(base, token, identity.canLinkGoogle === true);
  if (pendingInvite) { showJoin(); return; }
  await showRooms();
}

// ---------- 一覧 ----------
const date = (iso: string) => new Date(iso).toLocaleDateString("ja-JP");
async function showRooms() {
  const current = session;
  if (!current) return;
  show("app");
  const google = current.identity.viaGoogle === true;
  byId("create").hidden = !google;
  byId("create-google").hidden = google;
  byId("create-google").textContent = current.identity.canLinkGoogle
    ? "部屋を作るには、Googleでのログインが必要です。メニューの「Googleと連携」を済ませてログアウトし、Googleで入り直してください。"
    : "部屋を作るには、Googleでのログインが必要です。ログアウトして、Googleで入り直してください。";
  await Promise.all([loadRooms(current), google && loadDeleted(current)]);
}
async function loadRooms(current: Session) {
  const list = byId("rooms-list");
  try {
    const rooms = await current.api.rooms();
    if (session !== current) return;
    byId("rooms-empty").hidden = rooms.length > 0;
    list.replaceChildren(...rooms.map(room => h("li", {},
      h("div", { className: "rm-info" }, h("b", {}, room.name),
        h("small", {}, `${ROLE[room.role]}${room.role === "kp" ? "" : ` ・ KP: ${room.kpName}`} ・ 最終更新 ${date(room.updatedAt)}`)),
      withLabel(button("入る", () => void enter(room), "ce-primary"), `${room.name}に入る`))));
  } catch (error) {
    if (session !== current) return;
    list.replaceChildren(h("li", {}, h("div", { className: "rm-info" }, "部屋の一覧を読み込めませんでした。" + failureOf(error).message),
      button("読み直す", () => void loadRooms(current))));
    byId("rooms-empty").hidden = true;
  }
}
async function loadDeleted(current: Session) {
  const list = byId("deleted-list");
  try {
    const rooms = await current.api.deletedRooms();
    if (session !== current) return;
    byId("deleted").hidden = !rooms.length;
    list.replaceChildren(...rooms.map(room => h("li", {},
      h("div", { className: "rm-info" }, h("b", {}, room.name),
        h("small", {}, `${new Date(room.deleteAfter).toLocaleString("ja-JP", { dateStyle: "long", timeStyle: "short" })}まで戻せます`)),
      withLabel(button("元に戻す", () => void restore(room.id)), `${room.name}を元に戻す`))));
  } catch (error) {
    if (session !== current) return;
    byId("deleted").hidden = false;
    list.replaceChildren(h("li", {}, h("div", { className: "rm-info" }, "削除した部屋を読み込めませんでした。" + failureOf(error).message),
      button("読み直す", () => void loadDeleted(current))));
  }
}
function withLabel(element: HTMLButtonElement, label: string) {
  element.setAttribute("aria-label", label);
  return element;
}
/** 1つずつ行う。終わるまで、ほかのボタンも押せない。 */
async function act(run: (current: Session) => Promise<void>, failed: (code: string, message: string) => string) {
  const current = session;
  if (!current || busy) return;
  busy = true;
  const controls = Array.from(byId("app").querySelectorAll<HTMLButtonElement>("main button"));
  for (const b of controls) b.disabled = true;
  showNotice("");
  showError("");
  try {
    await run(current);
  } catch (error) {
    if (session !== current) return;
    const { code, message } = failureOf(error);
    showError(failed(code, message));
  } finally {
    busy = false;
    for (const b of controls) b.disabled = false;
  }
}
const LIMIT = "作れる部屋は10個までです。使わない部屋を削除すると、空きができます。";
const UNSURE = "結果を確認できませんでした。くり返す前に、下の一覧を確かめてください。";

function enter(room: RoomSummary) {
  return act(async ({ api }) => { openBoard((await api.enterRoom(room.id)).id); }, (code, message) => {
    if (code !== "ROOM_NOT_FOUND") return `入れませんでした。${message}`;
    if (session) void loadRooms(session);
    return `「${room.name}」には入れなくなっています。一覧を新しくしました。`;
  });
}
function restore(id: string) {
  return act(async (current) => {
    const room = await current.api.restoreRoom(id);
    if (session !== current) return;
    showNotice(`「${room.name}」を元に戻しました。`);
    await Promise.all([loadRooms(current), loadDeleted(current)]);
  }, (code) => {
    if (code === "ROOM_LIMIT_REACHED") return LIMIT;
    if (session) { void loadRooms(session); void loadDeleted(session); }
    return code === "ROOM_NOT_FOUND" ? "この部屋はもう元に戻せません。一覧を新しくしました。" : UNSURE;
  });
}
byId<HTMLFormElement>("create").onsubmit = (event) => {
  event.preventDefault();
  const name = playerName(byId("create-name").value);
  if (!name) { showError("部屋の名前を1〜40文字で入力してください。"); byId("create-name").focus(); return; }
  void act(async ({ api }) => {
    const room = await api.createRoom(name);
    byId("create-name").value = "";
    openBoard(room.id);
  }, (code) => {
    if (code === "ROOM_LIMIT_REACHED") return LIMIT;
    if (code === "GOOGLE_REQUIRED") return "部屋を作るには、Googleで入り直してください。";
    if (session) void loadRooms(session);
    return UNSURE;
  });
};

// ---------- 部屋の招待で参加する ----------
// 本人用の招待リンクで遊んでいた人が、連携しないままGoogleで参加すると、別の人として登録されてしまい、あとから直せない。
// そのため、Googleのボタンを出す前に、必ずどちらの人かを選んでもらう。
let step = 0;
function showJoin(): void {
  const run = ++step;
  const body = byId<HTMLElement>("join-body");
  const message = byId<HTMLElement>("join-message");
  message.textContent = "";
  show("join");
  const current = () => step === run && !byId("join").hidden;
  const fill = (...children: (Node | false)[]) => body.replaceChildren(...children.filter((x): x is Node => !!x));
  const skip = button(session ? "今は参加せず、部屋一覧へ" : "この招待を使わずにログイン", () => {
    pendingInvite = null;
    step++;
    if (session) void showRooms(); else showLogin("");
  }, "ce-link-btn");

  /**
   * Googleでログインして、続けて参加する。初めての人は、いっしょに送る招待で登録する。
   * もう登録がある人（person か registered）には招待を送らない。違うアカウントを選んでも、別の人として登録されないようにするため。
   * person があれば、その人としてログインできたときだけ進む。registered は誰か決まっていないので、ログインのあとで確かめてもらう。
   */
  function google(lead: string, { back = false, person, registered = false }: { back?: boolean; person?: AccountIdentity["player"]; registered?: boolean } = {}) {
    const wrong = person ? `${person.displayName} さんと連携したGoogleアカウントではありません。アカウントを選び直してください。`
      : "このGoogleアカウントは登録されていません。アカウントを選び直してください。";
    const target = h("div", { className: "login-google-button" });
    fill(h("p", {}, lead), target, back && button("戻る", showJoin, "ce-small"), skip);
    message.textContent = "";
    void renderGoogle({ target, notice: message, current: () => current() && target.isConnected, invite: person || registered ? undefined : pendingInvite ?? undefined,
      expected: person && { playerId: person.id, mismatch: wrong },
      notLinked: person || registered ? wrong : "登録できませんでした。この招待は、取り消されたか、ほかの人が使ったようです。KPに確かめてください。",
      done: () => { void finishLogin(!registered); } });
  }
  /** 本人用の招待リンクの本人を、選んだGoogleアカウントと連携する。そのあとGoogleで入り直して参加する。 */
  function link(person: AccountIdentity["player"], token: string, back: boolean) {
    const target = h("div", { className: "login-google-button" });
    fill(h("p", {}, `${person.displayName} さんとして、Googleと連携します。自分のGoogleアカウントを選んでください。あとから変更はできません。`),
      target, back && button("戻る", showJoin, "ce-small"), skip);
    message.textContent = "";
    void renderGoogle({ target, notice: message, current: () => current() && target.isConnected, token,
      done: () => google("連携しました。もう一度、同じGoogleアカウントを選ぶと、部屋に参加します。", { person }) });
  }
  /** 本人用の招待やKPの入室で、誰なのかが分かっている人。 */
  function known({ player, role, canLinkGoogle }: AccountIdentity, token: string, back: boolean) {
    if (canLinkGoogle) return link(player, token, back);
    google(player.isKp ? `${player.displayName} さんが参加するには、KPに決めてあるGoogleアカウントを選んでください。`
      : role === "spectator" ? `${player.displayName} さんは観戦者です。観戦者の本人用リンクからは、Googleと連携できません。前に連携したことがあれば、そのGoogleアカウントを選んでください。なければ、KPに相談してください。`
      : `${player.displayName} さんは連携が済んでいます。連携したGoogleアカウントを選んでください。`, { back, person: player });
  }
  function personal() {
    const token = h("input", { id: "join-token", type: "password", required: true, autocomplete: "off" });
    const next = h("button", { type: "submit", className: "ce-primary", textContent: "次へ" });
    const form = h("form", {}, h("label", { for: token.id }, "これまで使っていた、本人用の招待コードまたは招待リンク"), revealField(token), next);
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (next.disabled) return;
      next.disabled = true;
      message.textContent = "";
      try {
        const code = inviteCode(token.value, googleApi);
        if (isRoomInvite(code)) { message.textContent = "これは部屋の招待です。前から使っている、本人用の招待リンクを貼ってください。"; return; }
        // 再入室用リンクは1回で使い切りなので、ここでは使わない。
        if (code.startsWith("kp1.")) { google("KPの再入室用リンクは、ここでは使えません。KPに決めてあるGoogleアカウントを選んでください。", { back: true, registered: true }); return; }
        const { sessionToken } = await consumeInvite(googleApi, code);
        const identity = await createApi(googleApi, sessionToken).session();
        if (!current() || !form.isConnected) return;
        known(identity, sessionToken, true);
      } catch (error) {
        if (!current() || !form.isConnected) return;
        const { code, message: text } = failureOf(error);
        message.textContent = serverMessage(code, text);
      } finally {
        next.disabled = false;
      }
    };
    fill(form, button("戻る", showJoin, "ce-small"), skip);
    token.focus();
  }

  if (session?.identity.viaGoogle) {
    const go = button("この部屋に参加する", () => void join(go), "ce-primary");
    fill(h("p", {}, `部屋に招待されています。${session.identity.player.displayName} さんとして参加します。`),
      h("p", { className: "ce-hint" }, "もう入っている部屋の招待なら、今の役割のまま入り、招待は使われません。"),
      h("p", { className: "ce-hint" }, MULTI_ROOM), go, skip);
  } else if (!googleEnabled || session && session.base !== googleApi) {
    fill(h("p", {}, "部屋の招待で参加するには、Googleでのログインが必要です。この接続先では、Googleログインを使えません。"), skip);
  } else if (session) {
    known(session.identity, session.token, false);
  } else {
    const choice = (label: string, hint: string, onclick: () => void) => {
      const b = button("", onclick, "rm-choice");
      b.replaceChildren(h("b", {}, label), h("small", {}, hint));
      return b;
    };
    fill(h("p", {}, "部屋に招待されています。あてはまるほうを選んでください。"),
      choice("Googleで参加する", "はじめての人、Googleで入ったことがある人", () => google("自分のGoogleアカウントを選ぶと、部屋に参加します。", { back: true })),
      choice("本人用の招待リンクで遊んでいた", "先にGoogleと連携します。連携しないと別の人として登録され、前のキャラは引き継げません", personal), skip);
  }
}
/** Googleでログインした直後。誰として参加するかまで決まっていれば、そのまま参加まで進む。 */
async function finishLogin(go: boolean) {
  const saved = readSession();
  if (!saved) return;
  session = null;
  const invite = pendingInvite;
  await open(saved.api, saved.session);
  if (go && session && invite && pendingInvite === invite) await join();
}
async function join(trigger?: HTMLButtonElement) {
  const current = session, token = pendingInvite;
  if (!current || !token || busy) return;
  busy = true;
  if (trigger) trigger.disabled = true;
  const message = byId("join-message");
  message.textContent = "";
  try {
    // 初めての登録で参加まで済んでいても必ず呼ぶ。参加済みなら招待は使われず、役割も変わらない。
    const room = await current.api.joinRoom(token);
    pendingInvite = null;
    openBoard(room.id);
  } catch (error) {
    if (session !== current) return;
    const { code, message: text } = failureOf(error);
    if (code === "INVITE_INVALID") {
      pendingInvite = null;
      step++;
      showError("この招待では参加できませんでした。取り消されたか、ほかの人が使っています。KPに新しい招待を頼んでください。");
      await showRooms();
    } else if (code === "GOOGLE_REQUIRED") {
      current.identity.viaGoogle = undefined;
      showJoin();
    } else message.textContent = `参加できませんでした。${text} もう一度お試しください。`;
  } finally {
    busy = false;
    if (trigger) trigger.disabled = false;
  }
}

// ---------- 起動 ----------
function readSession(): { api: string; session: string } | null {
  try { return JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? "null"); } catch { forgetSession(); return null; }
}
// 招待はフラグメントから受け取り、すぐ URL と履歴から消す。
const fragment = new URLSearchParams(location.hash.slice(1));
const invite = fragment.get("invite"), inviteApi = fragment.get("api")?.replace(/\/$/, "");
setupReveal(byId("token"), document.querySelector<HTMLButtonElement>("#login .login-reveal"));
setupApiField(byId("api"), byId<HTMLDetailsElement>("api-field"), initialApiUrl(location.search, location.hash));
if (location.hash) history.replaceState(null, "", location.pathname + location.search);

byId<HTMLFormElement>("login").onsubmit = async (event) => {
  event.preventDefault();
  const submit = byId<HTMLButtonElement>("enter");
  if (submit.disabled) return;
  submit.disabled = true;
  const base = byId("api").value.replace(/\/$/, "");
  byId("message").textContent = "確認しています…";
  try {
    const code = inviteCode(byId("token").value, base);
    if (isRoomInvite(code)) {
      // 参加はGoogleでログインする接続先で行う。入力した接続先と違うなら、招待を送らない。
      if (googleApi && base !== googleApi) { byId("message").textContent = WRONG_API; return; }
      byId("token").value = "";
      pendingInvite = code;
      showJoin();
      return;
    }
    const { sessionToken } = await consumeInvite(base, code, byId("room").value.trim() || undefined);
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ api: base, session: sessionToken }));
    rememberApiUrl(base);
    byId("token").value = "";
    byId("message").textContent = "";
    await open(base, sessionToken);
  } catch (error) {
    const { code, message } = failureOf(error);
    if (code === "ROOM_REQUIRED") byId<HTMLDetailsElement>("room-field").open = true;
    byId("message").textContent = code === "ROOM_REQUIRED" ? "参加している部屋が複数あります。Googleで入るか、部屋IDを入力してください（KPに確認）。"
      : `入室できません。${serverMessage(code, message)}`;
  } finally {
    submit.disabled = false;
  }
};
setupMenu();
byId<HTMLButtonElement>("logout").onclick = async () => {
  const ok = tabs.confirmLogout();
  if (ok !== true && !await ok) return;
  tabs.logout();
  showLogin("ログアウトしました。");
};
// この画面を開いたまま、同じタブで招待リンクを開いたとき。読み込み直して受け取る。
addEventListener("hashchange", () => { if (location.hash.startsWith("#invite=")) location.reload(); });
// 盤面から「戻る」で戻ったときは、古い一覧を見せない。
addEventListener("pageshow", (event) => { if (event.persisted && session && !byId("app").hidden) void showRooms(); });

try {
  const notice = sessionStorage.getItem(ROOMS_NOTICE_KEY) as RoomsNotice | null;
  sessionStorage.removeItem(ROOMS_NOTICE_KEY);
  if (notice && Object.hasOwn(NOTICES, notice)) showNotice(NOTICES[notice]);
} catch { /* 知らせが出ないだけ */ }

const saved = readSession();
const base = saved?.api ?? googleApi;
if (isRoomInvite(invite)) {
  // 招待の中の接続先は照合するだけ。違うサーバーへは何も送らない。
  if (inviteApi && base && inviteApi !== base.replace(/\/$/, "")) showError(WRONG_API);
  else pendingInvite = invite;
} else if (invite) {
  // 本人用の招待をここで開いたときは、ほかの画面と同じく、前のログインを引き継がない。
  forgetSession();
  byId("token").value = invite;
}
// 参加の画面でも Google のボタンを描くので、入室画面のボタンは、そちらを出さないときだけ用意する。
googleEntry(pendingInvite ?? (isRoomInvite(invite) ? null : invite));
const active = readSession();
if (active) void open(active.api, active.session);
else if (pendingInvite) showJoin();
else if (isRoomInvite(invite)) byId("message").textContent = byId("rooms-error").textContent;
