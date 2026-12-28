// 盤面の通常ダイス（Issue #55 の初回実装）。BCDice の移植（TASKS 2-4）までの仮置き。
// 対応する書き方は、ふつうの加減算のダイス式（1d100、2d6+3、1d3+2d6）と、クトゥルフ神話TRPG の技能判定（CCB<=75、CC<=50）だけ。
// 結果の書き方は BCDice に寄せる（「(1D100<=75) ＞ 32 ＞ 成功」）。行の後ろの文字は技能名などのラベルとして残す。
import { cryptoRandom, type Random } from "../characters/logic";

export type DiceOutcome = "critical" | "success" | "failure" | "fumble";
export interface DiceRoll {
  /** 入力どおりのコマンド（前後の空白は除く）。 */
  command: string;
  /** 結果の1行（BCDice 風）。ログの本文に入れる。 */
  result: string;
  total: number;
  rolls: number[];
  outcome: DiceOutcome | null;
}
export type DiceParse =
  | { kind: "roll"; roll: DiceRoll }
  | { kind: "not-dice" }
  | { kind: "unsupported"; message: string };

const MAX_DICE = 100;
const MAX_SIDES = 1000;
const OUTCOME_LABELS: Record<DiceOutcome, string> = { critical: "決定的成功", success: "成功", failure: "失敗", fumble: "致命的失敗" };
export const outcomeLabel = (outcome: DiceOutcome) => OUTCOME_LABELS[outcome];

const rollDie = (sides: number, random: Random) => Math.floor(random() * sides) + 1;
/** 全角の英数字・記号を半角へ（ＣＣＢ＜＝７５ でも振れるように）。 */
const toHalfWidth = (text: string) =>
  text.replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/　/g, " ");

/** 1行の入力がダイスなら振る。ダイスでなければ not-dice（ふつうの発言）。 */
export function parseDice(input: string, random: Random = cryptoRandom): DiceParse {
  const line = input.trim();
  if (!line || line.includes("\n")) return { kind: "not-dice" };
  const [head = "", ...rest] = toHalfWidth(line).split(/\s+/);
  const label = rest.join(" ");
  // シークレットダイス（s 接頭辞）は TASKS 3-5。間違って全員に見せないよう、ここでは送らない。
  if (/^s(ccb?|\d*d\d+)/i.test(head)) return { kind: "unsupported", message: "シークレットダイス（先頭の s）はまだ使えません。" };

  const check = head.match(/^(CCB|CC)<=(\d{1,3})$/i);
  if (check) {
    const rule = check[1]!.toUpperCase() as "CC" | "CCB";
    const target = Number(check[2]);
    const total = rollDie(100, random);
    // 5%ルール（CCB）は 1〜5 で決定的成功・96〜100 で致命的失敗。1%ルール（CC）は 1 と 100 だけ。
    const critical = rule === "CCB" ? total <= 5 : total === 1;
    const fumble = rule === "CCB" ? total >= 96 : total === 100;
    const success = total <= target;
    const outcome: DiceOutcome = success ? (critical ? "critical" : "success") : (fumble ? "fumble" : "failure");
    return {
      kind: "roll",
      roll: { command: line, total, rolls: [total], outcome, result: `(1D100<=${target}) ＞ ${total} ＞ ${OUTCOME_LABELS[outcome]}` },
    };
  }

  // 1d100 / 2d6+3 / 1d3+2d6-1 のような式。項は「NdM」か整数。
  if (!/^[+-]?(\d*d\d+|\d+)([+-](\d*d\d+|\d+))*$/i.test(head) || !/d/i.test(head)) return { kind: "not-dice" };
  const terms = head.match(/[+-]?(\d*d\d+|\d+)/gi) ?? [];
  let total = 0;
  const rolls: number[] = [];
  const shown: string[] = [];
  for (const term of terms) {
    const sign = term.startsWith("-") ? -1 : 1;
    const body = term.replace(/^[+-]/, "");
    const dice = body.match(/^(\d*)d(\d+)$/i);
    const prefix = shown.length === 0 ? (sign < 0 ? "-" : "") : sign < 0 ? "-" : "+";
    if (dice) {
      const count = dice[1] ? Number(dice[1]) : 1;
      const sides = Number(dice[2]);
      if (count < 1 || count > MAX_DICE || sides < 1 || sides > MAX_SIDES) {
        return { kind: "unsupported", message: `ダイスは ${MAX_DICE} 個・${MAX_SIDES} 面までです。` };
      }
      const values = Array.from({ length: count }, () => rollDie(sides, random));
      rolls.push(...values);
      const sum = values.reduce((a, b) => a + b, 0);
      total += sign * sum;
      shown.push(`${prefix}${sum}[${values.join(",")}]`);
    } else {
      total += sign * Number(body);
      shown.push(`${prefix}${body}`);
    }
  }
  const expression = terms.map((t) => t.replace(/d/i, "D")).join("").replace(/^\+/, "");
  const detail = shown.join("");
  // 1個だけ振ったとき（1D100 など）は BCDice と同じく途中を省く。
  const single = terms.length === 1 && rolls.length === 1;
  const result = single || detail === String(total) ? `(${expression}) ＞ ${total}` : `(${expression}) ＞ ${detail} ＞ ${total}`;
  return { kind: "roll", roll: { command: line, total, rolls, outcome: null, result } };
}

