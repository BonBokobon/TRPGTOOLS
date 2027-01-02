import { reorderedVariables, VARIABLE_ERRORS } from "../../shared/room-variable";
import { STATUS_COMMAND_ERROR } from "../../shared/status-command";
import type { BoardPlacement } from "../../shared/placement";
// 盤面の状態と、画面に出す形への変換（Issue #55 の初回実装）。DOM を使わない部分だけをここに置き、テストする。
// サーバーは受け取る人ごとにキャラを隠して送る（room-protocol の presentCharacter・presentEvent）。この画面はその結果をそのまま使い、
// 隠された情報を推測で埋めない。
import type { ChatTab, Participant } from "./chat-tabs";
import type { BoardAdditionalStatus, BoardCharacter, BoardCharacterStatusSettings, BuiltinStatusId, LibraryCharacter, Log, RoomRole, RoomVariable } from "../../shared/models";
import { pendingCategories, categoryLabels } from "./manual-sync";
import { previewEffective, STATUS_LABELS } from "../characters/logic";
import { accentFor } from "../characters/image-color";
import { otherRoomsCount, type OtherRoomsSource } from "../other-rooms";
export { noOtherRooms, otherRoomsLabel, type OtherRoomsSource } from "../other-rooms";

/**
 * 作成者以外に送られる、中身を隠した盤面キャラ（presentCharacter の戻り値）。
 * creator-only キャラは名前・立ち絵・イメージカラーが届く（SPEC 3.11）。匿名キャラは displayName（「？？？」）だけ。
 */
export interface HiddenBoardCharacter { id: string; secret: true; displayName: string; portraitAssetId?: string | null; imageColor?: string | null;
  /** 作成者が部屋を抜けているあいだ、KPにだけ付く。盤面から外せる（中身は隠れたまま）。 */
  removable?: true }
export type PresentedCharacter = BoardCharacter | HiddenBoardCharacter;
export const isHidden = (c: PresentedCharacter): c is HiddenBoardCharacter => "secret" in c && c.secret === true;

/** 盤面の「？？？」の表示名。匿名キャラは作成者以外の画面と、ログの発言者名（作成者の画面でも）に使う（閑の決定 2026-12-18）。 */
export const ANONYMOUS_NAME = "？？？";

export interface BoardState {
  roomId: string;
  revision: number;
  scene: Record<string, unknown>;
  characters: PresentedCharacter[];
  placements?: Record<string,BoardPlacement>;
  variables: Record<string, RoomVariable>;
  logs: Log[];
  /** チャットのタブ（サーバーはまだない。提案の形、chat-tabs.ts）。サーバーが送らないときは空。 */
  chatTabs: ChatTab[];
  /** 部屋の参加者（タブの見られる人を選ぶのに使う。提案の形）。 */
  participants: Participant[];
}
export interface SnapshotMessage {
  roomId: string; revision: number; scene: Record<string, unknown>;
  placements?: Record<string,BoardPlacement>;
  boardCharacters: Record<string, unknown>; variables: Record<string, RoomVariable>; logs: Log[];
  chatTabs?: unknown; participants?: unknown;
}
const asChatTabs = (v: unknown): ChatTab[] => Array.isArray(v) ? v.filter((t): t is ChatTab =>
  !!t && typeof t === "object" && typeof t.id === "string" && typeof t.name === "string" && Array.isArray(t.viewerPlayerIds)) : [];
export const asParticipants = (v: unknown): Participant[] => Array.isArray(v) ? v.filter((p): p is Participant =>
  !!p && typeof p === "object" && typeof p.id === "string" && typeof p.displayName === "string") : [];

const looksLikeCharacter = (value: unknown): value is PresentedCharacter =>
  !!value && typeof value === "object" && typeof (value as { id?: unknown }).id === "string";

export function fromSnapshot(snapshot: SnapshotMessage, revision: number): BoardState {
  return {
    roomId: snapshot.roomId,
    revision,
    scene: { ...snapshot.scene },
    placements: { ...snapshot.placements },
    characters: Object.values(snapshot.boardCharacters).filter(looksLikeCharacter),
    variables: { ...snapshot.variables },
    logs: [...snapshot.logs].sort((a, b) => a.sequence - b.sequence),
    chatTabs: asChatTabs(snapshot.chatTabs),
    participants: asParticipants(snapshot.participants),
  };
}

