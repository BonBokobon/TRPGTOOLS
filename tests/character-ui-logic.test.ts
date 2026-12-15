import { describe, expect, it } from "vitest";
import type { LibraryCharacter, LibraryCharacterData, Skill } from "../src/shared/models";
import {
  buildPatch, canDelete, checkDraft, clone, damageBonus, graphemeLength, hasChanges, interestTotal, matchesQuery,
  nameProblem, occupationTotal, parseInteger, parseTags, previewDerived, previewEffective, resetCurrentValues, statusBadgeClass, stepInteger,
  toOneLine,
} from "../src/ui/characters/logic";

const ID = "11111111-1111-4111-8111-111111111111";
function emptyData(): LibraryCharacterData {
  const ability = () => ({ base: null, increase: 0, temporaryChanges: [] });
  const number = () => ({ automatic: null, modifier: 0, legacyPendingValue: null });
  const resource = () => ({ current: null, max: number() });
  return {
    furigana: "", occupation: "", age: null, gender: "", height: "", weight: "", origin: "", hairColor: "", eyeColor: "",
    skinColor: "", birthday: null, personality: "",
    abilities: { str: ability(), con: ability(), pow: ability(), dex: ability(), app: ability(), siz: ability(), int: ability(), edu: ability() },
    derived: { hp: resource(), mp: resource(), san: resource(), idea: number(), luck: number(), knowledge: number(), damageBonus: { automatic: "", manualOverride: null } },
    skills: [], occupationPointsFormula: { type: "edu20" }, inventory: [], weapons: [], assets: "", income: "", cash: "",
    realEstate: [], appearance: "", familyAndFriends: "", backstory: "", spells: [], mythosEncounters: [], mythosItems: [],
    scars: [], insanityRecords: [], freeFields: [], displaySettings: { hiddenFields: [], hiddenFreeFieldIds: [] }, memo: "",
    portraitAssetId: null,
  };
}
function character(data = emptyData()): LibraryCharacter {
  return {
    id: ID, ownerPlayerId: "owner", creatorPlayerId: "creator", name: "探索者", status: "alive", tags: [], visibility: "everyone",
    isDraft: true, data, revision: 1, createdAt: "2026-12-14T00:00:00.000Z", updatedAt: "2026-12-14T00:00:00.000Z", lastUsedAt: null,
  };
}
const skill = (occupationPoints: number, interestPoints: number, extra: Partial<Skill> = {}): Skill => ({
  id: "22222222-2222-4222-8222-222222222222", key: null, name: "自由技能", category: "knowledge", specialty: null,
  baseValue: 5, occupationPoints, interestPoints, growthPoints: 0, otherPoints: 0, growthChecked: false, isCustom: true, ...extra,
});
function filled(): LibraryCharacterData {
  const data = emptyData();
  for (const [key, value] of Object.entries({ str: 10, con: 12, pow: 13, dex: 14, app: 9, siz: 15, int: 16, edu: 17 }))
    data.abilities[key as keyof typeof data.abilities].base = value;
  return data;
}

describe("下書きの判定（能力値8種と技能ポイントを使い切ったら外れる）", () => {
  it("能力値が足りないうちは下書き", () => {
    const data = filled();
    data.abilities.edu.base = null;
    const check = checkDraft(data);
    expect(check.missingAbilities).toEqual(["edu"]);
    expect(check.occupationRemaining).toBeNull();
    expect(check.complete).toBe(false);
  });
  it("ポイントが残っている・使いすぎのときは下書き、ちょうど使い切ると外れる", () => {
    const data = filled();
    expect(checkDraft(data)).toMatchObject({ occupationRemaining: 340, interestRemaining: 160, complete: false });
    data.skills = [skill(340, 159)];
    expect(checkDraft(data).complete).toBe(false);
    data.skills = [skill(340, 161)];
    expect(checkDraft(data)).toMatchObject({ interestRemaining: -1, complete: false });
    data.skills = [skill(340, 160)];
    expect(checkDraft(data).complete).toBe(true);
  });
  it("職業ポイントは恒久増加を含め、一時変更を含めない", () => {
    const data = filled();
    data.abilities.edu.increase = 1;
    data.abilities.edu.temporaryChanges = [{ id: ID, label: "酔い", amount: -5 }];
    expect(occupationTotal(data)).toBe(18 * 20);
    data.occupationPointsFormula = { type: "ability10Edu10", ability: "dex" };
    expect(occupationTotal(data)).toBe(140 + 180);
    data.occupationPointsFormula = { type: "manual", value: 250 };
    expect(occupationTotal(data)).toBe(250);
    data.abilities.int.temporaryChanges = [{ id: ID, label: "x", amount: 3 }];
    expect(interestTotal(data)).toBe(160);
  });
});

