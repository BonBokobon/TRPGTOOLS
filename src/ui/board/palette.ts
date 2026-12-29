import type { BoardCharacterSnapshot } from "../../shared/models";
import type { PaletteEntry } from "../../shared/board-palette";
import { rollCommands } from "../characters/ccfolia";
import { diceInput } from "./dice";
import { skillName } from "./values";

export interface PaletteLine {
  id: string;
  label: string;
  command: string;
  target: string;
}

/** 即振りのボタン・パレット・ログで同じ名前にする（閑 12-25、Issue #107。秘匿のときも同じ）。 */
export const SAN_CHECK_LABEL = "正気度判定";
export const sanCheckLabel = (current: number) => current <= 0 ? SAN_CHECK_LABEL + "・出目のみ" : SAN_CHECK_LABEL;

export function sanCheck(current: number | null, secret: boolean) {
  if (current == null) return null;
  const prefix = secret ? "S" : "";
  return current <= 0
    ? `${prefix}1D100 【${sanCheckLabel(current)}】`
    : `${prefix}CCB<=${current} 【${sanCheckLabel(current)}】`;
}

/** 現在の盤面だけから組み立てる。技能の名前や値を式から逆算しない。 */
export function chatPalette(snapshot: BoardCharacterSnapshot, secret = false): PaletteLine[] {
  const piece = rollCommands(snapshot);
  const vars = new Map<string, string>();
  for (const s of piece.status) vars.set(s.label, String(s.value));
  for (const p of piece.params) vars.set(p.label, p.value);
  const names = new Map(snapshot.skills.map(s => ["skill:" + s.id, skillName(s, snapshot.nativeLanguageName)]));
  const lines: PaletteLine[] = [];
  for (const row of piece.lines) {
    // 外部書き出し用の初期値で未設定のSANを補わない。
    if (row.id === "san") {
      const current = snapshot.derived.san.current;
      const command = sanCheck(current, secret);
      if (command && current != null) lines.push({
        id: row.id, label: sanCheckLabel(current),
        target: current <= 0 ? "1D100" : String(current), command,
      });
      continue;
    }
    const label = (names.get(row.id) ?? row.label).replace(/[\r\n]+/g, " ");
    let head = row.head.replace(/\{([^}]+)\}/g, (ref, name: string) => vars.get(name) ?? ref);
    head = head.replace(/^(CCB?<=)(\d+)\*(\d+)$/i, (_, op: string, a: string, b: string) => op + String(Number(a) * Number(b)));
    const command = `${secret ? "S" : ""}${head} 【${label}】`;
    const dice = diceInput(command);
    if (!dice || "error" in dice) continue;
    lines.push({ id: row.id, label, command, target: head.replace(/^CCB?<=/i, "") });
  }
  return lines;
}

/** ★はキャラ単位で覚える（夏目 12-26「★はキャラ単位で」）。部屋が変わっても同じキャラなら同じ★。 */
export function favoriteKey(player: string, character: string): string {
  return FAVORITE_PREFIX + JSON.stringify([player, character]);
}
const FAVORITE_PREFIX = "trpgtools.board.favorites.";

export function readFavorites(raw: string | null): Set<string> {
  try {
    const values: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(values) && values.every(x => typeof x === "string")) return new Set(values);
  } catch { /* 壊れた設定は空として開く */ }
  return new Set();
}

/**
 * 以前は部屋ごとに覚えていた（キー [部屋, プレイヤー, キャラ]）。同じプレイヤーとキャラの★を
 * 部屋をまたいでまとめ、読み替えたあと消してよい古いキーを返す。
 */
export function legacyFavorites(keys: string[], read: (key: string) => string | null, player: string, character: string) {
  const stars = new Set<string>();
  const legacy: string[] = [];
  for (const key of keys) {
    if (!key.startsWith(FAVORITE_PREFIX)) continue;
    let parts: unknown;
    try { parts = JSON.parse(key.slice(FAVORITE_PREFIX.length)); } catch { continue; }
    if (!Array.isArray(parts) || parts.length !== 3 || parts[1] !== player || parts[2] !== character) continue;
    legacy.push(key);
    for (const id of readFavorites(read(key))) stars.add(id);
  }
  return { stars, legacy };
}