/** room:event を当てた結果。sync-required のときは、受け取った内容では足りないので取り直す（resync）。 */
export type ApplyResult = { kind: "applied"; state: BoardState } | { kind: "resync" };
export function applyRoomEvent(state: BoardState, event: unknown, revision: number): ApplyResult {
  if (!event || typeof event !== "object") return { kind: "resync" };
  const e = event as { kind?: string } & Record<string, unknown>;
  const next: BoardState = { ...state, revision };
  if ((e.kind === "room-variable:upsert" || e.kind === "room-variable:remove" || e.kind === "room-variable:remove-many") && e.systemLog) {
    const result = applyRoomEvent(state, { kind:"log:append", log:e.systemLog }, revision);
    if (result.kind === "resync") return result;
    next.logs = result.state.logs;
  }
  switch (e.kind) {
    case "log:append": {
      let log = e.log as Log;
      if (!log || typeof log.id !== "string") return { kind: "resync" };
      if (log.sequence === 0) {
        const existing=state.logs.find(item=>item.id===log.id);
        log={...log,sequence:existing?.sequence ?? (state.logs.at(-1)?.sequence ?? 0)+1};
      }
      next.logs = [...state.logs.filter((l) => l.id !== log.id), log].sort((a, b) => a.sequence - b.sequence);
      return { kind: "applied", state: next };
    }
    case "board-character:move": {
      if (!e.placement || typeof e.boardCharacterId !== "string" || !state.placements?.[e.boardCharacterId]) return { kind: "resync" };
      next.placements = { ...state.placements, [e.boardCharacterId]: e.placement as BoardPlacement };
      return { kind: "applied", state: next };
    }
    case "board-character:upsert": {
      const character = e.character;
      if (!looksLikeCharacter(character)) return { kind: "resync" };
      next.placements = { ...state.placements };
      if (e.placement) next.placements[character.id] = e.placement as BoardPlacement;
      else delete next.placements[character.id];
      const exists = state.characters.some((c) => c.id === character.id);
      next.characters = exists ? state.characters.map((c) => c.id === character.id ? character : c) : [...state.characters, character];
      return { kind: "applied", state: next };
    }
    case "board-character:remove": {
      next.placements = { ...state.placements };
      delete next.placements[String(e.boardCharacterId)];
      next.characters = state.characters.filter((c) => c.id !== e.boardCharacterId);
      return { kind: "applied", state: next };
    }
    case "room:patch":
      next.scene = { ...state.scene, ...(e.patch as Record<string, unknown>) };
      return { kind: "applied", state: next };
    case "room-variable:upsert": {
      const variable = e.variable as RoomVariable;
      next.variables = { ...state.variables, [variable.id]: variable };
      return { kind: "applied", state: next };
    }
    case "room-variable:reorder": {
      const ids = e.variableIds;
      if (!Array.isArray(ids) || ids.length !== Object.keys(state.variables).length ||
          new Set(ids).size !== ids.length || ids.some(id => !Object.hasOwn(state.variables,id))) return {kind:"resync"};
      next.variables = reorderedVariables(state.variables,ids);
      return {kind:"applied",state:next};
    }
    case "room-variable:remove-many": {
      if (!Array.isArray(e.variableIds)) return { kind:"resync" };
      next.variables = {...state.variables};
      for (const id of e.variableIds) delete next.variables[id];
      return { kind: "applied", state: next };
    }
    case "room-variable:remove": {
      const { [String(e.variableId)]: _removed, ...rest } = state.variables;
      next.variables = rest;
      return { kind: "applied", state: next };
    }
    default:
      // room.sync-required（秘匿キャラを外したとき・キャラ庫の変更など）と、まだ知らない種類。
      return { kind: "resync" };
  }
}

export interface Viewer { playerId: string; role: RoomRole }
export const canWrite = (viewer: Viewer) => viewer.role !== "spectator";

/**
 * 盤面のステータス1つ（HP・MP・SAN と、盤面で足した追加ステータス）。
 * id は HP・MP・SAN なら "hp" | "mp" | "san"、追加ステータスならサーバーが付けた ID（API_CONTRACT_M2 13.7）。
 */
