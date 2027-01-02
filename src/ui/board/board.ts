import { BOARD_DRAFT_KEY, forgetSession, SESSION_KEY, sessionTabs } from "../session-tabs";
import { openInvites } from "./invites";
import { googleEntry, googleLink } from "../google";
import { askConfirm } from "../confirm";
import { isInRoom, isRoomInvite, openAccount, roomHref, routeRoomInvite, setCurrentRoom, toRoomInvite, toRooms, type RoomsNotice } from "../current-room";
import { orderedVariables } from "../../shared/room-variable";
import { variableManager } from "./variable-manager";
import { prepareVariable } from "./room-variable";
import { openPalettePaste } from "./palette-dialog";
import { isStatusCommand, parseStatusCommand } from "../../shared/status-command";
import { tokenElement } from "./tokens";
// 盤面の画面（Issue #55 / TASKS 2-1 の初回実装）。
// 開く部屋は URL の ?room=（current-room.ts）。部屋が決まらない・入れないときは、ログインしたまま部屋一覧へ移る。
// 並びは CCFOLIA に寄せる（2026-12-18 夏目さん）。PC は 盤面 | チャット の2列で、盤面の左上にキャラのステータス、下に立ち絵。
// スマホは上のタブで 盤面 / ログ を切り替え、発言欄はどちらでも画面の下に置く（2026-12-15 閑要望）。
// 盤面の値の変更と見せ方の切り替え（TASKS 2-5）と盤面表示ステータス（2-3）。サーバー側（#72・#77）ができたので本番でも出す（boot の valueEvents）。
import { playerName } from "../../shared/player-name";
import { initialApiUrl, rememberApiUrl, setupApiField, setupReveal } from "../login-api";
import { setupMenu } from "../menu";
import type { BoardCharacter, CharacterStatus, LibraryCharacter, SessionIdentity } from "../../shared/models";
import { ApiFailure, consumeInvite, createApi, type Api } from "../images/api";
import { serverMessage } from "../images/logic";
import { createUrlCache, type UrlCache } from "../images/url-cache";
import "../characters/characters.css";
import { h, button } from "../characters/dom";
import { accentFor } from "../characters/image-color";
import { parseInteger, STATUS_LABELS } from "../characters/logic";
import { createScenePanel } from "./scene-panel";
import { fetchOtherRooms } from "../other-rooms";
import "./board.css";
import { createSyncDialog, syncBadge } from "./sync-dialog";
const manualSync = createSyncDialog();
import { connectRoom, RoomCommandError, type Connection, type ConnectionStatus } from "./connection";
import { centerView, clampView, panBy, pinch, zoomAt, type Point, type View } from "./viewport";
import { scaleToSlider, sliderToScale, zoomPercent } from "./zoom-slider";
import { diceIcon } from "./dice-icons";
import { addShortcutDie, shortcutDieCounts, diceInput, readDiceLog, splitDiceResult, historyResult, historyTime, SHORTCUT_SIDES } from "./dice";
import {
  ANONYMOUS_NAME, allStatuses, barRatio, bringRows, canWrite, cardView, isBuiltinStatus, isHidden, isLow, latestSpeakerId, libraryMaxes, logSpeaker, logView, needsWideBar, noOtherRooms, otherRoomsLabel,
  matchSpeakers, removalWarning, resolveSpeaker, roomErrorMessage, speakerCandidates, speakerKey, speakerNameField, statusText, upsertEvent, MAX_ADDITIONAL_STATUSES, MAX_DISPLAYED_STATUSES,
  type BoardState, type CardView, type OtherRoomsSource, type PresentedCharacter, type ResourceValue, type SpeakerCandidate, type Viewer,
} from "./state";
import {
  addExtra, canEditPalette, canEditValues, canLogValues, canSwitchPresentation, diffValues, displayEdited, draftOf, extraLabelProblem, extraLabelWarning, growthRows, hasNewExtras,
  moveDisplayed, newExtraProblem, presentationEvent, presentationNotes, removeExtra, saveEvents, statusRows, toggleDisplayed, PRESENTATION_LABELS,
  CURRENT_VALUE_LIMIT, statusCommandCandidates, stepCount, stepCurrentValue, type ValuesDraft,
} from "./values";
import { collectGrowth, DEFAULT_GROWTH_EXCLUDED, matchGrowthSkills, parseExcluded } from "./growth";
import { dexOrder, manualRows, moveCharacter, orderKey, readOrder } from "./initiative";
import { addOrderHandles, renderOrderList } from "./initiative-dialog";
import { downloadLog, exportRows, exportText } from "./log-export";
import { freshDiceLogs } from "./sound";
import { type PaletteLine, additionalPaletteLines, chatPalette, favoriteKey, favoritesFirst, filterPalette, insertPaletteLine, legacyFavorites, migrateExtraStars, readFavorites, SAN_CHECK_LABEL, sanCheck, sanCheckLabel } from "./palette";
import { HEIGHT_DEFAULT, clampHeight, readHeights } from "./heights";
import diceSoundUrl from "./sounds/dice-roll.mp3";
import emptyArtUrl from "./empty-nan.png";
import { clearNotesPanel, leaveText, mountNotesPanel } from "./notes-panel";
import { foldAfterDrag, foldDragHeight, foldLabel } from "./composer-fold";
import { soundIcon } from "./sound-icon";
import { DICE_EXAMPLES } from "./dice-examples";
import { portraitIcon } from "./portrait-icon";
import { canManageTab, defaultViewers, logsInTab, MAIN_TAB, scopeToViewer, type ChatTab, MAX_CHAT_TABS, selectableViewers, tabErrorMessage, tabNameInputProblem, tabSendForbidden, tabViewerIds, unreadByTab, viewerNames } from "./chat-tabs";
import type { NotesSync } from "./notes";

// HTMLSelectElement は workers-types の Element と remove() の型がぶつかるので、制約を付けずに受け取る。
const byId = <T = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;
/** キャラ庫・画像ライブラリと同じ保存先。同じタブなら行き来してもログインを引き継ぐ。 */
const tabs = sessionTabs(() => {
  document.querySelectorAll<HTMLDialogElement>("dialog[open]").forEach(dialog => dialog.close());
  showLogin("別のタブでログアウトしました。");
});
function logoutSession() {
  tabs.logout();
  showLogin("ログアウトしました。");
}
// 保存済みの発言者は最初の部屋データで一度だけ照合する。他タブの変更で発言者を切り替えない。
let speakerStorageKey = "";
/** 立ち絵を出すか（盤面の「立ち絵」ボタン。スマホで盤面を広く見たいとき用、閑要望）。 */
const PORTRAITS_KEY = "trpgtools.board.portraits";
const HEIGHTS_KEY = "trpgtools.board.heights";
/** 立ち絵の身長（盤面のキャラごと。今は自分の画面だけに覚える）。 */
let heights: Record<string, number> = {};
const GROWTH_EXCLUDED_KEY = "trpgtools.board.growthExcluded";
const DICE_SOUND_KEY = "trpgtools.board.diceSound";
/** PC でチャットを出しているか（自分の画面だけに覚える）。 */
const CHAT_OPEN_KEY = "trpgtools.board.chatOpen";
/** スマホで発言欄を開いているか（自分の画面だけに覚える）。 */
const COMPOSER_KEY = "trpgtools.board.composer";
/** PC でメモの列を開いているか（自分の画面だけに覚える）。 */
const MEMO_OPEN_KEY = "trpgtools.board.memoOpen";

interface Session { api: Api; identity: SessionIdentity; urls: UrlCache; base: string }
let scenePanel: ReturnType<typeof createScenePanel> | null = null;
let session: Session | null = null;
let connection: Connection | null = null;
let state: BoardState | null = null;
let library: LibraryCharacter[] = [];
let presence: string[] = [];
let status: ConnectionStatus = "connecting";
/** 他の部屋にいる数の出どころ。「連れてくる」画面を開いたときに API から取る（確認ページでは boot でモックを入れ、API は呼ばない）。 */
let otherRooms: OtherRoomsSource = noOtherRooms;
/**
 * 盤面の値の変更と見せ方の切り替え（2-5）を出すか。サーバーにイベントができるまでは false（確認ページだけ true）。
 * サーバーが知らない操作を送ると「送れない内容です」になるので、本番では出さない。
 */
let valueEvents = false;
let otherRoomsInjected = false;
/** 自分だけのメモ（契約 M2 §15）。観戦者は null。 */
let notes: NotesSync | null = null;
let notesDelay: number | undefined;
/** チャットのタブ（サーバー側ができるまで本番では false。確認ページだけ true）。 */
let chatTabsOn = false;
let activeTab = MAIN_TAB;
/** 開いているタブの名前（消えたときの知らせに使う）と、作って届くのを待っているタブの名前。 */
let activeTabName = "";
let pendingTabName = "";
/** タブごとに前に見た発言の数（まだ読んでいない数を出す）。 */
let seenByTab: Record<string, number> = {};
/** 作ったばかりで、まだスナップショットに来ていないタブ。来たらそのタブを開く。 */
let pendingTab: string | null = null;

const viewer = (): Viewer => ({ playerId: session!.identity.player.id, role: session!.identity.role });
const libraryLookup = (id: string) => library.find((c) => c.id === id);

// ---------- ログイン ----------
function showLogin(text: string) {
  tabs.clear();
  document.getElementById("invite-manager")?.remove();
  byId("invite-open").onclick = null;
  byId("invite-open").hidden = true;
  document.getElementById("google-link-dialog")?.remove();
  document.getElementById("google-link")?.remove();
  byId<HTMLDialogElement>("rename").close();
  byId<HTMLInputElement>("rename-input").value = "";
  byId("who").textContent = "";
  renderRoom(null);
  exitNotice = null;
  scenePanel?.destroy(); scenePanel = null;
  exportDialog().close();
  orderDialog().close();
  byId("order-list").replaceChildren();
  byId("characters").replaceChildren();
  orderStorageKey = "";
  manualOrder = null;
  previousOrder = [];
  manualSync.close();
  closeCharacter();
  document.querySelectorAll<HTMLDialogElement>(".bd-dice-dialog").forEach(dialog=>dialog.close());
  connection?.close(); connection = null; state = null; bringing.clear();
  session?.urls.clear(); session = null;
  // 前のセッションのメモは画面に残さず、保存待ちも新しいセッションでは送らない（契約 §15）。
  notes?.dispose(); notes = null;
  speakerStorageKey = "";
  draftOwner = "";
  draftRestored = false;
  resetSpeaker();
  byId("speaker-icon").replaceChildren();
  clearSpeakerDraft();
  clearSanButton();
  pasteDialog?.close();
  variableDialog?.close();
  characterPalette?.close();
  setPalette(false);
  favoriteCache.clear();
  activeTab = MAIN_TAB; seenByTab = {}; pendingTab = null; activeTabName = ""; pendingTabName = ""; lostTabName = null; unsetTab = null;
  clearNotesPanel();
  byId<HTMLDialogElement>("memo-leave").close();
  document.body.classList.remove("bd-has-memo");
  if (document.body.dataset.tab === "memo") selectTab("stage");
  noticeCommandId = undefined;
  byId("notice").hidden = true;
  byId("notice").textContent = "";
  forgetSession();
  byId("app").hidden = true;
  byId("login").hidden = false;
  byId("message").textContent = text;
}

async function open(base: string, token: string) {
  let expired = false;
  const api = createApi(base, token, () => { expired = true; if (!session || session.api === api) showLogin(serverMessage("UNAUTHENTICATED", "")); });
  let identity: SessionIdentity;
  try {
    const account = await openAccount(api);
    if (!tabs.enter(base,token,account.identity)) return;
    if (!isInRoom(account.identity)) { toRooms(account.denied ? "denied" : undefined); return; }
    identity = account.identity;
  } catch (error) {
    if (!expired) byId("message").textContent = `確認できません。${error instanceof Error ? error.message : ""} 再読み込みしてください。`;
    return;
  }
  speakerStorageKey = "trpgtools.board.speaker." + JSON.stringify([identity.roomId, identity.player.id]);
  draftOwner = JSON.stringify([base, identity.roomId, identity.player.id]);
  orderStorageKey = orderKey(identity.roomId, identity.player.id);
  orderStorageError = false;
  try { manualOrder = readOrder(localStorage.getItem(orderStorageKey)); }
  catch { manualOrder = null; orderStorageError = true; }
  previousOrder = [];
  session = { api, identity, urls: createUrlCache(api.content), base };
  setCurrentRoom(identity.roomId);
  renderRoom(identity);
  const inviteButton = byId<HTMLButtonElement>("invite-open");
  inviteButton.hidden = identity.role !== "kp";
  inviteButton.onclick = identity.role === "kp" ? () => openInvites(api,identity.roomId,base) : null;
  googleLink(base,token,identity.canLinkGoogle===true);
  renderPlayerName(identity);
  byId("login").hidden = true;
  byId("app").hidden = false;
  document.body.classList.toggle("bd-spectator", identity.role === "spectator");
  if (identity.role !== "spectator") {
    const roomId = identity.roomId;
    notes = mountNotesPanel({
      load: () => api.privateNotes(roomId),
      save: (body, keepalive) => api.savePrivateNotes(roomId, body, keepalive),
      delay: notesDelay,
    });
    document.body.classList.add("bd-has-memo");
  }
  void loadLibrary();
  const roomConnection = connectRoom(base, identity.roomId, async () => (await api.socketTicket(identity.roomId)).ticket, {
    onDiceUnconfirmed: retry=>{
      const check=byId<HTMLButtonElement>("dice-check");
      check.hidden=!retry;
      check.onclick=retry;
    },
    onDiceInvalidate: ()=>{
      exportDialog().close();
      document.querySelectorAll<HTMLDialogElement>(".bd-dice-dialog:not(#variable-list)").forEach(dialog=>dialog.close());
      byId("dice-pops").replaceChildren();
      if (state) {
        state={...state,logs:state.logs.filter(log=>log.type!=="dice")};
        renderLog();
      }
    },
    onDiceNotice: (id, text) => notify(text, id),
    // 見られないチャットのタブとその発言は、画面のどこにも使わない（ぼんレビュー #91）。
    onState: (next) => {
      const changed = state?.participants !== next.participants;
      state = scopeToViewer(chatTabsOn ? next : {...next, chatTabs: []}, identity.player.id);
      if (changed) {
        const me = state.participants.find(p => p.id === identity.player.id);
        if (me) identity.player.displayName = me.displayName;
        renderPlayerName(identity);
        refreshParticipantLabels();
      }
      manualSync.refresh();
      restoreDraft();
      render();
    },
    onStatus: (next, detail) => {
      status = next;
      if (next !== "open") {
        palettePick = null;
        exportDialog().close();
        manualSync.close();
        const sync = valuesDialog().querySelector<HTMLButtonElement>(".sync-open");
        if (sync) sync.disabled = true;
      }
      renderStatus(detail);
    },
    onPresence: (ids) => { presence = ids; renderStatus(); },
    onRevoked: (message) => showLogin(message),
    onRoomClosed: () => { if (connection === roomConnection) goToRooms(exitNotice ?? "closed"); },
  });
  connection = roomConnection;
  scenePanel = createScenePanel(api, identity.role !== "spectator", patch =>
    roomConnection.send({ kind: "room:patch", patch }));
  render();
}

async function loadLibrary() {
  if (!session) return;
  const current = session;
  try {
    const entries = await current.api.characters();
    if (session !== current) return;
    library = entries;
  } catch {
    if (session !== current) return;
    library = [];
  }
  render();
}

/** 他の部屋にいる数は「連れてくる」画面を開いたときだけ取りに行く（起動時・競合時の再読み込みでは呼ばない）。 */
async function loadOtherRooms() {
  if (!session || otherRoomsInjected) return;
  const { api, identity: { roomId } } = session;
  otherRooms = await fetchOtherRooms(library, (id) => api.otherRooms(id, roomId));
}

// ---------- 描画 ----------
let sending=false;
function renderStatus(detail?: string) {
  scenePanel?.update(state?.scene, status === "open");
  const text = status === "open" ? `接続中・${presence.length}人`
    : status === "reconnecting" ? "つなぎ直しています…"
    : status === "closed" ? "切断しました"
    : "接続しています…";
  byId("status").textContent = detail ? `${text}（${detail}）` : text;
  byId("status").dataset.state = status;
  byId<HTMLButtonElement>("log-save").disabled = status !== "open" || !state?.logs.length;
  renderSendable();
}
/** 送れるか。送り先が「未選択」のあいだも押せない。 */
function renderSendable() {
  byId<HTMLButtonElement>("send").disabled = sending || !session || !canWrite(viewer()) || status !== "open" || unsetTab !== null;
  updateSanDisabled();
}

function render() {
  if (!session) return;
  renderStatus();
  renderCharacters();
  renderStage();
  renderLog();
  renderSpeakers();
  refreshValues();
  refreshPresentation();
  refreshCharacterPalette();
  renderVariables();
  if (growthDialog().open) renderGrowth();
  renderPalette();
}

/** 立ち絵を出す枠。匿名キャラ（作成者以外）は秘密カードの画像、立ち絵がなければ名前の1文字。 */
function art(source: { secretArt: boolean; portraitAssetId: string | null }, fallback: string, className: string): HTMLElement {
  const box = h("div", { className });
  if (source.secretArt) { box.classList.add("bd-secret-art"); return box; }
  if (!source.portraitAssetId) { box.appendChild(h("span", { className: "bd-noimage", textContent: fallback })); return box; }
  const img = h("img", { alt: "", decoding: "async" });
  // 立ち絵は高さをそろえ、幅は絵の縦横比に任せる（夏目 12-19「幅を揃えるのではなく、高さを合わせることを優先して」）。
  img.onload = () => { if (img.naturalWidth && img.naturalHeight) box.closest<HTMLElement>(".bd-portrait")?.style.setProperty("--bd-art-ratio", String(img.naturalWidth / img.naturalHeight)); };
  box.appendChild(img);
  session!.urls.get(source.portraitAssetId).then((url) => { img.src = url; }).catch(() => { img.remove(); box.appendChild(h("span", { className: "bd-noimage", textContent: "!" })); });
  return box;
}
const firstLetter = (name: string) => [...name][0] ?? "？";
/** 「？？？」の絵（characters/images/secret-card.webp、320×960）の幅÷高さ。 */
const SECRET_ART_RATIO = 320 / 960;
/** イメージカラーは暗い背景で読める明るさにして、枠・名前の色に使う。 */
const colorOf = (imageColor: string | null) => imageColor ? accentFor(imageColor).color : null;

/**
 * 左上のステータス1行。アイコンを押すと、詳細へのリンクと「盤面から外す」が出る。
 * スマホではアイコンだけを並べ、押したときに名前・ステータス・操作を横に出す（CCFOLIA のスマホ表示、2026-12-18 夏目さん）。
 */
function statusRow(c: PresentedCharacter): HTMLElement {
  const view = cardView(c, viewer(), libraryLookup);
  const root = h("li", { className: "bd-st" + (view.dead ? " bd-st-dead" : "") });
  const color = colorOf(view.imageColor);
  if (color) root.style.setProperty("--bd-color", color);
  const editable = valueEvents && canEditValues(c, viewer());
  // アイコンや帯を押すと、そのキャラの画面（値・見せ方・詳細・盤面から外す）が一発で開く（夏目 12-18）。
  // ほかの人には？？？で見えるキャラ（作成者の画面）: 文字の札は出さず、アイコンを暗くして太い「？」をかぶせる（夏目 12-18）。
  const label = view.note ? `${view.name}（ほかの人には？？？）` : view.name;
  const icon = h("button", { type: "button", className: "bd-st-icon" + (view.note ? " bd-st-secret" : ""), ariaLabel: `${label}を開く` });
  icon.title = label;
  icon.setAttribute("aria-haspopup", "dialog");
  icon.appendChild(art(view, firstLetter(view.name), "bd-icon-img"));
  if (view.note) icon.appendChild(h("span", { className: "bd-st-mark", textContent: "？" }));
  // 未反映の変更バッジはキャラクター管理画面の編集画面にだけ出し、盤面のアイコンには付けない（夏目さんの指定 2026-12-23）。
  icon.onclick = () => openCharacter(c.id);
  const bars = view.values
    ? h("div", { className: "bd-bars" }, ...view.values.map((v) => {
      const bar = statusBar(v);
      bar.onclick = () => openCharacter(c.id, editable ? v.id : undefined);
      return bar;
    }))
    : h("p", { className: "bd-muted", textContent: "ステータスは作成者だけが見られます" });
  root.appendChild(icon);
  root.appendChild(h("div", { className: "bd-st-detail" },
    h("div", { className: "bd-st-body" },
      h("h3", { className: "bd-name" + (view.dead ? " ce-dead-name" : ""), textContent: view.name }),
      bars)));
  return root;
}

