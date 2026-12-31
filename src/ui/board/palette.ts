import type { BoardCharacter, BoardCharacterSnapshot } from "../../shared/models";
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

/**
 * 追加行の★の目印。行の番号や駒（部屋ごとに変わる）ではなく、行の中身（名前と式）で覚える。
 * 行を消す・並べ替えても★は同じ行についていく（夏目 12-31「画面だけで直す」、決めごと「★はキャラ単位で」）。
 */
export function extraLineId(name: string, expression: string, repeat = 0): string {
  // 名前も式も同じ行が2つ以上あるときは、何番目の同じ行かで分ける（選んで送る行を取り違えない）。
  return "extra:" + JSON.stringify(repeat ? [name, expression, repeat] : [name, expression]);
}
function extraLineIds(rows: { name: string; expression: string }[]): string[] {
  const seen = new Map<string, number>();
  return rows.map(({ name, expression }) => {
    const id = extraLineId(name, expression);
    const repeat = seen.get(id) ?? 0;
    seen.set(id, repeat + 1);
    return extraLineId(name, expression, repeat);
  });
}

/** 追加行の表示名は送信しない。秘匿駒では技能と同じくダイスだけに S を補う。 */
export function additionalPaletteLines(c: BoardCharacter): PaletteLine[] {
  const secret = c.libraryVisibility === "creator" || c.secretPresentation === "anonymous";
  const rows = c.additionalPalette ?? [];
  const ids = extraLineIds(rows);
  return rows.map(({name,expression}, index) => {
    const dice = secret ? diceInput(expression) : null;
    const addSecret = dice && "expression" in dice && !/^s/i.test(dice.expression);
    return {
      id: ids[index], label: name || expression,
      command: addSecret ? "S" + expression : expression, target: "追加",
    };
  });
}

/**
 * 行の番号で覚えていたころの★（"extra:駒:番号"）を、この駒の今の行の中身の目印に読み替える。
 * ほかの部屋の駒の古い★は、その部屋で開いたときに読み替えるので残しておく。読み替えたら true。
 */
export function migrateExtraStars(stars: Set<string>, c: Pick<BoardCharacter, "id" | "additionalPalette">): boolean {
  let changed = false;
  const rows = c.additionalPalette ?? [];
  const ids = extraLineIds(rows);
  for (const id of [...stars]) {
    const old = /^extra:([^:"[]+):(\d+)$/.exec(id);
    if (!old || old[1] !== c.id) continue;
    stars.delete(id);
    changed = true;
    const now = ids[Number(old[2])];
    if (now) stars.add(now);
  }
  return changed;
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

export function favoritesFirst(lines: PaletteLine[], stars: Set<string>): PaletteLine[] {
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
export function filterPalette(lines: PaletteLine[], query: string): PaletteLine[] {
  const q = fold(query.trim());
  if (!q) return lines;
  return lines.filter((l) => fold(l.label).includes(q) || fold(l.command).includes(q));
}

function fold(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}
