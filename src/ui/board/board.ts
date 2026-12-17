// 盤面の画面（Issue #55 / TASKS 2-1 の初回実装）。
// 招待リンクで入った部屋をそのまま盤面として出す（当面1部屋。部屋の一覧・作成は 4-1）。
// PC は 探索者 | 舞台 | ログ の3列、スマホは下のタブで切り替え、発言欄はどのタブでも画面の下に置く（2026-12-15 閑要望）。
import type { LibraryCharacter, SessionIdentity } from "../../shared/models";
import { ApiFailure, consumeInvite, createApi, type Api } from "../images/api";
import { serverMessage } from "../images/logic";
import { createUrlCache, type UrlCache } from "../images/url-cache";
import "../characters/characters.css";
import { h, button } from "../characters/dom";
import { cardTintFor } from "../characters/image-color";
import "./board.css";
import { connectRoom, RoomCommandError, type Connection, type ConnectionStatus } from "./connection";
import { diceContent, dicePayload, parseDice, readDiceLog } from "./dice";
import {
  bringRows, canWrite, cardView, isHidden, logView, noOtherRooms, otherRoomsLabel, removalWarning, roomErrorMessage, speakerOptions, upsertEvent,
  type BoardState, type CardView, type OtherRoomsSource, type PresentedCharacter, type Viewer,
} from "./state";

// HTMLSelectElement は workers-types の Element と remove() の型がぶつかるので、制約を付けずに受け取る。
const byId = <T = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;
/** キャラ庫・画像ライブラリと同じ保存先。同じタブなら行き来してもログインを引き継ぐ。 */
const SESSION_KEY = "trpgtools.images.session";
const SPEAKER_KEY = "trpgtools.board.speaker";

interface Session { api: Api; identity: SessionIdentity; urls: UrlCache; base: string }
let session: Session | null = null;
let connection: Connection | null = null;
let state: BoardState | null = null;
let library: LibraryCharacter[] = [];
let presence: string[] = [];
let status: ConnectionStatus = "connecting";
/** 他の部屋にいる数の出どころ。サーバーの API ができたら差し替える（確認ページではモックを入れる）。 */
let otherRooms: OtherRoomsSource = noOtherRooms;

const viewer = (): Viewer => ({ playerId: session!.identity.player.id, role: session!.identity.role });
const libraryLookup = (id: string) => library.find((c) => c.id === id);

// ---------- ログイン ----------
function showLogin(text: string) {
  connection?.close(); connection = null; state = null;
  session?.urls.clear(); session = null;
  sessionStorage.removeItem(SESSION_KEY);
  byId("app").hidden = true;
  byId("login").hidden = false;
  byId("message").textContent = text;
}

async function open(base: string, token: string) {
  let expired = false;
  const api = createApi(base, token, () => { expired = true; showLogin(serverMessage("UNAUTHENTICATED", "")); });
  let identity: SessionIdentity;
  try {
    identity = await api.session();
  } catch (error) {
    if (!expired) byId("message").textContent = `確認できません。${error instanceof Error ? error.message : ""} 再読み込みしてください。`;
    return;
  }
  session = { api, identity, urls: createUrlCache(api.content), base };
  byId("who").textContent = `${identity.player.displayName}${identity.role === "spectator" ? "（観戦中）" : identity.role === "kp" ? "（KP）" : ""}`;
  byId("login").hidden = true;
  byId("app").hidden = false;
  document.body.classList.toggle("bd-spectator", identity.role === "spectator");
  void loadLibrary();
  connection = connectRoom(base, identity.roomId, async () => (await api.socketTicket(identity.roomId)).ticket, {
    onState: (next) => { state = next; render(); },
    onStatus: (next, detail) => { status = next; renderStatus(detail); },
    onPresence: (ids) => { presence = ids; renderStatus(); },
    onRevoked: (message) => showLogin(message),
  });
  render();
}