/**
 * ステータスの帯1本（Issue #65、閑・夏目さんの決定）。帯は白（#FFFFFF）、最大値の5分の4以下で赤。
 * 文字は2枚重ね: 下の段（暗い地の上）は明るい文字（赤のときの数字は赤）、上の段は塗った幅だけ切り抜き、白い帯の上は黒・赤い帯の上は白。
 * 最大値なし・最大値0以下・現在値が空のときは帯を出さず数字だけ。
 */
function statusBar(v: ResourceValue): HTMLButtonElement {
  const ratio = barRatio(v);
  const text = statusText(v);
  const tone = ratio === null ? "none" : isLow(v) ? "low" : "ok";
  // 数字は「今の値」と「/ 最大値」を別の枠にして、どの帯でも今の値の位置をそろえる（夏目 2026-12-20「HPの配置の仕方を基準に他のも揃えて」）。
  // 最大値なしの帯も「/ 最大値」の枠は空けておく。
  const words = () => h("span", { className: "bd-bar-words" }, h("span", { className: "bd-bar-label", textContent: v.label }),
    h("span", { className: "bd-bar-value" },
      h("span", { className: "bd-bar-cur", textContent: v.current === null ? "—" : String(v.current) }),
      h("span", { className: "bd-bar-max", textContent: v.max === null ? "" : `/ ${v.max}` })));
  const bar = h("button", { type: "button", className: "bd-bar bd-bar-edit", dataset: { tone }, ariaLabel: `${v.label} ${text}${tone === "low" ? "（5分の4以下）" : ""}（押すと開く）` }, words());
  if (ratio !== null) {
    bar.style.setProperty("--bd-ratio", String(ratio));
    const fill = h("span", { className: "bd-bar-fill" }, words());
    fill.setAttribute("aria-hidden", "true");
    bar.appendChild(fill);
  }
  bar.classList.toggle("bd-bar-wide", needsWideBar(v));
  bar.setAttribute("aria-haspopup", "dialog");
  // 帯は2列で狭いので、長い名前は「…」で省略する（CSS の text-overflow）。マウスを載せると名前と値を全部出す（夏目 12-24「省略をかける形式でいいよ」）。
  bar.title = `${v.label} ${text}`;
  return bar;
}

const orderDialog = () => byId<HTMLDialogElement>("order");
let orderStorageKey = "";
let orderStorageError = false;
let manualOrder: string[] | null = null;
let previousOrder: string[] = [];

function saveOrder(ids: string[] | null) {
  manualOrder = ids?.length ? ids : null;
  try {
    if (manualOrder) localStorage.setItem(orderStorageKey, JSON.stringify(manualOrder));
    else localStorage.removeItem(orderStorageKey);
    orderStorageError = false;
  } catch { orderStorageError = true; }
}

function changeOrder(ids: string[] | null) {
  saveOrder(ids);
  previousOrder = [];
  renderCharacters();
}

function renderOrder(rows: PresentedCharacter[]) {
  const mode = "新しいキャラは末尾に加わります。"; // 夏目 12-28: ↺ のボタンと、その説明の文は外す
  byId("order-description").textContent = mode + (orderStorageError
    ? " 端末の設定を読み書きできません。変更はこの画面だけに反映します。"
    : "");
  byId<HTMLButtonElement>("order-reset").disabled = !rows.length;
  const ids = rows.map(c => c.id);
  const list = byId("order-list");
  renderOrderList(list, rows, viewer(), (id, delta) => changeOrder(moveCharacter(ids, id, delta)));
  addOrderHandles(list, ids, changeOrder);
}

function renderCharacters() {
  const list = byId("characters");
  list.replaceChildren();
  if (!state) {
    byId("order-open").hidden = true;
    list.appendChild(h("li", { className: "bd-muted", textContent: "読み込んでいます…" }));
    return;
  }
  if (!state.characters.length) list.appendChild(h("li", { className: "bd-muted", textContent: "盤面にキャラはいません。" }));
  // 現在の列は札IDだけで保つ。DEX変更・匿名化・再同期では並べ直さない。
  const saved = manualOrder;
  const order = saved ?? previousOrder;
  const rows = order.length ? manualRows(state.characters, order) : dexOrder(state.characters, viewer());
  previousOrder = rows.map(c => c.id);
  if (saved && (saved.length !== rows.length || saved.some((id, i) => id !== previousOrder[i]))) {
    saveOrder(previousOrder);
  }
  for (const c of rows) list.appendChild(statusRow(c));
  addOrderHandles(list, rows.map(c => c.id), changeOrder);
  byId("order-open").hidden = !rows.length;
  if (orderDialog().open) renderOrder(rows);
  byId("bring-open").hidden = !canWrite(viewer());
}

function renderTokens() {
  const stage = document.querySelector<HTMLElement>(".scene-stage");
  if (!stage || !state) return;
  const old = new Map(Array.from(stage.querySelectorAll<HTMLElement>(".bd-token"), t => [t.dataset.id,t]));
  const roomConnection = connection;
  for (const c of state.characters) {
    const placement = state.placements?.[c.id];
    if (!placement || !roomConnection) continue;
    const view = cardView(c, viewer(), libraryLookup);
    const editable = canEditValues(c,viewer());
    const key = JSON.stringify([placement,view.name,view.portraitAssetId,view.imageColor,view.dead,editable]);
    const previous = old.get(c.id);
    if (previous?.dataset.key === key) { old.delete(c.id); continue; }
    const face = art(view,firstLetter(view.name),"bd-token-face");
    const token = tokenElement(face,view.name,c.id,placement,editable,() => state!.revision,
      event => roomConnection.send(event),() => {
        if (connection === roomConnection) notify("駒を動かせませんでした。最新の位置を確認して、もう一度動かしてください。");
      });
    token.dataset.key = key;
    // 死亡は立ち絵・ステータス欄と同じく、絵を白黒にして枠を赤にする（夏目 12-25「白黒、赤枠は統一したい」）。
    if (view.dead) token.classList.add("bd-token-dead");
    const color = colorOf(view.imageColor);
    if (color) token.style.setProperty("--bd-color",color);
    if (previous) {
      const focused = previous === document.activeElement;
      previous.replaceWith(token);
      if (focused && editable) token.focus({ preventScroll: true });
    }
    else stage.appendChild(token);
    old.delete(c.id);
  }
  for (const token of old.values()) token.remove();
  byId("world").querySelector<HTMLElement>(".bd-stage-empty")!.hidden = stage.childElementCount > 0;
}

function renderStage() {
  renderTokens();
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
    const height = heights[c.id] ?? HEIGHT_DEFAULT;
    fig.dataset.id = c.id;
    fig.style.setProperty("--bd-height", String(height / 100));
    // 「？？？」の絵（320×960）も立ち絵と同じく、縦を全部入れて幅を絵に合わせる（夏目 2026-12-20）。
    if (view.secretArt) fig.style.setProperty("--bd-art-ratio", String(SECRET_ART_RATIO));
    fig.appendChild(art(view, firstLetter(view.name), "bd-portrait-art"));
    fig.appendChild(h("figcaption", { textContent: view.name }));
    // 立ち絵を押すと身長をスライダーで変えられる（夏目 12-19）。
    const hit = h("button", { type: "button", className: "bd-portrait-hit", ariaLabel: `${view.name}の身長を変える（いま${height}%）` });
    hit.dataset.id = c.id;
    hit.setAttribute("aria-haspopup", "true");
    hit.setAttribute("aria-expanded", String(heightMenuFor === c.id));
    hit.onclick = () => (heightMenuFor === c.id ? closeHeightMenu(true) : openHeightMenu(c.id, view.name));
    fig.appendChild(hit);
    strip.appendChild(fig);
  }
}

// ---------- 立ち絵の身長 ----------
let heightMenuFor: string | null = null;
const heightHit = (id: string) => byId("portraits").querySelector<HTMLButtonElement>(`button.bd-portrait-hit[data-id="${CSS.escape(id)}"]`);
function openHeightMenu(id: string, name: string) {
  heightMenuFor = id;
  const menu = byId("height-menu");
  byId("height-name").textContent = name;
  const range = byId<HTMLInputElement>("height-range");
  range.value = String(heights[id] ?? HEIGHT_DEFAULT);
  showHeightValue();
  menu.hidden = false;
  const hit = heightHit(id);
  hit?.setAttribute("aria-expanded", "true");
  // 押した立ち絵の横あたりに出す。盤面の端からははみ出さない。
  const host = (menu.offsetParent as HTMLElement | null) ?? menu.parentElement!;
  const hostBox = host.getBoundingClientRect();
  const box = (hit ?? host).getBoundingClientRect();
  const left = box.left - hostBox.left + box.width / 2 - menu.offsetWidth / 2;
  menu.style.left = `${Math.max(8, Math.min(left, hostBox.width - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(box.top - hostBox.top + 8, hostBox.height - menu.offsetHeight - 8))}px`;
  range.focus();
}
function showHeightValue() {
  const range = byId<HTMLInputElement>("height-range");
  const value = `${clampHeight(Number(range.value))}%`;
  byId("height-value").textContent = value;
  range.setAttribute("aria-valuetext", value);
}
function closeHeightMenu(focusBack: boolean) {
  if (!heightMenuFor) return;
  const id = heightMenuFor;
  heightMenuFor = null;
  byId("height-menu").hidden = true;
  const hit = heightHit(id);
  hit?.setAttribute("aria-expanded", "false");
  if (focusBack) hit?.focus();
}
/** スライダーを動かしている間は立ち絵だけを変え、離したら覚える。 */
function previewHeight(id: string, value: number) {
  heights = { ...heights, [id]: value }; // 動かしている途中で盤面が描き直されても戻らないように
  const fig = byId("portraits").querySelector<HTMLElement>(`figure.bd-portrait[data-id="${CSS.escape(id)}"]`);
  fig?.style.setProperty("--bd-height", String(value / 100));
}
function saveHeight(id: string, value: number) {
  heights = { ...heights, [id]: value };
  try { localStorage.setItem(HEIGHTS_KEY, JSON.stringify(heights)); } catch { /* 覚えられなくても今の画面は変える */ }
  heightHit(id)?.setAttribute("aria-label", `${byId("height-name").textContent ?? ""}の身長を変える（いま${value}%）`);
}
function setupHeightMenu() {
  try { heights = readHeights(localStorage.getItem(HEIGHTS_KEY)); } catch { heights = {}; }
  const menu = byId("height-menu");
  const range = byId<HTMLInputElement>("height-range");
  range.oninput = () => { showHeightValue(); if (heightMenuFor) previewHeight(heightMenuFor, clampHeight(Number(range.value))); };
  range.onchange = () => { if (heightMenuFor) saveHeight(heightMenuFor, clampHeight(Number(range.value))); };
  menu.onkeydown = (event) => { if (event.key === "Escape") { event.preventDefault(); closeHeightMenu(true); } };
  // メニューと立ち絵の外を押したら閉じる。
  document.addEventListener("pointerdown", (event) => {
    if (!heightMenuFor) return;
    const target = event.target as Node;
    if (menu.contains(target) || (target as Element).closest?.(".bd-portrait-hit")) return;
    closeHeightMenu(false);
  });
}

function logItem(log: BoardState["logs"][number]): HTMLElement {
  const v = logView(log);
  const who = logSpeaker(log, state!, viewer(), libraryLookup);
  if (v.type === "status") {
    // ダイス以外のステータス変更（HP・MP・SAN・状態）は、アイコンと吹き出しを出さず1行に詰める（夏目 12-18）。
    const row = h("li", { className: "bd-log-item bd-log-compact", dataset: { type: v.type } },
      h("b", { textContent: v.speaker }),
      h("span", { className: "bd-log-text", textContent: v.content }),
      h("time", { dateTime: log.createdAt, textContent: v.time }),
      v.scope ? h("span", { className: "ce-badge", textContent: v.scope }) : null);
    if (who.color) row.style.setProperty("--bd-name", who.color);
    return row;
  }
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
  if (log.type === "dice" && log.payload.canPublish === true && viewer().role !== "spectator") {
    const publish = h("button",{type:"button",className:"ce-small",textContent:"公開内容を確認"});
    item.querySelector(".bd-log-main")!.appendChild(publish);
    item.onclick = async event => {
      if (event.target!==publish && window.getSelection()?.isCollapsed===false) return;
      const current = session;
      if (!current || !connection || publish.disabled) return;
      publish.disabled = true;
      try {
        const preview = await current.api.dicePreview(current.identity.roomId,log.id);
        if (session !== current || !item.isConnected) return;
        const visible = [preview.speaker,...preview.dice,preview.outcome].filter(String).join(" ・ ");
        const tab = log.chatTabId ? state?.chatTabs.find(t=>t.id===log.chatTabId) : undefined;
        if (log.chatTabId && !tab) return;
        if (await confirmPublication(visible,tab?.name) && session === current) {
          await connection.send({kind:"dice:publish",rollId:log.id,previewId:preview.previewId});
        }
      } catch { notify("公開できませんでした。権限と公開内容を再確認してください。"); }
      finally { publish.disabled = false; }
    };
  }
  return item;
}
function diceDialog(title:string, closable=false) {
  // closable: ほかの画面と同じく、見出しの右上に「閉じる」を置く（ダイス履歴、夏目 12-22）。
  const dialog:HTMLDialogElement=h("dialog",{className:"ce-dialog bd-dice-dialog",ariaLabel:title},
    closable ? h("div",{className:"ce-dialog-head"},h("h2",{textContent:title}),button("閉じる",()=>dialog.close(),"ce-small")) : h("h2",{textContent:title}));
  document.body.appendChild(dialog);
  closeOnBackdrop(dialog);
  dialog.onclose=()=>dialog.remove();
  return dialog;
}

function confirmPublication(visible:string,tabName?:string) {
  return new Promise<boolean>(resolve=>{
    const dialog=diceDialog(tabName ? `この結果を「${tabName}」の参加者に公開しますか？` : "この結果を部屋に公開しますか？");
    dialog.appendChild(h("p",{textContent:visible}));
    dialog.appendChild(h("p",{textContent:"後から参加する人にも見えます。出目や成否から秘匿値が推測される場合があります。"}));
    dialog.appendChild(h("div",{className:"bd-dialog-actions"},
      button("秘匿のまま",()=>dialog.close()),button("公開する",()=>dialog.close("publish"),"ce-primary")));
    dialog.addEventListener("close",()=>resolve(dialog.returnValue==="publish"),{once:true});
    dialog.showModal();
  });
}

let variableDialog: HTMLDialogElement | undefined;
let refreshManager: ReturnType<typeof variableManager> | undefined;
function showVariables() {
  if (!session || !state) return;
  const dialog = diceDialog("ルーム変数", true);
  dialog.id = "variable-list";
  // 説明文はマニュアルで見せる。一覧も管理画面も同じリンクで、別タブで開く（夏目 12-31、文言は「ルーム変数」）。
  dialog.appendChild(h("p", {className:"bd-variable-help"},
    h("a", {href:"../manual/pl/dice-commands.html#variables", target:"_blank", rel:"noopener", textContent:"ルーム変数"})));
  const list = dialog.appendChild(h("ol"));
  refreshManager = undefined;
  if (viewer().role === "kp") {
    const manage = button("ルーム変数を管理", () => {
      if (!state || !connection || !session || viewer().role !== "kp") return;
      list.remove();
      manage.remove();
      dialog.classList.add("bd-variable-manager");
      dialog.querySelector("h2")!.textContent = "ルーム設定　ルーム変数";
      refreshManager = variableManager(dialog, connection, state);
    }, "ce-primary-soft");
    dialog.insertBefore(manage, list);
  }
  dialog.addEventListener("close", () => {
    if (variableDialog === dialog) { variableDialog = undefined; refreshManager = undefined; }
  }, {once:true});
  variableDialog = dialog;
  dialog.showModal();
  renderVariables();
}

function renderVariables() {
  if (!variableDialog?.open || !state) return;
  if (refreshManager) { refreshManager(state); return; }
  const list = variableDialog.querySelector("ol")!;
  const variables = orderedVariables(state.variables);
  list.replaceChildren(...variables.map(v => h("li", {}, h("strong", {textContent:v.name}), "　", v.expression)));
  if (!variables.length) list.appendChild(h("li", {textContent:"まだルーム変数はありません。"}));
}

function showDiceHistory() {
  const current=session;
  if (!current) return;
  const dialog=diceDialog("ダイス履歴", true);
  const list=h("ol");
  let cursor:string|null=null;
  let previous:string|null=null; // 1つ上の行の時刻。日が変わったところにだけ日付を出す（夏目 12-25）。
  const more=button("さらに読む",async()=>{
    more.disabled=true;
    try {
      const page=await current.api.diceHistory(current.identity.roomId,cursor);
      if (session!==current || !dialog.open) return;
      more.textContent="さらに読む";
      for(const row of page.items) {
        const d=row.detail;
        const stamp=historyTime(row.createdAt,previous,new Date());
        if (row.createdAt) previous=row.createdAt;
        if (stamp.day) list.appendChild(h("li",{className:"bd-hist-day",textContent:stamp.day}));
        // 名前と時刻は小さい見出しに、途中の式は薄く、結果はチャットのログと同じく最終出目に色を付ける（夏目 12-25）。
        const steps=[d?.original];
        if (d && d.expanded!==d.original) steps.push(d.expanded);
        for(const zero of d?.zeroReplacements??[]) steps.push(`{${zero.label}} → 0`);
        for(const step of d?.steps??[]) steps.push(step.expression+" ＞ "+step.dice.join(", ")+(step.total===null?"":" = "+step.total));
        const notes:string[]=[];
        let result:HTMLElement;
        if (row.state==="success") {
          const r=historyResult(d?.finalText,row.dice,row.outcome);
          result=h("div",{className:"bd-dice-result",dataset:{outcome:r.outcome??"none"}},
            r.before,r.final?h("b",{className:"bd-dice-final",textContent:r.final}):"",r.after);
        } else {
          if (row.stageExpression) notes.push("止まったところ: "+row.stageExpression);
          if (row.resultUnknown) notes.push("このときの出目はわかりません");
          result=h("div",{className:"bd-dice-result",dataset:{outcome:"none"},
            textContent:row.state==="interrupted"?"途中で止まりました（振り直しはしません）":"振れませんでした"});
        }
        const stepText=steps.filter(Boolean).join("\n");
        list.appendChild(h("li",{},
          h("div",{className:"bd-hist-head"},
            row.speakerDisplayName?h("b",{textContent:row.speakerDisplayName}):null,
            stamp.time?h("time",{dateTime:row.createdAt??"",textContent:stamp.time}):null),
          stepText?h("div",{className:"bd-hist-steps",textContent:stepText}):null,
          result,
          notes.length?h("div",{className:"bd-hist-steps",textContent:notes.join("\n")}):null));
      }
      if (!list.children.length) list.appendChild(h("li",{textContent:"まだ履歴はありません。"}));
      cursor=page.nextCursor;
      more.hidden=!cursor;
    } catch (error) {
      if (cursor && error instanceof ApiFailure && error.code==="INVALID_INPUT") {
        cursor=null;
        previous=null;
        list.replaceChildren();
        more.textContent="最新から読み直す";
      } else more.textContent="読み直す";
    }
    finally { more.disabled=false; }
  });
  dialog.appendChild(list);
  dialog.appendChild(h("div",{className:"bd-dialog-actions"},more));
  dialog.showModal();
  more.click();
}

function diceBody(content: string, payload: Record<string, unknown>): HTMLElement {
  const d = readDiceLog(content, payload);
  // 最終出目は色をつけて強調する（夏目 12-18）。
  const parts = splitDiceResult(d.result);
  return h("div", { className: "bd-dice" },
    h("div", { className: "bd-log-text", textContent: d.command }),
    d.result ? h("div", { className: "bd-dice-result", dataset: { outcome: d.outcome ?? "none" } },
      parts.before, parts.final ? h("b", { className: "bd-dice-final", textContent: parts.final }) : "", parts.after) : null);
}

// ---------- 盤面の右上のダイスの吹き出し ----------
// ダイスロールと結果だけは、チャットのログとは別に盤面の右上へ吹き出しで出す（夏目 12-18）。
// 新しく届いたものだけを出し、少しして消す。重なるのは新しい3つまで。
const DICE_POP_MS = 6000;
const DICE_POP_MAX = 3;
function popDice(log: BoardState["logs"][number]) {
  const box = document.getElementById("dice-pops");
  if (!box || !state) return;
  const v = logView(log);
  const who = logSpeaker(log, state, viewer(), libraryLookup);
  // 吹き出しはキャラクター管理画面の吹き出し（ce-toast）と同じ形。縁はキャラの色、未設定ならアクセントカラー（夏目 12-18）。
  const pop = h("div", { className: "ce-toast bd-dice-pop" },
    h("b", { className: "bd-dice-pop-name", textContent: v.speaker }),
    diceBody(log.content, log.payload));
  if (who.color) { pop.style.setProperty("--bd-name", who.color); pop.style.setProperty("--bd-pop-edge", who.color); }
  box.insertBefore(pop, box.firstChild);
  while (box.children.length > DICE_POP_MAX) box.lastElementChild!.remove();
  setTimeout(() => {
    pop.classList.add("bd-dice-pop-out");
    setTimeout(() => pop.remove(), 400);
  }, DICE_POP_MS);
}

