import { describe, expect, it } from "vitest";
import type { LibraryCharacter, LibraryCharacterData, Skill } from "../src/shared/models";
import { ccfoliaText, skillLabel, toCcfoliaPiece } from "../src/ui/characters/ccfolia";

const ID = "11111111-1111-4111-8111-111111111111";
function emptyData(): LibraryCharacterData {
  const ability = () => ({ base: null, increase: 0, temporaryChanges: [] });
  const number = () => ({ automatic: null, manualOverride: null });
  const resource = () => ({ current: null, max: number() });
  return {
    furigana: "", occupation: "", age: null, gender: "", height: "", weight: "", origin: "", hairColor: "", eyeColor: "",
    skinColor: "", birthday: null, personality: "",
    abilities: { str: ability(), con: ability(), pow: ability(), dex: ability(), app: ability(), siz: ability(), int: ability(), edu: ability() },
    derived: { hp: resource(), mp: resource(), san: resource(), idea: number(), luck: number(), knowledge: number(), damageBonus: { automatic: "", manualOverride: null } },
    skills: [], occupationPointsFormula: { type: "edu20" }, inventory: [], weapons: [], assets: "", income: "", cash: "",
    realEstate: [], appearance: "", familyAndFriends: "", backstory: "", spells: "", mythosKnowledge: "", mythosItems: [],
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
const skill = (name: string, value: number, extra: Partial<Skill> = {}): Skill => ({
  id: "22222222-2222-4222-8222-222222222222", key: null, name, category: "exploration", specialty: null,
  baseValue: value, occupationPoints: 0, interestPoints: 0, growthPoints: 0, otherPoints: 0, growthChecked: false, isCustom: true, ...extra,
});

function filled(): LibraryCharacter {
  const data = emptyData();
  const set = { str: 10, con: 12, pow: 14, dex: 13, app: 9, siz: 15, int: 16, edu: 18 } as const;
  for (const [key, value] of Object.entries(set)) data.abilities[key as keyof typeof set].base = value;
  data.abilities.dex.temporaryChanges = [{ id: ID, label: "怪我", amount: -2 }];
  data.derived.hp.current = 9;
  data.derived.san.current = 60;
  data.derived.luck.manualOverride = 75;
  data.skills = [skill("目星", 25, { occupationPoints: 50 }), skill("運転", 20, { specialty: "自動車", interestPoints: 10 })];
  return { ...character(data), name: "神宮寺 透" };
}

describe("ココフォリアのコマ形式", () => {
  it("公式のクリップボード形式（kind と data）になる", () => {
    const piece = JSON.parse(ccfoliaText(filled()));
    expect(piece.kind).toBe("character");
    expect(Object.keys(piece.data).sort()).toEqual(["commands", "initiative", "name", "params", "status"]);
    expect(piece.data.name).toBe("神宮寺 透");
  });
  it("HP・MP・SAN はステータス。現在値が空なら最大値（SANはPOW×5）", () => {
    const { status } = toCcfoliaPiece(filled()).data;
    expect(status).toEqual([
      { label: "HP", value: 9, max: 14 },
      { label: "MP", value: 14, max: 14 },
      { label: "SAN", value: 60, max: 99 },
    ]);
    const c = filled(); c.data.derived.san.current = null; c.data.derived.luck.manualOverride = null;
    expect(toCcfoliaPiece(c).data.status[2]).toEqual({ label: "SAN", value: 70, max: 99 });
  });
  it("能力値（一時変更込み）と アイデア・幸運・知識・DB はパラメータ。手で決めた値を優先する", () => {
    expect(toCcfoliaPiece(filled()).data.params).toEqual([
      { label: "STR", value: "10" }, { label: "CON", value: "12" }, { label: "POW", value: "14" }, { label: "DEX", value: "11" },
      { label: "APP", value: "9" }, { label: "SIZ", value: "15" }, { label: "INT", value: "16" }, { label: "EDU", value: "18" },
      { label: "アイデア", value: "80" }, { label: "幸運", value: "75" }, { label: "知識", value: "90" }, { label: "DB", value: "+1D4" },
    ]);
  });
  it("イニシアティブは DEX（一時変更込み）", () => {
    expect(toCcfoliaPiece(filled()).data.initiative).toBe(11);
  });
  it("チャットパレットは SAN・派生値・技能・能力値×5 の順。技能は合計値、専門はかっこ書き", () => {
    expect(toCcfoliaPiece(filled()).data.commands.split("\n")).toEqual([
      "CCB<={SAN} 【正気度ロール】",
      "CCB<={アイデア} 【アイデア】", "CCB<={幸運} 【幸運】", "CCB<={知識} 【知識】",
      "CCB<=75 【目星】", "CCB<=30 【運転（自動車）】",
      "CCB<={STR}*5 【STR × 5】", "CCB<={CON}*5 【CON × 5】", "CCB<={POW}*5 【POW × 5】", "CCB<={DEX}*5 【DEX × 5】",
      "CCB<={APP}*5 【APP × 5】", "CCB<={SIZ}*5 【SIZ × 5】", "CCB<={INT}*5 【INT × 5】", "CCB<={EDU}*5 【EDU × 5】",
    ]);
  });
  it("パレットが参照するラベルはすべてステータスかパラメータにある", () => {
    const { status, params, commands } = toCcfoliaPiece(filled()).data;
    const labels = new Set([...status.map((s) => s.label), ...params.map((p) => p.label)]);
    for (const ref of commands.match(/\{([^}]+)\}/g) ?? []) expect(labels.has(ref.slice(1, -1))).toBe(true);
  });
  it("空のキャラでも壊れず、空欄の項目は出さない", () => {
    const piece = toCcfoliaPiece(character());
    expect(piece.data).toEqual({ name: "探索者", initiative: 0, status: [], params: [], commands: "" });
  });
  it("専門が空白だけならかっこを付けない", () => {
    expect(skillLabel("運転", "  ")).toBe("運転");
    expect(skillLabel("運転", null)).toBe("運転");
    expect(skillLabel("芸術", " 絵画 ")).toBe("芸術（絵画）");
  });
});