export interface ResourceValue { id: string; label: string; current: number | null; max: number | null }
/** 盤面カードに出す内容。everyone キャラでも、ここに出すのは名前・立ち絵・現在値・イメージカラーだけ（SPEC 3.11）。 */
export interface CardView {
  id: string;
  name: string;
  /** 秘密カードの画像を出すか（匿名キャラ）。 */
  secretArt: boolean;
  portraitAssetId: string | null;
  /** 現在値。見られないキャラは null（作成者以外の秘匿キャラなど）。 */
  values: ResourceValue[] | null;
  imageColor: string | null;
  dead: boolean;
  /** 自分が作ったキャラか（中身が見えるのは作成者だけ）。 */
  mine: boolean;
  /** 盤面から外せるか。 */
  removable: boolean;
  /** キャラ庫の閲覧画面へ飛べるか。 */
  libraryCharacterId: string | null;
  /** 作成者向けの注意（匿名キャラはほかの人には「？？？」で見える）。 */
  note: string | null;
}

/** キャラ庫で今見られるキャラ（イメージカラーの手元の出どころ）。 */
export type LibraryLookup = (libraryCharacterId: string) => LibraryCharacter | undefined;

export const BUILTIN_STATUSES: readonly { id: BuiltinStatusId; label: "HP" | "MP" | "SAN" }[] = [
  { id: "hp", label: "HP" }, { id: "mp", label: "MP" }, { id: "san", label: "SAN" },
];
export const isBuiltinStatus = (id: string): id is BuiltinStatusId => id === "hp" || id === "mp" || id === "san";
/** 盤面に出せるステータスの数（HP・MP・SAN を含む）と、足せる追加ステータスの数（API_CONTRACT_M2 13.7）。 */
export const MAX_DISPLAYED_STATUSES = 8;
export const MAX_ADDITIONAL_STATUSES = 5;

/** 盤面だけのステータス設定。届いていない（古いサーバー・設定なし）ときは初期状態（HP・MP・SAN を出す）。 */
export function statusSettingsOf(c: BoardCharacter): BoardCharacterStatusSettings {
  const s = c.statusSettings;
  return {
    maxOverrides: { ...(s?.maxOverrides ?? {}) },
    additionalStatuses: (s?.additionalStatuses ?? []).map((item: BoardAdditionalStatus) => ({ ...item })),
    displayedStatusIds: [...(s?.displayedStatusIds ?? BUILTIN_STATUSES.map((b) => b.id))],
  };
}

/** キャラクター管理画面の値から計算した HP・MP・SAN の最大値（盤面で変えた最大値は入れない）。 */
export function libraryMaxes(c: BoardCharacter): Record<BuiltinStatusId, number | null> {
  let max: ReturnType<typeof previewEffective> | null = null;
  try {
    max = previewEffective(c.snapshot as unknown as Parameters<typeof previewEffective>[0]);
  } catch {
    max = null; // 古い snapshot で能力値や技能が欠けている。現在値だけ出す。
  }
  return { hp: max?.hpMax ?? null, mp: max?.mpMax ?? null, san: max?.sanMax ?? null };
}

/** HP・MP・SAN（盤面で変えた最大値を優先）と追加ステータス（登録順）。帯に出さないものも含む。 */
export function allStatuses(c: BoardCharacter): ResourceValue[] {
  const settings = statusSettingsOf(c);
  const library = libraryMaxes(c);
  const d = c.snapshot.derived;
  return [
    ...BUILTIN_STATUSES.map(({ id, label }) => ({ id, label, current: d?.[id]?.current ?? null, max: settings.maxOverrides[id] ?? library[id] })),
    ...settings.additionalStatuses.map((item) => ({ id: item.id, label: item.label, current: item.currentValue, max: item.maxValue })),
  ];
}

/** 盤面の帯に出すステータス。displayedStatusIds の順に、8件まで。 */
export function resourceValues(c: BoardCharacter): ResourceValue[] {
  const all = new Map(allStatuses(c).map((v) => [v.id, v]));
  return statusSettingsOf(c).displayedStatusIds.flatMap((id) => all.get(id) ?? []).slice(0, MAX_DISPLAYED_STATUSES);
}