// ---------- ダイスの音 ----------
let seenLogs: Set<string> | null = null;
let diceAudio: HTMLAudioElement | null = null;
const diceSoundOn = () => { try { return localStorage.getItem(DICE_SOUND_KEY) !== "off"; } catch { return true; } };
function playDiceSound() {
  if (!diceSoundOn()) return;
  diceAudio ??= new Audio(diceSoundUrl);
  diceAudio.volume = 0.7;
  diceAudio.currentTime = 0;
  // 画面をまだ一度も押していないと、ブラウザが鳴らさないことがある。そのときは黙って何もしない。
  diceAudio.play().catch(() => {});
}
function renderDiceSoundToggle() {
  const on = diceSoundOn();
  const toggle = byId("dice-sound");
  toggle.setAttribute("aria-pressed", String(on));
  // 絵だけのボタン（夏目 12-22）。読み上げは aria-label と押した状態、マウスを載せると今の状態が出る。
  toggle.title = on ? "ダイスの音: オン（押すと消す）" : "ダイスの音: オフ（押すと鳴らす）";
  toggle.replaceChildren(soundIcon(on));
}

const exportDialog = () => byId<HTMLDialogElement>("log-export");
let refreshExport: (() => void) | undefined;
function setupLogExport() {
  const dialog = exportDialog();
  const range = byId<HTMLSelectElement>("log-range");
  const personal = byId<HTMLInputElement>("log-personal");
  const download = byId<HTMLButtonElement>("log-download");
  const count = byId("log-count-save");
  closeOnBackdrop(dialog);
  const update = () => {
    if (!dialog.open || !session || !state || status !== "open") return [];
    const all = range.value === "all";
    const lines = exportRows(state.logs, state.chatTabs, viewer().playerId, all ? null : activeTab, personal.checked);
    byId("log-tab-warning").hidden = all ? !state.chatTabs.length : activeTab === MAIN_TAB;
    download.disabled = !lines.length;
    count.textContent = lines.length ? `${personal.checked ? "自分用" : "共有用"}・${lines.length}件` : "保存できる発言がありません。";
    return lines;
  };
  byId("log-save").onclick = () => {
    if (!state || status !== "open") return;
    range.value = "current";
    range.options[0].textContent = `今のタブ（${activeTabName || "メイン"}）`;
    range.disabled = !state.chatTabs.length;
    personal.checked = false;
    const openedTab = activeTab;
    const openedTabs = JSON.stringify(state.chatTabs);
    refreshExport = () => {
      if (!dialog.open) return;
      if (activeTab !== openedTab || JSON.stringify(state?.chatTabs) !== openedTabs) dialog.close();
      else update();
    };
    dialog.showModal();
    update();
  };
  dialog.onclose = () => { refreshExport = undefined; };
  range.onchange = personal.onchange = update;
  byId("log-cancel").onclick = byId("log-close").onclick = () => dialog.close();
  download.onclick = () => {
    const lines = update();
    if (!lines.length) return;
    try {
      downloadLog(exportText(lines));
      dialog.close();
    } catch {
      count.textContent = "ログを保存できませんでした。ブラウザのダウンロード設定をご確認ください。";
    }
  };
}

function renderLog() {
  if (state) {
    const { seen, fresh, ids } = freshDiceLogs(seenLogs, state.logs);
    seenLogs = seen;
    if (fresh) playDiceSound();
    for (const id of ids) { const log = state.logs.find((l) => l.id === id); if (log) popDice(log); }
  }
  renderChatTabs();
  updateSanDisabled();
  refreshExport?.();
  const list = byId("log");
  const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  const shown = state ? (chatTabsOn ? logsInTab(state.logs, activeTab) : state.logs) : [];
  list.replaceChildren(...shown.map(logItem));
  if (!shown.length) list.appendChild(h("li", { className: "bd-muted", textContent: "まだ発言はありません。" }));
  if (nearBottom) list.scrollTop = list.scrollHeight;
  byId("log-count").textContent = state ? String(state.logs.length) : "";
  markUnread();
}

// ---------- チャットの新着 ----------
// スマホでチャットのタブを開いていない間に発言が増えたら、タブに丸を付ける（夏目 12-18）。開いたら消す。
let readLogCount: number | null = null;
function chatVisible(): boolean {
  const narrow = typeof matchMedia === "function" && matchMedia("(max-width: 760px)").matches;
  return narrow ? document.body.dataset.tab === "log" : chatOpen;
}
function markUnread() {
  if (!state) { byId("log-new").hidden = true; return; }
  const total = state.logs.length;
  if (readLogCount === null || chatVisible() || total < readLogCount) readLogCount = total;
  byId("log-new").hidden = total <= readLogCount;
  byId("chat-fold-new").hidden = total <= readLogCount;
}

/** 発言欄の左のアイコン（選んでいる発言者）。 */
function renderSpeakerIcon() {
  if (!state) return;
  const id = speakerId();
  const c = id ? state.characters.find((x) => x.id === id) : undefined;
  const box = byId("speaker-icon");
  box.replaceChildren();
  box.style.removeProperty("--bd-color");
  const self = session?.identity.player.displayName ?? "";
  if (!c) {
    box.setAttribute("aria-label", `発言するキャラを切り替える（いま: ${self}・キャラなし）`);
    box.appendChild(art({ secretArt: false, portraitAssetId: null }, firstLetter(self), "bd-icon-img")); return;
  }
  const view = cardView(c, viewer(), libraryLookup);
  box.setAttribute("aria-label", `発言するキャラを切り替える（いま: ${view.name}）`);
  const color = colorOf(view.imageColor);
  if (color) box.style.setProperty("--bd-color", color);
  box.appendChild(art(view, firstLetter(view.name), "bd-icon-img"));
}

function renderPlayerName(identity: SessionIdentity) {
  byId("who").textContent = `${identity.player.displayName}${identity.role === "spectator" ? "（観戦中）" : identity.role === "kp" ? "（KP）" : ""}`;
}

function setupPlayerName() {
  const dialog = byId<HTMLDialogElement>("rename");
  const input = byId<HTMLInputElement>("rename-input");
  const save = byId<HTMLButtonElement>("rename-save");
  const cancel = byId<HTMLButtonElement>("rename-cancel");
  const error = byId("rename-error");
  const busy = (pending: boolean) => {
    input.disabled = save.disabled = cancel.disabled = pending;
    save.textContent = pending ? "変更中…" : "変更する";
  };
  closeOnBackdrop(dialog, () => !save.disabled);
  byId("rename-open").onclick = () => {
    if (!session) return;
    busy(false);
    input.value = session.identity.player.displayName;
    error.textContent = "";
    dialog.showModal();
    input.select();
  };
  cancel.onclick = () => dialog.close();
  dialog.oncancel = event => { if (save.disabled) event.preventDefault(); };
  byId<HTMLFormElement>("rename-form").onsubmit = async event => {
    event.preventDefault();
    if (!session || save.disabled || !dialog.open) return;
    const current = session;
    const player = current.identity.player;
    const previous = player.displayName;
    const name = playerName(input.value);
    if (!name) {
      error.textContent = "表示名は空白だけにせず、改行なしで1〜40文字にしてください。";
      input.focus();
      return;
    }
    if (name === previous) { dialog.close(); return; }
    busy(true);
    error.textContent = "";
    try {
      const saved = await current.api.renameMe(name);
      if (session !== current) return;
      // 通知が先に届いた場合、別端末での新しい変更をHTTP応答で巻き戻さない。
      if (player.displayName === previous) {
        player.displayName = saved.displayName;
        renderPlayerName(current.identity);
        renderSpeakers();
      }
      dialog.close();
    } catch {
      if (session === current) error.textContent = "変更結果を確認できませんでした。接続と表示名を確認してください。";
    } finally {
      if (session === current) busy(false);
    }
  };
}

// ---------- 発言者の名前 ----------
// メニューで選ぶ代わりに名前を打つ（夏目 12-25）。自分のキャラと名前が同じなら、そのキャラで発言する（ほかの人のキャラは選べない）。
// 全角と半角・前後の空白は同じとみなす。同じ名前が2体なら、候補から選んだほう、打っただけなら盤面で上のほう。
// 一致しなければキャラなしで、打った名前だけをログの発言者名にする（発言もダイスも。#123、夏目 12-29）。
// 端末には部屋・本人ごとにキャラのIDだけを保存し、最初の部屋データで一度だけ復元する（#113）。
let speakerPicked: { id: string; name: string } | null = null;
let speakerRestored = false;
let speakerActive = -1;
let speakerShown: SpeakerCandidate[] = [];
const speakerInput = () => byId<HTMLInputElement>("speaker");
const speakerList = () => byId<HTMLUListElement>("speaker-list");
function myCandidates(): SpeakerCandidate[] { return state ? speakerCandidates(state, viewer()) : []; }
/** いま発言するキャラ。null ならキャラなし。 */
function speakerId(): string | null { return resolveSpeaker(myCandidates(), speakerInput().value, speakerPicked?.id ?? null); }

function clearSpeakerDraft() {
  byId<HTMLTextAreaElement>("text").value = "";
  byId<HTMLInputElement>("palette-search").value = "";
  fitText();
  renderFoldLabel();
}

// キャラの名前と一致したときだけ保存し直し、欄を空にしたときだけ消す。打ちかけや1文字消して直すあいだは
// 前に保存した選択を残す（ぼんさんのレビュー #114）。
function saveSpeaker() {
  if (!speakerStorageKey) return;
  const id = speakerId();
  const empty = !speakerKey(speakerInput().value);
  if (!id && !empty) return;
  try {
    if (id) localStorage.setItem(speakerStorageKey, id);
    else localStorage.removeItem(speakerStorageKey);
  } catch { notify("発言者の選択を端末に保存できませんでした。"); }
}
/** 外れたキャラの記録を消す。別タブで既に選び直していた場合は、その記録を消さない。 */
function forgetSpeaker(id: string) {
  try {
    if (localStorage.getItem(speakerStorageKey) === id) localStorage.removeItem(speakerStorageKey);
  } catch { /* 保存先が使えなくても、この画面では本人に戻す */ }
}
function restoreSpeaker(candidates: SpeakerCandidate[]) {
  if (!speakerStorageKey || !canWrite(viewer())) return;
  let id: string | null = null;
  try { id = localStorage.getItem(speakerStorageKey); }
  catch { return; /* 端末保存が使えない場合は本人から始める */ }
  if (!id) return;
  const c = candidates.find(x => x.id === id);
  if (!c) {
    try { localStorage.removeItem(speakerStorageKey); } catch { /* この画面では本人から始める */ }
    return;
  }
  speakerInput().value = c.name;
  speakerPicked = { id: c.id, name: c.name };
}
// ---------- 送り先と書きかけを戻す（2027-01-01 閑決定・#143、夏目「選び直してもらう」） ----------
// 別の画面から戻ったとき・再読み込みしたときに、発言の送り先と書きかけを元に戻す。
// 置き場所はこのタブの中だけ（sessionStorage）。ほかのタブや端末には渡らず、退出・期限切れで消える（forgetSession）。
interface BoardDraft { owner: string; tab: string; tabName: string; text: string; speaker: { id: string | null; name: string } }
/** 書きかけの持ち主（部屋と本人）。違う人・違う部屋の書きかけは戻さない。 */
let draftOwner = "";
let draftRestored = false;
let draftSpeaker: BoardDraft["speaker"] | null = null;
/** 書きかけの送り先だったタブがもう見られないとき、選び直すまで「未選択」にする。 */
let unsetTab: { id: string; name: string } | null = null;

function saveDraft() {
  if (!draftOwner || !draftRestored || !speakerRestored) return;
  const text = byId<HTMLTextAreaElement>("text").value;
  const draft: BoardDraft = { owner: draftOwner, tab: unsetTab?.id ?? activeTab, tabName: unsetTab?.name ?? activeTabName, text,
    speaker: { id: speakerId(), name: speakerInput().value } };
  try { sessionStorage.setItem(BOARD_DRAFT_KEY, JSON.stringify(draft)); } catch { /* 残せなくても発言はできる */ }
}
/** 最初の部屋データで一度だけ。つなぎ直しでは、いま打っているものをそのまま使う。 */
function restoreDraft() {
  if (!state || !draftOwner || draftRestored) return;
  draftRestored = true;
  let draft: BoardDraft | null = null;
  try { draft = JSON.parse(sessionStorage.getItem(BOARD_DRAFT_KEY) ?? "null") as BoardDraft | null; } catch { /* 読めなければ空から始める */ }
  if (!draft || draft.owner !== draftOwner || typeof draft.text !== "string" || typeof draft.tab !== "string" || !canWrite(viewer())) return;
  const text = draft.text.trim() ? draft.text : "";
  if (chatTabsOn && draft.tab !== MAIN_TAB) {
    if (state.chatTabs.some((t) => t.id === draft.tab)) { activeTab = draft.tab; revealTab = true; }
    else if (text) unsetTab = { id: draft.tab, name: String(draft.tabName ?? "") };
  }
  if (!text) return;
  byId<HTMLTextAreaElement>("text").value = text;
  draftSpeaker = draft.speaker ?? null;
  fitText();
  renderFoldLabel();
}
/** 書きかけは、それを書いていた発言者に戻す。そのキャラで発言できなくなっていたら、本人の名前で送らないよう書きかけを消す。 */
function restoreDraftSpeaker(candidates: SpeakerCandidate[]) {
  const speaker = draftSpeaker;
  draftSpeaker = null;
  if (!speaker) return;
  const c = speaker.id ? candidates.find((x) => x.id === speaker.id) : undefined;
  if (c) { speakerInput().value = c.name; speakerPicked = { id: c.id, name: c.name }; return; }
  speakerPicked = null;
  if (!speaker.id) { speakerInput().value = String(speaker.name ?? ""); return; }
  speakerInput().value = "";
  clearSpeakerDraft();
  unsetTab = null;
  renderChatTabs();
  notify("選んでいたキャラで発言できなくなったため、本人に戻して発言欄を空にしました。");
}

/** 退出時に発言者の欄を空に戻す。 */
function resetSpeaker() {
  closeSpeakerIcons();
  speakerPicked = null;
  speakerRestored = false;
  speakerInput().value = "";
  speakerInput().placeholder = "";
  closeSpeakerList();
  const hint = byId("speaker-hint");
  hint.textContent = ""; hint.hidden = true;
}

function renderSpeakers() {
  if (!state || !session) return;
  const input = speakerInput();
  const candidates = myCandidates();
  if (!speakerRestored) { speakerRestored = true; restoreSpeaker(candidates); restoreDraftSpeaker(candidates); }
  // 選んでいたキャラの名前が変わったら、欄の名前もついていく。
  if (speakerPicked) {
    const c = candidates.find(x => x.id === speakerPicked!.id);
    if (!c && speakerKey(input.value) !== speakerKey(speakerPicked.name)) {
      // 別の名前を打っている途中なら、そのキャラでは発言していないので選びを外すだけ（打った名前と下書きは残す）。
      forgetSpeaker(speakerPicked.id);
      speakerPicked = null;
    } else if (!c) {
      // 選んでいたキャラが外れた・発言できなくなったら本人に戻す。キャラの下書きやダイス式を本人名義で送らないよう発言欄も空にする。
      // 別タブで既に選び直していた場合は、その記録を消さない。再投入や再公開で自動的に選び直さない。
      forgetSpeaker(speakerPicked.id);
      speakerPicked = null;
      input.value = "";
      clearSpeakerDraft();
      notify("選んでいたキャラで発言できなくなったため、本人に戻して発言欄を空にしました。");
    } else if (c.name !== speakerPicked.name) {
      if (speakerKey(input.value) === speakerKey(speakerPicked.name)) input.value = c.name;
      speakerPicked = { id: c.id, name: c.name };
    }
  }
  input.placeholder = `${session.identity.player.displayName}（キャラなし）`;
  if (!speakerList().hidden) renderSpeakerList();
  renderSpeakerIcon();
  renderSpeakerHint();
}

function renderSpeakerHint() {
  if (!session) return;
  const hint = byId("speaker-hint");
  const id = speakerId();
  const c = id ? myCandidates().find(x => x.id === id) : undefined;
  // 自分のキャラにない名前を打ったときは何も出さない。左のアイコンが変わらないので分かる（夏目 2027-01-02）。
  const text = c?.anonymous ? `ログでは「${ANONYMOUS_NAME}」で出ます。` : "";
  hint.textContent = text;
  hint.hidden = !text;
}

function renderSpeakerList() {
  const input = speakerInput();
  const list = speakerList();
  speakerShown = state ? matchSpeakers(myCandidates(), input.value) : [];
  if (!speakerShown.length) { closeSpeakerList(); return; }
  if (speakerActive >= speakerShown.length) speakerActive = speakerShown.length - 1;
  const current = speakerId();
  list.replaceChildren(...speakerShown.map((c, i) => {
    const character = state!.characters.find(x => x.id === c.id);
    const icon = h("span", { className: "bd-icon" });
    if (character) {
      const view = cardView(character, viewer(), libraryLookup);
      const color = colorOf(view.imageColor);
      if (color) icon.style.setProperty("--bd-color", color);
      icon.appendChild(art(view, firstLetter(c.name), "bd-icon-img"));
    }
    const option = h("li", { id: `speaker-opt-${i}`, className: "bd-speaker-opt", role: "option" },
      icon, h("span", { className: "bd-speaker-name", textContent: c.name }),
      c.anonymous ? h("span", { className: "bd-speaker-note", textContent: `ログでは${ANONYMOUS_NAME}` }) : null);
    option.setAttribute("aria-selected", String(i === speakerActive));
    if (c.id === current) option.dataset.current = "";
    // 押しても欄からフォーカスを外さない（外れると候補が閉じて選べない）。
    option.onmousedown = (event) => event.preventDefault();
    option.onclick = () => pickSpeaker(c);
    return option;
  }));
  list.hidden = false;
  input.setAttribute("aria-expanded", "true");
  if (speakerActive >= 0) {
    input.setAttribute("aria-activedescendant", `speaker-opt-${speakerActive}`);
    list.children[speakerActive]?.scrollIntoView?.({ block: "nearest" });
  } else input.removeAttribute("aria-activedescendant");
}

function closeSpeakerList() {
  speakerActive = -1;
  speakerList().hidden = true;
  speakerInput().setAttribute("aria-expanded", "false");
  speakerInput().removeAttribute("aria-activedescendant");
}

function speakerChanged() {
  palettePick = null;
  statusActive = -1;
  renderStatusList();
  saveSpeaker();
  saveDraft();
  renderSpeakerIcon();
  renderSpeakerHint();
  renderPalette();
}

