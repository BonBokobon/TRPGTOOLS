import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { DICE_ART, cssImageUrl } from "../src/ui/board/dice-icons";
import { SHORTCUT_SIDES } from "../src/ui/board/dice";

describe("ダイスのボタンの絵", () => {
  it("SVG のデータURLを CSS で壊れない形にする", () => {
    const url = cssImageUrl('data:image/svg+xml,<svg width="8">%0A<path mask="url(#m)"/></svg>');
    expect(url.startsWith('url("data:image/svg+xml,')).toBe(true);
    expect(url.slice(5, -2)).not.toMatch(/["#<]/);
    expect(decodeURIComponent(url.slice(5 + "data:image/svg+xml,".length, -2))).toBe('<svg width="8">\n<path mask="url(#m)"/></svg>');
  });
  it("ショートカットのすべての面数に素材がある", () => {
    for (const sides of SHORTCUT_SIDES) expect(DICE_ART[sides]?.length).toBeGreaterThan(0);
  });
  it("d100 は 10面を2つ並べる", () => {
    expect(DICE_ART[100]).toHaveLength(2);
  });
  it("素材の SVG が置いてある", () => {
    for (const sides of SHORTCUT_SIDES) expect(readFileSync(new URL(`../src/ui/board/dice-icons/d${sides}.svg`, import.meta.url), "utf8")).toMatch(/^<svg /);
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
