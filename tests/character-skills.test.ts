import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { AbilityKey, LibraryCharacter, LibraryCharacterData, Skill, SkillCategory } from "../src/shared/models";
import { applyIacharaImport, badAdjustment, derivedMismatches, duplicateImportSkills, hasLowerBase, iacharaViewId, iacharaViewUrl, importBlocker, importSkills, iacharaImportSession, PORTRAIT_NOT_IMPORTED, portraitPreview, TOSUZU_TEMPLATE_DIFF_NOTE, tosuzuTemplateDiffers, type IacharaSheet } from "../src/ui/characters/iachara";
import {
  STANDARD_SKILLS, TOSUZU_GRADES, TOSUZU_TAG, isAcquired, isTosuzu, normalizeSkills, pointsLeft, resolveSkillName, rowEffectiveBase, rowTotal, rowsToSkills,
  skillProblem, skillRows, templateOf, tosuzuClassLabel, tosuzuFormulaText, TOSUZU_FORMULA_LINK, tosuzuOutOfRange, rowLabel,
} from "../src/ui/characters/skills";

// 技能の内訳（TASKS 1-2）と戸鈴高等学校探索者（2026-12-16 夏目さんの決定）。見本のキャラは使わず、作った値で確かめる。
let seq = 0;
const newId = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
/** 保存された技能の1行。指定しない内訳は0。 */
const sk = (fields: Pick<Skill, "key" | "name" | "category"> & Partial<Skill>): Skill => ({
  id: newId(), specialty: null, baseValue: 0, baseValueAdjustment: 0, occupationPoints: 0, interestPoints: 0, growthPoints: 0, otherPoints: 0,
  growthChecked: false, isCustom: false, ...fields,
});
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
function filled(): LibraryCharacterData {
  const data = emptyData();
  for (const [key, value] of Object.entries({ str: 10, con: 12, pow: 13, dex: 14, app: 9, siz: 15, int: 16, edu: 17 }))
    data.abilities[key as AbilityKey].base = value;
  return data;
}
function character(data = emptyData(), tags: string[] = [], template: LibraryCharacter["template"] = { type: "general" }): LibraryCharacter {
  return {
    id: newId(), ownerPlayerId: "owner", creatorPlayerId: "creator", name: "探索者", status: "alive", tags, template, visibility: "everyone",
    isDraft: true, data, revision: 1, createdAt: "2026-12-16T00:00:00.000Z", updatedAt: "2026-12-16T00:00:00.000Z", lastUsedAt: null,
  };
}