async function loadLibrary() {
  if (!session) return;
  try {
    library = await session.api.characters();
  } catch {
    library = [];
  }
  render();
}

// ---------- 描画 ----------
function renderStatus(detail?: string) {
  const text = status === "open" ? `接続中・${presence.length}人`
    : status === "reconnecting" ? "つなぎ直しています…"
    : status === "closed" ? "切断しました"
    : "接続しています…";
  byId("status").textContent = detail ? `${text}（${detail}）` : text;
  byId("status").dataset.state = status;
  const writable = !!session && canWrite(viewer());
  byId<HTMLButtonElement>("send").disabled = !writable || status !== "open";
}

function render() {
  if (!session) return;
  renderStatus();
  renderCharacters();
  renderStage();
  renderLog();
  renderSpeakers();
}

function portraitImage(view: CardView, className: string): HTMLElement {
  const box = h("div", { className });
  if (view.secretArt) { box.classList.add("bd-secret-art"); return box; }
  if (!view.portraitAssetId) { box.appendChild(h("span", { className: "bd-noimage", textContent: [...view.name][0] ?? "？" })); return box; }
  const img = h("img", { alt: "", decoding: "async" });
  box.appendChild(img);
  session!.urls.get(view.portraitAssetId).then((url) => { img.src = url; }).catch(() => { img.remove(); box.appendChild(h("span", { className: "bd-noimage", textContent: "!" })); });
  return box;
}

function card(c: PresentedCharacter): HTMLElement {
  const view = cardView(c, viewer(), libraryLookup);
  const root = h("article", { className: "bd-card" + (view.dead ? " bd-card-dead" : "") + (view.secretArt ? " bd-card-secret" : "") });
  if (view.imageColor) root.style.setProperty("--bd-color", cardTintFor(view.imageColor));
  const values = view.values
    ? h("dl", { className: "bd-values" }, ...view.values.map((v) => h("div", {},
      h("dt", { textContent: v.label }),
      h("dd", { textContent: `${v.current ?? "—"}${v.max !== null ? ` / ${v.max}` : ""}` }))))
    // 自分が？？？で出したキャラは、上の注記で「値も伏せている」と伝えるので、ここには何も出さない。
    : view.mine ? null : h("p", { className: "bd-muted", textContent: "ステータスは作成者だけが見られます" });
  const actions = h("div", { className: "bd-card-actions" });
  if (view.libraryCharacterId && !view.secretArt) {
    actions.appendChild(h("a", { className: "bd-link", href: `characters.html#/c/${view.libraryCharacterId}`, target: "_blank", rel: "noopener", textContent: "詳細（キャラ庫）" }));
  }
  if (view.removable) actions.appendChild(button("盤面から外す", () => confirmRemove(c), "ce-small"));
  root.appendChild(portraitImage(view, "bd-thumb"));
  root.appendChild(h("div", { className: "bd-card-body" },
    h("h3", { className: "bd-name" + (view.dead ? " ce-dead-name" : ""), textContent: view.name }),
    view.note ? h("p", { className: "bd-note", textContent: view.note }) : null,
    values,
    actions.childElementCount ? actions : null));
  return root;
}

function renderCharacters() {
  const list = byId("characters");
  list.replaceChildren();
  if (!state) { list.appendChild(h("p", { className: "bd-muted", textContent: "読み込んでいます…" })); return; }
  if (!state.characters.length) list.appendChild(h("p", { className: "bd-muted", textContent: "盤面にキャラはいません。" }));
  for (const c of state.characters) list.appendChild(card(c));
  byId("bring-open").hidden = !canWrite(viewer());
}