/**
 * 盤面カードの名前。匿名キャラを「？？？」にするのは作成者以外だけ（閑の決定 2026-12-18、SPEC 3.10・3.11、契約 1-1）。
 * 作成者本人には名前を出す。ログの発言者名は別で、作成者の画面でも「？？？」のまま（logView）。
 */
export function displayNameOf(c: PresentedCharacter, viewer?: Viewer): string {
  if (isHidden(c)) return c.displayName || ANONYMOUS_NAME;
  if (c.secretPresentation === "anonymous" && c.creatorPlayerId !== viewer?.playerId) return ANONYMOUS_NAME;
  return c.displayNameOverride?.trim() || c.name;
}

const validColor = (value: unknown): string | null => typeof value === "string" && /^#[0-9A-F]{6}$/.test(value) ? value : null;

export function cardView(c: PresentedCharacter, viewer: Viewer, library: LibraryLookup): CardView {
  if (isHidden(c)) {
    const anonymous = !("portraitAssetId" in c);
    return {
      id: c.id, name: displayNameOf(c, viewer), secretArt: anonymous, portraitAssetId: anonymous ? null : c.portraitAssetId ?? null,
      // creator-only（名前・立ち絵が見える形）では色も出す（SPEC 3.11）。匿名は色も隠す。
      values: null, imageColor: anonymous ? null : validColor(c.imageColor), dead: false, mine: false, removable: viewer.role === "kp" && c.removable === true, libraryCharacterId: null, note: null,
    };
  }
  const mine = c.creatorPlayerId === viewer.playerId;
  const anonymous = c.secretPresentation === "anonymous";
  // 匿名キャラを隠すのは作成者以外だけ。サーバーは作成者以外には中身を隠して送るので、ここに来るのはふつう作成者本人。念のため画面でも伏せる。
  const concealed = anonymous && !mine;
  // イメージカラーはBoardCharacterの正式フィールド。RoomHubがキャラ庫の最新値を読み取り、秘匿フィルタ後に配信する。
  const imageColor = c.imageColor;
  return {
    id: c.id,
    name: displayNameOf(c, viewer),
    secretArt: concealed,
    portraitAssetId: concealed ? null : c.portraitAssetId,
    values: concealed ? null : resourceValues(c),
    imageColor: concealed ? null : imageColor,
    dead: c.snapshot.status === "dead",
    mine,
    removable: canWrite(viewer) && ((c.libraryVisibility === "everyone" || c.libraryVisibility === "spoiler") || mine),
    libraryCharacterId: concealed ? null : c.libraryCharacterId,
    note: anonymous && mine ? "ほかの人には「？？？」で見えます（名前・立ち絵・色も隠れます）。発言のログは、あなたの画面でも「？？？」です。" : null,
  };
}

/** 発言者の欄で候補に出す自分のキャラ。 */
export interface SpeakerCandidate { id: string; name: string; anonymous: boolean }
/**
 * 発言者の欄（名前を打つ欄）で選べるのは、自分が作った盤面キャラだけ（夏目 2026-12-25「自分のキャラに限る」）。
 * 並びは盤面の並び（state.characters の順）。同じ名前が2体あるときは、打っただけなら上のほうになる。
 * 自分の匿名キャラは本当の名前で候補に出し、ログでは「？？？」になる（閑の決定 2026-12-18）。
 */
export function speakerCandidates(state: BoardState, viewer: Viewer): SpeakerCandidate[] {
  const list: SpeakerCandidate[] = [];
  for (const c of state.characters) {
    if (isHidden(c) || c.creatorPlayerId !== viewer.playerId) continue;
    list.push({ id: c.id, name: displayNameOf(c, viewer), anonymous: c.secretPresentation === "anonymous" });
  }
  return list;
}

/** 名前の比べ方: 全角と半角（NFKC）と前後の空白を同じとみなす。大文字と小文字は別。 */
export const speakerKey = (name: string): string => name.normalize("NFKC").trim();

