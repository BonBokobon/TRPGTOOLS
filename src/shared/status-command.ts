import type { BoardAdditionalStatus } from "./models";

export const STATUS_COMMAND_ERROR = {
  INVALID_STATUS_COMMAND: "ステータス名と式を確認してください。例　:HP-3、:SAN-1d6、:MP=2d6+1",
  STATUS_UNSET: "現在値が未設定です。先に「=」で値を設定してください。",
  STATUS_OUT_OF_RANGE: "変更後の値が範囲外です。－10億から10億までにしてください。",
  STATUS_ROLL_FAILED: "出目を取得できなかったため、値を変更しませんでした。",
};

type Labels = readonly Pick<BoardAdditionalStatus, "label">[];

function statusNames(additional: Labels) {
  return ["HP", "MP", "SAN", ...additional.map(s => s.label)];
}

function statusLabel(source: string, additional: Labels) {
  return statusNames(additional)
    .sort((a, b) => b.length - a.length)
    .find(name => source.startsWith(name) && /^[+=-]/.test(source.slice(name.length).trimStart()));
}

/** Unknown names are chat. Recognize width mistakes only for routing, never for execution. */
export function isStatusCommand(text: string, additional: Labels = []) {
  const input = text.trimStart();
  if (!input.startsWith(":")) return false;
  const source = input.slice(1).trimStart();
  const narrow = (s: string) => s.replace(/[！-～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  const normalized = narrow(source);
  return statusNames(additional).map(narrow).some(name =>
    normalized.startsWith(name) && /^(?:[+=-]|$)/.test(normalized.slice(name.length).trimStart()));
}

type Term = { sign: number } & ({ value: number } | { count: number; sides: number });

/** Match a registered label before tokenizing. Labels may themselves contain +, - or =. */
export function parseStatusCommand(text: string, additional: Labels) {
  if (text.length > 4096 || /[\r\n]/.test(text) || !text.trimStart().startsWith(":")) return null;
  const source = text.trim().slice(1).trimStart();
  const label = statusLabel(source, additional);
  if (!label) return null;
  const rest = source.slice(label.length).trimStart();
  const operator = rest[0];
  const expression = rest.slice(1).trim();
  const terms: Term[] = [];
  const token = /([+-]?)\s*(\d+)(?:[dD](\d+))?\s*/y;
  let countTotal = 0;
  let memo = "";
  while (token.lastIndex < expression.length) {
    const pos = token.lastIndex;
    if (pos && /\s/.test(expression[pos - 1]) && !/[+-]/.test(expression[pos])) {
      memo = expression.slice(pos);
      // An incomplete calculation must not update the value using only its first term.
      if (/^(?:[*/×÷＋－＝=]|[0-9０-９]+(?:[dDｄＤ][0-9０-９]+)?$)/.test(memo)) return null;
      break;
    }
    const match = token.exec(expression);
    if (!match) return null;
    if (terms.length ? !match[1] : operator !== "=" && match[1]) return null;
    const sign = match[1] === "-" ? -1 : 1;
    const n = Number(match[2]);
    if (match[3] === undefined) {
      if (!Number.isSafeInteger(n)) return null;
      terms.push({ sign, value: n });
    } else {
      const sides = Number(match[3]);
      countTotal += n;
      if (n < 1 || countTotal > 200 || sides < 1 || sides > 10_000) return null;
      terms.push({ sign, count: n, sides });
    }
  }
  return terms.length ? { label, operator, terms, memo } : null;
}
