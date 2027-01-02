// 盤面表示ステータス（TASKS 2-3、Issue #65、API_CONTRACT_M2 13.7）の画面側。
import { describe, expect, it } from "vitest";
import type { AbilityKey, AbilityScores, BoardCharacter, BoardCharacterStatusSettings, CoC6Derived, LibraryCharacter } from "../src/shared/models";
import { allStatuses, barRatio, isLow, needsWideBar, removalWarning, resourceValues, statusText } from "../src/ui/board/state";
import {
  addExtra, diffValues, displayEdited, draftOf, extraLabelProblem, extraLabelWarning, hasNewExtras, maxValues, moveDisplayed, newExtraProblem, removeExtra,
  saveEvents, statusCommandCandidates, statusRows, toggleDisplayed,
} from "../src/ui/board/values";
import { applySettings } from "../src/worker/status-settings";

const abilities = (values: Partial<Record<AbilityKey, number>>): AbilityScores => {
  const keys: AbilityKey[] = ["str", "con", "pow", "dex", "app", "siz", "int", "edu"];
  return Object.fromEntries(keys.map((k) => [k, { base: values[k] ?? 10, increase: 0, temporaryChanges: [] }])) as unknown as AbilityScores;
};
const number = () => ({ automatic: null, modifier: 0, legacyPendingValue: null });
const derived = (hp: number | null, mp: number, san: number): CoC6Derived => ({
  hp: { current: hp, max: number() }, mp: { current: mp, max: number() }, san: { current: san, max: number() },
  idea: number(), luck: number(), knowledge: number(), damageBonus: { automatic: "0", modifier: "", legacyOverride: null },
});
const settings = (o: Partial<BoardCharacterStatusSettings> = {}): BoardCharacterStatusSettings => ({
  maxOverrides: {}, additionalStatuses: [], displayedStatusIds: ["hp", "mp", "san"], ...o,
});
// HP 最大 13、MP 最大 14、SAN 最大 99（CON12・SIZ13・POW14）。
const board = (o: Partial<BoardCharacter> = {}): BoardCharacter => ({
  id: "bc-1", roomId: "room-1", occupation: "医師", libraryCharacterId: "lc-1", name: "東雲 晴", imageColor: null,
  snapshot: {
    abilities: abilities({ con: 12, siz: 13, pow: 14 }), derived: derived(11, 14, 70), skills: [], nativeLanguageName: "日本語",
    inventory: [{ id: "i-1", name: "懐中電灯", quantity: 1, memo: "" }], weapons: [], scars: [], insanityRecords: [], status: "alive",
  },
  portraitAssetId: null, displayNameOverride: null, secretPresentation: "name-and-portrait", libraryVisibility: "everyone",
  creatorPlayerId: "p-1", libraryRevision: 3, boardRevision: 4, createdAt: "2026-12-18T00:00:00Z", updatedAt: "2026-12-18T00:00:00Z", ...o,
});
const withExtras = () => board({
  statusSettings: settings({
    maxOverrides: { mp: 20 },
    additionalStatuses: [
      { id: "x-1", label: "耐久", currentValue: 8, maxValue: 12 },
      { id: "x-2", label: "所持金", currentValue: 3200, maxValue: null },
    ],
    displayedStatusIds: ["hp", "x-1", "mp", "san", "x-2"],
  }),
});

describe("bar colour and red at 4/5 (Issue #65)", () => {
  it("turns red at exactly 4/5 and below, never without a bar", () => {
    expect(isLow({ current: 11, max: 13 })).toBe(false);
    expect(isLow({ current: 10, max: 13 })).toBe(true); // 10.4 以下
    expect(isLow({ current: 8, max: 10 })).toBe(true); // ちょうど80%
    expect(isLow({ current: 9, max: 10 })).toBe(false);
    expect(isLow({ current: -5, max: 10 })).toBe(true);
    expect(isLow({ current: 3, max: null })).toBe(false); // 最大値なし
    expect(isLow({ current: 0, max: 0 })).toBe(false); // 庫の最大値 0
    expect(isLow({ current: null, max: 10 })).toBe(false); // 現在値が空
  });
  it("keeps the number as is and only clamps the bar", () => {
    expect(barRatio({ current: 120, max: 99 })).toBe(1);
    expect(statusText({ current: 120, max: 99 })).toBe("120 / 99");
    expect(statusText({ current: 3200, max: null })).toBe("3200");
    expect(statusText({ current: null, max: 12 })).toBe("— / 12");
  });
});