describe("派生値の見込み（サーバーと同じ式）", () => {
  it("HPは切り上げ、知識は99まで、SANはクトゥルフ神話で減る", () => {
    const data = filled();
    data.abilities.edu.base = 21;
    data.skills = [skill(0, 0, { key: "cthulhuMythos", name: "クトゥルフ神話", baseValue: 0, otherPoints: 6, isCustom: false })];
    expect(previewDerived(data)).toEqual({ hpMax: 14, mpMax: 13, sanMax: 93, idea: 80, luck: 65, knowledge: 99, damageBonus: "+1D4" });
  });
  it("使う値は共有の計算と同じ: null、修整値の正負、0の下限、99の上限", () => {
    const data = filled();
    data.abilities.edu.base = 21; // 知識の自動は 105 ではなく 99
    data.derived.hp.max.modifier = 3; data.derived.mp.max.modifier = -20;
    data.derived.idea.modifier = 30; data.derived.luck.modifier = -70; data.derived.knowledge.modifier = 5;
    expect(previewEffective(data)).toEqual({ hpMax: 17, mpMax: 0, sanMax: 99, idea: 99, luck: 0, knowledge: 99 });
    data.derived.knowledge.modifier = -10;
    expect(previewEffective(data).knowledge).toBe(89);
    const empty = emptyData();
    empty.derived.hp.max.modifier = 5; empty.derived.idea.modifier = 5;
    // 能力値が空なら自動も使う値も null。SAN 最大だけは POW が空でも出る固定値。
    expect(previewEffective(empty)).toEqual({ hpMax: null, mpMax: null, sanMax: 99, idea: null, luck: null, knowledge: null });
  });
  it("ダメージボーナスの境界", () => {
    expect([1, 2, 12, 13, 16, 17, 24, 25, 32, 33, 40, 41, 56, 57, 72, 73, 88, 89, 104, 105].map(damageBonus)).toEqual([
      null, "-1D6", "-1D6", "-1D4", "-1D4", "0", "0", "+1D4", "+1D4", "+1D6", "+1D6", "+2D6", "+2D6", "+3D6", "+3D6", "+4D6", "+4D6", "+5D6", "+5D6", "+6D6",
    ]);
  });
});

describe("保存する中身（変更分だけ）", () => {
  it("変更がなければ null", () => {
    const base = character();
    expect(buildPatch(base, clone(base))).toBeNull();
    expect(hasChanges(base, clone(base))).toBe(false);
  });
  it("入れ子は項目ごと、配列と職業ポイントの方式は丸ごと、automatic は送らない", () => {
    const base = character();
    base.data.derived.hp.max.automatic = 12;
    const work = clone(base);
    work.name = "  新しい名前 ";
    work.data.abilities.str.base = 11;
    work.data.derived.hp.max.automatic = 99;
    work.data.derived.hp.max.modifier = 7;
    work.data.inventory = [{ id: ID, name: "懐中電灯", quantity: 1, memo: "" }];
    work.data.occupationPointsFormula = { type: "ability10Edu10", ability: "dex" };
    expect(buildPatch(base, work)).toEqual({
      name: "新しい名前",
      data: {
        abilities: { str: { base: 11 } },
        derived: { hp: { max: { modifier: 7 } } },
        inventory: [{ id: ID, name: "懐中電灯", quantity: 1, memo: "" }],
        occupationPointsFormula: { type: "ability10Edu10", ability: "dex" },
      },
    });
  });
  it("automatic だけの違いは変更に数えない", () => {
    const base = character();
    const work = clone(base);
    work.data.derived.idea.automatic = 50;
    expect(buildPatch(base, work)).toBeNull();
  });
  it("legacyPendingValue と SAN 最大の modifier は送らず、派生値は modifier だけを送る", () => {
    const base = character();
    base.data.derived.knowledge.legacyPendingValue = 80;
    const work = clone(base);
    work.data.derived.knowledge.legacyPendingValue = null;
    work.data.derived.san.max.modifier = 5;
    expect(buildPatch(base, work)).toBeNull();
    work.data.derived.knowledge.modifier = -3;
    expect(buildPatch(base, work)?.data).toEqual({ derived: { knowledge: { modifier: -3 } } });
  });
  it("不動産は名称・住所・メモで送り、価値は送らない", () => {
    const base = character();
    const work = clone(base);
    work.data.realEstate = [{ id: ID, name: "家", address: "東京都千代田区1-1", memo: "" }];
    expect(buildPatch(base, work)?.data).toEqual({ realEstate: [{ id: ID, name: "家", address: "東京都千代田区1-1", memo: "" }] });
  });
  it("下書きの条件を満たすと isDraft:false、満たさなくなると isDraft:true を一緒に送る", () => {
    const base = character();
    const work = clone(base);
    work.data = filled();
    work.data.skills = [skill(340, 160)];
    expect(buildPatch(base, work)?.isDraft).toBe(false);
    const done = clone(work);
    done.isDraft = false;
    const back = clone(done);
    back.data.abilities.str.base = null;
    expect(buildPatch(done, back)?.isDraft).toBe(true);
    const unrelated = clone(done);
    unrelated.data.memo = "メモ";
    expect(buildPatch(done, unrelated)).not.toHaveProperty("isDraft");
  });
});

