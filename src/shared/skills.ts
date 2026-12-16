import type { AbilityKey, AbilityScores, LibraryCharacterData, Skill, SkillCategory } from "./models";

/** CoC第6版の標準技能カタログ。WorkerとUIで共有する唯一の正本。 */
export const SKILL_CATEGORIES: [SkillCategory, string][] = [
  ["combat", "戦闘技能"], ["exploration", "探索技能"], ["action", "行動技能"], ["social", "交渉技能"], ["knowledge", "知識技能"],
];

export interface StandardSkill {
  key: string; name: string; category: SkillCategory;
  /** 決まった初期値。計算式で決まる技能は 0（formula を使う）。 */
  base: number;
  /** 能力値で決まる初期値（回避＝DEX×2、母国語＝EDU×5）。 */
  formula?: "dex2" | "edu5";
  /** 分野のある技能だけ持つ。新しく作るときの分野の既定（空なら ""）。 */
  specialty?: string;
}
const s = (key: string, name: string, category: SkillCategory, base: number, extra: Partial<StandardSkill> = {}): StandardSkill =>
  ({ key, name, category, base, ...extra });
export const STANDARD_SKILLS: StandardSkill[] = [
  s("dodge", "回避", "combat", 0, { formula: "dex2" }), s("kick", "キック", "combat", 25), s("grapple", "組み付き", "combat", 25),
  s("fighting", "こぶし（パンチ）", "combat", 50), s("headbutt", "頭突き", "combat", 10), s("throw", "投擲", "combat", 25),
  s("martialArts", "マーシャルアーツ", "combat", 1), s("handgun", "拳銃", "combat", 20), s("submachineGun", "サブマシンガン", "combat", 15),
  s("shotgun", "ショットガン", "combat", 30), s("machineGun", "マシンガン", "combat", 15), s("rifle", "ライフル", "combat", 25),
  s("firstAid", "応急手当", "exploration", 30), s("locksmith", "鍵開け", "exploration", 1), s("conceal", "隠す", "exploration", 15),
  s("hide", "隠れる", "exploration", 10), s("listen", "聞き耳", "exploration", 25), s("stealth", "忍び歩き", "exploration", 10),
  s("photography", "写真術", "exploration", 10), s("psychoanalysis", "精神分析", "exploration", 1), s("track", "追跡", "exploration", 10),
  s("climb", "登攀", "exploration", 40), s("libraryUse", "図書館", "exploration", 25), s("spotHidden", "目星", "exploration", 25),
  s("driveAuto", "運転", "action", 20, { specialty: "自動車" }), s("mechanicalRepair", "機械修理", "action", 20),
  s("operateHeavyMachinery", "重機械操作", "action", 1), s("ride", "乗馬", "action", 5), s("swim", "水泳", "action", 25),
  s("craft", "製作", "action", 5, { specialty: "" }), s("pilot", "操縦", "action", 1, { specialty: "" }), s("jump", "跳躍", "action", 25),
  s("electricalRepair", "電気修理", "action", 10), s("navigate", "ナビゲート", "action", 10), s("disguise", "変装", "action", 1),
  s("fastTalk", "言いくるめ", "social", 5), s("creditRating", "信用", "social", 15), s("persuade", "説得", "social", 15),
  s("bargain", "値切り", "social", 5), s("nativeLanguage", "母国語", "social", 0, { formula: "edu5", specialty: "日本語" }),
  s("otherLanguage", "他の言語", "social", 1, { specialty: "" }),
  s("medicine", "医学", "knowledge", 5), s("occult", "オカルト", "knowledge", 5), s("chemistry", "化学", "knowledge", 1),
  s("cthulhuMythos", "クトゥルフ神話", "knowledge", 0), s("art", "芸術", "knowledge", 5, { specialty: "" }), s("accounting", "経理", "knowledge", 10),
  s("archaeology", "考古学", "knowledge", 1), s("computer", "コンピューター", "knowledge", 1), s("psychology", "心理学", "knowledge", 5),
  s("anthropology", "人類学", "knowledge", 1), s("biology", "生物学", "knowledge", 1), s("geology", "地質学", "knowledge", 1),
  s("electronics", "電子工学", "knowledge", 1), s("astronomy", "天文学", "knowledge", 1), s("naturalHistory", "博物学", "knowledge", 10),
  s("physics", "物理学", "knowledge", 1), s("law", "法律", "knowledge", 5), s("pharmacy", "薬学", "knowledge", 1), s("history", "歴史", "knowledge", 20),
];
export const STANDARD_SKILL_BY_KEY = new Map(STANDARD_SKILLS.map((std) => [std.key, std]));
export const STANDARD_SKILL_BY_NAME = new Map(STANDARD_SKILLS.map((std) => [std.name, std]));

export function permanentSkillAbility(ability: AbilityScores[AbilityKey]): number | null {
  return ability.base === null ? null : ability.base + ability.increase;
}

export function standardSkillBaseValue(definition: StandardSkill, abilities: AbilityScores): number | null {
  if (definition.formula === "dex2") {
    const value = permanentSkillAbility(abilities.dex);
    return value === null ? null : value * 2;
  }
  if (definition.formula === "edu5") {
    const value = permanentSkillAbility(abilities.edu);
    return value === null ? null : value * 5;
  }
  return definition.base;
}

export function effectiveSkillBaseValue(skill: Pick<Skill, "baseValue" | "baseValueAdjustment">): number {
  return Math.max(0, skill.baseValue + (skill.baseValueAdjustment ?? 0));
}

export function skillCurrentValue(skill: Skill): number {
  return effectiveSkillBaseValue(skill) + skill.occupationPoints + skill.interestPoints + skill.growthPoints + skill.otherPoints;
}

export function normalizeSkillName(name: string, specialty: string | null): { name: string; specialty: string | null } {
  const normalizedName = name.normalize("NFKC").trim();
  const normalizedSpecialty = specialty === null ? null : specialty.normalize("NFKC").trim() || null;
  return { name: normalizedName, specialty: normalizedSpecialty };
}

export function occupationPointsTotal(data: LibraryCharacterData): number | null {
  const formula = data.occupationPointsFormula;
  if (formula.type === "manual") return formula.value;
  const ability = formula.type === "edu20" ? data.abilities.edu : data.abilities[formula.ability];
  const permanent = permanentSkillAbility(ability);
  if (permanent === null) return null;
  if (formula.type === "edu20") return permanent * 20;
  const edu = permanentSkillAbility(data.abilities.edu);
  return edu === null ? null : permanent * 10 + edu * 10;
}

export function interestPointsTotal(data: LibraryCharacterData): number | null {
  const int = permanentSkillAbility(data.abilities.int);
  return int === null ? null : int * 10;
}

export function skillPointsRemaining(data: LibraryCharacterData): { occupationTotal: number | null; interestTotal: number | null; occupationRemaining: number | null; interestRemaining: number | null } {
  const occupationTotalValue = occupationPointsTotal(data);
  const interestTotalValue = interestPointsTotal(data);
  return {
    occupationTotal: occupationTotalValue,
    interestTotal: interestTotalValue,
    occupationRemaining: occupationTotalValue === null ? null : occupationTotalValue - data.skills.reduce((sum, skill) => sum + skill.occupationPoints, 0),
    interestRemaining: interestTotalValue === null ? null : interestTotalValue - data.skills.reduce((sum, skill) => sum + skill.interestPoints, 0),
  };
}