/** 打った文字を含む自分のキャラ。空のときは全員。 */
export function matchSpeakers(candidates: SpeakerCandidate[], typed: string): SpeakerCandidate[] {
  const key = speakerKey(typed);
  return key ? candidates.filter(c => speakerKey(c.name).includes(key)) : candidates;
}

/**
 * 打った名前が自分のキャラと完全に同じなら、そのキャラで発言する。候補から選んだキャラ（pickedId）が同じ名前なら、それを優先する。
 * 一致しなければ null（キャラなし）。
 */
export function resolveSpeaker(candidates: SpeakerCandidate[], typed: string, pickedId: string | null): string | null {
  const key = speakerKey(typed);
  if (!key) return null;
  const same = candidates.filter(c => speakerKey(c.name) === key);
  return (same.find(c => c.id === pickedId) ?? same[0])?.id ?? null;
}

/**
 * キャラなしで送るときの名前（#114、サーバーは #123）。打った名前だけをログの発言者名にし、プレイヤー名は足さない（夏目 12-29）。
 * キャラで発言するとき・欄が空のときは送らない（サーバーが本人の表示名にする）。
 * サーバーと同じ規則（playerName: 40文字まで、改行などは不可）に合わないときは error を返し、送らずに知らせる。
 */
export function speakerNameField(boardCharacterId: string | null, typed: string): { speakerName?: string } | { error: string } {
  const name = typed.trim();
  if (boardCharacterId !== null || !name) return {};
  if (name.length > SPEAKER_NAME_MAX) return { error: `発言者の名前は${SPEAKER_NAME_MAX}文字までです。` };
  if (/[\x00-\x1f\x7f\u2028\u2029]/.test(name)) return { error: "発言者の名前に使えない文字が入っています。" };
  return { speakerName: name };
}
/** サーバーの playerName() と同じ上限（UTF-16 の長さ）。 */
export const SPEAKER_NAME_MAX = 40;

/** 庫の取得失敗時にも、受信済みの未反映分類と盤面専用設定は警告する。 */
export function removalWarning(c: PresentedCharacter, library: LibraryLookup): string[] {
  if (isHidden(c)) return [];
  const lines: string[] = [];
  const lib = library(c.libraryCharacterId);
  const summary = c.syncSummary;
  const currentValues: string[] = [];
  const status: string[] = [];
  // 版の違う庫から具体値を補うと、未反映の判定と矛盾する。
  if (lib && (!summary || summary.libraryRevision === lib.revision)) {
    for (const key of ["hp", "mp", "san"] as const) {
      const onBoard = c.snapshot.derived?.[key]?.current ?? null;
      const inLibrary = lib.data.derived[key].current;
      if (onBoard !== inLibrary) currentValues.push(`${key.toUpperCase()}: キャラクター管理画面 ${inLibrary ?? "—"} → 盤面 ${onBoard ?? "—"}`);
    }
    if (c.snapshot.status !== lib.status) {
      status.push(`状態: キャラクター管理画面 ${STATUS_LABELS[lib.status]} → 盤面 ${STATUS_LABELS[c.snapshot.status]}`);
    }
  }
  if (summary) {
    for (const key of pendingCategories(c)) {
      const mark = summary.categories[key].bothChanged ? "（両側で変更）" : "（未反映）";
      const details = key === "currentValues" ? currentValues : key === "status" ? status : [];
      lines.push([categoryLabels[key] + mark, ...details].join("　"));
    }
  } else {
    lines.push(...currentValues, ...status);
  }
  // 盤面で変えた最大値と追加ステータスは、外すと消える（連れてき直すと初期状態。閑の決定、13.7）。
  const settings = statusSettingsOf(c);
  const maxed = BUILTIN_STATUSES.filter((b) => settings.maxOverrides[b.id] !== undefined).map((b) => b.label);
  const extras = settings.additionalStatuses.map((item) => item.label);
  if (maxed.length || extras.length) {
    const parts = [
      maxed.length ? `盤面で変えた最大値（${maxed.join("・")}）` : "",
      extras.length ? `追加ステータス${extras.length}件（${extras.join("・")}）` : "",
    ].filter(Boolean);
    lines.push(`${parts.join("と")}も消えます`);
  }
  return lines;
}

