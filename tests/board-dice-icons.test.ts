import { describe, expect, it } from "vitest";
import { diceIconLines } from "../src/ui/board/dice-icons";
import { SHORTCUT_SIDES } from "../src/ui/board/dice";

describe("ダイスのボタンの絵", () => {
  it("ショートカットのすべての面数に線がある", () => {
    for (const sides of SHORTCUT_SIDES) expect(diceIconLines(sides).length).toBeGreaterThan(0);
  });
  it("d100 は 10面を2つ並べる", () => {
    expect(diceIconLines(100).length).toBe(diceIconLines(10).length * 2);
  });
  it("線のデータに数でないものが混ざらない", () => {
    for (const sides of SHORTCUT_SIDES) for (const d of diceIconLines(sides)) expect(d).toMatch(/^[MLHVQZ0-9 .\-]+$/);
  });
});

import { splitDiceResult } from "../src/ui/board/dice";
describe("ダイスの最終出目", () => {
  it("最後の数を切り出す", () => {
    expect(splitDiceResult("(1D100<=62) ＞ 40 ＞ 成功")).toEqual({ before: "(1D100<=62) ＞ ", final: "40", after: " ＞ 成功" });
    expect(splitDiceResult("(2D6+3) ＞ 7[3,4]+3 ＞ 10")).toEqual({ before: "(2D6+3) ＞ 7[3,4]+3 ＞ ", final: "10", after: "" });
    expect(splitDiceResult("(1D100) ＞ 80").final).toBe("80");
  });
  it("数がなければそのまま", () => {
    expect(splitDiceResult("振れませんでした")).toEqual({ before: "振れませんでした", final: "", after: "" });
  });
});