// ---------- アイコンから発言者を切り替える（夏目 12-28） ----------
// 名前の欄の左のアイコンを押すと、本人（キャラなし）と自分が発言できるキャラのアイコンを並べる。押したキャラで発言する。
const speakerIcons = () => byId<HTMLDivElement>("speaker-icons");
function closeSpeakerIcons(focusButton = false) {
  const panel = speakerIcons();
  if (panel.hidden) return;
  panel.hidden = true;
  byId("speaker-icon").setAttribute("aria-expanded", "false");
  if (focusButton) byId<HTMLButtonElement>("speaker-icon").focus();
}
function speakerChoice(label: string, current: boolean, face: HTMLElement, color: string | null, choose: () => void): HTMLButtonElement {
  const b = h("button", { type: "button", className: "bd-icon bd-speaker-choice", ariaLabel: label, title: label });
  b.setAttribute("aria-pressed", String(current));
  if (color) b.style.setProperty("--bd-color", color);
  b.appendChild(face);
  b.onclick = () => { choose(); closeSpeakerIcons(); byId<HTMLTextAreaElement>("text").focus(); };
  return b;
}
function openSpeakerIcons() {
  if (!state || !session) return;
  closeSpeakerList();
  const current = speakerId();
  const self = session.identity.player.displayName;
  const choices = [speakerChoice(`${self}（キャラなし）`, current === null,
    art({ secretArt: false, portraitAssetId: null }, firstLetter(self), "bd-icon-img"), null, pickNoCharacter)];
  for (const c of myCandidates()) {
    const character = state.characters.find(x => x.id === c.id);
    const view = character ? cardView(character, viewer(), libraryLookup) : null;
    const label = c.anonymous ? `${c.name}（ログでは${ANONYMOUS_NAME}）` : c.name;
    choices.push(speakerChoice(label, c.id === current,
      art(view ?? { secretArt: false, portraitAssetId: null }, firstLetter(c.name), "bd-icon-img"),
      view ? colorOf(view.imageColor) : null, () => pickSpeaker(c, false)));
  }
  const panel = speakerIcons();
  panel.replaceChildren(...choices);
  panel.hidden = false;
  byId("speaker-icon").setAttribute("aria-expanded", "true");
  (panel.querySelector<HTMLButtonElement>("[aria-pressed=true]") ?? choices[0])?.focus();
}
function pickNoCharacter() {
  speakerInput().value = "";
  speakerPicked = null;
  closeSpeakerList();
  speakerChanged();
}
function setupSpeakerIcons() {
  const button = byId<HTMLButtonElement>("speaker-icon");
  button.onclick = () => (speakerIcons().hidden ? openSpeakerIcons() : closeSpeakerIcons());
  speakerIcons().onkeydown = (event) => {
    if (event.key === "Escape") { event.preventDefault(); closeSpeakerIcons(true); return; }
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
    const items = Array.from(speakerIcons().querySelectorAll<HTMLButtonElement>("button"));
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : (at + (event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
    event.preventDefault();
    items[next]?.focus();
  };
  document.addEventListener("pointerdown", (event) => {
    if (speakerIcons().hidden) return;
    const target = event.target as Node;
    if (speakerIcons().contains(target) || button.contains(target)) return;
    closeSpeakerIcons();
  });
}

function pickSpeaker(c: SpeakerCandidate, focusText = true) {
  speakerInput().value = c.name;
  speakerPicked = { id: c.id, name: c.name };
  closeSpeakerList();
  speakerChanged();
  if (focusText) byId<HTMLTextAreaElement>("text").focus();
}

function setupSpeaker() {
  const input = speakerInput();
  input.oninput = () => {
    // 打って一致したキャラを覚える（名前が変わったときに欄がついていくため）。一致しないあいだは前の選びを残す。
    const id = speakerId();
    const c = id ? myCandidates().find(x => x.id === id) : undefined;
    if (c) speakerPicked = { id: c.id, name: c.name };
    speakerActive = -1;
    renderSpeakerList();
    speakerChanged();
  };
  input.onfocus = () => renderSpeakerList();
  input.onclick = () => { if (speakerList().hidden) renderSpeakerList(); };
  input.onblur = () => closeSpeakerList();
  input.onkeydown = (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    const open = !speakerList().hidden;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) { renderSpeakerList(); if (speakerList().hidden) return; }
      const last = speakerShown.length - 1;
      speakerActive = event.key === "ArrowDown" ? Math.min(speakerActive + 1, last) : (speakerActive <= 0 ? last : speakerActive - 1);
      renderSpeakerList();
    } else if (event.key === "Enter") {
      // この欄の Enter では送らない。候補を選んでいれば決め、そうでなければ発言の欄へ移る。
      event.preventDefault();
      if (open && speakerActive >= 0 && speakerShown[speakerActive]) pickSpeaker(speakerShown[speakerActive]);
      else { closeSpeakerList(); byId<HTMLTextAreaElement>("text").focus(); }
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      closeSpeakerList();
    }
  };
}

// ---------- 発言 ----------
async function sendMessage(event: Event, instant?: string) {
  event.preventDefault();
  if (!session || !state || !connection) return;
  const input = byId<HTMLTextAreaElement>("text");
  if (unsetTab) { notify("送り先が未選択です。チャットのタブを選んでください。"); return; }
  if (byId<HTMLButtonElement>("send").disabled) return;
  palettePick = null;
  closeStatusList();
  const text = instant ?? input.value;
  if (!text.trim()) return;
  if (pendingTab || (activeTab !== MAIN_TAB && !state.chatTabs.some(t => t.id === activeTab))) {
    notify("送り先を確認できません。タブを選び直してください。");
    return;
  }
  // 開いていたタブが消えた・外れた直後は、1回目の送信をメインへ流さず止める（Issue #96「黙ってメイン宛てに落ちない」）。
  if (lostTabName !== null) {
    notify(`タブ${lostTabName ? `「${lostTabName}」` : ""}はもう見られません。メイン（全員）に送るときは、もう一度送ってください。`);
    lostTabName = null;
    renderChatTabs();
    return;
  }
  const prepared = prepareVariable(text, () => state!, viewer().role, activeTab === MAIN_TAB);
  const asked = prepared instanceof Promise;
  const from = session;
  const mutation = asked ? await prepared : prepared;
  if (mutation === false) return;
  // 確認を出しているあいだに退出した・つながりが切れた・見ているタブが変わったときは送らない。書いた行は残る。
  if (asked && (session !== from || !state || !connection || activeTab !== MAIN_TAB || input.value !== text || byId<HTMLButtonElement>("send").disabled)) {
    if (session === from) notify("送れませんでした。もう一度送ってください。");
    return;
  }
  if (typeof mutation === "string") { notify(mutation); return; }
  const boardCharacterId = speakerId();
  const named = mutation ? {} : speakerNameField(boardCharacterId, speakerInput().value);
  if ("error" in named) { notify(named.error); return; }
  const speaker = boardCharacterId ? findBoardCharacter(boardCharacterId) : undefined;
  const additional = speaker && !isHidden(speaker) ? speaker.statusSettings?.additionalStatuses ?? [] : [];
  const statusInput = isStatusCommand(text, additional);
  const target = statusInput ? speaker : undefined;
  if (statusInput) {
    if (activeTab !== MAIN_TAB) {
      notify("ステータス操作はメインで行ってください。公開キャラの変更は全員に表示されます。");
      return;
    }
    if (!target || !canEditValues(target, viewer())) {
      notify("ステータス操作の対象キャラクターが選択されていません。");
      return;
    }
    if (!parseStatusCommand(text, additional)) {
      notify(roomErrorMessage("INVALID_STATUS_COMMAND"));
      return;
    }
  }
  const dice = statusInput || mutation ? null : diceInput(text);
  if (dice && "error" in dice) { notify(dice.error); return; }
  if (instant && !dice) { notify("この式は振れません。"); return; }
  const origin = session;
  const tab = activeTab;
  const send = byId<HTMLButtonElement>("send");
  sending=true;
  updateSanDisabled();
  send.disabled = true;
  const field = tabField();
  const sentTabName = field.chatTabId ? activeTabName : "";
  try {
    if (mutation) {
      await connection.send(mutation);
    } else if (target && !isHidden(target)) {
      await connection.send({kind:"board-character:status-command",boardCharacterId:target.id,
        expectedBoardRevision:target.boardRevision,text});
    } else if (dice) {
      await connection.send({kind:"dice:roll",expression:dice.expression,boardCharacterId,...named,...field});
    } else {
      await connection.send({kind:"log:append",log:{id:crypto.randomUUID(),boardCharacterId,
        visibility:"everyone",visibleToPlayerIds:[],type:"chat",content:text,payload:{},...named,...field}});
    }
    if (!instant && input.value===text) input.value = "";
    fitText();
  } catch (error) {
    if (session !== origin) return;
    if (instant && !input.value && tab === activeTab && speakerId() === boardCharacterId) {
      input.value = instant;
      fitText();
    }
    // タブ宛てが FORBIDDEN のときは、キャラの権限ではなくタブの方（送る間に消えた・外れた）を知らせる。
    if (error instanceof RoomCommandError && error.code==="FORBIDDEN" && field.chatTabId && !state?.chatTabs.some(t=>t.id===field.chatTabId))
      notify(tabSendForbidden(sentTabName));
    else if (!(error instanceof RoomCommandError && error.code==="DICE_NOT_ROLLED"))
      notify(error instanceof RoomCommandError ? roomErrorMessage(error.code) : "送れませんでした。");
  } finally {
    sending=false;
    renderStatus();
    if (!instant && session === origin) input.focus();
  }
}

let noticeTimer: ReturnType<typeof setTimeout> | null = null;
let noticeCommandId: string | undefined;
function notify(text: string, commandId?: string) {
  const box = byId("notice");
  // Preserve the preceding restriction notice when the same roll fails.
  const append = commandId && commandId === noticeCommandId && !box.hidden;
  box.textContent = append ? [box.textContent, text].join(" ") : text;
  noticeCommandId = commandId;
  box.hidden = false;
  if (noticeTimer) clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { box.hidden = true; }, 6000);
}