describe("桁の多い値の帯は2列ぶんの幅で出す (Issue #65)", () => {
  it.each([
    [{ current: 10, max: 13 }, false], [{ current: 9999, max: 9999 }, false], [{ current: -999, max: 9999 }, false],
    [{ current: null, max: 99 }, false], [{ current: 99999, max: null }, false],
    [{ current: 1, max: 999999 }, true], [{ current: 12345, max: 12345 }, true], [{ current: -1234, max: 9999 }, true],
    [{ current: -123456, max: null }, true], [{ current: -1000000000, max: 1000000000 }, true],
  ])("%o → %s", (value, wide) => expect(needsWideBar(value)).toBe(wide));
});

describe("board-only statuses (13.7)", () => {
  it("shows HP/MP/SAN by default when no settings arrive", () => {
    expect(resourceValues(board()).map((v) => v.id)).toEqual(["hp", "mp", "san"]);
  });
  it("follows displayedStatusIds and prefers the board max over the library max", () => {
    const c = withExtras();
    expect(resourceValues(c)).toEqual([
      { id: "hp", label: "HP", current: 11, max: 13 },
      { id: "x-1", label: "耐久", current: 8, max: 12 },
      { id: "mp", label: "MP", current: 14, max: 20 },
      { id: "san", label: "SAN", current: 70, max: 99 },
      { id: "x-2", label: "所持金", current: 3200, max: null },
    ]);
    expect(maxValues(c)).toEqual({ hp: 13, mp: 20, san: 99 });
  });
  it("lists hidden statuses too for the read-only view", () => {
    const c = board({ statusSettings: settings({ additionalStatuses: [{ id: "x-1", label: "耐久", currentValue: 8, maxValue: 12 }], displayedStatusIds: ["hp"] }) });
    expect(resourceValues(c).map((v) => v.id)).toEqual(["hp"]);
    expect(allStatuses(c).map((v) => v.id)).toEqual(["hp", "mp", "san", "x-1"]);
  });
  it("warns before removal that board max and extra statuses go away", () => {
    const lib = { id: "lc-1", status: "alive", data: { derived: derived(11, 14, 70) } } as unknown as LibraryCharacter;
    expect(removalWarning(withExtras(), () => lib)).toEqual(["盤面で変えた最大値（MP）と追加ステータス2件（耐久・所持金）も消えます"]);
    expect(removalWarning(board(), () => lib)).toEqual([]);
  });
});

