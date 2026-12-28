import { describe, expect, it } from "vitest";
import { diceInput, addShortcutDie, shortcutDieCounts, diceContent, dicePayload, parseDice, readDiceLog, historyResult, historyTime } from "../src/ui/board/dice";

/** 決めた目を順に出す。face は 1 始まりの目、sides はその式の面数。 */
const faces = (...values: [number, number][]) => {
  const queue = [...values];
  return () => { const [face, sides] = queue.shift()!; return (face - 0.5) / sides; };
};
const roll = (input: string, random: () => number) => {
  const parsed = parseDice(input, random);
  if (parsed.kind !== "roll") throw new Error(parsed.kind);
  return parsed.roll;
};

describe("parseDice", () => {
  it("rolls CoC skill checks with the 5% rule (CCB)", () => {
    expect(roll("CCB<=65 目星", faces([32, 100])).result).toBe("(1D100<=65) ＞ 32 ＞ 成功");
    expect(roll("CCB<=65", faces([3, 100])).outcome).toBe("critical");
    expect(roll("CCB<=65", faces([70, 100])).result).toBe("(1D100<=65) ＞ 70 ＞ 失敗");
    expect(roll("CCB<=99", faces([97, 100])).outcome).toBe("success");
    expect(roll("CCB<=65", faces([98, 100])).result).toBe("(1D100<=65) ＞ 98 ＞ 致命的失敗");
  });
  it("uses the 1% rule for CC", () => {
    expect(roll("CC<=65", faces([3, 100])).outcome).toBe("success");
    expect(roll("CC<=65", faces([1, 100])).outcome).toBe("critical");
    expect(roll("CC<=65", faces([100, 100])).outcome).toBe("fumble");
  });
  it("accepts full-width input", () => {
    expect(roll("ＣＣＢ＜＝５０", faces([10, 100])).result).toBe("(1D100<=50) ＞ 10 ＞ 成功");
  });
  it("adds up expressions like BCDice", () => {
    expect(roll("1d100", faces([42, 100])).result).toBe("(1D100) ＞ 42");
    expect(roll("2d6+3", faces([3, 6], [4, 6])).result).toBe("(2D6+3) ＞ 7[3,4]+3 ＞ 10");
    expect(roll("1d3+2d6", faces([2, 3], [1, 6], [6, 6])).result).toBe("(1D3+2D6) ＞ 2[2]+7[1,6] ＞ 9");
  });
  it("treats ordinary text as chat and refuses secret dice for now", () => {
    expect(parseDice("こんにちは").kind).toBe("not-dice");
    expect(parseDice("d").kind).toBe("not-dice");
    expect(parseDice("10").kind).toBe("not-dice");
    expect(parseDice("SCCB<=50").kind).toBe("unsupported");
    expect(parseDice("101d6").kind).toBe("unsupported");
  });
});

describe("dice logs", () => {
  it("keeps the result in the content so it survives without payload", () => {
    const r = roll("CCB<=65 目星", faces([32, 100]));
    const content = diceContent(r);
    expect(content).toBe("CCB<=65 目星\n(1D100<=65) ＞ 32 ＞ 成功");
    expect(dicePayload(r)).toEqual({ dice: { total: 32, rolls: [32], outcome: "success" } });
    expect(readDiceLog(content, {})).toEqual({ command: "CCB<=65 目星", result: "(1D100<=65) ＞ 32 ＞ 成功", outcome: "success" });
    expect(readDiceLog("CCB<=65\n(1D100<=65) ＞ 98 ＞ 致命的失敗", {}).outcome).toBe("fumble");
  });
});