// ---------- 連れてくる ----------
const bringing = new Set<string>();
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
  if (!rows.length) list.appendChild(h("li", { className: "bd-muted", textContent: library.length ? "条件に合うキャラがいません。" : "キャラクター管理画面にキャラがいません。" }));
  for (const row of rows) {
    const c = row.character;
    const name = `bring-${c.id}`;
    const presentation = row.canChoosePresentation && !row.onBoard
      ? h("fieldset", { className: "bd-presentation" },
        // 夏目 12-28: 説明の文はなくし、選択肢は「全体公開」「作成者のみ」（作成者のみ＝ほかの人には？？？で出す）。
        h("legend", { className: "ce-visually-hidden", textContent: "盤面での見せ方" }),
        h("label", {}, h("input", { type: "radio", name, value: "name-and-portrait", checked: true }), " " + PRESENTATION_LABELS["name-and-portrait"]),
        h("label", {}, h("input", { type: "radio", name, value: "anonymous" }), " " + PRESENTATION_LABELS.anonymous))
      : null;
    const otherLabel = otherRoomsLabel(row.otherRooms);
    const action = row.onBoard
      ? h("span", { className: "bd-muted", textContent: "盤面にいます" })
      : button("▶︎", () => {
        const picked = list.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`);
        // 結果が出るまで同じキャラをもう一度押せないようにする。済んでも失敗しても renderBring が作り直す。
        (action as HTMLButtonElement).disabled = true;
        void bring(c, row.canChoosePresentation ? (picked?.value as "name-and-portrait" | "anonymous" | undefined) ?? "name-and-portrait" : null);
      }, "ce-primary ce-small bd-bring-go");
    // ボタンは「▶︎」だけ（夏目 12-28）。読み上げとツールチップでは何をするボタンか分かるようにする。
    if (action instanceof HTMLButtonElement) { action.disabled = bringing.has(c.id); action.setAttribute("aria-label", `${c.name}を連れてくる`); action.title = "連れてくる"; }
    list.appendChild(h("li", { className: "bd-bring-row" },
      h("div", { className: "bd-bring-main" },
        h("b", { className: c.status === "dead" ? "ce-dead-name" : "", textContent: c.name }),
        h("span", { className: "bd-muted", textContent: [c.visibility === "creator" ? "作成者のみ公開" : c.visibility === "spoiler" ? "ネタバレ回避" : "", c.isDraft ? "作成中" : "", ...c.tags].filter(Boolean).join("・") }),
        otherLabel ? h("span", { className: "bd-other-rooms", textContent: otherLabel }) : null),
      presentation,
      action));
  }
}
async function bring(character: LibraryCharacter, presentation: "name-and-portrait" | "anonymous" | null) {
  const target = connection;
  if (!state || !target || bringing.has(character.id)) return;
  const roomId = state.roomId;
  bringing.add(character.id);
  const send = (p: typeof presentation) => target.send(upsertEvent(character, roomId, p, crypto.randomUUID()));
  // 初回と通常再投入の最大値はサーバーが upsert と同時に確定する（契約§13.7）。
  try {
    try {
      await send(presentation);
    } catch (error) {
      // 前に盤面へ出して外したキャラは、前の見せ方のまま戻る（見せ方の切り替えは 2-5 の専用操作）。
      if (connection !== target) return;
      if (!(error instanceof RoomCommandError && error.code === "SECRET_PRESENTATION_CONFLICT")) throw error;
      await send(null);
      notify(valueEvents
        ? "前に出したときの公開範囲設定のまま、盤面へ戻しました。アイコンを押して開く画面の「公開範囲設定」から変えられます。"
        : "前に出したときの公開範囲設定のまま、盤面へ戻しました。");
    }
  } catch (error) {
    if (connection !== target) return;
    if (error instanceof RoomCommandError && error.code === "CHARACTER_REVISION_CONFLICT") await loadLibrary();
    notify(error instanceof RoomCommandError ? roomErrorMessage(error.code) : "連れてこられませんでした。");
  } finally {
    if (connection === target) {
      bringing.delete(character.id);
      renderBring();
    }
  }
}

// ---------- 盤面から外す ----------
function confirmRemove(c: PresentedCharacter) {
  const view = cardView(c, viewer(), libraryLookup);
  if (!view.removable) return;
  const dialog = byId<HTMLDialogElement>("remove");
  byId("remove-name").textContent = view.name;
  const warning = removalWarning(c, libraryLookup);
  const box = byId("remove-warning");
  box.replaceChildren();
  box.hidden = !warning.length && !isHidden(c);
  if (isHidden(c)) box.appendChild(h("p", { textContent: "このキャラの作成者は、この部屋を抜けています。" }));
  if (warning.length) {
    box.appendChild(h("p", { textContent: "盤面の値がキャラクター管理画面と違います。外すと、盤面の値は消えます（キャラクター管理画面には入りません）。" }));
    box.appendChild(h("ul", {}, ...warning.map((line) => h("li", { textContent: line }))));
  }
  byId<HTMLButtonElement>("remove-ok").onclick = async () => {
    dialog.close();
    if (openCharId === c.id) closeCharacter();
    try {
      await connection?.send({ kind: "board-character:remove", boardCharacterId: c.id });
    } catch (error) {
      notify(error instanceof RoomCommandError ? roomErrorMessage(error.code) : "外せませんでした。");
      // 作成者が部屋に戻ったあとは外せない。古い盤面を見ていたので取り直す。
      if (error instanceof RoomCommandError && error.code === "FORBIDDEN") connection?.refreshSnapshot();
    }
  };
  dialog.showModal();
}

// ---------- 盤面の値（2-5） ----------
// 値は下書きに入れておき、「変える」で1回にまとめて送る。盤面の値だけが変わり、キャラ庫は変わらない（持ち帰るのは 2-2 の反映）。
/** 開いたときに選んでおく欄（押した帯のステータスの id）。 */
type CurrentKey = string;
interface Editing { id: string; base: BoardCharacter; draft: ValuesDraft; sending: boolean }
let editing: Editing | null = null;
/** 開いているキャラ。値を変えられない人のときは editing は null のまま。 */
let openCharId: string | null = null;
/** 画面を作ったときのキャラの版（見られるだけの画面を、変わったときだけ作り直すため）。 */
let shown = "";
const valuesDialog = () => byId<HTMLDialogElement>("values");
const findBoardCharacter = (id: string) => state?.characters.find((c) => c.id === id);

/**
 * PC で欄を選んでいるあいだだけ、マウスホイールで1ずつ増減する（キャラ庫の編集画面と同じ、夏目さんの指定）。
 * 選んでいない欄の上ではいつも通りスクロールする。
 */
function wheelStep(input: HTMLInputElement, step: (delta: 1 | -1) => void) {
  let pending = 0;
  input.addEventListener("blur", () => { pending = 0; });
  input.addEventListener("wheel", (event) => {
    const e = event as WheelEvent;
    const fine = typeof matchMedia !== "function" || matchMedia("(pointer: fine)").matches;
    if (document.activeElement !== input || !fine || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
    e.preventDefault();
    pending += e.deltaMode === 0 ? e.deltaY : e.deltaY * 40;
    if (Math.abs(pending) < 50) return;
    step(pending < 0 ? 1 : -1);
    pending = 0;
  }, { passive: false });
}

/** 数の欄の幅を、入っている桁数に合わせる（Issue #65。±1,000,000,000 まで入るので、決まった幅では長い数の端が隠れる）。 */
function fitNumber(input: HTMLInputElement) {
  input.style.setProperty("--bd-num-len", String((input.value || input.placeholder).length));
}

/** 数の欄（± のボタン付き）。空欄は nullable のとき「—」（値なし）、そうでなければ 0。 */
function numberField(label: string, get: () => number | null, set: (v: number | null) => void, opts: { nullable: boolean; steps: number[]; max?: number | null; kind?: string; current?: boolean; /** 名前を出さない（ステータスの欄では1行目に名前がある）。 */ hideLabel?: boolean }) {
  // 現在値（HP・MP・SAN）はマイナスも最大値超えも入れられる。所持品の数・装弾数・耐久は 0 以上。どちらも ±1,000,000,000 まで（13.2）。
  const step = opts.current ? stepCurrentValue : stepCount;
  const range = { min: opts.current ? -CURRENT_VALUE_LIMIT : 0, max: CURRENT_VALUE_LIMIT };
  const input = h("input", { type: "text", inputMode: "numeric", className: "ce-num bd-num", value: get() === null ? "" : String(get()) });
  input.setAttribute("aria-label", label);
  const error = h("span", { className: "bd-field-error", role: "alert" });
  fitNumber(input);
  const write = (v: number | null) => { set(v); input.value = v === null ? "" : String(v); fitNumber(input); input.removeAttribute("aria-invalid"); error.textContent = ""; updateValuesSummary(); };
  input.oninput = () => {
    fitNumber(input);
    const parsed = parseInteger(input.value, { nullable: opts.nullable, ...range });
    if (parsed.ok) { set(parsed.value); input.removeAttribute("aria-invalid"); error.textContent = ""; }
    else { input.setAttribute("aria-invalid", "true"); error.textContent = parsed.message; }
    updateValuesSummary();
  };
  wheelStep(input, (d) => write(step(get(), d)));
  const stepButton = (n: number) => {
    const b = h("button", { type: "button", className: "ce-small bd-step", textContent: n > 0 ? `+${n}` : `−${-n}`, ariaLabel: `${label}を${Math.abs(n)}${n > 0 ? "増やす" : "減らす"}` });
    b.onclick = () => write(step(get(), n));
    return b;
  };
  const minus = opts.steps.filter((n) => n < 0).sort((a, b) => a - b);
  const plus = opts.steps.filter((n) => n > 0).sort((a, b) => a - b);
  const row = h("div", { className: "bd-value-row", dataset: opts.kind ? { kind: opts.kind } : {} },
    opts.hideLabel ? null : h("span", { className: "bd-value-label", textContent: label }),
    h("div", { className: "bd-value-controls" },
      ...minus.map(stepButton), input, ...plus.map(stepButton),
      opts.max !== undefined ? h("span", { className: "bd-value-max", textContent: opts.max === null ? "" : `/ ${opts.max}` }) : null),
    error);
  return { row, input };
}

/**
 * 盤面のキャラの画面を開く。値を変えられる人には値の欄、見られるだけの人には今の値を出し、
 * 詳細（キャラ庫）・見せ方を変える・盤面から外すもこの画面にまとめる（夏目 12-18）。
 */
function openCharacter(id: string, focus?: CurrentKey, growth: string[] = []) {
  const c = findBoardCharacter(id);
  if (!c) return;
  openCharId = id;
  editing = !isHidden(c) && valueEvents && canEditValues(c, viewer()) ? { id, base: c, draft: draftOf(c), sending: false } : null;
  // 成長チェックの集計から開いたときは、集めた技能にチェックを入れた状態で開く（送るのは「変える」を押したとき）。
  if (editing) for (const skillId of growth) editing.draft.growth[skillId] = true;
  buildCharacter(c, focus, growth.length > 0);
  if (!valuesDialog().open) valuesDialog().showModal();
}

const shownKey = (c: PresentedCharacter) => isHidden(c) ? `hidden|${c.removable === true}` : `${c.boardRevision}|${c.secretPresentation}|${c.libraryVisibility}|${c.syncSummary?.libraryRevision}`;

/** 画面の見出し・操作・本文を作り直す。 */
function buildCharacter(c: PresentedCharacter, focus?: CurrentKey, openGrowth = false) {
  shown = shownKey(c);
  buildCharacterHead(c);
  const editable = !!editing;
  byId("values-intro").hidden = !editable;
  byId("values-summary").hidden = !editable;
  byId("values-actions").hidden = !editable;
  byId("values-stale").hidden = true;
  if (editable) buildValues(focus, openGrowth);
  else buildReadOnly(c);
}

/** 見出し（名前）と、詳細・見せ方・盤面から外すの操作。 */
function buildCharacterHead(c: PresentedCharacter) {
  const view = cardView(c, viewer(), libraryLookup);
  const name = byId("values-name");
  name.textContent = view.name;
  name.classList.toggle("ce-dead-name", view.dead);
  const note = byId("values-note");
  note.textContent = view.note ?? "";
  note.hidden = !view.note;
  // 詳細はキャラの名前の右に置く（夏目 12-18）。
  const detail = byId<HTMLAnchorElement>("values-detail");
  detail.hidden = !(view.libraryCharacterId && !view.secretArt);
  if (!detail.hidden) detail.href = roomHref("characters.html", {}, `#/c/${view.libraryCharacterId}`);
  // 編集できない参加者には配信された原文だけを表示。送信用の秘匿記号を補わない。
  const paletteEditable = Boolean(canEditPalette(c, viewer()));
  const lines = !isHidden(c) && c.secretPresentation === "name-and-portrait" &&
    c.libraryVisibility !== "creator" && !paletteEditable ? c.additionalPalette ?? [] : [];
  byId("values-palette").hidden = !lines.length;
  byId("values-palette-lines").replaceChildren(...lines.map(({name,expression}) =>
    h("li", {}, name ? h("strong", {textContent:name}) : null, h("code", {textContent:expression}))));
  const menu = byId("values-menu");
  menu.replaceChildren();
  if (valueEvents && !isHidden(c) && canSwitchPresentation(c, viewer())) menu.appendChild(button("公開範囲設定", () => openPresentation(c.id), "ce-small"));
  // キャラの画面からも追加パレットを編集できる（DICE_PROCESSING_SPEC §5.1「編集画面」）。観戦者も自分が作ったキャラなら開ける。
  if (paletteEditable) menu.appendChild(button("追加チャットパレット", () => openCharacterPalette(c.id), "ce-small"));
  if (valueEvents && canEditValues(c,viewer()) && (c.libraryVisibility !== "spoiler" || c.creatorPlayerId === viewer().playerId)) {
    const sync = button("キャラクター管理画面へ反映…", () => {
      if (!connection || !canStartSync() || !session || !valuesDialog().open ||
          openCharId !== c.id || !sync.isConnected || !canEditValues(c, viewer())) return;
      const target = connection;
      manualSync.open({
        connection: target, character:c, direction:"to-library",
        current: () => {
          const latest = findBoardCharacter(c.id);
          return session && latest && canEditValues(latest,viewer()) && (latest.libraryVisibility !== "spoiler" || latest.creatorPlayerId === viewer().playerId) ? latest : undefined;
        },
        notify: message => { if (connection === target) notify(message); },
        forbidden: () => {
          if (connection !== target) return;
          closeCharacter();
          notify("このキャラは反映できません。");
          target.refreshSnapshot();
        },
        saved: direction => {
          if (connection !== target) return;
          closeCharacter();
          if (direction === "to-library") void loadLibrary();
          notify(direction === "to-library" ? "キャラクター管理画面へ反映しました。" : "盤面へ反映しました。");
        },
      });
    }, "ce-small sync-open");
    menu.appendChild(sync);
    const badge = syncBadge(c);
    if (badge) menu.appendChild(badge);
    menu.appendChild(h("span",{className:"bd-muted sync-save-first",hidden:true}));
  }
  if (view.removable) {
    // 「盤面から外す」は、PCでもスマホでもほかのボタンと札の下の行に置く（夏目 12-31「いつも下の行で」）。
    if (menu.childElementCount) menu.appendChild(h("span", { className: "bd-menu-break" }));
    menu.appendChild(button("盤面から外す", () => confirmRemove(c), "ce-small"));
  }
  menu.hidden = !menu.childElementCount;
}

/** 値を変えられない人（観戦者、ほかの人のキャラ）には、今の値を見せるだけにする。 */
function buildReadOnly(c: PresentedCharacter) {
  const view = cardView(c, viewer(), libraryLookup);
  const body = byId("values-body");
  body.replaceChildren();
  if (isHidden(c) || !view.values) {
    body.appendChild(h("p", { className: "bd-muted", textContent: "ステータスは作成者だけが見られます。" }));
    return;
  }
  const list = h("dl", { className: "bd-readonly" });
  // 帯に出していない追加ステータスも、ここでは全部見せる。
  for (const v of allStatuses(c)) {
    list.appendChild(h("dt", { textContent: v.label }));
    list.appendChild(h("dd", { className: isLow(v) ? "bd-low" : "", textContent: statusText(v) }));
  }
  list.appendChild(h("dt", { textContent: "状態" }));
  list.appendChild(h("dd", { textContent: STATUS_LABELS[c.snapshot.status] }));
  body.appendChild(h("section", { className: "bd-values-section" }, h("h3", { textContent: "今の値" }), list));
}

function buildValues(focus?: CurrentKey, openGrowth = false) {
  if (!editing) return;
  const { base: c, draft } = editing;
  const body = byId("values-body");
  body.replaceChildren();

  // ステータス（HP・MP・SAN と追加ステータス。現在値・最大値・帯に出すか・並び）
  const statusSection = h("section", { className: "bd-values-section bd-status-edit" });
  body.appendChild(statusSection);
  const inputs = buildStatusEditor(statusSection);

  // 状態
  const status = h("select", { id: "values-status" }, ...(Object.keys(STATUS_LABELS) as CharacterStatus[])
    .map((key) => h("option", { value: key, textContent: STATUS_LABELS[key], selected: key === draft.status })));
  status.onchange = () => { editing!.draft.status = status.value as CharacterStatus; updateValuesSummary(); };
  body.appendChild(h("section", { className: "bd-values-section" },
    h("h3", {}, h("label", { htmlFor: "values-status", textContent: "状態" })), status));

  // 技能の成長チェック
  const skillCount = (c.snapshot.skills ?? []).length;
  if (skillCount) {
    const search = h("input", { type: "search", placeholder: "技能を探す", ariaLabel: "技能を探す" });
    const onlyValued = h("input", { type: "checkbox", checked: true });
    const list = h("ul", { className: "bd-growth" });
    const summary = h("summary", {});
    const renderGrowth = () => {
      const rows = growthRows(c, editing!.draft, search.value, onlyValued.checked);
      list.replaceChildren(...rows.map((row) => {
        const box = h("input", { type: "checkbox", checked: row.checked });
        box.onchange = () => { editing!.draft.growth[row.id] = box.checked; updateValuesSummary(); updateGrowthSummary(); };
        return h("li", {}, h("label", {}, box, h("span", { textContent: row.label }), h("span", { className: "bd-growth-value", textContent: String(row.value) })));
      }));
      if (!rows.length) list.appendChild(h("li", { className: "bd-muted", textContent: "合う技能がありません。" }));
    };
    const updateGrowthSummary = () => {
      const checked = Object.values(editing!.draft.growth).filter(Boolean).length;
      summary.textContent = `技能の成長チェック（${checked}件）`;
    };
    search.oninput = renderGrowth;
    onlyValued.onchange = renderGrowth;
    updateGrowthSummary();
    renderGrowth();
    body.appendChild(h("details", { className: "bd-values-section bd-values-more", open: openGrowth }, summary,
      h("div", { className: "bd-growth-tools" }, search, h("label", { className: "bd-check" }, onlyValued, " 技能値のある技能だけ")),
      list));
  }

  // 所持品と武器
  const items = c.snapshot.inventory ?? [];
  const weapons = c.snapshot.weapons ?? [];
  if (items.length || weapons.length) {
    const box = h("div", { className: "bd-items" });
    for (const item of items) {
      box.appendChild(numberField(item.name || "所持品", () => editing!.draft.quantity[item.id] ?? 0, (v) => { editing!.draft.quantity[item.id] = v ?? 0; }, { nullable: false, steps: [-1, 1] }).row);
    }
    for (const weapon of weapons) {
      const name = weapon.name || "武器";
      if (weapon.ammunition?.max !== null || weapon.ammunition?.current !== null) {
        box.appendChild(numberField(`${name}の装弾数`, () => editing!.draft.ammunition[weapon.id] ?? null, (v) => { editing!.draft.ammunition[weapon.id] = v; }, { nullable: true, steps: [-1, 1], max: weapon.ammunition?.max ?? null }).row);
      }
      if (weapon.durability?.max !== null || weapon.durability?.current !== null) {
        box.appendChild(numberField(`${name}の耐久`, () => editing!.draft.durability[weapon.id] ?? null, (v) => { editing!.draft.durability[weapon.id] = v; }, { nullable: true, steps: [-1, 1], max: weapon.durability?.max ?? null }).row);
      }
    }
    if (box.childElementCount) {
      body.appendChild(h("details", { className: "bd-values-section bd-values-more" },
        h("summary", { textContent: `所持品と武器（${items.length + weapons.length}件）` }), box));
    }
  }

  // チャットに残すか
  const logBox = byId<HTMLInputElement>("values-log");
  const loggable = canLogValues(c);
  logBox.disabled = !loggable;
  logBox.checked = loggable;
  byId("values-log-note").textContent = loggable
    ? "今の値と状態の変化を、このキャラの発言として残します。"
    : c.secretPresentation === "anonymous"
      ? "？？？で出しているので、値はチャットに残しません。"
      : "作成者のみ公開のキャラなので、値はチャットに残しません。";
  updateValuesSummary();
  if (focus) inputs.get(focus)?.focus();
}

/**
 * STATES WINDOW のステータスの欄（Issue #65、API_CONTRACT_M2 13.7）。
 * 帯に出すものを出す順に並べ、出さないものはその後ろ。HP・MP・SAN は最大値を盤面だけで変えられ、追加ステータスは5件まで足せる。
 * 足す・消す・出す・並べ替えると欄を作り直す。数や名前を打っているあいだは作り直さない（打っている欄が消えないように）。
 * 返すのは「押した帯のステータス → 現在値の欄」（開いたときにそこを選ぶため）。
 */
function buildStatusEditor(section: HTMLElement): Map<string, HTMLInputElement> {
  const inputs = new Map<string, HTMLInputElement>();
  const { base: c, draft } = editing!;
  const library = libraryMaxes(c);
  const variables = state ? Object.values(state.variables) : [];
  const rebuild = () => {
    const keep = section.querySelector<HTMLElement>(":focus")?.dataset.focusKey;
    section.replaceChildren();
    const next = buildStatusEditor(section);
    if (keep) section.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(keep)}"]`)?.focus();
    void next;
    updateValuesSummary();
  };
  const lockDisplay = hasNewExtras(draft);
  const lockAdd = displayEdited(c, draft);
  section.appendChild(h("div", { className: "bd-status-head" },
    h("h3", { textContent: "ステータス" }),
    h("span", { className: "bd-muted", textContent: `帯に出すもの ${draft.displayed.length} / ${MAX_DISPLAYED_STATUSES}` })));

  const labelChecks: (() => void)[] = [];
  for (const row of statusRows(draft)) {
    const box = h("div", { className: "bd-status-row" + (row.displayed ? "" : " bd-status-hidden"), dataset: { key: row.key } });
    // 1行目: 並べ替え・名前・帯に出す・消す
    const head = h("div", { className: "bd-status-row-head" });
    if (row.displayed) {
      const at = draft.displayed.indexOf(row.key);
      const up = button("↑", () => { moveDisplayed(editing!.draft, row.key, -1); rebuild(); }, "ce-small bd-move");
      const down = button("↓", () => { moveDisplayed(editing!.draft, row.key, 1); rebuild(); }, "ce-small bd-move");
      up.setAttribute("aria-label", `${row.label}を帯の上へ`); down.setAttribute("aria-label", `${row.label}を帯の下へ`);
      up.dataset.focusKey = `${row.key}:up`; down.dataset.focusKey = `${row.key}:down`;
      up.disabled = lockDisplay || at === 0; down.disabled = lockDisplay || at === draft.displayed.length - 1;
      head.appendChild(up); head.appendChild(down);
    }
    if (row.builtin) {
      head.appendChild(h("span", { className: "bd-value-label", textContent: row.label }));
    } else {
      const extra = draft.extras.find((e) => e.key === row.key)!;
      const name = h("input", { type: "text", className: "bd-status-name", value: extra.label, maxLength: 40 });
      name.setAttribute("aria-label", "ステータスの名前");
      name.dataset.focusKey = `${row.key}:name`;
      const error = h("span", { className: "bd-field-error", role: "alert" });
      const warn = h("span", { className: "bd-field-warn" });
      const check = () => {
        const problem = extraLabelProblem(editing!.draft, row.key);
        if (problem) name.setAttribute("aria-invalid", "true"); else name.removeAttribute("aria-invalid");
        error.textContent = problem ?? "";
        warn.textContent = problem ? "" : extraLabelWarning(extra.label, variables) ?? "";
      };
      labelChecks.push(check);
      name.oninput = () => { extra.label = name.value; for (const f of labelChecks) f(); updateValuesSummary(); };
      head.appendChild(name);
      box.dataset.extra = "";
      queueMicrotask(check);
      box.appendChild(error); box.appendChild(warn);
    }
    const shownBox = h("input", { type: "checkbox", checked: row.displayed });
    shownBox.dataset.focusKey = `${row.key}:shown`;
    shownBox.disabled = lockDisplay || (!row.displayed && draft.displayed.length >= MAX_DISPLAYED_STATUSES);
    shownBox.onchange = () => { toggleDisplayed(editing!.draft, row.key, shownBox.checked); rebuild(); };
    head.appendChild(h("label", { className: "bd-check bd-status-shown" }, shownBox, " 帯に出す"));
    if (!row.builtin) {
      const remove = button("消す", () => { removeExtra(editing!.draft, row.key); rebuild(); }, "ce-small ce-danger");
      remove.setAttribute("aria-label", `${row.label}を消す`);
      head.appendChild(remove);
    }
    box.insertBefore(head, box.firstChild);

    // 2行目: 現在値と最大値
    if (row.builtin && isBuiltinStatus(row.key)) {
      const key = row.key;
      const field = numberField(row.label, () => editing!.draft[key], (v) => { editing!.draft[key] = v; },
        { nullable: true, steps: [-5, -1, 1, 5], current: true, kind: row.label, hideLabel: true });
      inputs.set(key, field.input);
      field.input.dataset.focusKey = `${key}:current`;
      box.appendChild(field.row);
      box.appendChild(builtinMaxField(key, row.label, library[key], rebuild));
    } else {
      const extra = draft.extras.find((e) => e.key === row.key)!;
      const field = numberField(row.label, () => extra.current, (v) => { extra.current = v ?? 0; },
        { nullable: false, steps: [-5, -1, 1, 5], current: true, hideLabel: true });
      if (extra.id) inputs.set(extra.id, field.input);
      field.input.dataset.focusKey = `${row.key}:current`;
      box.appendChild(field.row);
      box.appendChild(extraMaxField(extra, rebuild));
    }
    section.appendChild(box);
  }
  if (lockDisplay) section.appendChild(h("p", { className: "bd-muted bd-status-note", textContent: "足したステータスを「変える」で保存してから、帯の表示と並びを変えられます。" }));

  // 足す
  const name = h("input", { type: "text", placeholder: "足すステータスの名前（例: 耐久）", maxLength: 40 });
  name.setAttribute("aria-label", "足すステータスの名前");
  name.dataset.focusKey = "add:name";
  const add = button("ステータスを足す", () => {
    const problem = newExtraProblem(editing!.draft, name.value);
    if (problem) { addError.textContent = problem; return; }
    addExtra(editing!.draft, name.value);
    rebuild();
  }, "ce-small");
  add.dataset.focusKey = "add:button";
  const addError = h("span", { className: "bd-field-error", role: "alert" });
  name.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); add.click(); } };
  name.oninput = () => { addError.textContent = ""; };
  const full = draft.extras.length >= MAX_ADDITIONAL_STATUSES;
  add.disabled = full || lockAdd; name.disabled = full || lockAdd;
  const addNote = full ? `追加ステータスは${MAX_ADDITIONAL_STATUSES}件までです。`
    : lockAdd ? "帯の表示と並びの変更を「変える」で保存してから足せます。"
      : draft.displayed.length >= MAX_DISPLAYED_STATUSES ? `帯には${MAX_DISPLAYED_STATUSES}件まで出せるので、いま足すと帯には出ません。` : `あと${MAX_ADDITIONAL_STATUSES - draft.extras.length}件足せます。`;
  section.appendChild(h("div", { className: "bd-status-add" }, name, add, h("span", { className: "bd-muted", textContent: addNote }), addError));
  return inputs;
}

/** HP・MP・SAN の最大値の欄。空にするか、キャラクター管理画面と同じ値にすると、盤面だけの最大値をやめる（null を送る）。 */
function builtinMaxField(key: "hp" | "mp" | "san", label: string, library: number | null, rebuild: () => void): HTMLElement {
  const draft = editing!.draft;
  const shown = draft.maxOverrides[key] ?? library;
  const input = h("input", { type: "text", inputMode: "numeric", className: "ce-num bd-num", value: shown === null ? "" : String(shown), placeholder: library === null ? "なし" : String(library) });
  fitNumber(input);
  input.setAttribute("aria-label", `${label}の最大値`);
  input.dataset.focusKey = `${key}:max`;
  const error = h("span", { className: "bd-field-error", role: "alert" });
  const note = h("span", { className: "bd-max-note" });
  const back = button("戻す", () => { editing!.draft.maxOverrides[key] = null; rebuild(); }, "ce-small");
  back.setAttribute("aria-label", `${label}の最大値を元の値に戻す`);
  // 元の値（キャラクター管理画面の最大値）と「戻す」は、盤面だけの最大値にしている行だけに出す（夏目 2027-01-01）。
  const show = () => {
    const changed = editing!.draft.maxOverrides[key] !== null;
    note.textContent = library === null ? "元の値 なし" : `元の値 ${library}`;
    note.hidden = back.hidden = !changed;
  };
  input.oninput = () => {
    fitNumber(input);
    const parsed = parseInteger(input.value, { nullable: true, min: 1, max: CURRENT_VALUE_LIMIT });
    if (!parsed.ok) { input.setAttribute("aria-invalid", "true"); error.textContent = parsed.message; updateValuesSummary(); return; }
    input.removeAttribute("aria-invalid"); error.textContent = "";
    editing!.draft.maxOverrides[key] = parsed.value === null || parsed.value === library ? null : parsed.value;
    show();
    updateValuesSummary();
  };
  show();
  return h("div", { className: "bd-max-row" }, h("span", { className: "bd-max-slash", textContent: "最大値" }), input, note, back, error);
}

/** 追加ステータスの最大値の欄。「最大値なし」なら帯を出さず数字だけ。 */
function extraMaxField(extra: ValuesDraft["extras"][number], rebuild: () => void): HTMLElement {
  if (extra.max === null) {
    const on = button("最大値をつける", () => { extra.max = Math.max(1, extra.current); rebuild(); }, "ce-small");
    on.dataset.focusKey = `${extra.key}:max`;
    return h("div", { className: "bd-max-row" }, h("span", { className: "bd-max-slash", textContent: "最大値なし" }), on);
  }
  const input = h("input", { type: "text", inputMode: "numeric", className: "ce-num bd-num", value: String(extra.max) });
  fitNumber(input);
  input.setAttribute("aria-label", `${extra.label.trim() || "ステータス"}の最大値`);
  input.dataset.focusKey = `${extra.key}:max`;
  const error = h("span", { className: "bd-field-error", role: "alert" });
  input.oninput = () => {
    fitNumber(input);
    const parsed = parseInteger(input.value, { nullable: false, min: 1, max: CURRENT_VALUE_LIMIT });
    if (!parsed.ok || parsed.value === null) { input.setAttribute("aria-invalid", "true"); error.textContent = parsed.ok ? "1以上を入れてください。" : parsed.message; updateValuesSummary(); return; }
    input.removeAttribute("aria-invalid"); error.textContent = "";
    extra.max = parsed.value;
    updateValuesSummary();
  };
  const off = button("最大値なしにする", () => { extra.max = null; rebuild(); }, "ce-small");
  off.dataset.focusKey = `${extra.key}:max`;
  return h("div", { className: "bd-max-row" }, h("span", { className: "bd-max-slash", textContent: "最大値" }), input, off, error);
}

function canStartSync(dirty = !!editing && !!diffValues(editing.base, editing.draft).changes.length,
                      invalid = !!valuesDialog().querySelector("[aria-invalid=true]")) {
  return !!editing && !editing.sending && status === "open" && byId("values-stale").hidden && !invalid && !dirty;
}

/** 変える値の一覧と「変える」ボタン。 */
function updateValuesSummary() {
  if (!editing) return;
  const invalid = !!valuesDialog().querySelector("[aria-invalid=true]");
  const { changes } = diffValues(editing.base, editing.draft);
  const sync = valuesDialog().querySelector<HTMLButtonElement>(".sync-open");
  if (sync) {
    sync.disabled = !canStartSync(!!changes.length, invalid);
    const hint = valuesDialog().querySelector<HTMLElement>(".sync-save-first")!;
    hint.hidden = !invalid && !changes.length;
    hint.textContent = invalid ? "入力に誤りがあります。赤い欄を直してください。" : "先に「変える」で盤面の変更を確定してください。";
  }
  const logBox = byId<HTMLInputElement>("values-log");
  const logOn = logBox.checked && !logBox.disabled;
  const list = byId("values-changes");
  list.replaceChildren(...changes.map((change) => h("li", {},
    h("span", { textContent: change.label }),
    h("span", { className: "bd-change-value", textContent: `${change.before} → ${change.after}` }),
    change.delta ? h("span", { className: "bd-change-delta", dataset: { sign: change.delta > 0 ? "plus" : "minus" }, textContent: `（${change.delta > 0 ? "+" : ""}${change.delta}）` } ) : null,
    change.quiet && logOn ? h("span", { className: "bd-change-quiet", textContent: "チャットには残りません" }) : null)));
  if (!changes.length) list.appendChild(h("li", { className: "bd-muted", textContent: "まだ何も変えていません。" }));
  const ok = byId<HTMLButtonElement>("values-ok");
  ok.disabled = editing.sending || invalid || !changes.length || status !== "open";
  ok.textContent = editing.sending ? "変えています…" : "変える";
}

