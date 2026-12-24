import type { BoardCharacterSnapshot } from "../../shared/models";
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

export function favoriteKey(room: string, player: string, character: string): string {
  return "trpgtools.board.favorites." + JSON.stringify([room, player, character]);
}

export function readFavorites(raw: string | null): Set<string> {
  try {
    const values: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(values) && values.every(x => typeof x === "string")) return new Set(values);
  } catch { /* 壊れた設定は空として開く */ }
  return new Set();
}

export function favoritesFirst(lines: PaletteLine[], stars: Set<string>): PaletteLine[] {
  return [...lines.filter(l => stars.has(l.id)), ...lines.filter(l => !stars.has(l.id))];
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
