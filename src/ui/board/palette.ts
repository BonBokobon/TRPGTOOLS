// チャットパレット（夏目 12-19「キャラクターが持っている技能を参照し、チャットパレットで入力できるようにして」）。
// ココフォリアのチャットパレットと同じく、1行が1つのダイス。中身はココフォリア書き出しと同じ並びで作り、
// 盤面のキャラの今の値（盤面で変えた HP・SAN や技能）で {SAN} などの変数を数字に置き換える。
import type { BoardCharacterSnapshot, LibraryCharacter } from "../../shared/models";
import { toCcfoliaPiece } from "../characters/ccfolia";
import { parseDice } from "./dice";

export interface PaletteLine {
  /** 【】の中の名前（目星、正気度ロール など）。 */
  label: string;
  /** 発言欄に入れる1行（CCB<=65 【目星】）。 */
  command: string;
}

/** 盤面のキャラの値で作ったチャットパレット。いまのダイスで振れない行（古い DB の式など）は出さない。 */
export function chatPalette(character: LibraryCharacter, snapshot: BoardCharacterSnapshot): PaletteLine[] {
  const data = { ...character.data, abilities: snapshot.abilities, derived: snapshot.derived, skills: snapshot.skills };
  const piece = toCcfoliaPiece({ ...character, data }).data;
  const vars = new Map<string, string>();
  for (const s of piece.status) vars.set(s.label, String(s.value));
  for (const p of piece.params) vars.set(p.label, p.value);

  const lines: PaletteLine[] = [];
  for (const raw of piece.commands.split("\n")) {
    const match = raw.match(/^(\S+) 【(.+)】$/);
    if (!match) continue;
    let missing = false;
    let head = match[1]!.replace(/\{([^}]+)\}/g, (_, name: string) => {
      const value = vars.get(name);
      if (value === undefined) missing = true;
      return value ?? "";
    });
    if (missing) continue;
    // 「CCB<=12*5」のような掛け算は、いまのダイスが読めないので先に数字にする。
    head = head.replace(/^(CCB?<=)(\d+)\*(\d+)$/i, (_, op: string, a: string, b: string) => `${op}${Number(a) * Number(b)}`);
    // DB が「+0」「-1D4」のとき、「1d3+0」「1d3-1D4」になるので式としてそのまま振れる。
    const command = `${head} 【${match[2]!}】`;
    if (parseDice(command, () => 0).kind !== "roll") continue;
    lines.push({ label: match[2]!, command });
  }
  return lines;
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
