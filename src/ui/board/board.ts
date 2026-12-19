// 盤面の画面（Issue #55 / TASKS 2-1 の初回実装）。
// 招待リンクで入った部屋をそのまま盤面として出す（当面1部屋。部屋の一覧・作成は 4-1）。
// 並びは CCFOLIA に寄せる（2026-12-18 夏目さん）。PC は 盤面 | チャット の2列で、盤面の左上にキャラのステータス、下に立ち絵。
// スマホは上のタブで 盤面 / ログ を切り替え、発言欄はどちらでも画面の下に置く（2026-12-15 閑要望）。
import type { LibraryCharacter, SessionIdentity } from "../../shared/models";
import { ApiFailure, consumeInvite, createApi, type Api } from "../images/api";
import { serverMessage } from "../images/logic";
import { createUrlCache, type UrlCache } from "../images/url-cache";
import "../characters/characters.css";
import { h, button } from "../characters/dom";
import { accentFor } from "../characters/image-color";
import { fetchOtherRooms } from "../other-rooms";
import "./board.css";
import { connectRoom, RoomCommandError, type Connection, type ConnectionStatus } from "./connection";
import { centerView, clampView, panBy, pinch, zoomAt, type Point, type View } from "./viewport";
import { addShortcutDie, diceContent, dicePayload, parseDice, readDiceLog, SHORTCUT_SIDES } from "./dice";
import {
  barRatio, bringRows, canWrite, cardView, isHidden, latestSpeakerId, logSpeaker, logView, noOtherRooms, otherRoomsLabel, removalWarning, roomErrorMessage, speakerOptions, upsertEvent,
  type BoardState, type CardView, type OtherRoomsSource, type PresentedCharacter, type Viewer,
} from "./state";

// HTMLSelectElement は workers-types の Element と remove() の型がぶつかるので、制約を付けずに受け取る。
const byId = <T = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;
/** キャラ庫・画像ライブラリと同じ保存先。同じタブなら行き来してもログインを引き継ぐ。 */
const SESSION_KEY = "trpgtools.images.session";
const SPEAKER_KEY = "trpgtools.board.speaker";
/** 立ち絵を出すか（盤面の「立ち絵」ボタン。スマホで盤面を広く見たいとき用、閑要望）。 */
const PORTRAITS_KEY = "trpgtools.board.portraits";

interface Session { api: Api; identity: SessionIdentity; urls: UrlCache; base: string }
let session: Session | null = null;
let connection: Connection | null = null;
let state: BoardState | null = null;
let library: LibraryCharacter[] = [];
let presence: string[] = [];
let status: ConnectionStatus = "connecting";
/** 他の部屋にいる数の出どころ。「連れてくる」画面を開いたときに API から取る（確認ページでは boot でモックを入れ、API は呼ばない）。 */
let otherRooms: OtherRoomsSource = noOtherRooms;
let otherRoomsInjected = false;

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