/** 盤面が変わったとき（ほかの人の操作も）。開いているキャラが外されたら閉じ、ほかの人が値を変えたら知らせる。 */
function refreshValues() {
  if (!openCharId || !valuesDialog().open) return;
  const latest = findBoardCharacter(openCharId);
  if (!latest) {
    closeCharacter();
    notify("そのキャラは盤面から外れました。");
    return;
  }
  const nowEditable = !isHidden(latest) && valueEvents && canEditValues(latest, viewer());
  if (!editing) {
    if (nowEditable) openCharacter(latest.id);
    else if (shownKey(latest) !== shown) buildCharacter(latest);
    return;
  }
  if (!nowEditable) {
    editing = null;
    buildCharacter(latest);
    notify("このキャラの値は変えられなくなりました。");
    return;
  }
  if (latest.libraryVisibility === "spoiler" && editing.base.libraryVisibility !== "spoiler" &&
      latest.creatorPlayerId !== viewer().playerId) {
    openCharacter(latest.id);
    return;
  }
  // 自分の送った変更が届いたときは閉じる処理（saveValues）に任せる。
  if (editing.sending || shownKey(latest) === shown) { updateValuesSummary(); return; }
  if (!diffValues(editing.base, editing.draft).changes.length && !valuesDialog().querySelector("[aria-invalid=true]")) {
    // まだ何も変えていなければ、知らせずに今の値で開き直す（自分で見せ方を切り替えたときも）。
    editing = { id: latest.id, base: latest, draft: draftOf(latest), sending: false };
    buildCharacter(latest);
    return;
  }
  shown = shownKey(latest);
  buildCharacterHead(latest);
  byId("values-stale").hidden = latest.boardRevision === editing.base.boardRevision;
  updateValuesSummary();
}

function closeCharacter() {
  openCharId = null;
  editing = null;
  byId("values-palette-lines").replaceChildren();
  if (valuesDialog().open) valuesDialog().close();
}

async function saveValues() {
  if (!editing || !connection || editing.sending) return;
  const { base, draft } = editing;
  // チャットへのログはサーバーが値の変更と同じ処理で書く（秘匿キャラでは書かない）。画面はチェックの状態だけ送る。
  const logValues = byId<HTMLInputElement>("values-log").checked;
  // ステータス（現在値・最大値・追加ステータス・帯）は update-statuses 1つで一度に当たる（13.7）。
  // 状態・成長チェック・所持品・武器も一緒に変えたときだけ、2つ目に update-values を送る。
  const events = saveEvents(base, draft, logValues);
  if (!events.length) return;
  editing.sending = true;
  updateValuesSummary();
  let sent = 0;
  try {
    for (const event of events) { await connection.send(event); sent += 1; }
  } catch (error) {
    if (sent > 0) {
      // 1つ目（ステータス）は変わった。2つ目だけ止まったので、開き直してもらう。
      closeCharacter();
      const reason = (error instanceof RoomCommandError ? roomErrorMessage(error.code) : "もう一度お試しください。").replace(/。$/, "");
      notify(`ステータスは変えました。状態・成長チェック・所持品と武器は変えられませんでした（${reason}）。開き直して、もう一度変えてください。`);
      return;
    }
    if (editing) editing.sending = false;
    if (error instanceof RoomCommandError && error.code === "BOARD_REVISION_CONFLICT") byId("values-stale").hidden = false;
    notify(error instanceof RoomCommandError ? roomErrorMessage(error.code) : "値を変えられませんでした。");
    updateValuesSummary();
    return;
  }
  closeCharacter();
}

// ---------- 見せ方の切り替え（2-5、作成者だけ） ----------
let switching: { id: string; sending: boolean } | null = null;
const presentationDialog = () => byId<HTMLDialogElement>("presentation");
type Presentation = BoardCharacter["secretPresentation"];
const pickedPresentation = () =>
  (presentationDialog().querySelector<HTMLInputElement>("input[name=presentation]:checked")?.value ?? null) as Presentation | null;

function openPresentation(id: string) {
  const c = findBoardCharacter(id);
  if (!c || !canSwitchPresentation(c, viewer())) return;
  switching = { id, sending: false };
  byId("presentation-name").textContent = cardView(c, viewer(), libraryLookup).name;
  byId("presentation-now").textContent = `今の公開範囲: ${PRESENTATION_LABELS[c.secretPresentation]}`;
  for (const input of Array.from(presentationDialog().querySelectorAll<HTMLInputElement>("input[name=presentation]"))) {
    input.checked = input.value === c.secretPresentation;
    input.onchange = updatePresentation;
  }
  updatePresentation();
  presentationDialog().showModal();
}
function updatePresentation() {
  const c = switching && findBoardCharacter(switching.id);
  if (!c || isHidden(c)) return;
  const to = pickedPresentation() ?? c.secretPresentation;
  const notes = presentationNotes(c, to);
  const box = byId("presentation-notes");
  box.replaceChildren(...notes.map((text) => h("li", { textContent: text })));
  box.hidden = !notes.length;
  const ok = byId<HTMLButtonElement>("presentation-ok");
  ok.disabled = !notes.length || switching!.sending || status !== "open";
  // ほかの画面の保存ボタンと同じ「変更を保存」。今の設定のままなら押せない（夏目 12-28）。
  ok.textContent = switching!.sending ? "保存しています…" : "変更を保存";
}
function refreshPresentation() {
  if (!switching || !presentationDialog().open) return;
  const c = findBoardCharacter(switching.id);
  if (!c || !canSwitchPresentation(c, viewer())) { presentationDialog().close(); switching = null; return; }
  byId("presentation-now").textContent = `今の公開範囲: ${PRESENTATION_LABELS[c.secretPresentation]}`;
  updatePresentation();
}
async function savePresentation() {
  const c = switching && findBoardCharacter(switching.id);
  const to = pickedPresentation();
  if (!c || isHidden(c) || !connection || !to || to === c.secretPresentation || switching!.sending) return;
  switching!.sending = true;
  updatePresentation();
  try {
    await connection.send(presentationEvent(c, to));
    presentationDialog().close();
    switching = null;
  } catch (error) {
    if (switching) switching.sending = false;
    notify(error instanceof RoomCommandError ? roomErrorMessage(error.code) : "公開範囲設定を変えられませんでした。");
    updatePresentation();
  }
}

// ---------- 成長チェック（チャットを遡って成功した技能を集める） ----------
const growthDialog = () => byId<HTMLDialogElement>("growth");
function growthExcludedText(): string {
  try { return localStorage.getItem(GROWTH_EXCLUDED_KEY) ?? DEFAULT_GROWTH_EXCLUDED; } catch { return DEFAULT_GROWTH_EXCLUDED; }
}
function openGrowth() {
  byId<HTMLTextAreaElement>("growth-excluded").value = growthExcludedText();
  renderGrowth();
  if (!growthDialog().open) growthDialog().showModal();
}
function renderGrowth() {
  const box = byId("growth-result");
  box.replaceChildren();
  if (!state) return;
  const groups = collectGrowth(state.logs, parseExcluded(byId<HTMLTextAreaElement>("growth-excluded").value));
  if (!groups.length) { box.appendChild(h("p", { className: "bd-muted", textContent: "成功した技能判定はまだありません。" })); return; }
  for (const group of groups) {
    const character = group.boardCharacterId ? state.characters.find((c) => c.id === group.boardCharacterId) : undefined;
    const section = h("section", { className: "bd-growth-group" });
    const color = character ? colorOf(cardView(character, viewer(), libraryLookup).imageColor) : null;
    if (color) section.style.setProperty("--bd-color", color);
    section.appendChild(h("h3", { textContent: group.name }));
    section.appendChild(h("ul", { className: "bd-growth-skills" }, ...group.skills.map((skill) =>
      h("li", {}, skill.name, skill.count > 1 ? h("small", { textContent: `×${skill.count}` }) : null))));
    // 値を変えられるキャラなら、集めた技能を盤面の成長チェックにつけられる（値の画面を、チェックを入れた状態で開く）。
    if (valueEvents && character && canEditValues(character, viewer())) {
      const { ids, unmatched } = matchGrowthSkills(character, group.skills.map((skill) => skill.name));
      if (unmatched.length) section.appendChild(h("p", { className: "bd-growth-unmatched", textContent: `キャラの技能に無いもの: ${unmatched.join("、")}` }));
      const checked = new Set((character.snapshot.skills ?? []).filter((skill) => skill.growthChecked).map((skill) => skill.id));
      const fresh = ids.filter((id) => !checked.has(id));
      if (fresh.length) {
        section.appendChild(button(`盤面の成長チェックにつける（${fresh.length}件）`, () => { growthDialog().close(); openCharacter(character.id, undefined, fresh); }, "ce-small bd-growth-apply"));
      } else if (ids.length) {
        section.appendChild(h("p", { className: "bd-growth-unmatched", textContent: "どれも盤面の成長チェックがついています。" }));
      }
    }
    box.appendChild(section);
  }
}

// ---------- 発言欄 ----------
/** ダイスのボタンの右上に、発言欄の式で振る個数を出す。 */
function updateDiceCounts() {
  const counts = shortcutDieCounts(byId<HTMLTextAreaElement>("text").value);
  for (const key of Array.from(byId("dice-keys").querySelectorAll<HTMLButtonElement>("button[data-sides]"))) {
    const sides = Number(key.dataset.sides);
    const n = counts.get(sides) ?? 0;
    const badge = key.querySelector<HTMLElement>(".bd-dice-count")!;
    badge.textContent = n ? String(n) : "";
    key.setAttribute("aria-label", `${sides}面ダイスを1つ足す${n ? `（いま${n}個）` : ""}`);
  }
}

// ---------- チャットパレット ----------
// 夏目 12-19「キャラクターが持っている技能を参照し、チャットパレットで入力できるようにして」（ココフォリアのチャットパレットが手本）。
// 同じ行を続けて選んだときだけ送信する。行の本文だけでは重複行を区別できない。
let palettePick: { id:string; character:string; tab:string; command:string; revision:number } | null = null;
let pasteDialog: HTMLDialogElement | undefined;
// 書きかけがあれば消さずに、式のうしろへコメントとして残す（insertPaletteLine）。
const paletteOpen = () => !byId("palette").hidden;
function setPalette(open: boolean) {
  byId("palette").hidden = !open;
  byId("palette-open").setAttribute("aria-expanded", String(open));
  if (open) { renderPalette(); byId<HTMLInputElement>("palette-search").focus(); }
  else { palettePick = null; paletteView = null; byId("palette-list").replaceChildren(); }
}
let paletteView: { character?: BoardCharacter; query: string } | null = null;
const favoriteCache = new Map<string, Set<string>>();
function favorites(key: string, player: string, character: string) {
  const cached = favoriteCache.get(key);
  if (cached) return cached;
  let raw = null;
  try { raw = localStorage.getItem(key); } catch { /* この画面でだけ覚える */ }
  const stars = readFavorites(raw);
  // 部屋ごとに覚えていたころの★を、このキャラの★として引きつぐ。
  try {
    const old = legacyFavorites(Object.keys(localStorage), k => localStorage.getItem(k), player, character);
    if (old.legacy.length) {
      for (const id of old.stars) stars.add(id);
      if (stars.size) localStorage.setItem(key, JSON.stringify([...stars]));
      for (const k of old.legacy) localStorage.removeItem(k);
    }
  } catch { /* 読めなければ今の★だけ使う */ }
  favoriteCache.set(key, stars);
  return stars;
}

function updateSanDisabled() {
  const disabled = sending || !!pendingTab || unsetTab !== null || status !== "open" || !session || !canWrite(viewer());
  byId<HTMLButtonElement>("roll-san").disabled = disabled;
}

function clearSanButton() {
  const button = byId<HTMLButtonElement>("roll-san");
  button.hidden = true;
  button.title = "";
  button.textContent = SAN_CHECK_LABEL;
  button.onclick = null;
  button.removeAttribute("aria-label");
}

function renderPalette() {
  if (!state || !session) return;
  const id = speakerId();
  const found = id ? state.characters.find(x => x.id === id) : undefined;
  const c = found && !isHidden(found) ? found : undefined;
  const secret = !!c && (c.libraryVisibility === "creator" || c.secretPresentation === "anonymous");
  if (palettePick && (palettePick.character !== id || palettePick.revision !== c?.boardRevision)) palettePick = null;
  if (pasteDialog?.open && pasteDialog.dataset.character !== c?.id) pasteDialog.close();
  byId("palette-paste").hidden = !c || c.creatorPlayerId !== viewer().playerId;
  const currentSan = c?.snapshot.derived.san.current ?? null;
  const command = canWrite(viewer()) ? sanCheck(currentSan, secret) : null;
  if (currentSan !== null && command) {
    const roll = byId<HTMLButtonElement>("roll-san");
    roll.hidden = false;
    const onlyDice = currentSan <= 0;
    // 名前は秘匿でも同じ（Issue #107）。秘匿かどうかは送ったあとの公開ボタンで分かる。式の S は変えない。
    roll.textContent = sanCheckLabel(currentSan);
    roll.title = `すぐ振る${secret ? "（秘匿）" : ""} · ${command}`;
    roll.setAttribute("aria-label", `正気度判定を${secret ? "秘匿で" : ""}すぐ振る${onlyDice ? "・出目のみ" : ""}（SAN ${currentSan}）`);
    roll.onclick = event => {
      if (speakerId() === id) void sendMessage(event, command);
    };
    updateSanDisabled();
  } else clearSanButton();

  const list = byId("palette-list");
  if (!paletteOpen()) return;
  const query = byId<HTMLInputElement>("palette-search").value;
  // 新着ログや接続人数の変化で、操作中の行とフォーカスを失わないようにする。
  if (paletteView && paletteView.character === c && paletteView.query === query) return;
  const scroll = paletteView?.character?.id === id && paletteView.query === query ? list.scrollTop : 0;
  paletteView = { character: c, query };
  const key = c ? favoriteKey(viewer().playerId, c.libraryCharacterId) : "";
  const stars = c ? favorites(key, viewer().playerId, c.libraryCharacterId) : new Set<string>();
  if (c && migrateExtraStars(stars, c)) {
    try {
      if (stars.size) localStorage.setItem(key, JSON.stringify([...stars]));
      else localStorage.removeItem(key);
    } catch { /* 読み替えはこの画面の間だけ */ }
  }
  const lines = c ? favoritesFirst([...chatPalette(c.snapshot, secret), ...additionalPaletteLines(c)], stars) : [];
  list.replaceChildren();
  const filtered = filterPalette(lines, query);
  const empty = byId("palette-empty");
  empty.hidden = filtered.length > 0;
  empty.textContent = c ? "当てはまる行はありません。" : "発言者にキャラを選ぶと、そのキャラのパレットが出ます。";
  let previousStarred = false;
  for (const line of filtered) {
    const row = h("button", { type: "button", className: "bd-palette-line", title: line.command },
      h("b", { textContent: line.label }), h("span", { textContent: line.target }));
    row.onclick = () => { if (c && row.isConnected) usePaletteLine(line, c); };
    const starred = stars.has(line.id);
    const star = h("button", { type: "button", className: "bd-star", textContent: starred ? "★" : "☆",
      title: starred ? "よく使うから外す" : "よく使うに追加" });
    star.setAttribute("aria-pressed", String(starred));
    star.setAttribute("aria-label", line.label + "をよく使う");
    star.dataset.id = line.id;
    star.onclick = () => {
      if (starred) stars.delete(line.id); else stars.add(line.id);
      try {
        if (stars.size) localStorage.setItem(key, JSON.stringify([...stars]));
        else localStorage.removeItem(key);
      } catch { notify("★はこの画面を開いている間だけ有効です。"); }
      paletteView = null;
      renderPalette();
      Array.from(list.querySelectorAll<HTMLButtonElement>(".bd-star")).find(b => b.dataset.id === line.id)?.focus();
    };
    const item = h("li", {}, row, star);
    // ★の行のあと、ほかの行との境目に少し太い線を引く。
    if (!starred && previousStarred) item.className = "bd-palette-rest";
    previousStarred = starred;
    list.appendChild(item);
  }
  list.scrollTop = scroll;
}
function usePaletteLine(line: PaletteLine, c: BoardCharacter) {
  if (sending || !session || !canWrite(viewer()) || speakerId() !== c.id || findBoardCharacter(c.id) !== c) return;
  const input = byId<HTMLTextAreaElement>("text");
  const previous = palettePick;
  palettePick = null;
  const untouched = previous && previous.character === c.id && previous.tab === activeTab &&
    previous.revision === c.boardRevision && input.value === previous.command;
  if (untouched && previous.id === line.id && previous.command === line.command) {
    byId<HTMLFormElement>("composer").requestSubmit();
    return;
  }
  if (untouched || !input.value.trim() || input.value === line.command) {
    input.value = line.command;
  } else if (line.id.startsWith("extra:")) {
    notify("書きかけの発言があります。送信するか、入力欄を空にしてください。");
    input.focus();
    return;
  } else {
    input.value = insertPaletteLine(input.value, line.command);
  }
  fitText();
  renderFoldLabel();
  if (input.value === line.command) {
    palettePick = {id:line.id, character:c.id, command:line.command, tab:activeTab, revision:c.boardRevision};
  }
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}
/** キャラの画面から開いた追加パレットの編集。発言者とは関係なく開くので、パレットの貼り付けとは別に持つ。 */
let characterPalette: HTMLDialogElement | undefined;
function openCharacterPalette(id: string) {
  const c = findBoardCharacter(id);
  if (!session || !connection || !c || !canEditPalette(c, viewer())) return;
  characterPalette?.close();
  const dialog = openPalettePaste(c, connection);
  dialog.dataset.character = c.id;
  characterPalette = dialog;
  dialog.addEventListener("close", () => { if (characterPalette === dialog) characterPalette = undefined; }, {once:true});
}
/** 駒が外れた・編集できなくなったら閉じる。 */
function refreshCharacterPalette() {
  if (!characterPalette?.open) return;
  const c = findBoardCharacter(characterPalette.dataset.character ?? "");
  if (c && canEditPalette(c, viewer())) return;
  characterPalette.close();
  notify("この追加チャットパレットはもう編集できません。");
}
function setupPalette() {
  byId("palette-paste").onclick = () => {
    const id = speakerId();
    const c = id && findBoardCharacter(id);
    if (!session || !connection || !c || isHidden(c) || c.creatorPlayerId !== viewer().playerId) return;
    palettePick = null;
    pasteDialog = openPalettePaste(c, connection);
    pasteDialog.dataset.character = c.id;
    pasteDialog.addEventListener("close", event => {
      if (pasteDialog === event.target) pasteDialog = undefined;
    }, {once:true});
  };
  byId("palette-open").onclick = () => setPalette(!paletteOpen());
  byId("palette-close").onclick = () => { setPalette(false); byId("palette-open").focus(); };
  const search = byId<HTMLInputElement>("palette-search");
  search.oninput = renderPalette;
  // 絞り込み欄で Enter を押すと、いちばん上の行を発言欄に入れる。
  search.onkeydown = (event) => {
    if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (event.repeat) return;
    byId("palette-list").querySelector<HTMLButtonElement>(".bd-palette-line")?.click();
  };
  // 同じキャラを別の部屋（別のタブ）でも開いているとき、★の付け外しをこちらにも映す。
  window.addEventListener("storage", (event) => {
    if (event.key !== null && !event.key.startsWith("trpgtools.board.favorites.")) return;
    if (event.key === null) favoriteCache.clear(); else favoriteCache.delete(event.key);
    paletteView = null;
    renderPalette();
  });
  byId("palette").onkeydown = (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    setPalette(false);
    byId("palette-open").focus();
  };
}