describe("技能の表", () => {
  it("標準技能はポイントが0でも全部並べる（夏目さんの決定「全技能を並べる」）", () => {
    const rows = skillRows(filled(), false, newId);
    expect(rows).toHaveLength(STANDARD_SKILLS.length);
    expect(rows.every((row) => !row.stored)).toBe(true);
  });
  it("母国語の表示ラベルは探索者ごとの言語名を使い、specialtyには保存しない", () => {
    const data = filled();
    const native = skillRows(data, false, newId).find((row) => row.std?.key === "nativeLanguage")!;
    expect(rowLabel(native, "英語")).toBe("母国語（英語）");
    expect(native.skill.specialty).toBeNull();
  });

  it("回避は DEX×2、母国語は EDU×5 で初期値を出す", () => {
    const data = filled();
    const rows = skillRows(data, false, newId);
    expect(rowTotal(rows.find((r) => r.std?.key === "dodge")!, data)).toBe(28);
    expect(rowTotal(rows.find((r) => r.std?.key === "nativeLanguage")!, data)).toBe(85);
  });
  it("保存するのはポイントを振った技能だけ。初期値のままの技能は保存しない", () => {
    const data = filled();
    const rows = skillRows(data, false, newId);
    rows.find((r) => r.std?.key === "spotHidden")!.skill.occupationPoints = 50;
    const saved = rowsToSkills(rows, data);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ key: "spotHidden", name: "目星", category: "exploration", baseValue: 25, occupationPoints: 50, isCustom: false });
  });
  it("分野違いの2つ目以降も同じ key のまま保存する（契約 3.3.2）。前の版の key なしの行も読み直して key を付ける", () => {
    const data = filled();
    data.skills = [
      sk({ key: "otherLanguage", name: "他の言語", category: "social", specialty: "英語", baseValue: 1, occupationPoints: 20 }),
      sk({ key: null, name: "他の言語", category: "social", specialty: "ラテン語", baseValue: 1, interestPoints: 10 }),
    ];
    const rows = skillRows(data, false, newId);
    const languages = rows.filter((r) => r.std?.key === "otherLanguage");
    expect(languages.map((r) => [r.skill.specialty, r.extra])).toEqual([["英語", false], ["ラテン語", true]]);
    expect(rowsToSkills(rows, data).map((s) => [s.key, s.specialty, s.isCustom])).toEqual([["otherLanguage", "英語", false], ["otherLanguage", "ラテン語", false]]);
  });
  it("分野は全角・半角と前後の空白をそろえ、空なら null。分野を持てない技能は null にする", () => {
    const data = filled();
    data.skills = [
      sk({ key: "art", name: "芸術", category: "knowledge", specialty: "　ＡＢＣ ", interestPoints: 5 }),
      sk({ key: "craft", name: "製作", category: "action", specialty: "  ", interestPoints: 5 }),
      sk({ key: "listen", name: "聞き耳", category: "exploration", specialty: "何か", interestPoints: 5 }),
    ];
    const saved = rowsToSkills(skillRows(data, false, newId), data);
    expect(saved.map((s) => [s.key, s.specialty])).toEqual([["listen", null], ["craft", null], ["art", "ABC"]]);
  });
  it("ポイントが0でも、補正値・成長チェック・分野があれば保存する（契約 3.3.3）", () => {
    const data = filled();
    const rows = skillRows(data, false, newId);
    const row = (key: string) => rows.find((r) => r.std?.key === key && !r.extra)!;
    row("libraryUse").skill.baseValueAdjustment = -5;
    row("psychology").skill.growthChecked = true;
    row("otherLanguage").skill.specialty = "英語";
    expect(rowsToSkills(rows, data).map((s) => s.key)).toEqual(["libraryUse", "otherLanguage", "psychology"]);
  });
  it("運転は分野が初期の「自動車」のままなら保存しない。分野を変えたら保存する", () => {
    const data = filled();
    const rows = skillRows(data, false, newId);
    const drive = rows.find((r) => r.std?.key === "driveAuto")!;
    expect(drive.skill.specialty).toBe("自動車");
    expect(rowsToSkills(rows, data)).toEqual([]);
    drive.skill.specialty = "二輪車";
    expect(rowsToSkills(rows, data)).toMatchObject([{ key: "driveAuto", specialty: "二輪車" }]);
  });
  it("前から保存されていたクトゥルフ神話は0点でも残す。新しく0点では保存しない", () => {
    const data = filled();
    expect(rowsToSkills(skillRows(data, false, newId), data)).toEqual([]);
    data.skills = [sk({ key: "cthulhuMythos", name: "クトゥルフ神話", category: "knowledge" })];
    expect(rowsToSkills(skillRows(data, false, newId), data).map((s) => s.key)).toEqual(["cthulhuMythos"]);
  });
  it("初期値の補正は足して0より下にしない", () => {
    const data = filled();
    data.skills = [sk({ key: "libraryUse", name: "図書館", category: "exploration", baseValue: 25, baseValueAdjustment: -30, interestPoints: 10 })];
    const row = skillRows(data, false, newId).find((r) => r.std?.key === "libraryUse")!;
    expect(rowEffectiveBase(row, data)).toBe(0);
    expect(rowTotal(row, data)).toBe(10);
  });
  it("自由に足した技能は0点でも保存し、名前と分野をそろえる", () => {
    const data = filled();
    data.skills = [sk({ key: null, name: " ハッキング ", category: "knowledge", baseValue: 5, isCustom: true })];
    expect(rowsToSkills(skillRows(data, false, newId), data)).toMatchObject([{ key: null, name: "ハッキング", isCustom: true }]);
  });
  it("保存の前に、名前のない追加技能と同じ技能の重なりを知らせる", () => {
    expect(skillProblem([sk({ key: null, name: " ", category: "knowledge", isCustom: true })])).toContain("名前のない追加技能");
    expect(skillProblem([
      sk({ key: "otherLanguage", name: "他の言語", category: "social", specialty: "英語" }),
      sk({ key: "otherLanguage", name: "他の言語", category: "social", specialty: "英語 " }),
    ])).toContain("「他の言語（英語）」が2つあります");
    expect(skillProblem([
      sk({ key: null, name: "ハッキング", category: "knowledge", isCustom: true }),
      sk({ key: null, name: "ハッキング", category: "action", isCustom: true }),
    ])).toContain("「ハッキング」が2つあります");
    expect(skillProblem([
      sk({ key: "otherLanguage", name: "他の言語", category: "social", specialty: "英語" }),
      sk({ key: "otherLanguage", name: "他の言語", category: "social", specialty: "中国語" }),
    ])).toBeNull();
  });
  it("回避の初期値は保存のたびに今の DEX で計算し直す", () => {
    const data = filled();
    data.skills = [sk({ key: "dodge", name: "回避", category: "combat", occupationPoints: 10 })];
    normalizeSkills(data, false, newId);
    expect(data.skills[0]!.baseValue).toBe(28);
  });
  it("残りポイントは職業・興味それぞれの合計から振った分を引く", () => {
    const data = filled();
    data.skills = [sk({ key: "listen", name: "聞き耳", category: "exploration", baseValue: 25, occupationPoints: 40, interestPoints: 30 })];
    expect(pointsLeft(data)).toMatchObject({ occupationTotal: 340, interestTotal: 160, occupationLeft: 300, interestLeft: 130 });
    expect(pointsLeft(emptyData()).occupationLeft).toBeNull();
  });
});