function renderStage() {
  const strip = byId("portraits");
  strip.replaceChildren();
  if (!state) return;
  for (const c of state.characters) {
    const view = cardView(c, viewer(), libraryLookup);
    const fig = h("figure", { className: "bd-portrait" + (view.dead ? " bd-card-dead" : "") });
    if (view.imageColor) fig.style.setProperty("--bd-color", cardTintFor(view.imageColor));
    fig.appendChild(portraitImage(view, "bd-thumb"));
    fig.appendChild(h("figcaption", { textContent: view.name }));
    strip.appendChild(fig);
  }
  const latest = state.logs.at(-1);
  const box = byId("latest");
  box.replaceChildren();
  if (latest) box.appendChild(logItem(latest));
  else box.appendChild(h("li", { className: "bd-muted", textContent: "まだ発言はありません。" }));
}

function logItem(log: BoardState["logs"][number]): HTMLElement {
  const v = logView(log);
  const body = v.type === "dice" ? diceBody(log.content, log.payload) : h("div", { className: "bd-log-text", textContent: v.content });
  return h("li", { className: "bd-log-item", dataset: { type: v.type } },
    h("div", { className: "bd-log-head" },
      h("b", { textContent: v.speaker }),
      h("time", { dateTime: log.createdAt, textContent: v.time }),
      v.scope ? h("span", { className: "ce-badge", textContent: v.scope }) : null),
    body);
}
function diceBody(content: string, payload: Record<string, unknown>): HTMLElement {
  const d = readDiceLog(content, payload);
  return h("div", { className: "bd-dice" },
    h("div", { className: "bd-log-text", textContent: d.command }),
    d.result ? h("div", { className: "bd-dice-result", dataset: { outcome: d.outcome ?? "none" }, textContent: d.result }) : null);
}

function renderLog() {
  const list = byId("log");
  const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  list.replaceChildren(...(state?.logs ?? []).map(logItem));
  if (nearBottom) list.scrollTop = list.scrollHeight;
  byId("log-count").textContent = state ? String(state.logs.length) : "";
}

function renderSpeakers() {
  if (!state || !session) return;
  const select = byId<HTMLSelectElement>("speaker");
  const previous = select.value || sessionStorage.getItem(SPEAKER_KEY) || "";
  const options = speakerOptions(state, viewer(), session.identity.player.displayName);
  select.replaceChildren(...options.map((o) => h("option", { value: o.value, textContent: o.label })));
  select.value = options.some((o) => o.value === previous) ? previous : "";
}

// ---------- 発言 ----------
async function sendMessage(event: Event) {
  event.preventDefault();
  if (!session || !state || !connection) return;
  const input = byId<HTMLInputElement>("text");
  const text = input.value;
  if (!text.trim()) return;
  const boardCharacterId = byId<HTMLSelectElement>("speaker").value || null;
  const parsed = parseDice(text);
  if (parsed.kind === "unsupported") { notify(parsed.message); return; }
  const log = parsed.kind === "roll"
    ? { type: "dice" as const, content: diceContent(parsed.roll), payload: dicePayload(parsed.roll) }
    : { type: "chat" as const, content: text, payload: {} };
  const send = byId<HTMLButtonElement>("send");
  send.disabled = true;
  try {
    await connection.send({ kind: "log:append", log: { id: crypto.randomUUID(), boardCharacterId, visibility: "everyone", visibleToPlayerIds: [], ...log } });
    input.value = "";
  } catch (error) {
    notify(error instanceof RoomCommandError ? roomErrorMessage(error.code) : "送れませんでした。");
  } finally {
    send.disabled = status !== "open";
    input.focus();
  }
}

let noticeTimer: ReturnType<typeof setTimeout> | null = null;
function notify(text: string) {
  const box = byId("notice");
  box.textContent = text;
  box.hidden = false;
  if (noticeTimer) clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { box.hidden = true; }, 6000);
}