export function favoritesFirst<T extends PaletteLine>(lines: T[], stars: Set<string>): T[] {
  return [...lines.filter(l => stars.has(l.id)), ...lines.filter(l => !stars.has(l.id))];
}

/**
 * パレットの1行を発言欄に入れる。書きかけは消さない（夏目 12-26「3点とも入れて」）。
 * 式は先頭でないと振れないので、式を前に置き、書きかけはそのあとにコメントとして残す。
 * 先頭がすでにパレットの行（「式 【名前】」）なら、その行だけを差しかえる。
 */
export function insertPaletteLine(current: string, command: string): string {
  const text = current.trim();
  if (!text) return command;
  const picked = /^(\S+) 【[^】\n]*】(?=\s|$)/.exec(text);
  const dice = picked ? diceInput(picked[1]) : null;
  const rest = (dice && !("error" in dice) ? text.slice(picked![0].length) : text).trim();
  return rest ? `${command} ${rest}` : command;
}

/** 絞り込み: 名前かコマンドに入っている行だけ（ひらがな・カタカナ・全角半角は区別しない）。 */
export function filterPalette<T extends PaletteLine>(lines: T[], query: string): T[] {
  const q = fold(query.trim());
  if (!q) return lines;
  return lines.filter((l) => fold(l.label).includes(q) || fold(l.command).includes(q));
}

function fold(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

// ---------- 追加チャットパレット（#123、DICE_PROCESSING_SPEC §5） ----------
// 盤面の駒ごとに、自分で「名前 式」の行を足す。保存はサーバーで全行まとめて検証する（API_CONTRACT_M2 §17）。

/** 保存してある行を編集欄の文字にする（1行に「名前 式」）。 */
export function paletteText(entries: readonly PaletteEntry[] | undefined): string {
  return (entries ?? []).map(e => `${e.name} ${e.expression}`).join("\n");
}

/** 空白区切りの choice（choice 東 西）。後ろに【名前】を付けると選択肢に混ざるので、そのまま入れる。 */
const SPACED_CHOICE = /^s?choice\d*\s/i;

/**
 * 追加の1行を発言欄に入れる文字にする。
 * ダイスの式なら、自動の行と同じく後ろに【名前】を付ける（ログで何の判定か分かるように）。秘匿で振るキャラなら先頭に S を付ける。
 * ダイスでない行（あいさつなど）は、式の部分をそのまま発言にする。
 */
export function additionalCommand(entry: PaletteEntry, secret: boolean): { command: string; alone: boolean } {
  const dice = diceInput(entry.expression);
  if (!dice || "error" in dice) return { command: entry.expression, alone: false };
  const head = secret && !/^s/i.test(dice.expression) ? "S" + entry.expression : entry.expression;
  if (SPACED_CHOICE.test(head)) return { command: head, alone: true };
  return { command: `${head} 【${entry.name.replace(/[【】]/g, "")}】`, alone: false };
}

/**
 * パレットの一覧に出す追加の行。自動の行の下に、保存した順で並べる。
 * ★は名前と式で覚える（並べ替えや行の追加で★がずれないように）。同じ名前と式の行は★も一緒。
 */
export function additionalLines(entries: readonly PaletteEntry[] | undefined, secret: boolean): (PaletteLine & { alone: boolean })[] {
  return (entries ?? []).map((entry) => {
    const { command, alone } = additionalCommand(entry, secret);
    return { id: additionalLineId(entry), label: entry.name, target: entry.expression, command, alone };
  });
}
export const additionalLineId = (entry: PaletteEntry) => "add:" + JSON.stringify([entry.name, entry.expression]);

/** 前に入れたパレットの行だけ（書きかけなし）が発言欄にあるか。choice のように後ろに何も足せない行は、これのときだけ差しかえる。 */
export function onlyPaletteLine(current: string): boolean {
  const text = current.trim();
  return !text || insertPaletteLine(text, "") === "";
}