describe("戸鈴高等学校探索者", () => {
  it("学年は数字、クラスは英字で選ぶ（契約 3.6 の template の形）", () => {
    expect(TOSUZU_GRADES.map(([value]) => value)).toEqual([1, 2, 3]);
    expect(tosuzuClassLabel({ type: "tosuzu", grade: 2, class: "C" })).toBe("2年C組");
    expect(tosuzuClassLabel({ type: "tosuzu", grade: null, class: null })).toBe("");
    expect(tosuzuClassLabel({ type: "general" })).toBe("");
  });
  it("戸鈴かどうかは template で見分け、タグは見ない", () => {
    expect(isTosuzu({ template: { type: "tosuzu", grade: 1, class: "A" } })).toBe(true);
    expect(isTosuzu({ template: { type: "general" } })).toBe(false);
  });
  it("template を必須の共有モデルとして扱い、タグだけでは判定しない", () => {
    expect(templateOf({ template: { type: "general" } })).toEqual({ type: "general" });
  });
  it("固定の +15 は変えられず、それだけでは取得技能に数えない", () => {
    const data = filled();
    data.skills = [sk({ key: "hide", name: "隠れる", category: "exploration", baseValue: 10, otherPoints: 3 })];
    const row = skillRows(data, true, newId).find((r) => r.std?.key === "hide")!;
    expect(row.locked).toBe(true);
    expect(row.skill.otherPoints).toBe(15);
    expect(isAcquired(row)).toBe(false);
    expect(rowsToSkills(skillRows(filled(), true, newId), filled()).map((s) => [s.key, s.otherPoints])).toEqual([["dodge", 15], ["hide", 15], ["stealth", 15]]);
  });
  it("能力値の範囲は SIZ・EDU が 2d6+3、INT が 2d6+6、ほかは 3d6", () => {
    const abilities = { str: 18, con: 3, pow: 10, dex: 10, app: 10, siz: 16, int: 7, edu: 5 };
    expect(tosuzuOutOfRange(abilities).map((r) => r.key)).toEqual(["siz", "int"]);
  });
});