/** 入力に合わせて発言欄の高さを伸ばす（上限は CSS の max-height）。 */
function fitText() {
  palettePick = null;
  const input = byId<HTMLTextAreaElement>("text");
  input.style.height = "";
  if (input.scrollHeight > input.clientHeight) input.style.height = `${input.scrollHeight + 2}px`;
  updateDiceCounts();
  saveDraft();
}
// ---------- 「:」を打ったときのステータス候補（#127・#134） ----------
// 発言欄が「:」で始まる1行のとき、発言者のステータス名を候補に出す。メインタブで自分のキャラのときだけ（関数の中で決める）。
// 選ぶと欄全体を「:HP」に置きかえる。続きの「+」「-」「=」は自分で打つ（送らない）。日本語の変換中は出さない。
let statusShown: { command: string; label: string; value: string }[] = [];
let statusActive = -1;
let textComposing = false;
const statusList = () => byId<HTMLUListElement>("status-list");
function statusCandidates() {
  const input = byId<HTMLTextAreaElement>("text");
  if (!state || !session || textComposing) return [];
  const id = speakerId();
  const speaker = id ? findBoardCharacter(id) : undefined;
  const commands = statusCommandCandidates(input.value, speaker, viewer(), activeTab === MAIN_TAB);
  // 打ち終えた1件だけなら、出しても選ぶものがないので出さない。
  if (!speaker || !commands.length || (commands.length === 1 && commands[0] === input.value.trim())) return [];
  const values = new Map((isHidden(speaker) ? [] : allStatuses(speaker)).map(v => [v.label, v]));
  return commands.map(command => {
    const v = values.get(command.slice(1));
    const value = !v || v.current == null ? "" : v.max == null ? String(v.current) : `${v.current}/${v.max}`;
    return { command, label: command.slice(1), value };
  });
}
function renderStatusList() {
  const input = byId<HTMLTextAreaElement>("text");
  const list = statusList();
  statusShown = document.activeElement === input ? statusCandidates() : [];
  if (!statusShown.length) { closeStatusList(); return; }
  if (statusActive >= statusShown.length) statusActive = statusShown.length - 1;
  list.replaceChildren(...statusShown.map((c, i) => {
    const option = h("li", { id: `status-opt-${i}`, className: "bd-speaker-opt bd-status-opt", role: "option" },
      h("span", { className: "bd-speaker-name", textContent: c.command }),
      c.value ? h("span", { className: "bd-speaker-note", textContent: c.value }) : null);
    option.setAttribute("aria-selected", String(i === statusActive));
    // 押しても欄からフォーカスを外さない（外れると候補が閉じて選べない）。
    option.onmousedown = (event) => event.preventDefault();
    option.onclick = () => pickStatus(c.command);
    return option;
  }));
  list.hidden = false;
  if (statusActive >= 0) {
    input.setAttribute("aria-activedescendant", `status-opt-${statusActive}`);
    list.children[statusActive]?.scrollIntoView?.({ block: "nearest" });
  } else input.removeAttribute("aria-activedescendant");
}
function closeStatusList() {
  statusActive = -1;
  statusShown = [];
  const list = document.getElementById("status-list");
  if (list) list.hidden = true;
  document.getElementById("text")?.removeAttribute("aria-activedescendant");
}
function pickStatus(command: string) {
  const input = byId<HTMLTextAreaElement>("text");
  input.value = command;
  closeStatusList();
  fitText();
  renderFoldLabel();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}
/** 候補が出ているときのキー。扱ったら true（送信や改行はしない）。 */
function statusListKey(event: KeyboardEvent): boolean {
  if (statusList().hidden || !statusShown.length) return false;
  const last = statusShown.length - 1;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    statusActive = event.key === "ArrowDown" ? (statusActive >= last ? 0 : statusActive + 1) : (statusActive <= 0 ? last : statusActive - 1);
    renderStatusList();
    return true;
  }
  // 候補が出ているあいだの Enter は送らずに選ぶ。どれも選んでいなければ一番上。Tab は選んでいるときだけ。
  if ((event.key === "Enter" && !event.shiftKey) || (event.key === "Tab" && !event.shiftKey && statusActive >= 0)) {
    pickStatus(statusShown[Math.max(statusActive, 0)].command);
    return true;
  }
  if (event.key === "Escape") { closeStatusList(); return true; }
  return false;
}

function setupComposer() {
  const input = byId<HTMLTextAreaElement>("text");
  // Enter で送信、Shift+Enter で改行。日本語の変換中の Enter は送らない。
  input.onkeydown = (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (statusListKey(event)) { event.preventDefault(); event.stopPropagation(); return; }
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    byId<HTMLFormElement>("composer").requestSubmit();
  };
  input.oninput = () => { fitText(); statusActive = -1; renderStatusList(); };
  input.addEventListener("compositionstart", () => { textComposing = true; closeStatusList(); });
  input.addEventListener("compositionend", () => { textComposing = false; renderStatusList(); });
  input.addEventListener("focus", () => renderStatusList());
  input.addEventListener("blur", () => closeStatusList());
  // ダイスのボタン: 押すたびに個数を足す（1d3+2d6 のように混ぜられる。閑要望 2026-12-15）。
  // 振る個数をボタンの右上に小さく出す（夏目 12-18）。発言欄の先頭のダイス式から数えるので、手で書き換えても合う。
  byId("dice-keys").replaceChildren(...SHORTCUT_SIDES.map((sides) => {
    const key = h("button", { type: "button", className: "bd-dice-key", ariaLabel: `${sides}面ダイスを1つ足す` }, h("span", { className: "bd-dice-count" }));
    // ボタンの絵は Figma の COMMANDS を参考にした多面体の線画（夏目 12-18）。
    key.insertBefore(diceIcon(sides), key.firstChild);
    key.dataset.sides = String(sides);
    key.onclick = () => { input.value = addShortcutDie(input.value, sides); fitText(); input.focus(); };
    return key;
  }));
  updateDiceCounts();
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
    const percent = zoomPercent(view.scale);
    byId("zoom-reset").textContent = percent;
    const range = byId<HTMLInputElement>("zoom-range");
    if (document.activeElement !== range || !sliding) range.value = String(scaleToSlider(view.scale));
    range.setAttribute("aria-valuetext", percent);
  };
  let sliding = false;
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
  // スライダーは盤面の真ん中を中心に拡大・縮小する（＋・－ボタンと同じ）。動かしている間は値を書き戻さない。
  const zoomRange = byId<HTMLInputElement>("zoom-range");
  zoomRange.addEventListener("input", () => {
    if (!view) return;
    sliding = true;
    apply(zoomAt(view, sliderToScale(Number(zoomRange.value)) / view.scale, center()));
    sliding = false;
  });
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
/** ダイアログの枠の外を押したら閉じる。枠の中から押し始めて外で離したとき（文字を選ぶときなど）は閉じない。 */
function closeOnBackdrop(dialog: HTMLDialogElement, canClose = () => true) {
  const outside = (e: MouseEvent) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let downOutside = false;
  dialog.addEventListener("pointerdown", (e) => { downOutside = e.target === dialog && outside(e); });
  dialog.addEventListener("click", (e) => {
    if (downOutside && e.target === dialog && outside(e) && canClose()) dialog.close();
    downOutside = false;
  });
}

/** 盤面の立ち絵の表示・非表示（夏目 12-18: 切り替えられるように。ボタンに今の状態を出す）。 */
function setPortraits(show: boolean) {
  byId("portraits").hidden = !show;
  if (!show) closeHeightMenu(false);
  const toggle = byId("portraits-toggle");
  toggle.setAttribute("aria-pressed", String(show));
  // 絵だけのボタン（ダイスの音と同じ仕様、夏目 12-22）。読み上げは aria-label と押した状態、マウスを載せると今の状態が出る。
  toggle.title = show ? "立ち絵: 表示（押すと隠す）" : "立ち絵: 非表示（押すと出す）";
  toggle.replaceChildren(portraitIcon(show));
  try { localStorage.setItem(PORTRAITS_KEY, show ? "show" : "hide"); } catch { /* 覚えられなくても切り替えはする */ }
}

// ---------- ダイスの例（夏目 12-22） ----------
function setupDiceExamples() {
  const dialog = byId<HTMLDialogElement>("dice-examples");
  byId("dice-examples-list").replaceChildren(...DICE_EXAMPLES.map((group) =>
    h("section", { className: "bd-dice-examples-group" }, h("h3", { textContent: group.title }),
      h("ul", {}, ...group.items.map((item) => {
        const use = h("button", { type: "button", className: "bd-dice-example" },
          h("code", { textContent: item.command }), item.note ? h("span", { textContent: item.note }) : null);
        use.setAttribute("aria-label", item.note ? `${item.command} を発言欄に入れる（${item.note}）` : `${item.command} を発言欄に入れる`);
        use.onclick = () => {
          const input = byId<HTMLTextAreaElement>("text");
          // 打ちかけの文は消さない。ダイスは文の頭で読むので、コマンドを頭に入れ、打ちかけの文はうしろに残す。
          const typed = input.value.trim();
          input.value = typed ? `${item.command} ${typed}` : item.command;
          fitText();
          updateDiceCounts();
          renderFoldLabel();
          dialog.close();
          input.focus();
        };
        return h("li", {}, use);
      })))));
  byId("dice-examples-open").onclick = () => dialog.showModal();
  byId("dice-examples-close").onclick = () => dialog.close();
  closeOnBackdrop(dialog);
}

// ---------- チャットのタブ（夏目 12-22） ----------
/** 送る発言・ダイスに付けるタブ。メインのときは何も付けない（今のサーバーと同じ形）。 */
const tabField = (): { chatTabId?: string } =>
  chatTabsOn && activeTab !== MAIN_TAB && state?.chatTabs.some((t) => t.id === activeTab) ? { chatTabId: activeTab } : {};
function renderChatTabs() {
  const bar = byId("chat-tabs");
  bar.hidden = !chatTabsOn || !state;
  if (!chatTabsOn || !state || !session) { byId("chat-tab-viewers").hidden = true; byId("composer-target").hidden = true; return; }
  const tabs = state.chatTabs;
  if (pendingTab && tabs.some((t) => t.id === pendingTab)) { activeTab = pendingTab; pendingTab = null; pendingTabName = ""; lostTabName = null; unsetTab = null; revealTab = true; }
  if (activeTab !== MAIN_TAB && !tabs.some((t) => t.id === activeTab)) {
    // 消えた・見られなくなったタブ。送り先が黙って全員に変わらないよう知らせる（自分で消したときは知らせない）。
    if (byId<HTMLTextAreaElement>("text").value.trim()) {
      // 限定タブ宛ての書きかけがメインへ流れないよう、選び直すまで送れなくする（夏目 2027-01-01「選び直してもらう」）。
      unsetTab = { id: activeTab, name: activeTabName };
      lostTabName = null;
      if (activeTab !== deletingTab) notify(`タブ${activeTabName ? `「${activeTabName}」` : ""}が見られなくなりました。書きかけは残してあります。送り先を選び直してください。`);
    } else if (activeTab !== deletingTab) {
      notify(`開いていたタブ${activeTabName ? `「${activeTabName}」` : ""}が見られなくなったので、送り先をメイン（全員）に戻しました。`);
      lostTabName = activeTabName;
    }
    activeTab = MAIN_TAB;
  }
  if (palettePick && palettePick.tab !== activeTab) palettePick = null;
  // 変えている途中のタブが（ほかの画面で）消えたら、ダイアログを閉じて知らせる。自分で消しているときは閉じる処理に任せる。
  const tabDialog = byId<HTMLDialogElement>("chat-tab-create");
  if (tabDialog.open && editingTab && editingTab !== deletingTab && !tabs.some((t) => t.id === editingTab)) {
    tabDialog.close();
    notify("変えていたタブはもうないので、画面を閉じました。");
  }
  const ids = [MAIN_TAB, ...tabs.map((t) => t.id)];
  if (chatVisible()) seenByTab[activeTab] = logsInTab(state.logs, activeTab).length;
  for (const id of ids) seenByTab[id] ??= logsInTab(state.logs, id).length; // 初めて見るタブは今までの発言を読んだことにする
  const unread = unreadByTab(state.logs, seenByTab, ids);
  const me = session.identity.player.id;
  const hadFocus = bar.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.tabId ?? "add" : null;
  const tabButton = (id: string, name: string, title: string) => {
    const b = h("button", { type: "button", role: "tab", className: "bd-chat-tab", title },
      h("span", { className: "bd-chat-tab-name", textContent: name }),
      unread[id] ? h("span", { className: "bd-chat-tab-unread", textContent: String(unread[id]) }) : null);
    b.setAttribute("aria-selected", String(!unsetTab && id === activeTab));
    b.dataset.tabId = id;
    if (unread[id]) b.setAttribute("aria-label", `${name}（新しい発言 ${unread[id]} 件）`);
    b.onclick = () => { activeTab = id; lostTabName = null; unsetTab = null; renderStatusList(); renderLog(); const list = byId("log"); list.scrollTop = list.scrollHeight; };
    return b;
  };
  const add = button("＋", openChatTabCreate, "bd-chat-tab-add");
  add.setAttribute("aria-label", "チャットのタブを作る");
  add.title = tabs.length >= MAX_CHAT_TABS ? `タブは${MAX_CHAT_TABS}個までです` : "チャットのタブを作る";
  add.disabled = tabs.length >= MAX_CHAT_TABS || !canWrite(viewer());
  bar.replaceChildren(tabButton(MAIN_TAB, "メイン", "全員が見られるタブ"),
    ...tabs.map((t) => tabButton(t.id, t.name, `参加者: ${viewerNames(t, state!.participants, me).join("、")}`)),
    h("span", { className: "bd-chat-tab-add-dock" }, add));
  if (revealTab) { revealTab = false; bar.querySelector("[aria-selected=true]")?.scrollIntoView?.({ block: "nearest", inline: "nearest" }); }
  // 描き直してもフォーカスを同じタブ（または＋）に戻す。
  if (hadFocus) (hadFocus === "add" ? add : Array.from(bar.querySelectorAll<HTMLElement>("[data-tab-id]")).find((el) => el.dataset.tabId === hadFocus))?.focus({ preventScroll: true });
  const current = tabs.find((t) => t.id === activeTab);
  activeTabName = current?.name ?? "";
  byId("chat-tab-info").hidden = !current;
  byId("chat-tab-viewers").textContent = current ? `参加者: ${viewerNames(current, state.participants, me).join("、")}` : "";
  // タブを変える・消すのは作った人だけ（canManageTab、夏目 12-23）。
  const editButton = byId<HTMLButtonElement>("chat-tab-edit");
  editButton.hidden = !current || !canManageTab(current, me) || !canWrite(viewer());
  editButton.onclick = () => { if (current) openChatTabDialog(current); };
  // 送り先はメインのときも出しておく（どこへ届くか、いつも分かるように。Issue #96）。
  // メインのときの「（全員）」は省く（夏目 12-24「(全員)は省略して」）。
  const target = byId("composer-target");
  target.hidden = false;
  target.dataset.main = String(!current);
  const preparing = pendingTabName ? `（新しいタブ「${pendingTabName}」を準備しています）` : "";
  const lost = lostTabName !== null ? `（タブ${lostTabName ? `「${lostTabName}」` : ""}は見られなくなりました）` : "";
  target.dataset.note = String(!!(unsetTab || (!current && (preparing || lost)))); // 知らせの文が付くときは、スマホでも自分の行に出す
  target.dataset.lost = String(!current && (lostTabName !== null || unsetTab !== null));
  target.textContent = unsetTab ? "送り先: 未選択（チャットのタブを選んでください）" : current ? `送り先: ${current.name}` : `送り先: メイン${preparing || lost}`;
  renderSendable();
  saveDraft();
}
/** 次に描くとき、開いているタブが見える位置まで横に送る。 */
let revealTab = false;
/** 開いていたタブが消えた・外れたときのタブ名（次の送信を1回止める）。なければ null。 */
let lostTabName: string | null = null;
/** 変えているタブ（作るときは null）。 */
let editingTab: string | null = null;
const openChatTabCreate = () => openChatTabDialog(null);
const participantLabel = (p: BoardState["participants"][number]) => p.displayName + (p.role === "kp" ? "（KP）" : "");
function refreshParticipantLabels() {
  if (!state || !byId<HTMLDialogElement>("chat-tab-create").open) return;
  const names = new Map(state.participants.map(p => [p.id, participantLabel(p)]));
  byId("chat-tab-people").querySelectorAll<HTMLInputElement>("input").forEach(box => {
    const label = box.nextElementSibling;
    if (label && names.has(box.value)) label.textContent = names.get(box.value)!;
  });
}
function openChatTabDialog(tab: ChatTab | null) {
  if (!state || !session) return;
  const me = session.identity.player.id;
  editingTab = tab?.id ?? null;
  const picked = tab ? new Set(tab.viewerPlayerIds.filter((id) => id !== me)) : defaultViewers(state.participants, me);
  byId("bd-chat-tab-title").textContent = tab ? "チャットのタブを変える" : "チャットのタブを作る";
  byId("chat-tab-ok").textContent = tab ? "変える" : "作る";
  byId("chat-tab-delete").hidden = !tab;
  resetDeleteConfirm();
  byId<HTMLInputElement>("chat-tab-name").value = tab?.name ?? "";
  showTabNameError(null);
  showTabError(null);
  const people = selectableViewers(state.participants, me);
  byId("chat-tab-people").replaceChildren(...(people.length ? people.map((p) => {
    const box = h("input", { type: "checkbox", value: p.id, checked: picked.has(p.id) });
    return h("li", {}, h("label", { className: "bd-check" }, box, h("span", { textContent: participantLabel(p) })));
  }) : [h("li", { className: "bd-muted", textContent: "ほかの参加者はまだいません。" })]));
  byId<HTMLDialogElement>("chat-tab-create").showModal();
  byId("chat-tab-name").focus();
}
/** ダイアログの中に出す失敗の文（盤面の知らせはダイアログの後ろに隠れるので、ここに出す）。 */
function showTabError(text: string | null) {
  const error = byId("chat-tab-error");
  error.hidden = !text;
  error.textContent = text ?? "";
}
function showTabNameError(text: string | null) {
  const error = byId("chat-tab-name-error");
  error.hidden = !text;
  error.textContent = text ?? "";
  const input = byId<HTMLInputElement>("chat-tab-name");
  if (text) input.setAttribute("aria-invalid", "true"); else input.removeAttribute("aria-invalid");
}
async function createChatTab(event: Event) {
  event.preventDefault();
  if (!state || !session || !connection) return;
  const name = byId<HTMLInputElement>("chat-tab-name").value;
  showTabError(null);
  showTabNameError(null);
  const problem = tabNameInputProblem(name, state.chatTabs, editingTab ?? undefined);
  if (problem) { showTabNameError(problem); byId("chat-tab-name").focus(); return; }
  const picked = Array.from(byId("chat-tab-people").querySelectorAll<HTMLInputElement>("input:checked")).map((b) => b.value);
  const ok = byId<HTMLButtonElement>("chat-tab-ok");
  ok.disabled = true;
  const viewerPlayerIds = tabViewerIds(session.identity.player.id, picked);
  try {
    if (editingTab) {
      await connection.send({ kind: "chat-tab:update", tab: { id: editingTab, name: name.trim(), viewerPlayerIds } });
      byId<HTMLDialogElement>("chat-tab-create").close();
      renderLog();
      return;
    }
    const id = crypto.randomUUID();
    await connection.send({ kind: "chat-tab:create", tab: { id, name: name.trim(), viewerPlayerIds } });
    pendingTab = id;
    pendingTabName = name.trim();
    byId<HTMLDialogElement>("chat-tab-create").close();
    renderLog();
  } catch (error) {
    const action = editingTab ? "update" : "create";
    showTabError(error instanceof RoomCommandError ? tabErrorMessage(error.code, action) ?? roomErrorMessage(error.code)
      : editingTab ? "タブを変えられませんでした。もう一度お試しください。" : "タブを作れませんでした。もう一度お試しください。");
  } finally {
    ok.disabled = false;
  }
}
/** 消すボタンは2回押しで消す（1回目は確認の文を出す）。 */
let deleteArmed = false;
/** 自分で消しているタブ（消えても「見られなくなった」と知らせない）。 */
let deletingTab: string | null = null;
function resetDeleteConfirm() {
  deleteArmed = false;
  byId("chat-tab-delete-note").hidden = true;
  byId("chat-tab-delete").textContent = "このタブを消す";
}
async function deleteChatTab() {
  if (!editingTab || !connection) return;
  if (!deleteArmed) {
    deleteArmed = true;
    byId("chat-tab-delete-note").hidden = false;
    byId("chat-tab-delete").textContent = "本当に消す";
    return;
  }
  const button = byId<HTMLButtonElement>("chat-tab-delete");
  button.disabled = true;
  deletingTab = editingTab;
  try {
    await connection.send({ kind: "chat-tab:delete", tabId: editingTab });
    byId<HTMLDialogElement>("chat-tab-create").close();
    renderLog();
  } catch (error) {
    showTabError(error instanceof RoomCommandError ? tabErrorMessage(error.code, "delete") ?? roomErrorMessage(error.code) : "タブを消せませんでした。もう一度お試しください。");
  } finally {
    button.disabled = false;
    deletingTab = null;
    resetDeleteConfirm();
  }
}
function setupChatTabs() {
  byId<HTMLFormElement>("chat-tab-form").onsubmit = (e) => void createChatTab(e);
  byId("chat-tab-delete").onclick = () => void deleteChatTab();
  byId<HTMLDialogElement>("chat-tab-create").addEventListener("close", () => { editingTab = null; resetDeleteConfirm(); });
  byId("chat-tab-cancel").onclick = () => byId<HTMLDialogElement>("chat-tab-create").close();
  byId<HTMLInputElement>("chat-tab-name").oninput = () => { showTabNameError(null); showTabError(null); };
}

