import { formatPaletteEntry, parseBoardPalette, type PaletteLineError } from "../../shared/board-palette";
import type { BoardAdditionalStatus } from "../../shared/models";
import { isStatusCommand, parseStatusCommand } from "../../shared/status-command";
import { diceInput } from "./dice";

type PasteError = PaletteLineError & { source: "current" | "paste" };
export type PalettePaste =
  | { ok: true; draft: string; added: number }
  | { ok: false; commands: string; errors: PasteError[] };

/** 式やキャラ情報を実行・展開せず、貼り付けた行と行番号を維持する。 */
function paletteSource(clipboard: string): { commands: string } | { error: string } {
  // {ラベル}D6 などで始まるパレットを JSON と取り違えない。
  if (!/^\s*(?:\{\s*(?:"|\}|$)|\[\s*\{)/.test(clipboard)) return { commands: clipboard };
  try {
    const piece = JSON.parse(clipboard.trim());
    if (piece?.kind === "character" && typeof piece.data?.commands === "string") {
      return { commands: piece.data.commands };
    }
  } catch {
    return { error: "駒のJSONを読み取れません。全体をコピーし直してください。" };
  }
  return { error: "駒のJSONにチャットパレットが見つかりません。" };
}

/** 繰り返しの本体、括弧内の選択肢、変数名の空白は説明の区切りにしない。 */
function splitCommand(row: string) {
  // 全角を判定用にだけ揃える。添字を元の文字列に戻せるよう一文字ずつ変換する。
  const normalized = row.replace(/[！-～　]/g, c => c.normalize("NFKC"));
  const prefix = /^s?(?:x|rep(?:eat)?)\d+\s+/i.exec(normalized)?.[0] ?? "";
  const body = normalized.slice(prefix.length);
  // 空白区切りの choice は最後まで選択肢。説明と推測して末尾を落とさない。
  if (/^s?choice\d*\s/i.test(body)) return { expression: row, note: "" };
  let depth = 0;
  for (let i = prefix.length; i < normalized.length; i++) {
    const c = normalized[i];
    if ("{[(".includes(c)) depth++;
    else if ("}])".includes(c) && depth) depth--;
    else if (!depth && /\s/.test(c)) {
      return { expression: row.slice(0, i), note: row.slice(i).trim() };
    }
  }
  return { expression: row, note: "" };
}

type Additional = readonly Pick<BoardAdditionalStatus, "label">[];

function convertRow(row: string, additional: Additional) {
  if (/^(?:\/\/|\/\s*var(?:\s|$))/i.test(row)) {
    return { error: "変数定義やコメント行は取り込めません。内容を確認して行を取り除いてください。" };
  }
  const status = isStatusCommand(row, additional);
  const dice = status ? null : diceInput(row);
  if (dice && "error" in dice) return { error: dice.error };
  if (!status && !dice) return { text: formatPaletteEntry({name:"",expression:row}) };

  let expression = row, note = "";
  if (status) {
    note = parseStatusCommand(row, additional)?.memo ?? "";
    if (note) expression = row.slice(0, -note.length).trimEnd();
  } else {
    ({ expression, note } = splitCommand(row));
  }
  const name = note.replace(/^【(.*)】$/u, "$1").replace(/\s/g, "") || expression.replace(/\s/g, "");
  return { text: formatPaletteEntry({name,expression}) };
}

/** 現在の入力欄と貼り付けを別に受け取る。成功時も未保存の下書きだけを返す。 */
export function previewCcfoliaPalette(current: string, clipboard: string, additional: Additional = []): PalettePaste {
  const source = paletteSource(clipboard);
  if ("error" in source || !source.commands.trim()) {
    const reason = "error" in source ? source.error : "貼り付ける行がありません。";
    return { ok: false, commands: "", errors: [{ source: "paste", line: 1, input: "", reason }] };
  }
  const errors: PasteError[] = [];
  const rows: { line: number; input: string; text: string }[] = [];
  for (const [i, input] of source.commands.split(/\r\n?|\n/).entries()) {
    const row = input.trim();
    if (!row) continue;
    const result = convertRow(row, additional);
    if (result.error !== undefined) {
      errors.push({ source: "paste", line: i + 1, input, reason: result.error });
      continue;
    }
    rows.push({ line: i + 1, input, text: result.text });
  }

  // 保存時と同じ検査を行い、変換後の行番号を元の入力欄・貼り付け元へ戻す。
  const prefix = current && !/[\r\n]$/.test(current) ? current + "\n" : current;
  const offset = prefix.split(/\r\n?|\n/).length - 1;
  const draft = prefix + rows.map(r => r.text).join("\n");
  for (const issue of parseBoardPalette(draft).errors) {
    const row = rows[issue.line - offset - 1];
    if (row) errors.push({ source: "paste", line: row.line, input: row.input, reason: issue.reason });
    else errors.push({ source: "current", ...issue });
  }
  if (errors.length) {
    errors.sort((a, b) => a.source === b.source ? a.line - b.line : a.source === "current" ? -1 : 1);
    return { ok: false, commands: source.commands, errors };
  }
  return { ok: true, draft, added: rows.length };
}