describe("addShortcutDie", () => {
  it("starts a dice expression and counts presses of the same die", () => {
    expect(addShortcutDie("", 6)).toBe("1d6");
    expect(addShortcutDie("1d6", 6)).toBe("2d6");
    expect(addShortcutDie("2d6", 3)).toBe("1d3+2d6");
    expect(addShortcutDie("1d3+2d6", 100)).toBe("1d3+2d6+1d100");
  });
  it("keeps added numbers and the label after the expression", () => {
    expect(addShortcutDie("2d6+3 ダメージ", 6)).toBe("3d6+3 ダメージ");
    expect(addShortcutDie("１ｄ６", 6)).toBe("2d6");
  });
  it("puts the die in front of ordinary text so the text becomes the label", () => {
    expect(addShortcutDie("目星", 100)).toBe("1d100 目星");
    expect(addShortcutDie("CCB<=65", 6)).toBe("1d6 CCB<=65");
  });
  it("makes something parseDice can roll", () => {
    expect(parseDice(addShortcutDie(addShortcutDie("", 3), 6), () => 0).kind).toBe("roll");
  });
});

describe("shortcutDieCounts", () => {
  it("先頭のダイス式から面ごとの個数を数える", () => {
    expect([...shortcutDieCounts("1d3+2d6+1 目星")]).toEqual([[3, 1], [6, 2]]);
    expect([...shortcutDieCounts("２ｄ６")]).toEqual([[6, 2]]);
    expect(shortcutDieCounts("").size).toBe(0);
    expect(shortcutDieCounts("こんにちは 1d6").size).toBe(0);
  });
});

describe("chat and server roll routing",()=>{
  it.each(["{メモ}","3{メモ}","ccfoo","choices","x3","こんにちは"])("preserves %s as text",input=>{
    expect(diceInput(input)).toBeNull();
  });
  it.each(["S 1D6","S3x1D6","Ｓ　１Ｄ６","s3x1d6"])("blocks malformed secret %s",input=>{
    expect(diceInput(input)).toHaveProperty("error");
  });
  it.each(["S1D6","1D6+{HP}","{A}D6","Sx3 1D6","CCB<={目星}","Schoice[a,b]"])("routes %s",input=>{
    expect(diceInput(input)).toEqual({expression:input});
  });
});

it.each(["((1D6)×3)D3","(6÷2)D6","(2×{値})D3","S(6÷2)D6","1D(3×3)"])("元の式を保ってダイスとして送る %s",input=>{
  expect(diceInput(input)).toEqual({expression:input});
});

describe("ダイス履歴の表示（夏目 12-25）", () => {
  it("結果の行を、最終出目と判定に分ける", () => {
    expect(historyResult("(1D100<=62) ＞ 40 ＞ 成功", [40], "成功"))
      .toEqual({ before: "(1D100<=62) ＞ ", final: "40", after: " ＞ 成功", outcome: "success" });
    expect(historyResult("(2D6+3) ＞ 7[3,4]+3 ＞ 10", [3, 4], "").outcome).toBeNull();
    expect(historyResult("(1D100<=50) ＞ 99 ＞ 致命的失敗", [99], undefined).outcome).toBe("fumble");
    // 途中の式がなければ、出目そのものを最終出目にする。
    expect(historyResult(undefined, [3, 5], "失敗")).toEqual({ before: "", final: "3, 5", after: " ＞ 失敗", outcome: "failure" });
  });
  it("時刻は時と分だけ。日付は日が変わったところにだけ出す", () => {
    const now = new Date("2026-12-25T13:00:00Z"); // 日本時間 12/25 22:00
    const tz = "Asia/Tokyo";
    expect(historyTime("2026-12-25T05:05:03Z", null, now, tz)).toEqual({ time: "14:05", day: null });
    expect(historyTime("2026-12-25T04:59:00Z", "2026-12-25T05:05:03Z", now, tz)).toEqual({ time: "13:59", day: null });
    // 日本時間で前の日に入ったら日付を出す。
    expect(historyTime("2026-12-24T14:30:00Z", "2026-12-24T15:10:00Z", now, tz)).toEqual({ time: "23:30", day: "12月24日" });
    // 一番上の行が今日でなければ、その日付も出す。年は今年でないときだけ。
    expect(historyTime("2025-12-24T03:00:00Z", null, now, tz)).toEqual({ time: "12:00", day: "2025年12月24日" });
    expect(historyTime(undefined, null, now, tz)).toEqual({ time: "", day: null });
  });
});