describe("editing statuses in STATES WINDOW", () => {
  it("sends nothing when nothing changed", () => {
    const c = withExtras();
    expect(diffValues(c, draftOf(c)).settings).toBeNull();
    expect(saveEvents(c, draftOf(c), true)).toEqual([]);
  });
  it("puts HP current into the same update-statuses as a max change (#76)", () => {
    const c = board();
    const draft = draftOf(c);
    draft.hp = 5;
    draft.maxOverrides.hp = 15;
    expect(saveEvents(c, draft, true)).toEqual([{
      kind: "board-character:update-statuses", boardCharacterId: "bc-1", expectedBoardRevision: 4, logValues: true,
      patch: { currentValues: { hp: 5 }, maxOverrides: { hp: 15 } },
    }]);
  });
  it("keeps update-values alone when only values change", () => {
    const c = board();
    const draft = draftOf(c);
    draft.hp = 5;
    expect(saveEvents(c, draft, false).map((e) => e.kind)).toEqual(["board-character:update-values"]);
  });
  it("sends status/inventory after the statuses with the next board revision", () => {
    const c = board();
    const draft = draftOf(c);
    draft.san = 60;
    draft.status = "dead";
    draft.quantity["i-1"] = 0;
    draft.maxOverrides.san = 80;
    const events = saveEvents(c, draft, true);
    expect(events).toEqual([
      { kind: "board-character:update-statuses", boardCharacterId: "bc-1", expectedBoardRevision: 4, logValues: true, patch: { currentValues: { san: 60 }, maxOverrides: { san: 80 } } },
      { kind: "board-character:update-values", boardCharacterId: "bc-1", expectedBoardRevision: 5, logValues: true, patch: { status: "dead", inventory: [{ id: "i-1", quantity: 0 }] } },
    ]);
  });
  it("resets the board max with null when set back to the library value", () => {
    const c = withExtras();
    const draft = draftOf(c);
    draft.maxOverrides.mp = null;
    const { changes, settings: s } = diffValues(c, draft);
    expect(s).toEqual({ maxOverrides: { mp: null } });
    expect(changes).toEqual([{ label: "MPの最大値", before: "20", after: "14（キャラクター管理画面の値）", delta: null, quiet: true }]);
  });
  it("adds, updates and removes extra statuses in one patch", () => {
    const c = withExtras();
    const draft = draftOf(c);
    removeExtra(draft, "x-2");
    const durability = draft.extras.find((e) => e.key === "x-1")!;
    durability.current = 6;
    durability.label = " 装甲 ";
    durability.max = null;
    addExtra(draft, "正気の欠片");
    const { changes, settings: s } = diffValues(c, draft);
    expect(s).toEqual({
      additionalStatuses: [
        { op: "remove", id: "x-2" },
        { op: "update", id: "x-1", label: "装甲", currentValue: 6, maxValue: null },
        { op: "add", label: "正気の欠片", currentValue: 0, maxValue: null },
      ],
    });
    // 今の値の変化（ログに残る）は前、残らない変更は後ろ。
    expect(changes.map((ch) => [ch.label, !!ch.quiet])).toEqual([
      ["装甲", false], ["ステータス「所持金」を消す", true], ["ステータスの名前", true], ["装甲の最大値", true], ["ステータス「正気の欠片」を足す", true],
    ]);
  });
  it("lets the server place new statuses itself, and locks display edits until they are saved", () => {
    const c = withExtras();
    const draft = draftOf(c);
    addExtra(draft, "弾");
    expect(hasNewExtras(draft)).toBe(true);
    expect(draft.displayed.at(-1)).toMatch(/^new-/);
    expect(displayEdited(c, draft)).toBe(false);
    expect(diffValues(c, draft).settings).not.toHaveProperty("displayedStatusIds");
  });
  it("sends displayedStatusIds when the order or visibility changes", () => {
    const c = withExtras();
    const draft = draftOf(c);
    moveDisplayed(draft, "mp", -1);
    toggleDisplayed(draft, "x-2", false);
    expect(displayEdited(c, draft)).toBe(true);
    expect(diffValues(c, draft).settings).toEqual({ displayedStatusIds: ["hp", "mp", "x-1", "san"] });
    expect(statusRows(draft).map((r) => [r.key, r.displayed])).toEqual([["hp", true], ["mp", true], ["x-1", true], ["san", true], ["x-2", false]]);
  });
  it("does not count a removed status as a display edit", () => {
    const c = withExtras();
    const draft = draftOf(c);
    removeExtra(draft, "x-1");
    expect(displayEdited(c, draft)).toBe(false);
    expect(diffValues(c, draft).settings).toEqual({ additionalStatuses: [{ op: "remove", id: "x-1" }] });
  });
  it("shows at most 8 on the bar", () => {
    const c = board();
    const draft = draftOf(c);
    for (const name of ["a", "b", "c", "d", "e"]) addExtra(draft, name);
    expect(draft.displayed).toHaveLength(8);
    expect(toggleDisplayed(draft, "hp", false)).toBe(true);
    expect(toggleDisplayed(draft, "hp", true)).toBe(true);
    expect(newExtraProblem(draft, "f")).toBe("追加ステータスは5件までです。");
  });
  it("checks labels like the server", () => {
    const draft = draftOf(withExtras());
    expect(newExtraProblem(draft, "  ")).toBe("名前を入れてください。");
    expect(newExtraProblem(draft, "HP")).toBe("「HP」は最初からあるので使えません。");
    expect(newExtraProblem(draft, "耐久")).toBe("同じ名前のステータスがあります。");
    expect(newExtraProblem(draft, "あ".repeat(21))).toBe("名前は20文字までです。");
    expect(newExtraProblem(draft, "👩‍👩‍👧".repeat(2))).toBeNull(); // コードポイントで数える（20以内）
    expect(newExtraProblem(draft, "hp")).toBeNull(); // 大文字小文字は区別する
    expect(newExtraProblem(draft, "ＨＰ")).toBeNull(); // 全角半角も区別する
    draft.extras[1]!.label = "耐久 ";
    expect(extraLabelProblem(draft, "x-2")).toBe("同じ名前のステータスがあります。");
  });
  it("warns, but allows, a room variable with the same name", () => {
    expect(extraLabelWarning("DEX", [{ name: "DEX" }])).toBe("ルーム変数「DEX」と同じ名前です。ダイスの {DEX} ではルーム変数が先に使われます。");
    expect(extraLabelWarning("dex", [{ name: "DEX" }])).toBeNull();
  });
  it("produces patches the server accepts and that lead to the shown result", () => {
    const c = withExtras();
    const draft = draftOf(c);
    removeExtra(draft, "x-2");
    draft.extras[0]!.current = 1;
    addExtra(draft, "弾");
    draft.maxOverrides.hp = 30;
    const [event] = saveEvents(c, draft, true);
    const { currentValues: _current, ...patch } = (event as { patch: Record<string, unknown> }).patch;
    const after = applySettings(c.statusSettings!, patch)!;
    expect(after).not.toBeNull();
    expect(after.maxOverrides).toEqual({ mp: 20, hp: 30 });
    expect(after.additionalStatuses.map((s) => [s.label, s.currentValue])).toEqual([["耐久", 1], ["弾", 0]]);
    expect(after.displayedStatusIds).toEqual(["hp", "x-1", "mp", "san", after.additionalStatuses[1]!.id]);
  });
});