/** 他の部屋にいる数は「連れてくる」画面を開いたときだけ取りに行く（起動時・競合時の再読み込みでは呼ばない）。 */
async function loadOtherRooms() {
  if (!session || otherRoomsInjected) return;
  const api = session.api;
  otherRooms = await fetchOtherRooms(library, (id) => api.otherRooms(id));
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

/** 立ち絵を出す枠。匿名キャラ（作成者以外）は秘密カードの画像、立ち絵がなければ名前の1文字。 */
function art(source: { secretArt: boolean; portraitAssetId: string | null }, fallback: string, className: string): HTMLElement {
  const box = h("div", { className });
  if (source.secretArt) { box.classList.add("bd-secret-art"); return box; }
  if (!source.portraitAssetId) { box.appendChild(h("span", { className: "bd-noimage", textContent: fallback })); return box; }
  const img = h("img", { alt: "", decoding: "async" });
  box.appendChild(img);
  session!.urls.get(source.portraitAssetId).then((url) => { img.src = url; }).catch(() => { img.remove(); box.appendChild(h("span", { className: "bd-noimage", textContent: "!" })); });
  return box;
}
const firstLetter = (name: string) => [...name][0] ?? "？";
/** イメージカラーは暗い背景で読める明るさにして、枠・名前の色に使う。 */
const colorOf = (imageColor: string | null) => imageColor ? accentFor(imageColor).color : null;

/**
 * 左上のステータス1行。アイコンを押すと、詳細へのリンクと「盤面から外す」が出る。
 * スマホではアイコンだけを並べ、押したときに名前・ステータス・操作を横に出す（CCFOLIA のスマホ表示、2026-12-18 夏目さん）。
 */
let openStatus: string | null = null;
function statusRow(c: PresentedCharacter): HTMLElement {
  const view = cardView(c, viewer(), libraryLookup);
  const open = openStatus === view.id;
  const root = h("li", { className: "bd-st" + (view.dead ? " bd-st-dead" : "") + (open ? " bd-st-open" : "") });
  const color = colorOf(view.imageColor);
  if (color) root.style.setProperty("--bd-color", color);
  const detailId = `bd-detail-${view.id}`;
  const actions = h("div", { className: "bd-st-actions" });
  if (view.note) actions.appendChild(h("p", { className: "bd-st-note", textContent: view.note }));
  if (view.libraryCharacterId && !view.secretArt) {
    actions.appendChild(h("a", { className: "bd-link", href: `characters.html#/c/${view.libraryCharacterId}`, target: "_blank", rel: "noopener", textContent: "詳細（キャラ庫）" }));
  }
  if (view.removable) actions.appendChild(button("盤面から外す", () => confirmRemove(c), "ce-small"));
  const icon = h("button", { type: "button", className: "bd-st-icon", ariaLabel: view.name });
  icon.appendChild(art(view, firstLetter(view.name), "bd-icon-img"));
  icon.setAttribute("aria-controls", detailId);
  icon.setAttribute("aria-expanded", String(open));
  icon.onclick = () => { openStatus = openStatus === view.id ? null : view.id; renderCharacters(); };
  const bars = view.values
    ? h("div", { className: "bd-bars" }, ...view.values.map((v) => {
      const ratio = barRatio(v);
      const bar = h("div", { className: "bd-bar", dataset: { kind: v.label }, role: "meter", ariaLabel: v.label },
        h("span", { textContent: v.label }),
        h("span", { textContent: `${v.current ?? "—"}${v.max !== null ? ` / ${v.max}` : ""}` }));
      if (ratio !== null) bar.style.setProperty("--bd-ratio", String(ratio));
      if (v.current !== null) { bar.setAttribute("aria-valuenow", String(v.current)); bar.setAttribute("aria-valuemin", "0"); }
      if (v.max !== null) bar.setAttribute("aria-valuemax", String(v.max));
      return bar;
    }))
    : h("p", { className: "bd-muted", textContent: "ステータスは作成者だけが見られます" });
  root.appendChild(icon);
  root.appendChild(h("div", { className: "bd-st-detail", id: detailId },
    h("div", { className: "bd-st-body" },
      h("h3", { className: "bd-name" + (view.dead ? " ce-dead-name" : ""), textContent: view.name }),
      view.note ? h("span", { className: "bd-st-badge", textContent: "ほかの人には？？？" }) : null,
      bars),
    actions.childElementCount ? actions : null));
  return root;
}

function renderCharacters() {
  const list = byId("characters");
  if (openStatus && !state?.characters.some((c) => c.id === openStatus)) openStatus = null;
  list.replaceChildren();
  if (!state) { list.appendChild(h("li", { className: "bd-muted", textContent: "読み込んでいます…" })); return; }
  if (!state.characters.length) list.appendChild(h("li", { className: "bd-muted", textContent: "盤面にキャラはいません。" }));
  for (const c of state.characters) list.appendChild(statusRow(c));
  byId("bring-open").hidden = !canWrite(viewer());
}

function renderStage() {
  const strip = byId("portraits");
  strip.replaceChildren();
  if (!state) return;
  const latest = latestSpeakerId(state);
  for (const c of state.characters) {
    const view = cardView(c, viewer(), libraryLookup);
    const fig = h("figure", { className: "bd-portrait" + (view.dead ? " bd-portrait-dead" : "") });
    if (view.id === latest) fig.dataset.latest = "";
    const color = colorOf(view.imageColor);
    if (color) fig.style.setProperty("--bd-color", color);
    fig.appendChild(art(view, firstLetter(view.name), "bd-portrait-art"));
    fig.appendChild(h("figcaption", { textContent: view.name }));
    strip.appendChild(fig);
  }
}

function logItem(log: BoardState["logs"][number]): HTMLElement {
  const v = logView(log);
  const who = logSpeaker(log, state!, viewer(), libraryLookup);
  const body = v.type === "dice" ? diceBody(log.content, log.payload) : h("div", { className: "bd-log-text", textContent: v.content });
  const icon = h("span", { className: "bd-icon" });
  icon.setAttribute("aria-hidden", "true");
  if (who.color) icon.style.setProperty("--bd-color", who.color);
  icon.appendChild(art(who, who.initial, "bd-icon-img"));
  const item = h("li", { className: "bd-log-item", dataset: { type: v.type } },
    icon,
    h("div", { className: "bd-log-main" },
      h("div", { className: "bd-log-head" },
        h("b", { textContent: v.speaker }),
        h("time", { dateTime: log.createdAt, textContent: v.time }),
        v.scope ? h("span", { className: "ce-badge", textContent: v.scope }) : null),
      h("div", { className: "bd-bubble" }, body)));
  if (who.color) item.style.setProperty("--bd-name", who.color);
  return item;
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
  if (!state?.logs.length) list.appendChild(h("li", { className: "bd-muted", textContent: "まだ発言はありません。" }));
  if (nearBottom) list.scrollTop = list.scrollHeight;
  byId("log-count").textContent = state ? String(state.logs.length) : "";
}

/** 発言欄の左のアイコン（選んでいる発言者）。 */
function renderSpeakerIcon() {
  if (!state) return;
  const id = byId<HTMLSelectElement>("speaker").value;
  const c = id ? state.characters.find((x) => x.id === id) : undefined;
  const box = byId("speaker-icon");
  box.replaceChildren();
  box.style.removeProperty("--bd-color");
  if (!c) { box.appendChild(art({ secretArt: false, portraitAssetId: null }, firstLetter(session?.identity.player.displayName ?? ""), "bd-icon-img")); return; }
  const view = cardView(c, viewer(), libraryLookup);
  const color = colorOf(view.imageColor);
  if (color) box.style.setProperty("--bd-color", color);
  box.appendChild(art(view, firstLetter(view.name), "bd-icon-img"));
}

function renderSpeakers() {
  if (!state || !session) return;
  const select = byId<HTMLSelectElement>("speaker");
  const previous = select.value || sessionStorage.getItem(SPEAKER_KEY) || "";
  const options = speakerOptions(state, viewer(), session.identity.player.displayName);
  select.replaceChildren(...options.map((o) => h("option", { value: o.value, textContent: o.label })));
  select.value = options.some((o) => o.value === previous) ? previous : "";
  renderSpeakerIcon();
}

// ---------- 発言 ----------
async function sendMessage(event: Event) {
  event.preventDefault();
  if (!session || !state || !connection) return;
  const input = byId<HTMLTextAreaElement>("text");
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
    fitText();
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
  void loadLibrary().then(renderBring).then(loadOtherRooms).then(renderBring);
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
        h("label", {}, h("input", { type: "radio", name, value: "anonymous" }), " ？？？で出す（ほかの人には名前も立ち絵も隠す）"))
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

// ---------- 発言欄 ----------
/** 入力に合わせて発言欄の高さを伸ばす（上限は CSS の max-height）。 */
function fitText() {
  const input = byId<HTMLTextAreaElement>("text");
  input.style.height = "";
  if (input.scrollHeight > input.clientHeight) input.style.height = `${input.scrollHeight + 2}px`;
}
function setupComposer() {
  const input = byId<HTMLTextAreaElement>("text");
  // Enter で送信、Shift+Enter で改行。日本語の変換中の Enter は送らない。
  input.onkeydown = (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    byId<HTMLFormElement>("composer").requestSubmit();
  };
  input.oninput = fitText;
  // ダイスのボタン: 押すたびに個数を足す（1d3+2d6 のように混ぜられる。閑要望 2026-12-15）。
  byId("dice-keys").replaceChildren(...SHORTCUT_SIDES.map((sides) => {
    const key = h("button", { type: "button", textContent: `d${sides}`, ariaLabel: `${sides}面ダイスを1つ足す` });
    key.onclick = () => { input.value = addShortcutDie(input.value, sides); fitText(); input.focus(); };
    return key;
  }));
}

// ---------- 盤面の移動と拡大・縮小 ----------
// 1本指（マウス）のドラッグで動かし、2本指のピンチで拡大・縮小する。PC は Ctrl（Mac は ⌘）+ホイールで拡大・縮小、ホイールだけなら動かす（Figma と同じ）。
let view: View | null = null;
function setupViewport() {
  const canvas = byId("canvas");
  const world = byId("world");
  const frame = () => ({ width: canvas.clientWidth, height: canvas.clientHeight });
  const worldSize = () => ({ width: world.offsetWidth, height: world.offsetHeight });
  const apply = (next: View) => {
    view = clampView(next, frame(), worldSize());
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
    byId("zoom-reset").textContent = `${Math.round(view.scale * 100)}%`;
  };
  const reset = () => apply(centerView(frame(), worldSize()));
  const center = (): Point => ({ x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 });
  const local = (e: { clientX: number; clientY: number }): Point => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const pointers = new Map<number, Point>();
  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture?.(e.pointerId);
    pointers.set(e.pointerId, local(e));
    canvas.classList.add("bd-dragging");
  });
  canvas.addEventListener("pointermove", (e) => {
    const before = pointers.get(e.pointerId);
    if (!before || !view) return;
    const now = local(e);
    if (pointers.size === 1) {
      apply(panBy(view, now.x - before.x, now.y - before.y));
    } else if (pointers.size === 2) {
      const other = [...pointers.entries()].find(([id]) => id !== e.pointerId)![1];
      apply(pinch(view, [before, other], [now, other]));
    }
    pointers.set(e.pointerId, now);
  });
  const release = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    if (!pointers.size) canvas.classList.remove("bd-dragging");
  };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
  canvas.addEventListener("wheel", (e) => {
    if (!view) return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) apply(zoomAt(view, Math.exp(-Math.max(-50, Math.min(50, e.deltaY)) * 0.01), local(e)));
    else apply(panBy(view, -e.deltaX, -e.deltaY));
  }, { passive: false });
  byId("zoom-in").onclick = () => view && apply(zoomAt(view, 1.25, center()));
  byId("zoom-out").onclick = () => view && apply(zoomAt(view, 0.8, center()));
  byId("zoom-reset").onclick = reset;
  // 初めて大きさが分かったとき（タブを切り替えて盤面が出たときも）に真ん中を出し、枠の大きさが変わったら出すぎを直す。
  const fit = () => {
    if (!canvas.clientWidth || !canvas.clientHeight) return;
    if (view) apply(view); else reset();
  };
  if (typeof ResizeObserver === "function") new ResizeObserver(fit).observe(canvas);
  else addEventListener("resize", fit);
  fit();
}

// ---------- 立ち絵の表示 ----------
function setPortraits(show: boolean) {
  byId("portraits").hidden = !show;
  byId("portraits-toggle").setAttribute("aria-pressed", String(show));
  localStorage.setItem(PORTRAITS_KEY, show ? "show" : "hide");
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
  if (options.otherRooms) { otherRooms = options.otherRooms; otherRoomsInjected = true; }
  byId<HTMLFormElement>("composer").onsubmit = (e) => void sendMessage(e);
  byId<HTMLSelectElement>("speaker").onchange = (e) => { sessionStorage.setItem(SPEAKER_KEY, (e.target as HTMLSelectElement).value); renderSpeakerIcon(); };
  setupComposer();
  setupViewport();
  setPortraits(localStorage.getItem(PORTRAITS_KEY) !== "hide");
  byId("portraits-toggle").onclick = () => setPortraits(byId("portraits").hidden);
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