describe("技能名の読み替え", () => {
  it("いあきゃらの書き方を標準技能に合わせる", () => {
    expect(resolveSkillName("組みつき", null)).toMatchObject({ key: "grapple", name: "組み付き", alias: "組みつき → 組み付き" });
    expect(resolveSkillName("コンピュータ", null)).toMatchObject({ key: "computer" });
    expect(resolveSkillName("目星", null)).toMatchObject({ key: "spotHidden", alias: null });
  });
  it("分野つきの書き方を分けて読む", () => {
    expect(resolveSkillName("他の言語〈英語〉", null)).toMatchObject({ key: "otherLanguage", specialty: "英語" });
    expect(resolveSkillName("運転(原付)", null)).toMatchObject({ key: "driveAuto", specialty: "原付" });
    expect(resolveSkillName("芸術", "絵画")).toMatchObject({ key: "art", specialty: "絵画" });
  });
  it("一覧にない技能は key を空ける", () => {
    expect(resolveSkillName("ハッキング", null)).toMatchObject({ key: null, name: "ハッキング" });
  });
});

describe("いあきゃらからの取り込み", () => {
  const sheet = (): IacharaSheet => ({
    name: "取り込み太郎",
    info: [["職業", "刑事"], ["年齢", "17"], ["性別", "男"]],
    abilities: { str: 10, con: 12, pow: 13, dex: 14, app: 9, siz: 15, int: 16, edu: 17 },
    derived: { san: 60, hp: 14, mp: 13, damageBonus: "+1D4", idea: 80, luck: 65, knowledge: 85 },
    skills: [
      { name: "目星", specialty: null, base: 25, occupation: 50, interest: 0, growth: 0, other: 0, total: 75 },
      { name: "回避", specialty: null, base: 28, occupation: 0, interest: 10, growth: 0, other: 0, total: 38 },
      { name: "他の言語〈英語〉", specialty: null, base: 1, occupation: 20, interest: 0, growth: 0, other: 0, total: 21 },
      { name: "他の言語〈中国語〉", specialty: null, base: 1, occupation: 0, interest: 15, growth: 0, other: 0, total: 16 },
      { name: "聞き耳", specialty: null, base: 30, occupation: 0, interest: 0, growth: 0, other: 0, total: 30 },
      { name: "ハッキング", specialty: null, base: 5, occupation: 0, interest: 20, growth: 0, other: 0, total: 25 },
    ],
    portraitUrl: null,
  });
  it("同じ技能が2行になるときは、取り込みの確定で止める", () => {
    const data = sheet();
    const row = (name: string) => ({ name, specialty: null, base: 1, occupation: 10, interest: 0, growth: 0, other: 0, total: 11 });
    data.skills.push(row("他の言語〈英語〉"), row("他の言語〈 英語 〉"), row("ハッキング"));
    const items = importSkills(data, false);
    expect(duplicateImportSkills(items)).toEqual([6, 7, 8]);
    expect(importBlocker(items, new Map<number, SkillCategory>([[5, "knowledge"], [8, "knowledge"]]), false, false)).toEqual({ kind: "duplicate", index: 6 });
    expect(duplicateImportSkills(importSkills(sheet(), false))).toEqual([]);
  });
  it("閲覧リンクから番号を取り出す", () => {
    expect(iacharaViewId("https://iachara.com/view/123")).toBe("123");
    expect(iacharaViewId("https://example.com/view/123")).toBeNull();
  });
  it("送る閲覧リンクは https で ? や # の付かない形にそろえる（サーバーはその形だけ受け付ける）", () => {
    expect(iacharaViewUrl(" http://iachara.com/view/123/?tab=1#skills ")).toBe("https://iachara.com/view/123");
    expect(iacharaViewUrl("https://www.iachara.com/view/456")).toBe("https://www.iachara.com/view/456");
    expect(iacharaViewUrl("iachara.com/view/789")).toBe("https://iachara.com/view/789");
    expect(iacharaViewUrl("https://iachara.com/user/123")).toBeNull();
    expect(iacharaViewUrl("https://evil.example/iachara.com/view/123")).toBeNull();
  });
  it("一覧にない技能の分けを選ぶまで、範囲外を許すまで確定できない", () => {
    const items = importSkills(sheet(), false);
    expect(importBlocker(items, new Map(), false, false)).toEqual({ kind: "category", index: 5 });
    expect(importBlocker(items, new Map<number, SkillCategory>([[5, "knowledge"]]), true, false)).toEqual({ kind: "range" });
    expect(importBlocker(items, new Map<number, SkillCategory>([[5, "knowledge"]]), true, true)).toBeNull();
  });
  it("戸鈴は、範囲外の能力値か派生値の差があるときだけ、テンプレートとの差異を一文で知らせる", () => {
    expect(TOSUZU_TEMPLATE_DIFF_NOTE).toBe("戸鈴高校探索者制作テンプレートと差異があります。数値に問題がないか以下の結果を確認してください。");
    const s = sheet();
    const mpOk: IacharaSheet = { ...s, abilities: { ...s.abilities, siz: 12, edu: 12 }, derived: { ...s.derived, hp: 12, damageBonus: "+0", knowledge: 60 } };
    expect(tosuzuTemplateDiffers(mpOk)).toBe(false);
    expect(tosuzuTemplateDiffers({ ...mpOk, abilities: { ...mpOk.abilities, siz: 16 } })).toBe(true);
    expect(tosuzuTemplateDiffers({ ...mpOk, derived: { ...mpOk.derived, hp: 99 } })).toBe(true);
  });
  it("能力値から出す値と合っていれば、検証結果に差は出ない（正気度は比べない）", () => {
    expect(derivedMismatches(sheet())).toEqual([]);
    expect(derivedMismatches({ ...sheet(), derived: { ...sheet().derived, hp: 20 } }).map((c) => c.key)).toEqual(["hp"]);
  });
  it("内訳・基本情報・能力値・現在値を書き込み、初期値の差はその他に足す", () => {
    const work = character();
    applyIacharaImport(work, sheet(), new Map<number, SkillCategory>([[5, "action"]]), false, newId);
    const d = work.data;
    expect(work.name).toBe("取り込み太郎");
    expect([d.occupation, d.age, d.gender]).toEqual(["刑事", 17, "男"]);
    expect(d.abilities.edu).toMatchObject({ base: 17, increase: 0 });
    expect([d.derived.hp, d.derived.mp, d.derived.san].map((r) => r.current)).toEqual([14, 13, 60]);
    const by = (key: string | null, specialty?: string) => d.skills.find((s) => s.key === key && (specialty === undefined || s.specialty === specialty));
    expect(by("spotHidden")).toMatchObject({ occupationPoints: 50, otherPoints: 0 });
    expect(by("dodge")).toMatchObject({ baseValue: 28, interestPoints: 10 });
    expect(by("otherLanguage")).toMatchObject({ specialty: "英語", occupationPoints: 20 });
    expect(by("otherLanguage", "中国語")).toMatchObject({ name: "他の言語", interestPoints: 15, isCustom: false });
    expect(by("listen")).toMatchObject({ baseValue: 25, otherPoints: 5 });
    expect(d.skills.find((s) => s.isCustom)).toMatchObject({ name: "ハッキング", category: "action", baseValue: 5, interestPoints: 20 });
  });
  it("前からあったクトゥルフ神話はポイントが0でも残す（サーバーが削除を断るため）", () => {
    const data = filled();
    data.skills = [sk({ key: "cthulhuMythos", name: "クトゥルフ神話", category: "knowledge" })];
    const work = character(data);
    applyIacharaImport(work, sheet(), new Map<number, SkillCategory>([[5, "action"]]), false, newId);
    expect(work.data.skills.some((s) => s.key === "cthulhuMythos")).toBe(true);
  });
  it("いあきゃら取り込み時、母国語の分野を言語名フィールドへ移す", () => {
    const work = character();
    const source = sheet();
    source.skills.push({ name: "母国語", specialty: "英語", base: 85, occupation: 0, interest: 0, growth: 0, other: 0, total: 85 });
    applyIacharaImport(work, source, new Map<number, SkillCategory>(), false, newId);
    expect(work.data.nativeLanguageName).toBe("英語");
    expect(work.data.skills.some((item) => item.key === "nativeLanguage")).toBe(false);
  });
  it("初期値がこちらより小さい技能は、差を初期値の補正に入れ、補正を確かめるまで確定しない", () => {
    const source = sheet();
    source.skills.push({ name: "図書館", specialty: null, base: 20, occupation: 0, interest: 10, growth: 0, other: 0, total: 30 });
    const items = importSkills(source, false);
    const index = items.findIndex((item) => item.key === "libraryUse");
    expect(items[index]).toMatchObject({ ourBase: 25, adjustment: -5 });
    expect(hasLowerBase(items)).toBe(true);
    const categories = new Map<number, SkillCategory>([[5, "knowledge"]]);
    expect(importBlocker(items, categories, false, false)).toEqual({ kind: "adjustment", index });
    expect(importBlocker(items, categories, false, false, true)).toBeNull();
    items[index]!.adjustment = -30;
    expect(badAdjustment(items[index]!)).toBe(true);
    expect(importBlocker(items, categories, false, false, true)).toEqual({ kind: "adjustment", index });
    items[index]!.adjustment = -3;
    const work = character();
    applyIacharaImport(work, source, categories, false, newId, items);
    expect(work.data.skills.find((s) => s.key === "libraryUse")).toMatchObject({ baseValue: 25, baseValueAdjustment: -3, interestPoints: 10, otherPoints: 0 });
  });
  it("負のその他に初期値の差を加えても元の合計を保ち、戸鈴の3技能は固定する", () => {
    const source = sheet();
    source.skills = ["聞き耳", "回避", "隠れる", "忍び歩き"].map((name,i) => {
      const base = [28,28,10,10][i];
      return {name,specialty:null,base,occupation:0,interest:0,growth:0,other:-5,total:base-5};
    });
    const work = character();
    applyIacharaImport(work, source, new Map(), true, newId);
    const listen = work.data.skills.find(s => s.key === "listen")!;
    expect(listen).toMatchObject({baseValue:25,otherPoints:-2});
    expect(rowTotal(skillRows(work.data,true,newId).find(r => r.skill.key === "listen")!,work.data)).toBe(23);
    for (const key of ["dodge","hide","stealth"]) {
      expect(work.data.skills.find(s => s.key === key)?.otherPoints).toBe(15);
    }
  });
  it("戸鈴は職業を学生に書き換え、タグはそのまま、固定の +15 は残す", () => {
    const work = character(emptyData(), [TOSUZU_TAG, "1年A組"], { type: "tosuzu", grade: 1, class: "A" });
    applyIacharaImport(work, sheet(), new Map<number, SkillCategory>([[5, "action"]]), true, newId);
    expect(work.data.occupation).toBe("学生");
    expect(work.tags).toEqual([TOSUZU_TAG, "1年A組"]);
    expect(work.data.skills.find((s) => s.key === "dodge")).toMatchObject({ interestPoints: 10, otherPoints: 15 });
    expect(work.data.skills.find((s) => s.key === "stealth")).toMatchObject({ otherPoints: 15 });
  });
});

