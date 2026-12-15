import { describe, expect, it } from "vitest";
import { normalizeLegacyCharacterData } from "../src/worker/characters";

describe("legacy character normalization", () => {
  it("uses stable IDs and maps standard skills including Cthulhu Mythos", () => {
    const source = {
      skills: [
        { name: "クトゥルフ神話", currentValue: 20 },
        { name: "目星", currentValue: 25 },
        { name: "未知の技能", currentValue: 30 },
      ],
    };
    const first = normalizeLegacyCharacterData(source, "character-1");
    const second = normalizeLegacyCharacterData(source, "character-1");

    expect(first.skills[0]).toMatchObject({ key: "cthulhuMythos", category: "knowledge", isCustom: false });
    expect(first.skills[1]).toMatchObject({ key: "spotHidden", category: "exploration", isCustom: false });
    expect(first.skills[2]).toMatchObject({ key: null, category: "knowledge", isCustom: true });
    expect(first.skills.map((skill) => skill.id)).toEqual(second.skills.map((skill) => skill.id));
  });

  it("extracts specialty from legacy parenthesized standard skill names and maps empty keys", () => {
    const data = normalizeLegacyCharacterData({
      skills: [
        { name: "芸術（絵画）", key: "", currentValue: 60 },
        { name: "キック", key: null, currentValue: 25 },
      ],
    }, "character-specialty");

    expect(data.skills[0]).toMatchObject({ name: "芸術", key: "art", category: "knowledge", specialty: "絵画", isCustom: false });
    expect(data.skills[1]).toMatchObject({ name: "キック", key: "kick", category: "combat", isCustom: false });
  });

  it("preserves nonnumeric ammunition text in memo and treats blank ammunition as empty", () => {
    const data = normalizeLegacyCharacterData({
      weapons: [
        { name: "武器A", ammunition: "装填済み", memo: "既存メモ" },
        { name: "武器B", ammunition: "" },
        { name: "武器C", ammunition: "6" },
      ],
    }, "character-2");

    expect(data.weapons[0].ammunition).toEqual({ current: null, max: null });
    expect(data.weapons[0].memo).toContain("既存メモ");
    expect(data.weapons[0].memo).toContain("旧弾薬数: 装填済み");
    expect(data.weapons[1].ammunition).toEqual({ current: null, max: null });
    expect(data.weapons[2].ammunition).toEqual({ current: 6, max: null });
  });

  it("moves legacy free-field visibility IDs to hiddenFreeFieldIds", () => {
    const freeFieldId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const data = normalizeLegacyCharacterData({
      displaySettings: { hiddenFields: ["memo", freeFieldId] },
    }, "character-3");

    expect(data.displaySettings.hiddenFields).toEqual(["memo"]);
    expect(data.displaySettings.hiddenFreeFieldIds).toContain(freeFieldId);
  });

  it("normalizes missing and null legacy collection entries instead of leaking malformed rows", () => {
    const data = normalizeLegacyCharacterData({
      skills: [null, { name: "心理学", category: "invalid" }],
      weapons: [null],
      inventory: [null],
      freeFields: [null],
      occupationPointsFormula: null,
    }, "character-4");

    expect(data.skills[0]).toMatchObject({ name: "", category: "knowledge", isCustom: true });
    expect(data.skills[1]).toMatchObject({ key: "psychology", category: "knowledge" });
    expect(data.weapons[0]).toMatchObject({ name: "", ammunition: { current: null, max: null } });
    expect(data.inventory[0]).toMatchObject({ name: "", quantity: 0 });
    expect(data.freeFields[0]).toMatchObject({ label: "", value: "" });
    expect(data.occupationPointsFormula).toEqual({ type: "edu20" });
  });
  it("converts old numeric overrides into modifiers and preserves pending legacy values until calculation is possible", () => {
    const converted = normalizeLegacyCharacterData({
      abilities: {
        con: { base: 10 }, siz: { base: 10 }, pow: { base: 12 },
        int: { base: 14 }, edu: { base: 8 },
      },
      derived: {
        hp: { current: 6, max: { automatic: null, manualOverride: 14 } },
        mp: { current: 5, max: { automatic: null, manualOverride: 15 } },
        san: { current: 40, max: { automatic: null, manualOverride: 70 } },
        idea: { automatic: null, manualOverride: 75 },
        luck: { automatic: null, manualOverride: 65 },
        knowledge: { automatic: null, manualOverride: 45 },
      },
      realEstate: [{ name: "自宅", value: "旧価格", memo: "既存メモ" }],
    }, "legacy-derived");

    expect(converted.derived.hp.max).toEqual({ automatic: 10, modifier: 4, legacyPendingValue: null });
    expect(converted.derived.mp.max).toEqual({ automatic: 12, modifier: 3, legacyPendingValue: null });
    expect(converted.derived.san.max).toEqual({ automatic: 99, modifier: 0, legacyPendingValue: null });
    expect(converted.derived.idea).toEqual({ automatic: 70, modifier: 5, legacyPendingValue: null });
    expect(converted.derived.luck).toEqual({ automatic: 60, modifier: 5, legacyPendingValue: null });
    expect(converted.derived.knowledge).toEqual({ automatic: 40, modifier: 5, legacyPendingValue: null });
    expect(converted.derived.idea.automatic! + converted.derived.idea.modifier).toBe(75);
    expect(converted.derived.luck.automatic! + converted.derived.luck.modifier).toBe(65);
    expect(converted.derived.hp.current).toBe(6);
    expect(converted.realEstate[0]).toMatchObject({
      name: "自宅", address: "", memo: "既存メモ\n旧『価値』欄: 旧価格",
    });
    expect(converted.realEstate[0]).not.toHaveProperty("value");

    const pending = normalizeLegacyCharacterData({
      derived: { hp: { current: null, max: { automatic: null, manualOverride: 20 } } },
    }, "legacy-pending");
    expect(pending.derived.hp.max).toEqual({ automatic: null, modifier: 0, legacyPendingValue: 20 });

    const resolved = normalizeLegacyCharacterData({
      ...pending,
      abilities: {
        ...pending.abilities,
        con: { base: 10, increase: 0, temporaryChanges: [] },
        siz: { base: 10, increase: 0, temporaryChanges: [] },
      },
    }, "legacy-pending");
    expect(resolved.derived.hp.max).toEqual({ automatic: 10, modifier: 10, legacyPendingValue: null });
  });

  it("uses the capped Knowledge automatic as the migration baseline", () => {
    const converted = normalizeLegacyCharacterData({
      abilities: { edu: { base: 100 } },
      derived: { knowledge: { automatic: null, manualOverride: 150 } },
    }, "legacy-knowledge-over-cap");
    expect(converted.derived.knowledge).toEqual({ automatic: 99, modifier: 51, legacyPendingValue: null });
  });

  it("migrates legacy spell and mythos free text without losing the original wording", () => {
    const data = normalizeLegacyCharacterData({
      spells: "旧呪文の説明\n二行目も保持",
      mythosKnowledge: "旧神話知識の記述",
      displaySettings: { hiddenFields: ["spells", "mythosKnowledge"] },
    }, "legacy-spell-mythos");

    expect(data.spells).toHaveLength(1);
    expect(data.spells[0]).toMatchObject({
      name: "", rulebookPage: "", cost: "", range: "", rounds: "",
      effect: "旧呪文の説明\n二行目も保持",
    });
    expect(data.mythosEncounters).toHaveLength(1);
    expect(data.mythosEncounters[0]).toMatchObject({
      scenario: "", creature: "旧神話知識の記述",
    });
    expect(data.displaySettings.hiddenFields).toEqual(["spells", "mythosEncounters"]);
    expect(data).not.toHaveProperty("mythosKnowledge");
  });

  it("normalizes already structured spell and mythos arrays and keeps stable IDs", () => {
    const source = {
      spells: [{ name: "門の創造", rulebookPage: "p. 200", cost: "POW 1", range: "10m", rounds: "2", effect: "門を開く" }],
      mythosEncounters: [{ scenario: "深海の呼び声", creature: "深きもの" }],
    };
    const first = normalizeLegacyCharacterData(source, "structured-spell-mythos");
    const second = normalizeLegacyCharacterData(source, "structured-spell-mythos");

    expect(first.spells[0]).toMatchObject(source.spells[0]);
    expect(first.mythosEncounters[0]).toMatchObject(source.mythosEncounters[0]);
    expect(first.spells[0].id).toBe(second.spells[0].id);
    expect(first.mythosEncounters[0].id).toBe(second.mythosEncounters[0].id);
  });

  it("normalizes empty legacy spell and mythos strings to empty arrays", () => {
    const data = normalizeLegacyCharacterData({ spells: "", mythosKnowledge: "" }, "legacy-empty-spell-mythos");
    expect(data.spells).toEqual([]);
    expect(data.mythosEncounters).toEqual([]);
  });
});
