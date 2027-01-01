import type { Skill } from "../../src/shared/models";

export function legacyFighting(): Skill {
  return {
    id: crypto.randomUUID(), key: "fighting", name: "こぶし", specialty: "パンチ", category: "combat",
    baseValue: 50, baseValueAdjustment: 0, occupationPoints: 20, interestPoints: 0, growthPoints: 0,
    otherPoints: 0, growthChecked: false, isCustom: false,
  };
}
