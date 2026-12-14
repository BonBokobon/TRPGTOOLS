import { describe, expect, it } from "vitest";
import type { LibraryCharacterData } from "../src/shared/models";
import {
  ABILITY_KEYS, ABILITY_ROLLS, ROLL_FORMULAS, nextEmptyAbility, rollAllAbilities, rollFormula,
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
    expect(rollFormula(ROLL_FORMULAS[1]!, fixed(6, 6)).total).toBe(18);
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
  it("入れたあとは次の空いている能力値へ進む", () => {
    expect(nextEmptyAbility(withBases({}))).toBe("str");
    expect(nextEmptyAbility(withBases({ str: 10 }), "str")).toBe("con");
    expect(nextEmptyAbility(withBases({ str: 10, con: 9, pow: 8 }), "str")).toBe("dex");
    // 後ろに空きがなければ先頭から
    expect(nextEmptyAbility(withBases({ siz: 1, int: 1, edu: 1 }), "edu")).toBe("str");
    const full = Object.fromEntries(ABILITY_KEYS.map((k) => [k, 10]));
    expect(nextEmptyAbility(withBases(full), "dex")).toBeNull();
  });
});