describe("board maxima received from the server", () => {
  it("uses entry overrides without scheduling an initial settings edit", () => {
    const c = board({ statusSettings: settings({ maxOverrides: { hp: 11, san: 70 } }) });
    expect(resourceValues(c).map((v) => v.max)).toEqual([11, 14, 70]);
    expect(saveEvents(c, draftOf(c), true)).toEqual([]);
  });

  it("does not infer overrides after a reset or replace an edited maximum on receipt", () => {
    const c = board({ statusSettings: settings({ maxOverrides: { san: 80 } }) });
    expect(resourceValues(c).map((v) => v.max)).toEqual([13, 14, 80]);
    expect(saveEvents(c, draftOf(c), true)).toEqual([]);
  });
});

describe("ステータス操作の候補（M3 3-2）", () => {
  const me = { playerId: "p-1", role: "player" } as const;
  it("帯から外した項目も登録順に含め、名前だけを補完する", () => {
    const c = withExtras();
    c.statusSettings!.displayedStatusIds = ["hp"];
    expect(statusCommandCandidates(":", c, me, true)).toEqual([":HP", ":MP", ":SAN", ":耐久", ":所持金"]);
    expect(statusCommandCandidates("  : ｈ", c, me, true)).toEqual([":HP"]);
    expect(statusCommandCandidates(":所", c, me, true)).toEqual([":所持金"]);
    expect(statusCommandCandidates(":持", c, me, true)).toEqual([]);
  });
  it("空白・記号を含む名前を分断せず、登録時の表記を保つ", () => {
    const c = withExtras();
    c.statusSettings!.additionalStatuses[0].label = "Ａ +B-C=残";
    expect(statusCommandCandidates(":a +b-", c, me, true)).toEqual([":Ａ +B-C=残"]);
  });
  it("通常発言、複数行、式やメモを補完で置き換えない", () => {
    for (const text of ["", "：HP", "文:HP", ":未知-1", ":)", ":HP-", ":SAN-1d6 メモ", ":HP=1", ":MP+2", ":H\n", "\n:"]) {
      expect(statusCommandCandidates(text, withExtras(), me, true)).toEqual([]);
    }
  });
  it("メインで自分が操作できる発言キャラだけを対象にする", () => {
    expect(statusCommandCandidates(":", null, me, true)).toEqual([]);
    expect(statusCommandCandidates(":", withExtras(), me, false)).toEqual([]);
    expect(statusCommandCandidates(":", withExtras(), { ...me, role: "spectator" }, true)).toEqual([]);
    expect(statusCommandCandidates(":", { id: "x", secret: true, displayName: "？？？" }, me, true)).toEqual([]);
    expect(statusCommandCandidates(":", withExtras(), { playerId: "other", role: "kp" }, true)).toEqual([]);
    const mine = board({ libraryVisibility: "creator", secretPresentation: "anonymous" });
    expect(statusCommandCandidates(":S", mine, me, true)).toEqual([":SAN"]);
  });
});