/** 連れてくる画面の1行。 */
export interface BringRow {
  character: LibraryCharacter;
  /** 盤面にもういる。 */
  onBoard: boolean;
  /** 見せ方を選べる（作成者本人だけ）。 */
  canChoosePresentation: boolean;
  /** 他の部屋にもいる数。everyone キャラだけ（creator-only では部屋の存在自体を出さない）。 */
  otherRooms: number | null;
}

export function bringRows(library: LibraryCharacter[], state: BoardState, viewer: Viewer, otherRooms: OtherRoomsSource): BringRow[] {
  const onBoard = new Set(state.characters.filter((c): c is BoardCharacter => !isHidden(c)).map((c) => c.libraryCharacterId));
  return library
    // creator-only は作成者だけに届くが、念のため画面でも作成者以外には出さない。
    .filter((c) => c.visibility === "everyone" || c.visibility === "spoiler" || c.creatorPlayerId === viewer.playerId)
    .map((character) => ({
      character,
      onBoard: onBoard.has(character.id),
      canChoosePresentation: character.creatorPlayerId === viewer.playerId,
      otherRooms: otherRoomsCount(character, otherRooms),
    }));
}


/** 新しく盤面へ出すときのイベント。見せ方は作成者だけが選べる（作成者以外は送らず、サーバーの既定に任せる）。 */
export function upsertEvent(character: LibraryCharacter, roomId: string, presentation: "name-and-portrait" | "anonymous" | null, id: string) {
  return {
    kind: "board-character:upsert" as const,
    character: {
      id, roomId, libraryCharacterId: character.id, displayNameOverride: null, revision: character.revision,
      ...(presentation ? { secretPresentation: presentation } : {}),
    },
  };
}

export const ROOM_ERROR_MESSAGES: Record<string, string> = {
  ...STATUS_COMMAND_ERROR,
  ...VARIABLE_ERRORS,
  FORBIDDEN: "この操作はできません。",
  INVALID_CHAT_TAB: "タブを保存できません。名前の重複や参加者を確認してください。",
  CHAT_TAB_LIMIT: "この部屋のチャットタブはメインのほかに10個までです。",
  BOARD_CHARACTER_NOT_FOUND: "そのキャラはもう盤面にいません。",
  CHARACTER_NOT_FOUND: "キャラクター管理画面にそのキャラが見つかりません。",
  CHARACTER_REVISION_CONFLICT: "キャラクター管理画面のキャラが変わりました。一覧を読み直してから、もう一度連れてきてください。",
  SECRET_PRESENTATION_CONFLICT: "公開範囲設定は、前に盤面へ出したときのまま変えられません。",
  ASSET_NOT_FOUND: "立ち絵の画像が見つかりません。",
  INVALID_MESSAGE: "送れない内容です。",
  INVALID_INPUT: "発言者の名前を使えません。40文字以内で、改行を入れずに打ってください。",
  INVALID_PALETTE: "追加チャットパレットに直す行があります。",
  // 2-5・2-3 の値の変更（API_CONTRACT_M2 13.6）。
  BOARD_REVISION_CONFLICT: "ほかの人が先にこのキャラの値を変えました。今の値を見てから、もう一度変えてください。",
  INVALID_BOARD_VALUES_PATCH: "入れた値を受け付けられませんでした。数や名前を見直してください。",
  INVALID_PRESENTATION: "公開範囲設定を変えられませんでした。",
  LIBRARY_VISIBILITY_CONFLICT: "キャラクター管理画面でこのキャラの公開範囲が変わりました。今の状態を見てから、もう一度変えてください。",
  COMMAND_ID_REUSE: "送り直しがうまくいきませんでした。画面を読み込み直してください。",
  REVISION_CONFLICT: "ほかの人の操作と重なりました。",
  PERSISTENCE_ERROR: "保存できませんでした。もう一度お試しください。",
};
export const roomErrorMessage = (code: string) => ROOM_ERROR_MESSAGES[code] ?? "うまくいきませんでした。もう一度お試しください。";

