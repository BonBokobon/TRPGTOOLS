import { describe, expect, it } from "vitest";
import type { LibraryCharacterData } from "../src/shared/models";
import {
  ABILITY_KEYS, ABILITY_ROLLS, ROLL_FORMULAS, describeRoll, rollAllAbilities, rollFormula, suggestTarget,
} from "../src/ui/characters/logic";

/** 決まった順に目を返す乱数（face は 1 始まり）。 */
const fixed = (...faces: number[]) => { let i = 0; return () => (faces[i++ % faces.length]! - 1) / 6 + 0.01; };
const withBases = (bases: Partial<Record<string, number>>) => ({
  abilities: Object.fromEntries(ABILITY_KEYS.map((k) => [k, { base: bases[k] ?? null, increase: 0, temporaryChanges: [] }])),
}) as unknown as LibraryCharacterData;

describe("能力値のロール", () => {
  it("個別ボタンの式は 3d6・2d6+6・3d6+3", () => {
    expect(ROLL_FORMULAS.map((f) => f.label)).toEqual(["3d6", "2d6+6", "3d6+3"]);
  });
  it("能力値ごとの標準の式", () => {
    expect(Object.fromEntries(ABILITY_KEYS.map((k) => [k, ABILITY_ROLLS[k].label]))).toEqual({
      str: "3d6", con: "3d6", pow: "3d6", dex: "3d6", app: "3d6", siz: "2d6+6", int: "2d6+6", edu: "3d6+3",
    });
  });
  it("目の合計に固定値を足す", () => {
    const r = rollFormula(ROLL_FORMULAS[2]!, fixed(4, 2, 5));
    expect(r.dice).toEqual([4, 2, 5]);
    expect(r.total).toBe(14);
    expect(describeRoll(r)).toBe("3d6+3 → 4+2+5+3 = 14");
    expect(describeRoll(rollFormula(ROLL_FORMULAS[0]!, fixed(1, 1, 1)))).toBe("3d6 → 1+1+1 = 3");
  });
  it("乱数の端でも範囲に収まる", () => {
    const ranges: Record<string, [number, number]> = { "3d6": [3, 18], "2d6+6": [8, 18], "3d6+3": [6, 21] };
    for (const f of ROLL_FORMULAS) {
      const [min, max] = ranges[f.label]!;
      expect(rollFormula(f, () => 0).total).toBe(min);
      expect(rollFormula(f, () => 0.999999999).total).toBe(max);
      for (let i = 0; i < 500; i++) {
        const t = rollFormula(f).total;
        expect(t).toBeGreaterThanOrEqual(min);
        expect(t).toBeLessThanOrEqual(max);
      }
    }
  });
  it("まとめて振ると8つすべてに標準の式で値が出る", () => {
    const results = rollAllAbilities(() => 0);
    expect(results.map(([k]) => k)).toEqual(ABILITY_KEYS);
    expect(Object.fromEntries(results.map(([k, r]) => [k, r.total]))).toEqual({
      str: 3, con: 3, pow: 3, dex: 3, app: 3, siz: 8, int: 8, edu: 6,
    });
  });
  it("入れる先の初期値は、式が同じで空の能力値を優先する", () => {
    const [d3d6, d2d6p6, d3d6p3] = ROLL_FORMULAS as [typeof ROLL_FORMULAS[0], typeof ROLL_FORMULAS[0], typeof ROLL_FORMULAS[0]];
    expect(suggestTarget(withBases({}), d2d6p6)).toBe("siz");
    expect(suggestTarget(withBases({ siz: 12 }), d2d6p6)).toBe("int");
    expect(suggestTarget(withBases({ str: 10, con: 10 }), d3d6)).toBe("pow");
    // 式が同じ欄が埋まっていれば、空いている欄
    expect(suggestTarget(withBases({ edu: 15 }), d3d6p3)).toBe("str");
    // 全部埋まっていれば、式が同じ欄
    const full = Object.fromEntries(ABILITY_KEYS.map((k) => [k, 10]));
    expect(suggestTarget(withBases(full), d3d6p3)).toBe("edu");
  });
});