/** ログの本文。1行目が入力、2行目が結果。匿名キャラのログは payload が消えるので、結果は本文にも残す。 */
export const diceContent = (roll: DiceRoll) => `${roll.command}\n${roll.result}`;
/** ログの payload（数字だけ。名前や ID は入れない）。 */
export const dicePayload = (roll: DiceRoll) => ({ dice: { total: roll.total, rolls: roll.rolls, outcome: roll.outcome } });

/** ログの本文と payload から、結果の行と判定を取り出す（payload が消えていても本文から読む）。 */
export function readDiceLog(content: string, payload: Record<string, unknown>): { command: string; result: string; outcome: DiceOutcome | null } {
  const [command = "", ...rest] = content.split("\n");
  const result = rest.join("\n");
  const fromPayload = (payload.dice as { outcome?: unknown } | undefined)?.outcome;
  const outcome = typeof fromPayload === "string" && fromPayload in OUTCOME_LABELS ? fromPayload as DiceOutcome
    : (Object.entries(OUTCOME_LABELS) as [DiceOutcome, string][])
      .sort((a, b) => b[1].length - a[1].length)
      .find(([, text]) => result.endsWith(`＞ ${text}`))?.[0] ?? null;
  return { command, result, outcome };
}

/**
 * ダイスの結果の文から、最終出目（最後に出てくる数）を切り出す（夏目 12-18: 色をつけて強調する）。
 * 「(1D100<=62) ＞ 40 ＞ 成功」なら 40、「(2D6+3) ＞ 7[3,4]+3 ＞ 10」なら 10。数がなければ final は空。
 */
export function splitDiceResult(result: string): { before: string; final: string; after: string } {
  const parts = result.split(" ＞ ");
  for (let i = parts.length - 1; i >= 1; i -= 1) {
    if (/^-?\d+$/.test(parts[i]!.trim())) {
      return {
        before: parts.slice(0, i).join(" ＞ ") + " ＞ ",
        final: parts[i]!.trim(),
        after: i < parts.length - 1 ? " ＞ " + parts.slice(i + 1).join(" ＞ ") : "",
      };
    }
  }
  return { before: result, final: "", after: "" };
}

/** 発言欄の上に並べるダイスの面（2026-12-15 閑要望）。 */
export const SHORTCUT_SIDES = [3, 4, 6, 8, 10, 12, 20, 100] as const;

/**
 * ダイスのボタンを押したときの、発言欄の新しい中身。
 * 先頭がダイス式（1d6、1d3+2d6+1 など）なら、押した面の個数を1つ増やす（面の小さい順に並べ、足す数などはそのまま後ろに残す）。
 * 先頭がダイス式でなければ、先頭に「1dN 」を足し、元の文字は技能名などのラベルとして後ろに残す。
 */
/** 発言欄の先頭のダイス式から、面ごとの個数を数える（ダイスのボタンの右上に出す数）。先頭がダイス式でなければ空。 */
export function shortcutDieCounts(text: string): Map<number, number> {
  const counts = new Map<number, number>();
  const match = text.match(/^\s*(\S+)/);
  if (!match) return counts;
  const head = toHalfWidth(match[1]!);
  if (!/^[+-]?(\d*d\d+|\d+)([+-](\d*d\d+|\d+))*$/i.test(head)) return counts;
  for (const term of head.match(/[+-]?(\d*d\d+|\d+)/gi) ?? []) {
    const dice = term.match(/^\+?(\d*)d(\d+)$/i);
    if (!dice) continue;
    const s = Number(dice[2]);
    counts.set(s, (counts.get(s) ?? 0) + (dice[1] ? Number(dice[1]) : 1));
  }
  return counts;
}

