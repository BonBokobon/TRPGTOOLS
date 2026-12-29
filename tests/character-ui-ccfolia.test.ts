import { previewCcfoliaPalette } from "../src/ui/board/palette-paste";
import { parseBoardPalette } from "../src/shared/board-palette";
import { describe, expect, it } from "vitest";
import type { LibraryCharacter, LibraryCharacterData, Skill } from "../src/shared/models";
import { ccfoliaText, legacyDamageBonus, signedDamageBonus, skillLabel, toCcfoliaPiece } from "../src/ui/characters/ccfolia";
import { previewDamageBonus } from "../src/ui/characters/logic";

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
  data.abilities.dex.temporaryChanges = [{ id: ID, label: "怪我", amount: -2 }];
  data.derived.hp.current = 9;
  data.derived.san.current = 60;
  data.derived.luck.modifier = 5;
  data.skills = [skill("目星", 25, { occupationPoints: 50 }), skill("運転", 20, { specialty: "自動車", interestPoints: 10 })];
  return { ...character(data), name: "神宮寺 透" };
}

describe("ココフォリアのコマ形式", () => {
  it("書き出した駒のcommandsだけを盤面の追加パレットへ移せる",()=>{
    const result=previewCcfoliaPalette("",ccfoliaText(filled()));
    if(!result.ok)throw new Error(JSON.stringify(result.errors));
    const {entries,errors}=parseBoardPalette(result.draft);
    expect(errors).toEqual([]);
    expect(entries).toHaveLength(17);
    expect(entries).toContainEqual({name:"STR×5",expression:"CCB<={STR}*5"});
    expect(entries).toContainEqual({name:"幸運",expression:"CCB<={幸運}"});
    expect(entries).toContainEqual({name:"キックダメージ",expression:"1d6{DB}"});
    expect(entries).toContainEqual({name:"運転（自動車）",expression:"CCB<=30"});
    expect(result.draft).not.toContain("神宮寺");
  });
  it("公式のクリップボード形式（kind と data）になる", () => {
    const piece = JSON.parse(ccfoliaText(filled()));
    expect(piece.kind).toBe("character");
    expect(Object.keys(piece.data).sort()).toEqual(["commands", "initiative", "name", "params", "status"]);
    expect(piece.data.name).toBe("神宮寺 透");
  });
  it("HP・MP・SAN はステータス。現在値が空なら最大値（SANはPOW×5）。SAN の上限は書き出す SAN と同じ", () => {
    const { status } = toCcfoliaPiece(filled()).data;
    expect(status).toEqual([
      { label: "HP", value: 9, max: 14 },
      { label: "MP", value: 14, max: 14 },
      { label: "SAN", value: 60, max: 60 },
    ]);
    const c = filled(); c.data.derived.san.current = null; c.data.derived.luck.modifier = 0;
    expect(toCcfoliaPiece(c).data.status[2]).toEqual({ label: "SAN", value: 70, max: 70 });
  });
  it("HP・MP 最大、アイデア・知識にも派生値の修整値を足す（アイデア・知識は99止まり、0未満にならない）", () => {
    const c = filled();
    c.data.derived.hp.current = null;
    c.data.derived.hp.max.modifier = 3;
    c.data.derived.mp.max.modifier = -20;
    c.data.derived.idea.modifier = 30;
    c.data.derived.knowledge.modifier = -5;
    const { status, commands } = toCcfoliaPiece(c).data;
    expect(status.slice(0, 2)).toEqual([{ label: "HP", value: 17, max: 17 }, { label: "MP", value: 0, max: 0 }]);
    const lines = commands.split("\n");
    expect(lines).toContain("CCB<=99 【アイデア】");
    expect(lines).toContain("CCB<=85 【知識】");
  });
  it("SAN が空なら POW×5 を SAN 最大（99−クトゥルフ神話）で止める。POW も空なら SAN を出さない", () => {
    const c = filled();
    c.data.derived.san.current = null;
    c.data.skills.push({ ...skill("クトゥルフ神話", 0, { otherPoints: 40 }), id: "33333333-3333-4333-8333-333333333333", key: "cthulhuMythos" });
    expect(toCcfoliaPiece(c).data.status[2]).toEqual({ label: "SAN", value: 59, max: 59 });
    c.data.abilities.pow.base = null;
    const piece = toCcfoliaPiece(c).data;
    expect(piece.status.map((s) => s.label)).not.toContain("SAN");
    expect(piece.commands).not.toContain("正気度ロール");
  });
  it("能力値（一時変更込み）と 幸運・DB がパラメータ。アイデアと知識はパラメータにしない", () => {
    expect(toCcfoliaPiece(filled()).data.params).toEqual([
      { label: "STR", value: "10" }, { label: "CON", value: "12" }, { label: "POW", value: "14" }, { label: "DEX", value: "11" },
      { label: "APP", value: "9" }, { label: "SIZ", value: "15" }, { label: "INT", value: "16" }, { label: "EDU", value: "18" },
      { label: "幸運", value: "75" }, { label: "DB", value: "+1D4" },
    ]);
  });
  it("イニシアティブは DEX（一時変更込み）", () => {
    expect(toCcfoliaPiece(filled()).data.initiative).toBe(11);
  });
  it("チャットパレット: SAN・アイデア・幸運・知識・技能・基本攻撃のダメージ・能力値×5。アイデアと知識は値を書く", () => {
    expect(toCcfoliaPiece(filled()).data.commands.split("\n")).toEqual([
      "CCB<={SAN} 【正気度ロール】",
      "CCB<=80 【アイデア】", "CCB<={幸運} 【幸運】", "CCB<=90 【知識】",
      "CCB<=75 【目星】", "CCB<=30 【運転（自動車）】",
      "1d3{DB} 【こぶしダメージ】", "1d6{DB} 【キックダメージ】", "1d4{DB} 【頭突きダメージ】",
      "CCB<={STR}*5 【STR × 5】", "CCB<={CON}*5 【CON × 5】", "CCB<={POW}*5 【POW × 5】", "CCB<={DEX}*5 【DEX × 5】",
      "CCB<={APP}*5 【APP × 5】", "CCB<={SIZ}*5 【SIZ × 5】", "CCB<={INT}*5 【INT × 5】", "CCB<={EDU}*5 【EDU × 5】",
    ]);
  });
  it("ダメージ式は DB が正・負・0 のどれでも、参照を展開すると正しい式になる", () => {
    for (const [str, siz, expected] of [[10, 15, "1d3+1D4"], [3, 5, "1d3-1D6"], [9, 9, "1d3+0"], [30, 30, "1d3+3D6"]] as const) {
      const c = filled(); c.data.abilities.str.base = str; c.data.abilities.siz.base = siz;
      const { params, commands } = toCcfoliaPiece(c).data;
      const db = params.find((p) => p.label === "DB")!.value;
      const line = commands.split("\n").find((l) => l.includes("こぶし"))!;
      expect(line.replace("{DB}", db).split(" ")[0]).toBe(expected);
    }
  });
  it("前の版で手入力した DB も符号付きにそろえる。式でなければダメージ行に DB を付けない", () => {
    expect(signedDamageBonus("1d4")).toBe("+1D4");
    expect(signedDamageBonus("0")).toBe("+0");
    expect(signedDamageBonus(" -1D6 ")).toBe("-1D6");
    expect(signedDamageBonus("＋１Ｄ４")).toBe("+1D4");
    expect(signedDamageBonus("なし")).toBeNull();
    expect(legacyDamageBonus("1D4+1")).toBe("+1D4+1");
    expect(legacyDamageBonus("+2D6")).toBe("+2D6");
    const c = filled(); c.data.derived.damageBonus.legacyOverride = "なし";
    const { params, commands } = toCcfoliaPiece(c).data;
    expect(params.find((p) => p.label === "DB")).toEqual({ label: "DB", value: "なし" });
    expect(commands).toContain("1d3 【こぶしダメージ】");
    expect(commands).not.toContain("{DB}");
  });
  it("DB は画面の「使う値」と同じ共有の計算。補正値を足し、変数の入った式も壊さない", () => {
    const dbOf = (c: LibraryCharacter) => {
      const { params, commands } = toCcfoliaPiece(c).data;
      const db = params.find((p) => p.label === "DB")?.value;
      const fist = commands.split("\n").find((l) => l.includes("こぶし"))!.split(" ")[0];
      return { db, fist: db === undefined ? fist : fist.replace("{DB}", db) };
    };
    for (const [modifier, expected] of [["1D6+2", "+1D4+1D6+2"], ["-1D4", "+1D4-1D4"], ["({STR}-10)/2", "+1D4+({STR}-10)/2"], ["2*{STR}", "+1D4+2*{STR}"]] as const) {
      const c = filled(); c.data.abilities.str.base = 10; c.data.abilities.siz.base = 15; c.data.derived.damageBonus.modifier = modifier;
      expect(dbOf(c).db).toBe(expected);
      expect(dbOf(c).db).toBe(previewDamageBonus(c.data).used);
      expect(dbOf(c).fist).toBe(`1d3${expected}`);
    }
    // 自動が 0 で補正値もないときは +0、自動が 0 でも補正値があれば補正値だけ。
    const zero = filled(); zero.data.abilities.str.base = 9; zero.data.abilities.siz.base = 9;
    expect(dbOf(zero).db).toBe("+0");
    zero.data.derived.damageBonus.modifier = "1D4";
    expect(dbOf(zero).db).toBe("+1D4");
  });
  it("前の版の手入力の DB は、補正値が空のあいだはそのまま使い、補正値を入れると自動の値に足す", () => {
    const c = filled(); c.data.abilities.str.base = 10; c.data.abilities.siz.base = 15;
    c.data.derived.damageBonus.legacyOverride = "+2D6";
    expect(toCcfoliaPiece(c).data.params.find((p) => p.label === "DB")?.value).toBe("+2D6");
    c.data.derived.damageBonus.modifier = "+1";
    expect(toCcfoliaPiece(c).data.params.find((p) => p.label === "DB")?.value).toBe("+1D4+1");
  });
  it("パレットが参照するラベルはすべてステータスかパラメータにある", () => {
    const { status, params, commands } = toCcfoliaPiece(filled()).data;
    const labels = new Set([...status.map((s) => s.label), ...params.map((p) => p.label)]);
    for (const ref of commands.match(/\{([^}]+)\}/g) ?? []) expect(labels.has(ref.slice(1, -1))).toBe(true);
  });
  it("空のキャラでも壊れず、空欄の項目は出さない", () => {
    const piece = toCcfoliaPiece(character());
    expect(piece.data).toEqual({
      name: "探索者", initiative: 0, status: [], params: [],
      commands: "1d3 【こぶしダメージ】\n1d6 【キックダメージ】\n1d4 【頭突きダメージ】",
    });
  });
  it("専門が空白だけならかっこを付けない", () => {
    expect(skillLabel("運転", "  ")).toBe("運転");
    expect(skillLabel("運転", null)).toBe("運転");
    expect(skillLabel("芸術", " 絵画 ")).toBe("芸術（絵画）");
  });
});

// イメージカラーをココフォリアのコマの色に使う（夏目さんの指定 2026-12-15・試作）。
describe("ココフォリアのコマの色", () => {
  it("イメージカラーがあれば color に #RRGGBB で入れる", () => {
    const c = filled(); c.data.imageColor = "#ce5d97";
    expect(toCcfoliaPiece(c).data.color).toBe("#CE5D97");
  });
  it("イメージカラーがなければ color を入れない", () => {
    const c = filled(); c.data.imageColor = null;
    expect("color" in toCcfoliaPiece(c).data).toBe(false);
    expect("color" in toCcfoliaPiece(filled()).data).toBe(false);
  });
});