// ---------- 連れてくる ----------
const bringDialog = () => byId<HTMLDialogElement>("bring");
function openBring() {
  void loadLibrary().then(renderBring);
  renderBring();
  bringDialog().showModal();
}
function renderBring() {
  if (!state || !session) return;
  const query = byId<HTMLInputElement>("bring-search").value.trim().toLowerCase();
  const mineOnly = byId<HTMLInputElement>("bring-mine").checked;
  const rows = bringRows(library, state, viewer(), otherRooms)
    .filter((r) => !query || r.character.name.toLowerCase().includes(query) || r.character.tags.some((t) => t.toLowerCase().includes(query)))
    .filter((r) => !mineOnly || r.character.creatorPlayerId === viewer().playerId);
  const list = byId("bring-list");
  list.replaceChildren();
  if (!rows.length) list.appendChild(h("li", { className: "bd-muted", textContent: library.length ? "条件に合うキャラがいません。" : "キャラ庫にキャラがいません。" }));
  for (const row of rows) {
    const c = row.character;
    const name = `bring-${c.id}`;
    const presentation = row.canChoosePresentation && !row.onBoard
      ? h("fieldset", { className: "bd-presentation" },
        h("legend", { textContent: "盤面での見せ方（作成者だけが選べます）" }),
        h("label", {}, h("input", { type: "radio", name, value: "name-and-portrait", checked: true }), " 名前と立ち絵を見せる"),
        h("label", {}, h("input", { type: "radio", name, value: "anonymous" }), " ？？？で出す（名前も立ち絵も隠す）"))
      : null;
    const otherLabel = otherRoomsLabel(row.otherRooms);
    const action = row.onBoard
      ? h("span", { className: "bd-muted", textContent: "盤面にいます" })
      : button("連れてくる", () => {
        const picked = list.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`);
        void bring(c, row.canChoosePresentation ? (picked?.value as "name-and-portrait" | "anonymous" | undefined) ?? "name-and-portrait" : null);
      }, "ce-primary ce-small");
    list.appendChild(h("li", { className: "bd-bring-row" },
      h("div", { className: "bd-bring-main" },
        h("b", { className: c.status === "dead" ? "ce-dead-name" : "", textContent: c.name }),
        h("span", { className: "bd-muted", textContent: [c.visibility === "creator" ? "作成者のみ公開" : "", c.isDraft ? "作成中" : "", ...c.tags].filter(Boolean).join("・") }),
        otherLabel ? h("span", { className: "bd-other-rooms", textContent: otherLabel }) : null),
      presentation,
      action));
  }
}
async function bring(character: LibraryCharacter, presentation: "name-and-portrait" | "anonymous" | null) {
  if (!state || !connection) return;
  const send = (p: typeof presentation) => connection!.send(upsertEvent(character, state!.roomId, p, crypto.randomUUID()));
  try {
    try {
      await send(presentation);
    } catch (error) {
      // 前に盤面へ出して外したキャラは、前の見せ方のまま戻る（見せ方の切り替えは 2-5 の専用操作）。
      if (!(error instanceof RoomCommandError && error.code === "SECRET_PRESENTATION_CONFLICT")) throw error;
      await send(null);
      notify("前に出したときの見せ方のまま、盤面へ戻しました。");
    }
    renderBring();
  } catch (error) {
    if (error instanceof RoomCommandError && error.code === "CHARACTER_REVISION_CONFLICT") await loadLibrary();
    notify(error instanceof RoomCommandError ? roomErrorMessage(error.code) : "連れてこられませんでした。");
    renderBring();
  }
}

// ---------- 盤面から外す ----------
function confirmRemove(c: PresentedCharacter) {
  if (isHidden(c)) return;
  const dialog = byId<HTMLDialogElement>("remove");
  const view = cardView(c, viewer(), libraryLookup);
  byId("remove-name").textContent = view.name;
  const warning = removalWarning(c, libraryLookup);
  const box = byId("remove-warning");
  box.replaceChildren();
  box.hidden = !warning.length;
  if (warning.length) {
    box.appendChild(h("p", { textContent: "盤面の値がキャラ庫と違います。外すと、盤面の値は消えます（キャラ庫には入りません）。" }));
    box.appendChild(h("ul", {}, ...warning.map((line) => h("li", { textContent: line }))));
  }
  byId<HTMLButtonElement>("remove-ok").onclick = async () => {
    dialog.close();
    try {
      await connection?.send({ kind: "board-character:remove", boardCharacterId: c.id });
    } catch (error) {
      notify(error instanceof RoomCommandError ? roomErrorMessage(error.code) : "外せませんでした。");
    }
  };
  dialog.showModal();
}

// ---------- スマホのタブ ----------
function selectTab(tab: string) {
  document.body.dataset.tab = tab;
  for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>(".bd-tabs button"))) b.setAttribute("aria-selected", String(b.dataset.tab === tab));
  if (tab === "log") { const list = byId("log"); list.scrollTop = list.scrollHeight; }
}

// ---------- 起動 ----------
export interface BoardBoot { otherRooms?: OtherRoomsSource }
export function boot(options: BoardBoot = {}) {
  if (options.otherRooms) otherRooms = options.otherRooms;
  byId<HTMLFormElement>("composer").onsubmit = (e) => void sendMessage(e);
  byId<HTMLSelectElement>("speaker").onchange = (e) => sessionStorage.setItem(SPEAKER_KEY, (e.target as HTMLSelectElement).value);
  byId("bring-open").onclick = openBring;
  byId("bring-close").onclick = () => bringDialog().close();
  byId("bring-search").oninput = renderBring;
  byId("bring-mine").onchange = renderBring;
  byId("remove-cancel").onclick = () => byId<HTMLDialogElement>("remove").close();
  for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>(".bd-tabs button"))) b.onclick = () => selectTab(b.dataset.tab!);
  selectTab("stage");
  byId("logout").onclick = () => showLogin("退出しました。");

  // 招待トークンはフラグメントから受け取り、すぐ URL から消す。
  const invite = new URLSearchParams(location.hash.slice(1)).get("invite");
  if (invite) history.replaceState(null, "", location.pathname + location.search);
  const query = new URLSearchParams(location.search);
  byId<HTMLInputElement>("api").value = query.get("api") ?? "";
  byId<HTMLFormElement>("login").onsubmit = async (event) => {
    event.preventDefault();
    const submit = byId<HTMLButtonElement>("enter");
    if (submit.disabled) return;
    submit.disabled = true;
    const base = byId<HTMLInputElement>("api").value.replace(/\/$/, "");
    byId("message").textContent = "確認しています…";
    try {
      // 当面1部屋前提（SPEC 3.11）。複数の部屋に入っているときは、キャラ庫と同じく部屋IDで選ぶ（部屋の一覧は 4-1）。
      const room = byId<HTMLInputElement>("room").value.trim() || undefined;
      const { sessionToken } = await consumeInvite(base, byId<HTMLInputElement>("token").value.trim(), room);
      sessionStorage.setItem(SESSION_KEY, JSON.stringify({ api: base, session: sessionToken }));
      byId<HTMLInputElement>("token").value = "";
      byId("message").textContent = "";
      await open(base, sessionToken);
    } catch (error) {
      const failure = error instanceof ApiFailure ? error : new ApiFailure("UNKNOWN", "もう一度お試しください。");
      if (failure.code === "ROOM_REQUIRED") {
        byId<HTMLDetailsElement>("room-field").open = true;
        byId("message").textContent = byId<HTMLInputElement>("room").value.trim()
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
  if (invite) {
    sessionStorage.removeItem(SESSION_KEY);
    byId<HTMLInputElement>("token").value = invite;
  }
  try {
    const saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? "null") as { api: string; session: string } | null;
    if (saved) void open(saved.api, saved.session);
  } catch {
    sessionStorage.removeItem(SESSION_KEY);
  }
}

// 確認ページ（モック）から読み込むときは、自動で起動しない。
if (!(globalThis as { __BOARD_NO_BOOT__?: boolean }).__BOARD_NO_BOOT__) boot();
