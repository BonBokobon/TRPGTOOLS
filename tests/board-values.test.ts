import { describe, expect, it } from "vitest";
import type { AbilityKey, AbilityScores, BoardCharacter, CoC6Derived, Skill } from "../src/shared/models";
import type { HiddenBoardCharacter, Viewer } from "../src/ui/board/state";
import {
  canEditPalette, canEditValues, canLogValues, canSwitchPresentation, diffValues, draftOf, growthRows, maxValues, presentationEvent, presentationNotes, skillName, stepCount, stepCurrentValue,
  valuesEvent, CURRENT_VALUE_LIMIT,
} from "../src/ui/board/values";

const abilities = (values: Partial<Record<AbilityKey, number>>): AbilityScores => {
  const keys: AbilityKey[] = ["str", "con", "pow", "dex", "app", "siz", "int", "edu"];
  return Object.fromEntries(keys.map((k) => [k, { base: values[k] ?? 10, increase: 0, temporaryChanges: [] }])) as unknown as AbilityScores;
};
const number = () => ({ automatic: null, modifier: 0, legacyPendingValue: null });
const derived = (hp: number | null, mp: number, san: number): CoC6Derived => ({
  hp: { current: hp, max: number() }, mp: { current: mp, max: number() }, san: { current: san, max: number() },
  idea: number(), luck: number(), knowledge: number(), damageBonus: { automatic: "0", modifier: "", legacyOverride: null },
});
const skill = (o: Partial<Skill>): Skill => ({
  id: "s-1", key: null, name: "目星", category: "exploration", specialty: null, baseValue: 25, baseValueAdjustment: 0,
  occupationPoints: 0, interestPoints: 0, growthPoints: 0, otherPoints: 0, growthChecked: false, isCustom: false, ...o,
});
const board = (o: Partial<BoardCharacter> = {}): BoardCharacter => ({
  id: "bc-1", roomId: "room-1", occupation: "医師", libraryCharacterId: "lc-1", name: "東雲 晴", imageColor: null,
  snapshot: {
    abilities: abilities({ con: 12, siz: 13, pow: 14 }), derived: derived(11, 14, 70),
    skills: [skill({ id: "s-1", name: "目星", occupationPoints: 40 }), skill({ id: "s-2", key: "nativeLanguage", name: "母国語", baseValue: 0 }), skill({ id: "s-3", name: "製作", specialty: "料理", baseValue: 0, growthChecked: true })],
    nativeLanguageName: "英語",
    inventory: [{ id: "i-1", name: "懐中電灯", quantity: 1, memo: "" }],
    weapons: [{ id: "w-1", name: "拳銃", skill: "拳銃", damage: "1D10", range: "15m", attacksPerRound: "2", durability: { current: 8, max: 8 }, ammunition: { current: 6, max: 6 }, malfunctionNumber: "100", memo: "" }],
    scars: [], insanityRecords: [], status: "alive",
  },
  portraitAssetId: "asset-1", displayNameOverride: null, secretPresentation: "name-and-portrait", libraryVisibility: "everyone",
  creatorPlayerId: "p-1", libraryRevision: 3, boardRevision: 4, createdAt: "2026-12-18T00:00:00Z", updatedAt: "2026-12-18T00:00:00Z", ...o,
});
const me: Viewer = { playerId: "p-1", role: "player" };
const other: Viewer = { playerId: "p-2", role: "player" };
const kp: Viewer = { playerId: "p-9", role: "kp" };
const spectator: Viewer = { playerId: "p-3", role: "spectator" };
const hidden: HiddenBoardCharacter = { id: "bc-9", secret: true, displayName: "？？？" };

describe("who can change board values (SPEC 3.11)", () => {
  it("lets everyone who can edit the character change values, but not spectators", () => {
    expect(canEditValues(board(), me)).toBe(true);
    expect(canEditValues(board(), other)).toBe(true);
    expect(canEditValues(board(), kp)).toBe(true);
    expect(canEditValues(board(), spectator)).toBe(false);
  });
  it("keeps creator-only and anonymous characters to their creator", () => {
    expect(canEditValues(board({ libraryVisibility: "creator" }), me)).toBe(true);
    expect(canEditValues(board({ libraryVisibility: "creator" }), other)).toBe(false);
    expect(canEditValues(board({ secretPresentation: "anonymous" }), me)).toBe(true);
    expect(canEditValues(board({ secretPresentation: "anonymous" }), other)).toBe(false);
    expect(canEditValues(hidden, other)).toBe(false);
  });
  it("lets value editors and a spectator who created the character edit the additional palette (#123)", () => {
    const palette = { additionalPalette: [] };
    expect(canEditPalette(board(palette), me)).toBe(true);
    expect(canEditPalette(board(palette), other)).toBe(true);
    expect(canEditPalette(board({ ...palette, creatorPlayerId: "p-3" }), spectator)).toBe(true);
    expect(canEditPalette(board(palette), spectator)).toBe(false);
    expect(canEditPalette(board({ ...palette, secretPresentation: "anonymous" }), other)).toBe(false);
    expect(canEditPalette(board({ ...palette, libraryVisibility: "creator" }), me)).toBe(true);
    // サーバーが配らなかった（見られない）駒は編集させない。
    expect(canEditPalette(board(), me)).toBe(false);
    expect(canEditPalette(hidden, me)).toBe(false);
  });
  it("lets only the creator switch the presentation, never a spectator", () => {
    expect(canSwitchPresentation(board(), me)).toBe(true);
    expect(canSwitchPresentation(board(), other)).toBe(false);
    expect(canSwitchPresentation(board(), kp)).toBe(false);
    expect(canSwitchPresentation(board({ creatorPlayerId: "p-3" }), spectator)).toBe(false);
    expect(canSwitchPresentation(hidden, me)).toBe(false);
  });
});