// ---------- PC のチャットをしまうタブ ----------
let chatOpen = true;
const wide = () => typeof matchMedia !== "function" || !matchMedia("(max-width: 760px)").matches;
function setChatOpen(open: boolean) {
  chatOpen = open;
  const fold = byId("chat-fold");
  if (!open && byId("chat").contains(document.activeElement) && document.activeElement !== fold) fold.focus();
  document.body.classList.toggle("bd-chat-closed", !open);
  fold.setAttribute("aria-expanded", String(open));
  byId("chat-fold-label").textContent = open ? "チャットをしまう" : "チャット";
  fold.title = open ? "チャットを右へしまう" : "チャットを出す";
  applyChatInert();
  if (open) setPalette(false);
  try { localStorage.setItem(CHAT_OPEN_KEY, open ? "open" : "closed"); } catch { /* 覚えられなくても切り替えはする */ }
  markUnread();
  if (open) { const list = byId("log"); list.scrollTop = list.scrollHeight; }
}
/** しまっている間は画面の外のチャットに Tab で入らないようにする（スマホではタブで切り替えるので外す）。 */
function applyChatInert() {
  const off = !chatOpen && wide();
  for (const child of Array.from(byId("chat").children)) if (child.id !== "chat-fold") (child as HTMLElement).toggleAttribute("inert", off);
}
function setupChatFold() {
  byId("chat-fold").onclick = () => setChatOpen(!chatOpen);
  if (typeof matchMedia === "function") matchMedia("(max-width: 760px)").addEventListener?.("change", () => { applyChatInert(); markUnread(); });
  setChatOpen((() => { try { return localStorage.getItem(CHAT_OPEN_KEY) !== "closed"; } catch { return true; } })());
}

// ---------- スマホの発言欄の開け閉め ----------
let composerOpen = true;
function setComposerOpen(open: boolean) {
  composerOpen = open;
  document.body.classList.toggle("bd-composer-closed", !open);
  const fold = byId("composer-fold");
  fold.setAttribute("aria-expanded", String(open));
  renderFoldLabel();
  if (!open) {
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== fold && byId("composer").contains(active)) { active.blur(); fold.focus(); }
    setPalette(false);
  }
  try { localStorage.setItem(COMPOSER_KEY, open ? "open" : "closed"); } catch { /* 覚えられなくても切り替えはする */ }
}
function renderFoldLabel() {
  byId("composer-fold-label").textContent = foldLabel(composerOpen, byId<HTMLTextAreaElement>("text").value);
}
function setupComposerFold() {
  const fold = byId<HTMLButtonElement>("composer-fold");
  const composer = byId<HTMLFormElement>("composer");
  let drag: { id: number; y: number; closedH: number; openH: number; last: number } | null = null;
  let dragged = false;
  let settle: ReturnType<typeof setTimeout> | undefined;
  const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const clearDragStyle = () => {
    composer.style.maxHeight = "";
    document.body.classList.remove("bd-composer-dragging", "bd-composer-settling");
  };
  fold.addEventListener("pointerdown", (e) => {
    clearTimeout(settle);
    clearDragStyle();
    // 閉じた高さ（つまみだけ）と開いた高さを測ってから、指の動きに合わせて高さを変える。
    const closedH = (() => {
      const was = composerOpen;
      document.body.classList.add("bd-composer-closed");
      const hgt = composer.getBoundingClientRect().height;
      document.body.classList.toggle("bd-composer-closed", !was);
      return hgt;
    })();
    document.body.classList.remove("bd-composer-closed");
    const openH = composer.scrollHeight;
    document.body.classList.toggle("bd-composer-closed", !composerOpen);
    drag = { id: e.pointerId, y: e.clientY, closedH, openH: Math.max(openH, closedH), last: 0 };
    dragged = false;
    fold.setPointerCapture?.(e.pointerId);
  });
  fold.addEventListener("pointermove", (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const dy = e.clientY - drag.y;
    drag.last = dy;
    if (!document.body.classList.contains("bd-composer-dragging")) {
      if (Math.abs(dy) < 4) return; // 押しただけの小さなぶれでは動かさない
      // 中身を出したまま高さで切る（閉じていたときも、引き上げた分だけ見える）。
      document.body.classList.remove("bd-composer-closed");
      document.body.classList.add("bd-composer-dragging");
    }
    composer.style.maxHeight = `${foldDragHeight(composerOpen, dy, drag.closedH, drag.openH)}px`;
  });
  const finish = (e: PointerEvent, cancelled: boolean) => {
    if (!drag || drag.id !== e.pointerId) return;
    const { closedH, openH } = drag;
    const dy = cancelled ? 0 : (Number.isFinite(e.clientY) ? e.clientY - drag.y : drag.last);
    const wasDragging = document.body.classList.contains("bd-composer-dragging");
    drag = null;
    const next = foldAfterDrag(composerOpen, dy);
    if (next === null && !wasDragging) return; // 押しただけ: click で切り替える
    dragged = true;
    const target = next ?? composerOpen;
    if (!wasDragging || reduced()) { clearDragStyle(); if (target !== composerOpen) setComposerOpen(target); else document.body.classList.toggle("bd-composer-closed", !composerOpen); return; }
    // 指を離したら、開く・閉じるの高さまで滑らかに動かしてから状態を切り替える。
    document.body.classList.remove("bd-composer-dragging");
    document.body.classList.add("bd-composer-settling");
    composer.style.maxHeight = `${target ? openH : closedH}px`;
    settle = setTimeout(() => {
      clearDragStyle();
      if (target !== composerOpen) setComposerOpen(target);
      else document.body.classList.toggle("bd-composer-closed", !composerOpen);
    }, 180);
  };
  fold.addEventListener("pointerup", (e) => finish(e, false));
  fold.addEventListener("pointercancel", (e) => finish(e, true));
  fold.onclick = () => {
    if (dragged) { dragged = false; return; }
    setComposerOpen(!composerOpen);
  };
  byId<HTMLTextAreaElement>("text").addEventListener("input", renderFoldLabel);
  setComposerOpen((() => { try { return localStorage.getItem(COMPOSER_KEY) !== "closed"; } catch { return true; } })());
}

/** スマホのお知らせを発言欄のすぐ上に出すため、発言欄の今の高さを CSS に渡す（夏目 2027-01-02、送り先に重なっていた）。 */
function setupComposerHeight() {
  const composer = byId("composer");
  const measure = () => document.body.style.setProperty("--bd-composer-h", `${Math.round(composer.getBoundingClientRect().height)}px`);
  if (typeof ResizeObserver === "function") new ResizeObserver(measure).observe(composer);
  measure();
}

// ---------- 自分だけのメモ ----------
/** PC: 盤面とチャットの間にメモの列を開く・閉じる。 */
function setMemoOpen(open: boolean, focus = true) {
  document.body.classList.toggle("bd-memo-open", open);
  byId("memo-toggle").setAttribute("aria-pressed", String(open));
  try { localStorage.setItem(MEMO_OPEN_KEY, open ? "open" : "closed"); } catch { /* 覚えられなくても切り替えはする */ }
  if (open && focus && typeof matchMedia === "function" && !matchMedia("(max-width:760px)").matches) byId<HTMLTextAreaElement>("memo-text").focus({ preventScroll: true });
}

/** 退出の前に保存を待つ時間。過ぎたら確認を出す（保存が止まっても退出できるように）。 */
const LEAVE_FLUSH_WAIT_MS = 4000;
/** 退出する前に、保存できていないメモを送る。送れなければ確かめる（契約 §15）。 */
async function leave() {
  const ok = tabs.confirmLogout();
  if (ok !== true && !await ok) return;
  // 保存するものがなければ待たずに出る。
  if (!notes?.hasUnsaved() || await settleNotes("logout", "ログアウトする", "保存せずにログアウト", logoutSession)) logoutSession();
}

/** 保存できていないノートを捨ててでも進むときにすること（memo-leave の「保存せずに…」）。 */
let discardNotes: (() => void) | null = null;
/** ノートの保存を待つ。保存できていれば true。できないときは確認を出して false を返し、「保存せずに…」で discard へ進む。 */
async function settleNotes(trigger: string, act: string, okLabel: string, discard: () => void): Promise<boolean> {
  const current = notes;
  if (!current?.hasUnsaved()) return true;
  const control = byId<HTMLButtonElement>(trigger);
  control.disabled = true;
  // 保存が止まっていても確認まで進めるよう、待つのは決まった時間まで。
  const saved = await Promise.race([
    current.flush(),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), LEAVE_FLUSH_WAIT_MS)),
  ]).finally(() => { control.disabled = false; });
  if (saved || notes !== current || !current.hasUnsaved()) return true;
  byId("memo-leave-text").textContent = leaveText(current.view(), act);
  byId("memo-leave-ok").textContent = okLabel;
  discardNotes = discard;
  byId<HTMLDialogElement>("memo-leave").showModal();
  return false;
}

// ---------- 部屋を抜ける・削除する ----------
/** 自分の操作で部屋を出るときの知らせ。サーバーが先に接続を閉じても、同じ知らせで部屋一覧へ移る。 */
let exitNotice: RoomsNotice | null = null;
function renderRoom(identity: SessionIdentity | null) {
  const name = identity?.roomName ?? "";
  const label = byId("room-name");
  label.textContent = label.title = name;
  label.hidden = !name;
  byId("rooms-link").dataset.menu = name ? `部屋一覧（今は「${name}」）` : "";
  document.title = name ? `${name} | 盤面` : "盤面";
  byId("room-leave").hidden = !identity || identity.role === "kp";
  byId("room-delete").hidden = !(identity?.role === "kp" && identity.viaGoogle);
}
/** ログインは残したまま、この部屋の接続だけを終えて部屋一覧へ移る。 */
function goToRooms(notice: RoomsNotice) {
  const closing = connection;
  connection = null;
  closing?.close();
  // 自分の操作で出るときは、保存できていない分は先に確かめてある。ほかの理由のときは、ページを離れる前の確認に任せる。
  if (exitNotice) { notes?.dispose(); notes = null; }
  toRooms(notice);
}
async function exitRoom(current: Session, notice: "left" | "deleted", run: () => Promise<unknown>) {
  if (session !== current || exitNotice) return;
  exitNotice = notice;
  try {
    await run();
    if (session !== current) return;
    goToRooms(notice);
  } catch (error) {
    if (session !== current) return;
    exitNotice = null;
    const code = error instanceof ApiFailure ? error.code : "";
    if (code === "FORBIDDEN") goToRooms("denied");
    else notify(code === "KP_CANNOT_LEAVE" ? "KPは部屋を抜けられません。"
      : code === "GOOGLE_REQUIRED" ? "部屋の削除は、Googleでログインしたときだけできます。"
      : "結果を確認できませんでした。くり返さず、部屋一覧で確かめてください。");
  }
}
async function leaveRoom() {
  const current = session;
  if (!current) return;
  const name = current.identity.roomName ?? "この部屋";
  const ok = await askConfirm({
    title: `「${name}」を抜けますか？`,
    body: "ログインは続きます。部屋一覧の「入る」で、いつでも元の役割で戻れます。ノート・チャットのタブ・盤面のキャラは残ります。" +
      (current.identity.viaGoogle ? "" : "\n\nGoogleと連携していない人は、本人用の招待リンクを必ず取っておいてください。抜けたあとになくすと、KPにも再発行できず、戻れなくなります。"),
    cancel: "やめる", ok: "部屋を抜ける",
  });
  if (!ok || session !== current) return;
  const go = () => void exitRoom(current, "left", () => current.api.leaveRoom(current.identity.roomId));
  if (await settleNotes("room-leave", "部屋を抜ける", "保存せずに抜ける", go)) go();
}
async function deleteRoom() {
  const current = session;
  if (!current) return;
  const name = current.identity.roomName ?? "この部屋";
  const ok = await askConfirm({
    title: `「${name}」を削除しますか？`,
    body: "参加している全員が、この部屋に入れなくなります。30日以内なら部屋一覧から元に戻せます。30日を過ぎると、ログ・ダイス・盤面・ノートは消えて戻せません。キャラクター管理画面のキャラと画像ライブラリの画像は残ります。",
    cancel: "やめる", ok: "部屋を削除",
  });
  if (!ok || session !== current) return;
  const go = () => void exitRoom(current, "deleted", () => current.api.deleteRoom(current.identity.roomId));
  if (await settleNotes("room-delete", "部屋を削除する", "保存せずに削除", go)) go();
}

// ---------- スマホのタブ ----------
function selectTab(tab: string) {
  document.body.dataset.tab = tab;
  for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>(".bd-tabs button"))) b.setAttribute("aria-selected", String(b.dataset.tab === tab));
  if (tab === "log") { const list = byId("log"); list.scrollTop = list.scrollHeight; }
  markUnread();
}

// ---------- 起動 ----------
export interface BoardBoot {
  otherRooms?: OtherRoomsSource;
  /** メモの保存を待つ時間（確認ページ・テスト用。既定は契約の 800ms）。 */
  notesDelay?: number;
  /** チャットのタブを出す。サーバー側（#100）ができたので、既定で出す（2026-12-24 盤面の見直し）。テストや確認ページでは false で隠せる。 */
  chatTabs?: boolean;
  /** 盤面の値の変更と見せ方の切り替え（2-5）、盤面表示ステータス（2-3）を出す。サーバー側（#72・#77）ができたので、既定で出す。 */
  valueEvents?: boolean;
}
export function boot(options: BoardBoot = {}) {
  if (options.otherRooms) { otherRooms = options.otherRooms; otherRoomsInjected = true; }
  valueEvents = options.valueEvents ?? true;
  notesDelay = options.notesDelay;
  chatTabsOn = options.chatTabs ?? true;
  byId<HTMLFormElement>("composer").onsubmit = (e) => void sendMessage(e);
  setupSpeaker();
  setupSpeakerIcons();
  setupComposer();
  setupPalette();
  setupComposerFold();
  setupChatFold();
  setupChatTabs();
  setupDiceExamples();
  setupHeightMenu();
  setupViewport();
  const emptyArt = document.querySelector<HTMLImageElement>(".bd-stage-empty-art");
  if (emptyArt) { emptyArt.src = emptyArtUrl; emptyArt.hidden = false; }
  setPortraits((() => { try { return localStorage.getItem(PORTRAITS_KEY) !== "hide"; } catch { return true; } })());
  byId("portraits-toggle").onclick = () => setPortraits(byId("portraits").hidden);
  byId("order-open").onclick = () => {
    orderDialog().showModal();
    renderCharacters();
  };
  byId("order-close").onclick = () => orderDialog().close();
  orderDialog().addEventListener("close", () => {
    if (!orderDialog().open) byId("order-list").replaceChildren();
  });
  byId("order-reset").onclick = () => changeOrder(null);
  closeOnBackdrop(orderDialog());
  byId("bring-open").onclick = openBring;
  byId("bring-close").onclick = () => bringDialog().close();
  byId("bring-search").oninput = renderBring;
  byId("bring-mine").onchange = renderBring;
  byId("remove-cancel").onclick = () => byId<HTMLDialogElement>("remove").close();
  byId("values-cancel").onclick = () => valuesDialog().close();
  byId("values-close").onclick = () => valuesDialog().close();
  byId("values-ok").onclick = () => void saveValues();
  byId<HTMLInputElement>("values-log").onchange = updateValuesSummary;
  byId("values-reload").onclick = () => { if (openCharId) openCharacter(openCharId); };
  // 枠の外（暗くなったところ）を押しても閉じる（夏目 12-18）。Esc と同じく、送っていない変更は消える。
  closeOnBackdrop(valuesDialog());
  valuesDialog().addEventListener("close", () => { if (!editing?.sending) { editing = null; openCharId = null; } });
  byId("growth-open").onclick = openGrowth;
  renderDiceSoundToggle();
  setupPlayerName();
  setupLogExport();
  byId("room-variables").onclick = showVariables;
  byId("dice-history").onclick = showDiceHistory;
  byId("dice-sound").onclick = () => {
    try { localStorage.setItem(DICE_SOUND_KEY, diceSoundOn() ? "off" : "on"); } catch { /* 覚えられなくても切り替えはする */ }
    renderDiceSoundToggle();
  };
  // 音の設定は同じブラウザのタブで共有する。ほかのタブで切り替えたら、こちらのボタンの表示もそろえる。
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key === DICE_SOUND_KEY) renderDiceSoundToggle();
  });
  byId("growth-close").onclick = () => growthDialog().close();
  byId("growth-excluded").oninput = () => {
    try { localStorage.setItem(GROWTH_EXCLUDED_KEY, byId<HTMLTextAreaElement>("growth-excluded").value); } catch { /* 保存できなくても集計はできる */ }
    renderGrowth();
  };
  byId("growth-reset").onclick = () => {
    byId<HTMLTextAreaElement>("growth-excluded").value = DEFAULT_GROWTH_EXCLUDED;
    try { localStorage.removeItem(GROWTH_EXCLUDED_KEY); } catch { /* 同上 */ }
    renderGrowth();
  };
  byId("presentation-cancel").onclick = () => presentationDialog().close();
  byId("presentation-ok").onclick = () => void savePresentation();
  presentationDialog().addEventListener("close", () => { if (switching && !switching.sending) switching = null; });
  for (const b of Array.from(document.querySelectorAll<HTMLButtonElement>(".bd-tabs button"))) b.onclick = () => selectTab(b.dataset.tab!);
  selectTab("stage");
  setupMenu();
  setupComposerHeight();
  byId("logout").onclick = () => void leave();
  byId("memo-toggle").onclick = () => setMemoOpen(!document.body.classList.contains("bd-memo-open"));
  byId("memo-close").onclick = () => { setMemoOpen(false); byId("memo-toggle").focus(); };
  setMemoOpen((() => { try { return localStorage.getItem(MEMO_OPEN_KEY) === "open"; } catch { return false; } })(), false);
  byId("memo-leave-cancel").onclick = () => byId<HTMLDialogElement>("memo-leave").close();
  byId("memo-leave-ok").onclick = () => { byId<HTMLDialogElement>("memo-leave").close(); discardNotes?.(); };
  byId("room-leave").onclick = () => void leaveRoom();
  byId("room-delete").onclick = () => void deleteRoom();
  // ページを離れるときは待たずに送る（keepalive）。送れていない編集があればブラウザの確認を出す。
  addEventListener("pagehide", () => { saveDraft(); void notes?.flush({ keepalive: true }); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") void notes?.flush({ keepalive: true }); });
  addEventListener("beforeunload", (event) => { if (notes?.hasUnsaved()) event.preventDefault(); });

  // 招待トークンはフラグメントから受け取り、すぐ URL から消す。
  const invite = new URLSearchParams(location.hash.slice(1)).get("invite");
  if (isRoomInvite(invite)) { toRoomInvite(invite); return; } // 部屋の招待は部屋一覧で受ける。ログインは残す
  googleEntry(invite);
  setupReveal(document.getElementById("token") as HTMLInputElement, document.querySelector<HTMLButtonElement>(".login-reveal"));
  setupApiField(byId<HTMLInputElement>("api"), byId<HTMLDetailsElement>("api-field"), initialApiUrl(location.search, location.hash));
  if (invite) history.replaceState(null, "", location.pathname + location.search);
  byId<HTMLFormElement>("login").onsubmit = async (event) => {
    event.preventDefault();
    const submit = byId<HTMLButtonElement>("enter");
    if (submit.disabled) return;
    submit.disabled = true;
    const base = byId<HTMLInputElement>("api").value.replace(/\/$/, "");
    byId("message").textContent = "確認しています…";
    try {
      if (routeRoomInvite(byId<HTMLInputElement>("token").value, base)) return;
      const room = byId<HTMLInputElement>("room").value.trim() || undefined;
      const { sessionToken } = await consumeInvite(base, byId<HTMLInputElement>("token").value.trim(), room);
      sessionStorage.setItem(SESSION_KEY, JSON.stringify({ api: base, session: sessionToken }));
      rememberApiUrl(base);
      byId<HTMLInputElement>("token").value = "";
      byId("message").textContent = "";
      setCurrentRoom(null); // 前に開いていた部屋ではなく、この招待の部屋にする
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
    forgetSession();
    byId<HTMLInputElement>("token").value = invite;
  }
  try {
    const saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? "null") as { api: string; session: string } | null;
    if (saved) void open(saved.api, saved.session);
  } catch {
    forgetSession();
  }
}

// 確認ページ（モック）から読み込むときは、自動で起動しない。
if (!(globalThis as { __BOARD_NO_BOOT__?: boolean }).__BOARD_NO_BOOT__) boot();
