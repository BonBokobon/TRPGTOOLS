import { describe, expect, it } from "vitest";
import type { AbilityKey, AbilityScores, Skill } from "../src/shared/models";
import {
  STANDARD_SKILLS, STANDARD_SKILL_BY_KEY, effectiveSkillBaseValue, normalizeSkillName,
  skillCurrentValue, standardSkillBaseValue,
} from "../src/shared/skills";

const abilities = (): AbilityScores => {
  const result = {} as AbilityScores;
  for (const key of ["str", "con", "pow", "dex", "app", "siz", "int", "edu"] as AbilityKey[]) {
    result[key] = { base: key === "dex" ? 14 : key === "edu" ? 17 : 10, increase: 0, temporaryChanges: [] };
  }
  return result;
};
const skill = (overrides: Partial<Skill> = {}): Skill => ({
  id: "00000000-0000-4000-8000-000000000001",
  key: "spotHidden", name: "目星", category: "exploration", specialty: null,
  baseValue: 25, baseValueAdjustment: 0, occupationPoints: 0, interestPoints: 0,
  growthPoints: 0, otherPoints: 0, growthChecked: false, isCustom: false, ...overrides,
});

describe("shared CoC6 skill catalog", () => {
  it("exposes the 60 canonical skills and five sheet categories", () => {
    expect(STANDARD_SKILLS).toHaveLength(60);
    expect(new Set(STANDARD_SKILLS.map((entry) => entry.category)).size).toBe(5);
    expect(STANDARD_SKILL_BY_KEY.get("fighting")).toMatchObject({ name: "こぶし（パンチ）", category: "combat", base: 50 });
  });

  it("calculates Dodge and Native Language from permanent abilities only", () => {
    const a = abilities();
    a.dex.temporaryChanges = [{ id: "00000000-0000-4000-8000-000000000002", label: "一時上昇", amount: 5 }];
    expect(standardSkillBaseValue(STANDARD_SKILL_BY_KEY.get("dodge")!, a)).toBe(28);
    expect(standardSkillBaseValue(STANDARD_SKILL_BY_KEY.get("nativeLanguage")!, a)).toBe(85);
  });

  it("applies signed base adjustments with a zero floor", () => {
    expect(effectiveSkillBaseValue(skill({ baseValueAdjustment: -30 }))).toBe(0);
    expect(effectiveSkillBaseValue(skill({ baseValueAdjustment: -5 }))).toBe(20);
    expect(skillCurrentValue(skill({ baseValueAdjustment: -5, occupationPoints: 30 }))).toBe(50);
  });

  it("normalizes skill identity text with NFKC and trim", () => {
    expect(normalizeSkillName("　芸術　", "  ＡＢＣ  ")).toEqual({ name: "芸術", specialty: "ABC" });
    expect(normalizeSkillName("芸術", "　")).toEqual({ name: "芸術", specialty: null });
  });
  it("does not assign a specialty to the native-language catalog entry", () => {
    const nativeLanguage = STANDARD_SKILL_BY_KEY.get("nativeLanguage")!;
    expect(nativeLanguage).toMatchObject({ name: "母国語", formula: "edu5" });
    expect(nativeLanguage.specialty).toBeUndefined();
  });

});
