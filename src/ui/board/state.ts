// 盤面の状態と、画面に出す形への変換（Issue #55 の初回実装）。DOM を使わない部分だけをここに置き、テストする。
// サーバーは受け取る人ごとにキャラを隠して送る（room-protocol の presentCharacter・presentEvent）。この画面はその結果をそのまま使い、
// 隠された情報を推測で埋めない。
import type { BoardCharacter, LibraryCharacter, Log, RoomRole, RoomVariable } from "../../shared/models";
import { previewEffective } from "../characters/logic";
import { otherRoomsCount, type OtherRoomsSource } from "../other-rooms";
export { noOtherRooms, otherRoomsLabel, type OtherRoomsSource } from "../other-rooms";

/** 作成者以外に送られる、中身を隠した盤面キャラ（presentCharacter の戻り値）。 */
export interface HiddenBoardCharacter { id: string; secret: true; displayName: string; portraitAssetId?: string | null }
export type PresentedCharacter = BoardCharacter | HiddenBoardCharacter;
export const isHidden = (c: PresentedCharacter): c is HiddenBoardCharacter => "secret" in c && c.secret === true;

/** 盤面の「？？？」の表示名。匿名キャラは作成者の画面でもこの名前にする（Issue #55・SPEC 3.10）。 */
export const ANONYMOUS_NAME = "？？？";

export interface BoardState {
  roomId: string;
  revision: number;
  scene: Record<string, unknown>;
  characters: PresentedCharacter[];
  variables: Record<string, RoomVariable>;
  logs: Log[];
}
export interface SnapshotMessage {
  roomId: string; revision: number; scene: Record<string, unknown>;
  boardCharacters: Record<string, unknown>; variables: Record<string, RoomVariable>; logs: Log[];
}

const looksLikeCharacter = (value: unknown): value is PresentedCharacter =>
  !!value && typeof value === "object" && typeof (value as { id?: unknown }).id === "string";

export function fromSnapshot(snapshot: SnapshotMessage, revision: number): BoardState {
  return {
    roomId: snapshot.roomId,
    revision,
    scene: { ...snapshot.scene },
    characters: Object.values(snapshot.boardCharacters).filter(looksLikeCharacter),
    variables: { ...snapshot.variables },
    logs: [...snapshot.logs].sort((a, b) => a.sequence - b.sequence),
  };
}

