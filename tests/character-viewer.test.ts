import { resourceCurrentOptions } from "../src/shared/resource-current";
import { parseInteger } from "../src/ui/characters/logic";
import { describe, expect, it } from "vitest";
import type { AbilityKey, LibraryCharacter, LibraryCharacterData } from "../src/shared/models";
import { ABILITY_LABELS } from "../src/ui/characters/logic";
import { SKILL_TABLE_HEADERS, viewerPreview } from "../src/ui/characters/viewer";

function data(): LibraryCharacterData {
  const ability = (base: number | null) => ({ base, increase: 0, temporaryChanges: [] });
  const number = () => ({ automatic: null, modifier: 0, legacyPendingValue: null });
  const resource = () => ({ current: null, max: number() });
  const abilities = {} as LibraryCharacterData["abilities"];
  for (const [key, value] of Object.entries({ str: 10, con: 12, pow: 13, dex: 14, app: 9, siz: 15, int: 16, edu: 17 })) abilities[key as AbilityKey] = ability(value);
  return {
    furigana: "たんさくしゃ", occupation: "記者", age: 24, gender: "", height: "170cm", weight: "", origin: "", hairColor: "黒", eyeColor: "", skinColor: "",
    birthday: null, personality: "", abilities,
    derived: { hp: resource(), mp: resource(), san: { current: 60, max: number() }, idea: number(), luck: number(), knowledge: number(), damageBonus: { automatic: "", modifier: "", legacyOverride: null } },
    skills: [{ id: "s1", key: "spotHidden", name: "目星", category: "exploration", specialty: null, baseValue: 25, baseValueAdjustment: 0, occupationPoints: 50, interestPoints: 0, growthPoints: 0, otherPoints: 0, growthChecked: false, isCustom: false }],
    nativeLanguageName: "日本語", occupationPointsFormula: { type: "edu20" },
    inventory: [{ id: "i1", name: "手帳", quantity: 1, memo: "" }, { id: "i2", name: "ライト", quantity: 2, memo: "予備の電池" }], weapons: [],
    assets: "", income: "", cash: "", realEstate: [], appearance: "", familyAndFriends: "", backstory: "秘密の過去", spells: [], mythosEncounters: [], mythosItems: [],
    scars: [], insanityRecords: [],
    freeFields: [{ id: "f1", label: "口癖", value: "なるほど" }, { id: "f2", label: "本当の名前", value: "ひみつ" }],
    displaySettings: { hiddenFields: ["backstory", "age"], hiddenFreeFieldIds: ["f2"] }, memo: "", portraitAssetId: null, imageColor: null,
  };
}
function character(d = data(), visibility: LibraryCharacter["visibility"] = "everyone"): LibraryCharacter {
  return {
    id: "c1", ownerPlayerId: "owner", creatorPlayerId: "creator", name: "探索者", status: "alive", tags: ["継続"], template: { type: "general" }, visibility,
    isDraft: false, data: d, revision: 1, createdAt: "2026-12-16T00:00:00.000Z", updatedAt: "2026-12-16T00:00:00.000Z", lastUsedAt: null,
  };
}
const rows = (c: LibraryCharacter) => Object.fromEntries(viewerPreview(c).sections.flatMap((s) => s.rows.map((r) => [r.label, r.value])));
const titles = (c: LibraryCharacter) => viewerPreview(c).sections.map((s) => s.title);

describe("ほかの人からの見え方のプレビュー", () => {
  it("非表示にした決まった項目と追記事項は出さず、その数を数える", () => {
    const r = rows(character());
    expect(r["経歴"]).toBeUndefined();
    expect(r["年齢"]).toBeUndefined();
    expect(r["本当の名前"]).toBeUndefined();
    expect(r["口癖"]).toBe("なるほど");
    expect(r["ふりがな"]).toBe("たんさくしゃ");
    expect(viewerPreview(character()).hiddenCount).toBe(3);
  });
  it("常に表示する項目（名前・職業・状態・能力値・派生値・技能）は出す", () => {
    const r = rows(character());
    expect(r["名前"]).toBe("探索者");
    expect(r["職業"]).toBe("記者");
    expect(r["状態"]).toBeTruthy();
    expect(r[ABILITY_LABELS.str]).toBe("10");
    expect(r["SAN"]).toBe("60 / 99");
    expect(r["目星"]).toBe("75");
    for (const title of ["基本情報", "能力値", "派生値", "技能"]) expect(titles(character())).toContain(title);
  });
  it("所持品は1行ずつ、数と補足を付けて出す", () => {
    expect(rows(character())["所持品"]).toBe("手帳\nライト ×2（予備の電池）");
  });
  it("まとまりの項目がすべて非表示なら、そのまとまりごと出さない", () => {
    const d = data();
    d.displaySettings.hiddenFields = ["appearance", "familyAndFriends", "backstory"];
    expect(titles(character(d))).not.toContain("人物・経歴");
  });
  it("公開範囲が作成者のみなら、ほかの人には見えないと伝える", () => {
    expect(viewerPreview(character(data(), "creator")).hiddenFromOthers).toBe(true);
    expect(viewerPreview(character()).hiddenFromOthers).toBe(false);
  });
  it("技能は初期値・職業・興味・成長・その他・合計の表で出し、振っていない欄は空欄にする", () => {
    const d = data();
    d.skills.push({ id: "s2", key: null, name: "料理", category: "knowledge", specialty: null, baseValue: 5, baseValueAdjustment: 0, occupationPoints: 0, interestPoints: 20, growthPoints: 3, otherPoints: 0, growthChecked: false, isCustom: true });
    const skills = viewerPreview(character(d)).sections.find((s) => s.title === "技能");
    expect(skills?.table?.headers).toEqual(SKILL_TABLE_HEADERS);
    expect(SKILL_TABLE_HEADERS).toEqual(["技能", "初期値", "職業", "興味", "成長", "その他", "合計"]);
    expect(skills?.table?.rows).toContainEqual(["目星", "25", "50", "", "", "", "75"]);
    expect(skills?.table?.rows).toContainEqual(["料理", "5", "", "20", "3", "", "28"]);
  });
  it("取得した技能がなければ表は作らず「なし」と出す", () => {
    const d = data();
    d.skills = [];
    const skills = viewerPreview(character(d)).sections.find((s) => s.title === "技能");
    expect(skills?.table).toBeUndefined();
    expect(skills?.rows).toEqual([{ label: "取得技能", value: "なし" }]);
  });
});

it("accepts signed resource inputs and displays them unchanged",()=>{
 const d=data();
 for(const key of ["hp","mp","san"] as const){
  const parsed=parseInteger("－１２",resourceCurrentOptions);
  expect(parsed).toEqual({ok:true,value:-12});
  if(parsed.ok)d.derived[key].current=parsed.value;
 }
 for(const label of ["HP","MP","SAN"])expect(rows(character(d))[label]).toMatch(/^-12 \//);
 for(const invalid of ["-1000000001","1000000001","-1.5"])expect(parseInteger(invalid,resourceCurrentOptions).ok).toBe(false);
});