describe("value draft and changes", () => {
  it("starts from the board values and finds nothing to send", () => {
    const c = board();
    const draft = draftOf(c);
    expect(draft).toMatchObject({ hp: 11, mp: 14, san: 70, status: "alive", quantity: { "i-1": 1 }, ammunition: { "w-1": 6 }, durability: { "w-1": 8 } });
    expect(diffValues(c, draft)).toEqual({ changes: [], patch: null, settings: null });
  });
  it("sends only what changed, as the value after the change", () => {
    const c = board();
    const draft = draftOf(c);
    draft.hp = 9; draft.san = 65; draft.status = "dead"; draft.growth["s-1"] = true; draft.quantity["i-1"] = 0; draft.ammunition["w-1"] = 4;
    const { changes, patch } = diffValues(c, draft);
    expect(patch).toEqual({
      currentValues: { hp: 9, san: 65 }, status: "dead", skills: [{ id: "s-1", growthChecked: true }],
      inventory: [{ id: "i-1", quantity: 0 }], weapons: [{ id: "w-1", ammunitionCurrent: 4 }],
    });
    expect(changes.map((x) => `${x.label} ${x.before}→${x.after}`)).toEqual([
      "HP 11→9", "SAN 70→65", "状態 生存→死亡", "成長チェック: 目星 なし→あり", "懐中電灯の数 1→0", "拳銃の装弾数 6→4",
    ]);
    expect(changes[0]!.delta).toBe(-2);
  });
  it("treats an empty current value as no value", () => {
    const c = board();
    const draft = draftOf(c);
    draft.hp = null;
    expect(diffValues(c, draft).patch).toEqual({ currentValues: { hp: null } });
    expect(diffValues(c, draft).changes[0]).toMatchObject({ before: "11", after: "—", delta: null });
  });
  it("lets HP/MP/SAN go below zero and above the max, within the safe range", () => {
    expect(stepCurrentValue(3, -5)).toBe(-2);
    expect(stepCurrentValue(null, 1)).toBe(1);
    expect(stepCurrentValue(13, 5)).toBe(18);
    expect(stepCurrentValue(-CURRENT_VALUE_LIMIT, -1)).toBe(-CURRENT_VALUE_LIMIT);
    expect(stepCurrentValue(CURRENT_VALUE_LIMIT, 5)).toBe(CURRENT_VALUE_LIMIT);
  });
  it("never steps item counts, ammunition or durability below zero", () => {
    expect(stepCount(3, -5)).toBe(0);
    expect(stepCount(null, 1)).toBe(1);
    expect(stepCount(10, 5)).toBe(15);
    expect(stepCount(CURRENT_VALUE_LIMIT, 1)).toBe(CURRENT_VALUE_LIMIT);
  });
  it("sends a negative current value as is", () => {
    const c = board();
    const draft = draftOf(c);
    draft.hp = -3;
    expect(diffValues(c, draft).patch).toEqual({ currentValues: { hp: -3 } });
  });
  it("shows the max next to current values without changing it", () => {
    expect(maxValues(board())).toEqual({ hp: 13, mp: 14, san: 99 });
  });
});

describe("growth check list", () => {
  it("names the native language with the investigator's language, and specialties", () => {
    expect(skillName({ key: "nativeLanguage", name: "母国語", specialty: null }, "英語")).toBe("母国語（英語）");
    expect(skillName({ key: null, name: "製作", specialty: "料理" }, "")).toBe("製作（料理）");
  });
  it("hides skills with no value unless already checked, and filters by name", () => {
    const c = board();
    const draft = draftOf(c);
    expect(growthRows(c, draft).map((r) => r.label)).toEqual(["目星", "製作（料理）"]);
    expect(growthRows(c, draft, "", false).map((r) => r.label)).toEqual(["目星", "母国語（英語）", "製作（料理）"]);
    expect(growthRows(c, draft, "めぼ").length).toBe(0);
    expect(growthRows(c, draft, "目").map((r) => r.value)).toEqual([65]);
  });
});

describe("events (provisional until the server has them)", () => {
  it("sends the board revision it started from", () => {
    expect(valuesEvent(board(), { status: "dead" }, true)).toEqual({ kind: "board-character:update-values", boardCharacterId: "bc-1", expectedBoardRevision: 4, patch: { status: "dead" }, logValues: true });
    expect(valuesEvent(board(), { status: "dead" }, false).logValues).toBe(false);
    expect(presentationEvent(board(), "anonymous")).toEqual({ kind: "board-character:set-presentation", boardCharacterId: "bc-1", expectedBoardRevision: 4, secretPresentation: "anonymous" });
  });
});

describe("chat log of changed values", () => {
  it("logs only characters whose values everyone can already see", () => {
    expect(canLogValues(board())).toBe(true);
    expect(canLogValues(board({ libraryVisibility: "creator" }))).toBe(false);
    expect(canLogValues(board({ secretPresentation: "anonymous" }))).toBe(false);
  });
});

describe("presentation notes", () => {
  it("explains what others will see and that past logs stay as they were", () => {
    expect(presentationNotes(board(), "name-and-portrait")).toEqual([]);
    expect(presentationNotes(board(), "anonymous").join("")).toContain("前の発言のログは名前のまま");
    expect(presentationNotes(board({ secretPresentation: "anonymous" }), "name-and-portrait")[0]).toContain("HP・MP・SAN");
    expect(presentationNotes(board({ secretPresentation: "anonymous", libraryVisibility: "creator" }), "name-and-portrait")[0]).toContain("値は出ません");
  });
});