describe("入力チェック", () => {
  it("名前はtrim後1〜120文字（絵文字は1文字）", () => {
    expect(nameProblem("   ")).not.toBeNull();
    expect(nameProblem("👨‍👩‍👧".repeat(120))).toBeNull();
    expect(nameProblem("👨‍👩‍👧".repeat(121))).not.toBeNull();
    expect(graphemeLength("が👍🏽")).toBe(2);
  });
  it("数は整数だけ。空欄は null か 0、全角数字も読む", () => {
    expect(parseInteger("", { nullable: true })).toEqual({ ok: true, value: null });
    expect(parseInteger("")).toEqual({ ok: true, value: 0 });
    expect(parseInteger("１２")).toEqual({ ok: true, value: 12 });
    expect(parseInteger("1.5").ok).toBe(false);
    expect(parseInteger("-1").ok).toBe(false);
    expect(parseInteger("-3", { min: -100 })).toEqual({ ok: true, value: -3 });
    expect(parseInteger("3000", { max: 3000 })).toEqual({ ok: true, value: 3000 });
    expect(parseInteger("3001", { max: 3000 }).ok).toBe(false);
  });
  it("タグは読点・カンマで区切り、重複と空を除く", () => {
    expect(parseTags("継続、大学生, 継続,,")).toEqual(["継続", "大学生"]);
  });
});

describe("一覧", () => {
  it("名前・ふりがな・職業・タグで探せる", () => {
    const c = character();
    c.data.occupation = "探偵";
    c.tags = ["継続"];
    expect(matchesQuery(c, "探偵")).toBe(true);
    expect(matchesQuery(c, "継続")).toBe(true);
    expect(matchesQuery(c, "医者")).toBe(false);
  });
  it("削除できるのはオーナーか作成者", () => {
    const c = character();
    expect(canDelete(c, "owner")).toBe(true);
    expect(canDelete(c, "creator")).toBe(true);
    expect(canDelete(c, "someone")).toBe(false);
  });
});

describe("状態のバッジ", () => {
  it("死亡だけ赤の class が付く", () => {
    expect(statusBadgeClass("dead")).toBe("ce-badge ce-badge-dead");
    expect(statusBadgeClass("alive")).toBe("ce-badge");
    expect(statusBadgeClass("retired")).toBe("ce-badge");
    expect(statusBadgeClass("missing")).toBe("ce-badge");
  });
});

describe("ホイールで数を1つ動かす", () => {
  it("上で+1、下で-1。空欄は0から数える", () => {
    expect(stepInteger("12", 1)).toBe("13");
    expect(stepInteger("12", -1)).toBe("11");
    expect(stepInteger("", 1, { nullable: true })).toBe("1");
    expect(stepInteger("１２", 1)).toBe("13");
  });
  it("範囲の端ではそれ以上動かない", () => {
    expect(stepInteger("0", -1)).toBeNull();
    expect(stepInteger("3000", 1, { max: 3000 })).toBeNull();
    expect(stepInteger("-5", -1, { min: -Number.MAX_SAFE_INTEGER })).toBe("-6");
  });
  it("入力途中で読めない値なら何もしない", () => {
    expect(stepInteger("1a", 1)).toBeNull();
    expect(stepInteger("-3", 1)).toBeNull();
  });
});

describe("まとめて振ったあとの現在値", () => {
  const rolled = () => {
    const data = emptyData();
    const set = { str: 10, con: 12, pow: 14, dex: 13, app: 9, siz: 15, int: 16, edu: 18 } as const;
    for (const [key, value] of Object.entries(set)) data.abilities[key as keyof typeof set].base = value;
    data.derived.hp.current = 3; data.derived.mp.current = 2; data.derived.san.current = 40;
    return data;
  };
  it("HP・MP は修整後の最大値、SAN は POW×5 に合わせる", () => {
    const data = rolled();
    resetCurrentValues(data);
    expect([data.derived.hp.current, data.derived.mp.current, data.derived.san.current]).toEqual([14, 14, 70]);
  });
  it("最大値の修整値があれば足した値に合わせ、SAN は SAN 最大を超えない", () => {
    const data = rolled();
    data.derived.hp.max.modifier = 6; data.derived.mp.max.modifier = -20;
    data.skills = [skill(0, 0, { key: "cthulhuMythos", name: "クトゥルフ神話", baseValue: 0, otherPoints: 39, isCustom: false })];
    resetCurrentValues(data);
    expect([data.derived.hp.current, data.derived.mp.current, data.derived.san.current]).toEqual([20, 0, 60]);
  });
  it("必要な能力値が空なら、その現在値は変えない", () => {
    const data = rolled();
    data.abilities.con.base = null; data.abilities.pow.base = null;
    resetCurrentValues(data);
    expect([data.derived.hp.current, data.derived.mp.current, data.derived.san.current]).toEqual([3, 2, 40]);
  });
});

describe("1行の欄", () => {
  it("CR/LF と Unicode の行区切りを空白にする", () => {
    expect(toOneLine("東京都\r\n千代田区\u2028一丁目\u20291-1\n")).toBe("東京都 千代田区 一丁目 1-1 ");
    expect(toOneLine("改行なし")).toBe("改行なし");
  });
});