export function addShortcutDie(text: string, sides: number): string {
  const match = text.match(/^\s*(\S+)([\s\S]*)$/);
  if (!match) return `1d${sides}`;
  const head = toHalfWidth(match[1]!);
  const rest = match[2]!;
  if (!/^[+-]?(\d*d\d+|\d+)([+-](\d*d\d+|\d+))*$/i.test(head) || !/d/i.test(head)) return `1d${sides} ${text.trimStart()}`;
  const counts = new Map<number, number>();
  const others: string[] = [];
  for (const term of head.match(/[+-]?(\d*d\d+|\d+)/gi) ?? []) {
    const dice = term.match(/^\+?(\d*)d(\d+)$/i);
    if (dice) {
      const s = Number(dice[2]);
      counts.set(s, (counts.get(s) ?? 0) + (dice[1] ? Number(dice[1]) : 1));
    } else {
      others.push(/^[+-]/.test(term) ? term : `+${term}`);
    }
  }
  counts.set(sides, (counts.get(sides) ?? 0) + 1);
  const dice = [...counts.entries()].sort((a, b) => a[0] - b[0]).map(([s, n]) => `${n}d${s}`).join("+");
  return `${dice}${others.join("")}${rest}`;
}

/** Classify before sending. Never execute a trial roll on the client. */
export function diceInput(text:string): {expression:string} | {error:string} | null {
  const expression=text.trim().replace(/\{[^{}]*\}|[！-～　]/g,part=>
    part.startsWith("{") ? part : part.normalize("NFKC"));
  const normalized=expression.replace(/\{[^{}]+\}/g,"0").replace(/×/g,"*").replace(/÷/g,"/");
  const dice=/^(?:[+()*/.\d-]*d(?=[\d(])|ccb?(?=[<>=\d])|cbrb?(?=[(<\d])|choice\d*(?=[\s[(])|resb?(?=[(<\d])|c(?=[+(-])|\d+(?:[bru]|t[yz])\d|(?:repeat|rep|x)\d+\s+\S|bcdiceversion(?:\s|$))/i;
  const secret=/^s/i.test(normalized);
  const body=secret ? normalized.slice(1) : normalized;
  if (secret && ((/^\s/.test(body) && dice.test(body.trimStart())) ||
      /^\s*\d+\s*x\s*\d*d\d/i.test(body) || /^x\d+\d*d\d/i.test(body))) {
    return {error:"秘匿ダイスは S1D6、3回振る場合は Sx3 1D6 と入力してください。"};
  }
  if (dice.test(body)) return {expression};
  if (secret && /^s\s*\{/i.test(expression)) return {error:"秘匿する式は S1D6+{ラベル} のように入力してください。"};
  return null;
}

// ---------- ダイス履歴のダイアログ ----------

/** 履歴の結果の行。最終出目を色で強調するため、チャットのログと同じく前・最終出目・後ろに分ける（夏目 12-25）。 */
export function historyResult(finalText: string | undefined, dice: number[] | undefined, outcomeText: string | undefined):
  { before: string; final: string; after: string; outcome: DiceOutcome | null } {
  const outcome = (Object.entries(OUTCOME_LABELS) as [DiceOutcome, string][])
    .find(([, text]) => text === outcomeText)?.[0] ?? null;
  if (finalText) return { ...splitDiceResult(finalText), outcome: outcome ?? readDiceLog("\n" + finalText, {}).outcome };
  // 途中の式がないときは、出目そのものを最終出目として出す。
  return { before: "", final: (dice ?? []).join(", "), after: outcomeText ? " ＞ " + outcomeText : "", outcome };
}

const dayKey = (time: Date, timeZone?: string) => time.toLocaleDateString("en-CA", timeZone ? { timeZone } : {});
/**
 * 履歴の時刻。いつもは「14:05」だけにし、日付は日が変わったところにだけ見出しとして出す（夏目 12-25）。
 * previous は1つ上の行の時刻（一番上の行では null。そのときは今日と比べる）。
 * day は見出しにする日付（同じ日なら null）。年は今年でないときだけ付ける。
 */
export function historyTime(createdAt: string | undefined, previous: string | null, now: Date, timeZone?: string): { time: string; day: string | null } {
  const time = new Date(createdAt ?? "");
  if (Number.isNaN(time.getTime())) return { time: "", day: null };
  const zone = timeZone ? { timeZone } : {};
  const hhmm = time.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit", hour12: false, ...zone });
  const before = previous ? new Date(previous) : now;
  if (!Number.isNaN(before.getTime()) && dayKey(before, timeZone) === dayKey(time, timeZone)) return { time: hhmm, day: null };
  const sameYear = dayKey(now, timeZone).slice(0, 4) === dayKey(time, timeZone).slice(0, 4);
  const day = time.toLocaleDateString("ja-JP", { ...(sameYear ? {} : { year: "numeric" }), month: "long", day: "numeric", ...zone });
  return { time: hhmm, day };
}
