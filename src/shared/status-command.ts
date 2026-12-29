import type { BoardAdditionalStatus } from "./models";

export const STATUS_COMMAND_ERROR = {
  INVALID_STATUS_COMMAND: "ステータス名と式を確認してください。例　:HP-3、:SAN-1d6、:MP=2d6+1",
  STATUS_UNSET: "現在値が未設定です。先に「=」で値を設定してください。",
  STATUS_OUT_OF_RANGE: "変更後の値が範囲外です。－10億から10億までにしてください。",
  STATUS_ROLL_FAILED: "出目を取得できなかったため、値を変更しませんでした。",
};

export function isStatusCommand(text: string) {
  return text.trimStart().startsWith(":");
}

type Term = { sign: number } & ({ value: number } | { count: number; sides: number });

/** Match a registered label before tokenizing. Labels may themselves contain +, - or =. */
export function parseStatusCommand(text: string, additional: readonly Pick<BoardAdditionalStatus, "label">[]) {
  if (!isStatusCommand(text) || /[\r\n]/.test(text) || text.length > 4096) return null;
  const source = text.trim().slice(1).trimStart();
  const label = ["HP", "MP", "SAN", ...additional.map(s => s.label)]
    .sort((a, b) => b.length - a.length)
    .find(name => source.startsWith(name) && /^[+=-]/.test(source.slice(name.length).trimStart()));
  if (!label) return null;
  const rest = source.slice(label.length).trimStart();
  const operator = rest[0];
  const expression = rest.slice(1).trim();
  const terms: Term[] = [];
  const token = /([+-]?)\s*(\d+)(?:[dD](\d+))?\s*/y;
  let countTotal = 0;
  while (token.lastIndex < expression.length) {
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
  return terms.length ? { label, operator, terms } : null;
}