describe("いあきゃらのプレビューの立ち絵", () => {
  const sheet = (portraitUrl: string | null, warnings: string[] = []): IacharaSheet => ({
    name: "探索者", info: [], abilities: { str: 10, con: 10, pow: 10, dex: 10, app: 10, siz: 10, int: 10, edu: 10 },
    derived: { san: 50, hp: 10, mp: 10, damageBonus: "0", idea: 50, luck: 50, knowledge: 50 }, skills: [], portraitUrl, warnings,
  });
  it("読み込みで送った includePortrait の値どおりに立ち絵の欄を出す", () => {
    expect(portraitPreview(sheet(null), false)).toEqual({ kind: "none" });
    expect(portraitPreview(sheet(null, [PORTRAIT_NOT_IMPORTED]), true)).toEqual({ kind: "unavailable" });
    expect(portraitPreview(sheet("https://example.test/a.png"), true)).toEqual({ kind: "unavailable" });
    const url = "data:image/png;base64,YQ==";
    expect(portraitPreview(sheet(url), true)).toEqual({ kind: "show", url });
    expect(portraitPreview(sheet("https://example.test/a.png"), false)).toEqual({ kind: "none" });
    expect(portraitPreview(sheet("https://example.test/a.png", [PORTRAIT_NOT_IMPORTED]), true)).toEqual({ kind: "unavailable" });
  });
  const link = "https://iachara.com/view/123";
  const recorder = (result = sheet(null, [PORTRAIT_NOT_IMPORTED])) => {
    const calls: [string, boolean][] = [];
    return { calls, read: async (url: string, includePortrait: boolean) => { calls.push([url, includePortrait]); return result; } };
  };
  it("立ち絵の指定は最初は外れていて、変えただけでは読み込まない", () => {
    const { calls, read } = recorder();
    const session = iacharaImportSession(read);
    expect(session.includePortrait).toBe(false);
    session.setIncludePortrait(true);
    session.setUrl(link);
    expect(calls).toEqual([]);
    expect(session.canConfirm).toBe(false);
  });
  it("読み込んだときに送った includePortrait が、プレビューの立ち絵の欄と合う", async () => {
    for (const include of [false, true]) {
      const { calls, read } = recorder();
      const session = iacharaImportSession(read);
      session.setUrl(link);
      session.setIncludePortrait(include);
      const result = await session.load();
      expect(calls).toEqual([[link, include]]);
      expect(result).toMatchObject({ status: "loaded", includePortrait: include });
      expect(portraitPreview(session.loaded!.sheet, session.loaded!.includePortrait).kind).toBe(include ? "unavailable" : "none");
    }
  });
  it("読み込んだあとにチェックやリンクを変えると確定できず、読み込み直しが要る", async () => {
    const { calls, read } = recorder();
    const session = iacharaImportSession(read);
    session.setUrl(link);
    await session.load();
    expect(session.canConfirm).toBe(true);
    expect(session.setIncludePortrait(true)).toBe(true);
    expect(session.canConfirm).toBe(false);
    await session.load();
    expect(session.canConfirm).toBe(true);
    expect(session.setUrl("https://iachara.com/view/456")).toBe(true);
    expect(session.canConfirm).toBe(false);
    expect(calls).toEqual([[link, false], [link, true]]);
  });
  it("読み込み中にチェックやリンクが変わったら、その結果は使わない", async () => {
    let finish: (value: IacharaSheet) => void = () => {};
    const session = iacharaImportSession(() => new Promise<IacharaSheet>((resolve) => { finish = resolve; }));
    session.setUrl(link);
    const pending = session.load();
    session.setIncludePortrait(true);
    finish(sheet(null));
    expect(await pending).toEqual({ status: "stale" });
    expect(session.loaded).toBeNull();
    expect(session.canConfirm).toBe(false);
  });
  it("閲覧リンクでないときは読みに行かない", async () => {
    const { calls, read } = recorder();
    const session = iacharaImportSession(read);
    session.setUrl("https://iachara.com/user/1");
    expect(await session.load()).toEqual({ status: "invalid-link" });
    expect(calls).toEqual([]);
  });
});

describe("戸鈴の能力値の式の表示", () => {
  it("能力値ごとの式を、戸鈴の決めごと（EDU・SIZ 2d6+3、INT 2d6+6、ほか 3d6）どおりに並べる", () => {
    expect(tosuzuFormulaText()).toBe("STR 3d6・CON 3d6・POW 3d6・DEX 3d6・APP 3d6・SIZ 2d6+3・INT 2d6+6・EDU 2d6+3（EDU は年齢による下限なし）");
  });
  it("式は画面に直接は出さず、リンクの文字を押すとポップアップで出す", () => {
    expect(TOSUZU_FORMULA_LINK).toBe("戸鈴高等学校探索者の基本能力値について");
    const editor = readFileSync(new URL("../src/ui/characters/editor.ts", import.meta.url), "utf8");
    expect(editor).not.toMatch(/className: "ce-roll-formulas", textContent: tosuzuFormulaText\(\)/);
    expect(editor).toMatch(/openInfo\(TOSUZU_FORMULA_LINK, \[tosuzuFormulaText\(\)\], formulasLink\)/);
  });
});
