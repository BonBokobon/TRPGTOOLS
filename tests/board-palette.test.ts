import { describe, expect, it } from "vitest";
import type { BoardCharacterSnapshot, LibraryCharacter, LibraryCharacterData, Skill } from "../src/shared/models";
import { chatPalette, filterPalette } from "../src/ui/board/palette";

const ID = "11111111-1111-4111-8111-111111111111";
function emptyData(): LibraryCharacterData {
  const ability = () => ({ base: null, increase: 0, temporaryChanges: [] });
  const number = () => ({ automatic: null, modifier: 0, legacyPendingValue: null });
  const resource = () => ({ current: null, max: number() });
  return {
    furigana: "", occupation: "", age: null, gender: "", height: "", weight: "", origin: "", hairColor: "", eyeColor: "",
    skinColor: "", birthday: null, personality: "",
    abilities: { str: ability(), con: ability(), pow: ability(), dex: ability(), app: ability(), siz: ability(), int: ability(), edu: ability() },
    derived: { hp: resource(), mp: resource(), san: resource(), idea: number(), luck: number(), knowledge: number(), damageBonus: { automatic: "", modifier: "", legacyOverride: null } },
    skills: [], nativeLanguageName: "日本語", occupationPointsFormula: { type: "edu20" }, inventory: [], weapons: [], assets: "", income: "", cash: "",
    realEstate: [], appearance: "", familyAndFriends: "", backstory: "", spells: [], mythosEncounters: [], mythosItems: [],
    scars: [], insanityRecords: [], freeFields: [], displaySettings: { hiddenFields: [], hiddenFreeFieldIds: [] }, memo: "",
    portraitAssetId: null, imageColor: null,
  };
}
function character(data = emptyData()): LibraryCharacter {
  return {
    id: ID, ownerPlayerId: "owner", creatorPlayerId: "creator", name: "探索者", status: "alive", tags: [], template: { type: "general" }, visibility: "everyone",
    isDraft: true, data, revision: 1, createdAt: "2026-12-14T00:00:00.000Z", updatedAt: "2026-12-14T00:00:00.000Z", lastUsedAt: null,
  };
}
const skill = (name: string, value: number, extra: Partial<Skill> = {}): Skill => ({
  id: "22222222-2222-4222-8222-222222222222", key: null, name, category: "exploration", specialty: null,
  baseValue: value, baseValueAdjustment: 0, occupationPoints: 0, interestPoints: 0, growthPoints: 0, otherPoints: 0, growthChecked: false, isCustom: true, ...extra,
});


function filled(): LibraryCharacter {
  const data = emptyData();
  const set = { str: 10, con: 12, pow: 14, dex: 13, app: 9, siz: 15, int: 16, edu: 18 } as const;
  for (const [key, value] of Object.entries(set)) data.abilities[key as keyof typeof set].base = value;
  data.derived.san.current = 70;
  data.skills = [skill("目星", 65), skill("聞き耳", 25)];
  return character(data);
}
const snapshotOf = (c: LibraryCharacter): BoardCharacterSnapshot => ({
  abilities: c.data.abilities, derived: c.data.derived, skills: c.data.skills, nativeLanguageName: "日本語",
  inventory: [], weapons: [], scars: [], insanityRecords: [], status: "alive",
});

describe("チャットパレット", () => {
  it("技能・正気度・幸運・能力値×5 を、そのまま振れる1行ずつにする", () => {
    const c = filled();
    const lines = chatPalette(c, snapshotOf(c));
    const commands = lines.map((l) => l.command);
    expect(commands).toContain("CCB<=70 【正気度ロール】");
    expect(commands).toContain("CCB<=65 【目星】");
    expect(commands).toContain("CCB<=25 【聞き耳】");
    expect(commands).toContain("CCB<=70 【幸運】");
    expect(commands).toContain("CCB<=50 【STR × 5】");
    expect(commands.every((x) => !x.includes("{"))).toBe(true);
    expect(lines.find((l) => l.label === "目星")?.command).toBe("CCB<=65 【目星】");
  });
  it("盤面で変えた値（SAN・技能）を使う", () => {
    const c = filled();
    const snap = snapshotOf(c);
    const board = { ...snap, derived: { ...snap.derived, san: { ...snap.derived.san, current: 52 } }, skills: [skill("目星", 80)] };
    const commands = chatPalette(c, board).map((l) => l.command);
    expect(commands).toContain("CCB<=52 【正気度ロール】");
    expect(commands).toContain("CCB<=80 【目星】");
    expect(commands.some((x) => x.includes("聞き耳"))).toBe(false);
  });
  it("名前で絞り込める（カタカナとひらがなは区別しない）", () => {
    const c = filled();
    const lines = chatPalette(c, snapshotOf(c));
    expect(filterPalette(lines, "めぼし").length).toBe(0);
    expect(filterPalette(lines, "目星").map((l) => l.label)).toEqual(["目星"]);
    expect(filterPalette(lines, "str").map((l) => l.label)).toEqual(["STR × 5"]);
    expect(filterPalette(lines, "").length).toBe(lines.length);
  });
});