/** room:event を当てた結果。sync-required のときは、受け取った内容では足りないので取り直す（resync）。 */
export type ApplyResult = { kind: "applied"; state: BoardState } | { kind: "resync" };
export function applyRoomEvent(state: BoardState, event: unknown, revision: number): ApplyResult {
  if (!event || typeof event !== "object") return { kind: "resync" };
  const e = event as { kind?: string } & Record<string, unknown>;
  const next: BoardState = { ...state, revision };
  switch (e.kind) {
    case "log:append": {
      const log = e.log as Log;
      if (!log || typeof log.id !== "string") return { kind: "resync" };
      next.logs = [...state.logs.filter((l) => l.id !== log.id), log].sort((a, b) => a.sequence - b.sequence);
      return { kind: "applied", state: next };
    }
    case "board-character:upsert": {
      const character = e.character;
      if (!looksLikeCharacter(character)) return { kind: "resync" };
      const exists = state.characters.some((c) => c.id === character.id);
      next.characters = exists ? state.characters.map((c) => c.id === character.id ? character : c) : [...state.characters, character];
      return { kind: "applied", state: next };
    }
    case "board-character:remove": {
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

export interface ResourceValue { label: "HP" | "MP" | "SAN"; current: number | null; max: number | null }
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
  /** 作成者向けの注意（匿名キャラは自分の画面でも？？？と出る）。 */
  note: string | null;
}

/** キャラ庫で今見られるキャラ（イメージカラーの手元の出どころ）。 */
export type LibraryLookup = (libraryCharacterId: string) => LibraryCharacter | undefined;

export function resourceValues(c: BoardCharacter): ResourceValue[] {
  const snapshot = c.snapshot;
  let max: ReturnType<typeof previewEffective> | null = null;
  try {
    max = previewEffective(snapshot as unknown as Parameters<typeof previewEffective>[0]);
  } catch {
    max = null; // 古い snapshot で能力値や技能が欠けている。現在値だけ出す。
  }
  const d = snapshot.derived;
  return [
    { label: "HP", current: d?.hp?.current ?? null, max: max?.hpMax ?? null },
    { label: "MP", current: d?.mp?.current ?? null, max: max?.mpMax ?? null },
    { label: "SAN", current: d?.san?.current ?? null, max: max?.sanMax ?? null },
  ];
}

export function displayNameOf(c: PresentedCharacter): string {
  if (isHidden(c)) return c.displayName || ANONYMOUS_NAME;
  if (c.secretPresentation === "anonymous") return ANONYMOUS_NAME;
  return c.displayNameOverride?.trim() || c.name;
}

export function cardView(c: PresentedCharacter, viewer: Viewer, library: LibraryLookup): CardView {
  if (isHidden(c)) {
    const anonymous = !("portraitAssetId" in c);
    return {
      id: c.id, name: displayNameOf(c), secretArt: anonymous, portraitAssetId: anonymous ? null : c.portraitAssetId ?? null,
      values: null, imageColor: null, dead: false, mine: false, removable: false, libraryCharacterId: null, note: null,
    };
  }
  const mine = c.creatorPlayerId === viewer.playerId;
  const anonymous = c.secretPresentation === "anonymous";
  // 盤面キャラにはまだイメージカラーが載っていない（SPEC 3.11、サーバー側の後続）。見られるキャラは、キャラ庫の今の色を使う。
  const fromBoard = (c as BoardCharacter & { imageColor?: unknown }).imageColor;
  const imageColor = typeof fromBoard === "string" ? fromBoard : library(c.libraryCharacterId)?.data.imageColor ?? null;
  return {
    id: c.id,
    name: displayNameOf(c),
    secretArt: anonymous,
    portraitAssetId: anonymous ? null : c.portraitAssetId,
    // 匿名キャラは作成者の画面でも値を出さない（Issue #55: 作成者向けの詳しい中身も、この盤面UIでは出さない）。
    values: anonymous ? null : resourceValues(c),
    // 匿名キャラは作成者の画面でも色を出さない（作成者以外と見た目をそろえる）。
    imageColor: anonymous ? null : imageColor,
    dead: c.snapshot.status === "dead",
    mine,
    removable: canWrite(viewer) && (c.libraryVisibility === "everyone" || mine),
    libraryCharacterId: anonymous && !mine ? null : c.libraryCharacterId,
    note: anonymous && mine ? "あなたが？？？で出したキャラです。ほかの人には名前も立ち絵も見えません。盤面では値も伏せています。" : null,
  };
}

export interface SpeakerOption { value: string; label: string; boardCharacterId: string | null }
/**
 * 発言者に選べる人とキャラ。自分（キャラなし）と、自分が動かせる盤面キャラ。
 * 中身が隠されて届いたキャラ（作成者以外の秘匿キャラ・匿名キャラ）は選べない。匿名キャラは作成者でも「？？？」と出す。
 */
export function speakerOptions(state: BoardState, viewer: Viewer, playerName: string): SpeakerOption[] {
  const options: SpeakerOption[] = [{ value: "", label: `${playerName}（キャラなし）`, boardCharacterId: null }];
  let anonymousCount = 0;
  const anonymousTotal = state.characters.filter((c) => !isHidden(c) && c.secretPresentation === "anonymous" && c.creatorPlayerId === viewer.playerId).length;
  for (const c of state.characters) {
    if (isHidden(c)) continue;
    const mine = c.creatorPlayerId === viewer.playerId;
    if (c.secretPresentation === "anonymous" && !mine) continue;
    if (c.libraryVisibility === "creator" && !mine) continue;
    let label = displayNameOf(c);
    // 自分の匿名キャラが2人以上いると見分けられないので、出した順の番号だけ付ける（名前は出さない）。
    if (c.secretPresentation === "anonymous" && anonymousTotal > 1) label = `${ANONYMOUS_NAME}（${++anonymousCount}）`;
    options.push({ value: c.id, label, boardCharacterId: c.id });
  }
  return options;
}

/** 盤面から外すときの注意。差分の計算（2-2）ができるまでは、HP・MP・SAN の現在値と状態だけを手元で比べる仮置き。 */
export function removalWarning(c: PresentedCharacter, library: LibraryLookup): string[] {
  if (isHidden(c)) return [];
  const lib = library(c.libraryCharacterId);
  if (!lib) return [];
  const lines: string[] = [];
  const board = c.snapshot.derived;
  const pairs: [string, number | null | undefined, number | null | undefined][] = [
    ["HP", board?.hp?.current, lib.data.derived.hp.current],
    ["MP", board?.mp?.current, lib.data.derived.mp.current],
    ["SAN", board?.san?.current, lib.data.derived.san.current],
  ];
  for (const [label, onBoard, inLibrary] of pairs) {
    if ((onBoard ?? null) !== (inLibrary ?? null)) lines.push(`${label}: キャラ庫 ${inLibrary ?? "—"} → 盤面 ${onBoard ?? "—"}`);
  }
  if (c.snapshot.status !== lib.status) lines.push("状態がキャラ庫と違います");
  // 匿名キャラは値を出さない（作成者の画面でも）。違いがあることだけ伝える。
  if (c.secretPresentation === "anonymous" && lines.length > 0) return ["盤面の値や状態がキャラ庫と違います"];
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
    .filter((c) => c.visibility === "everyone" || c.creatorPlayerId === viewer.playerId)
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
  FORBIDDEN: "この操作はできません。",
  BOARD_CHARACTER_NOT_FOUND: "そのキャラはもう盤面にいません。",
  CHARACTER_NOT_FOUND: "キャラ庫にそのキャラが見つかりません。",
  CHARACTER_REVISION_CONFLICT: "キャラ庫のキャラが変わりました。一覧を読み直してから、もう一度連れてきてください。",
  SECRET_PRESENTATION_CONFLICT: "見せ方は、前に盤面へ出したときのまま変えられません。",
  ASSET_NOT_FOUND: "立ち絵の画像が見つかりません。",
  INVALID_MESSAGE: "送れない内容です。",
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
    scope: log.visibility === "kp" ? "KPだけ" : log.visibility === "players" ? "一部の人だけ" : null,
  };
}
