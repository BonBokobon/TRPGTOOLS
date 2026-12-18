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