/** ログの1件を画面に出す形。 */
export interface LogView { id: string; speaker: string; time: string; type: Log["type"]; content: string; scope: string | null }
export function logView(log: Log, timeZone?: string): LogView {
  const time = new Date(log.createdAt);
  const hhmm = Number.isNaN(time.getTime()) ? "" : time.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit", hour12: false, ...(timeZone ? { timeZone } : {}) });
  return {
    id: log.id,
    speaker: log.isAnonymous ? ANONYMOUS_NAME : log.speakerDisplayName,
    time: hhmm,
    type: log.type,
    content: log.content,
    // 見られない人に届く中身なしの「シークレットダイス」の行（#137）には札を付けない（夏目 12-31「どっちもBでいこう！」）。
    scope: log.payload?.secretPlaceholder === true ? null
      : log.visibility === "kp" ? "KPだけ" : log.visibility === "players" ? "一部の人だけ" : null,
  };
}

/** ステータス帯の長さ（0〜1）。最大値がない・0以下、現在値が空のときは null（帯を出さず数字だけ）。数字は実値のまま出す。 */
export function barRatio(value: Pick<ResourceValue, "current" | "max">): number | null {
  if (value.current === null || value.max === null || value.max <= 0) return null;
  return Math.min(1, Math.max(0, value.current / value.max));
}
/**
 * 帯を赤にするか。現在値が最大値の5分の4以下（ちょうど80%も赤）。帯を出さないときは赤にしない（閑の決定、API_CONTRACT_M2 13.7）。
 * 小数の誤差を避けるため、整数のまま 現在値×5 ≤ 最大値×4 で比べる。
 */
export function isLow(value: Pick<ResourceValue, "current" | "max">): boolean {
  return barRatio(value) !== null && value.current! * 5 <= value.max! * 4;
}
/** 帯の右側の文字（「10 / 13」、最大値なしは「3200」、空は「—」）。 */
export const statusText = (value: Pick<ResourceValue, "current" | "max">) => `${value.current ?? "—"}${value.max !== null ? ` / ${value.max}` : ""}`;
/**
 * 2列の帯1本ぶんの幅では項目名や数字が欠ける長い値か（Issue #65）。欠けるときは帯を2列ぶんの幅で出す。
 * 「9999 / 9999」までは1本ぶんに収まる。現在値は3文字ぶん、最大値なしでも「/ 最大値」の枠（3文字ぶん）は空けてある（board.css）。
 */
export function needsWideBar(value: Pick<ResourceValue, "current" | "max">): boolean {
  const current = value.current === null ? 1 : String(value.current).length;
  return Math.max(3, current) + (value.max === null ? 3 : String(value.max).length) > 8;
}

/** ログの発言者のアイコンと名前の色。 */
export interface LogSpeaker {
  /** 秘密カードの画像を出すか（匿名の発言）。 */
  secretArt: boolean;
  portraitAssetId: string | null;
  /** 名前の色（イメージカラーを暗い背景で読める明るさにしたもの）。 */
  color: string | null;
  /** 立ち絵がないときにアイコンに出す1文字。 */
  initial: string;
}
/**
 * ログの1行のアイコンと色。匿名の発言は、作成者の画面でも誰の発言か分からないようにする（アイコンも色も出さない）。
 * 盤面から外したキャラの発言は、名前の1文字だけ出す。
 */
export function logSpeaker(log: Log, state: BoardState, viewer: Viewer, library: LibraryLookup): LogSpeaker {
  if (log.isAnonymous) return { secretArt: true, portraitAssetId: null, color: null, initial: ANONYMOUS_NAME[0]! };
  const initial = [...(log.speakerDisplayName || "？")][0]!;
  const character = log.boardCharacterId ? state.characters.find((c) => c.id === log.boardCharacterId) : undefined;
  if (!character) return { secretArt: false, portraitAssetId: null, color: null, initial };
  const view = cardView(character, viewer, library);
  return {
    secretArt: view.secretArt,
    portraitAssetId: view.portraitAssetId,
    color: view.imageColor ? accentFor(view.imageColor).color : null,
    initial,
  };
}

/** 立ち絵の列で前に出すキャラ（いちばん新しい発言のキャラ）。匿名の発言では誰も前に出さない（誰の発言か分かってしまうため）。 */
export function latestSpeakerId(state: BoardState): string | null {
  const last = state.logs.at(-1);
  if (!last || last.isAnonymous) return null;
  return last.boardCharacterId ?? null;
}
