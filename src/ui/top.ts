// TOPページの「Login」（夏目 2027-01-01「ログインボタンからGoogle連携ができるように」「1 初めてもできる」）。
// 連携が済んだ人と初代KPは、Googleを選ぶだけで盤面に入る。初めての人は招待リンクを貼り、Googleを選ぶと、連携してから盤面に入る。
// どのPLかはGoogleのアカウントだけでは決まらないので、初めての1回は招待が要る。
// Google の設定がないビルドではボタンを出さない。送り先はビルドで決めた API だけ（招待リンクの中の API は照合するだけ）。
import { googleApi, googleEnabled, renderGoogle } from "./google";
import { ApiFailure, consumeInvite, createApi } from "./images/api";
import { serverMessage } from "./images/logic";
import { rememberApiUrl, revealField } from "./login-api";
import { h } from "./characters/dom";
import { forgetSession, SESSION_KEY, sessionTabs } from "./session-tabs";
import { routeRoomInvite } from "./current-room";

const BOARD = "images/board.html", ROOMS = "images/rooms.html";
// 盤面は、入る部屋が1つに決まらないとき、自分で部屋一覧へ移る。
const enterBoard = () => location.assign(BOARD);

function openLogin() {
  const googleButton = h("div", { className: "tp-google" });
  const googleNotice = h("p", { className: "tp-error", role: "alert" });
  const again = h("section", {}, googleButton, googleNotice);

  const token = h("input", { id: "tp-invite", type: "password", required: true, autocomplete: "off" });
  const next = h("button", { type: "submit", className: "tp-go", textContent: "次へ" });
  const notice = h("p", { className: "tp-error", role: "alert" });
  const first = h("form", { className: "tp-first" },
    h("p", { className: "tp-divider" }, h("span", { textContent: "初めての人は" })),
    h("label", { for: "tp-invite", textContent: "招待コードまたは招待リンク" }), revealField(token), next, notice);

  const who = h("p", {});
  const linkButton = h("div", { className: "tp-google" });
  const linkNotice = h("p", { className: "tp-error", role: "alert" });
  const back = h("button", { type: "button", className: "tp-back", textContent: "戻る" });
  const link = h("section", { hidden: true }, who, linkButton, linkNotice, back);

  const close = h("button", { type: "button", className: "tp-close", textContent: "閉じる" });
  const dialog = h("dialog", { className: "tp-dialog", ariaLabel: "ログイン" },
    h("div", { className: "tp-dialog-head" }, h("h2", { textContent: "ログイン" }), close), again, first, link);
  close.onclick = () => dialog.close();
  dialog.addEventListener("close", () => dialog.remove(), { once: true });

  // Google のボタンは同時に1つだけ描ける。ログインと連携は、画面を切り替えて描き直す。
  let step = 0;
  function showLogin() {
    const run = ++step;
    link.hidden = true;
    again.hidden = first.hidden = false;
    linkButton.replaceChildren();
    googleButton.replaceChildren();
    googleNotice.textContent = "";
    void renderGoogle({ target: googleButton, notice: googleNotice, current: () => dialog.open && step === run, done: enterBoard,
      notLinked: "未連携のアカウントです。初めての人は、下に招待リンクを貼ってください。" });
  }
  function showLink(name: string, sessionToken: string) {
    const run = ++step;
    again.hidden = first.hidden = true;
    link.hidden = false;
    googleButton.replaceChildren();
    linkButton.replaceChildren();
    linkNotice.textContent = "";
    who.textContent = `${name} さんとして連携します。自分のGoogleアカウントを選んでください。あとから変更はできません。`;
    void renderGoogle({ target: linkButton, notice: linkNotice, current: () => dialog.open && step === run, token: sessionToken,
      done: () => enter(sessionToken) });
    back.focus();
  }
  function enter(sessionToken: string) {
    forgetSession();
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ api: googleApi, session: sessionToken }));
    rememberApiUrl(googleApi);
    enterBoard();
  }
  back.onclick = showLogin;

  first.onsubmit = async (event) => {
    event.preventDefault();
    if (next.disabled) return;
    next.disabled = true;
    notice.textContent = "";
    try {
      if (routeRoomInvite(token.value, googleApi, ROOMS)) return;
      const { sessionToken, identity } = await consumeInvite(googleApi, token.value);
      const session = identity.role === "kp" ? identity : await createApi(googleApi, sessionToken).session();
      if (!dialog.open) return;
      token.value = "";
      // KPの再入室用リンクは1回で使い切りなので、その場で盤面に入る。
      if (session.role === "kp") enter(sessionToken);
      else if (session.canLinkGoogle) showLink(session.player.displayName, sessionToken);
      else notice.textContent = "この招待はもう連携が済んでいます。上のGoogleのボタンから入ってください。";
    } catch (error) {
      if (!dialog.open) return;
      const failure = error instanceof ApiFailure ? error : new ApiFailure("UNKNOWN", "もう一度お試しください。");
      if (failure.code === "ROOM_REQUIRED") {
        notice.replaceChildren("参加している部屋が複数あります。", h("a", { href: BOARD, textContent: "盤面の入室画面" }), "で部屋を指定して入室してください。");
      } else notice.textContent = serverMessage(failure.code, failure.message);
    } finally {
      next.disabled = false;
    }
  };

  document.body.appendChild(dialog);
  dialog.showModal();
  showLogin();
}

const login = document.getElementById("top-login") as HTMLButtonElement | null;
if (login && !location.hash.startsWith("#invite=")) {
  const signedOut = () => {
    login.hidden = !googleEnabled;
    login.textContent = "Login";
    login.setAttribute("aria-haspopup", "dialog");
    login.onclick = openLogin;
  };
  const tabs = sessionTabs(() => { forget(); });
  const forget = () => { tabs.clear(); forgetSession(); signedOut(); };
  signedOut();
  // このタブでもうログインしているときは、部屋一覧へのボタンにする。まだ部屋がなくてもログインは有効。
  let saved: { api: string; session: string } | null = null;
  try { saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? "null"); } catch { forgetSession(); }
  if (saved) {
    const { api, session } = saved;
    login.hidden = false;
    login.textContent = "部屋一覧";
    login.removeAttribute("aria-haspopup");
    login.onclick = () => location.assign(ROOMS);
    // 期限切れや、別のタブでのログアウトなら「Login」に戻す。つながらないだけなら、そのままにする。
    createApi(api, session, forget).session().then((identity) => { tabs.enter(api, session, identity); }, () => { /* 部屋一覧でもう一度確かめる */ });
  }
}
