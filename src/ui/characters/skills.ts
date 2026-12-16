import type { AbilityKey, LibraryCharacter, LibraryCharacterData, Skill, SkillCategory } from "../../shared/models";
import { ABILITY_LABELS, interestTotal, occupationTotal, permanentAbility, type DiceFormula } from "./logic";

/**
 * 技能の内訳入力（TASKS 1-2）と戸鈴高等学校探索者で使う、DOM に依存しない部品。
 * 標準技能の一覧・初期値・分けは 2026-12-16 に夏目さんが確認ページで決めたもの。
 * 契約（共有の一覧・初期値の計算・分野違いの重複）が決まるまでの仮置きで、決まったら src/shared へ移す（Issue #36）。
 */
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
  s("bargain", "値切り", "social", 5), s("nativeLanguage", "母国語", "social", 0, { formula: "edu5" }),
  s("otherLanguage", "他の言語", "social", 1, { specialty: "" }),
  s("medicine", "医学", "knowledge", 5), s("occult", "オカルト", "knowledge", 5), s("chemistry", "化学", "knowledge", 1),
  s("cthulhuMythos", "クトゥルフ神話", "knowledge", 0), s("art", "芸術", "knowledge", 5, { specialty: "" }), s("accounting", "経理", "knowledge", 10),
  s("archaeology", "考古学", "knowledge", 1), s("computer", "コンピューター", "knowledge", 1), s("psychology", "心理学", "knowledge", 5),
  s("anthropology", "人類学", "knowledge", 1), s("biology", "生物学", "knowledge", 1), s("geology", "地質学", "knowledge", 1),
  s("electronics", "電子工学", "knowledge", 1), s("astronomy", "天文学", "knowledge", 1), s("naturalHistory", "博物学", "knowledge", 10),
  s("physics", "物理学", "knowledge", 1), s("law", "法律", "knowledge", 5), s("pharmacy", "薬学", "knowledge", 1), s("history", "歴史", "knowledge", 20),
];
export const STANDARD_BY_KEY = new Map(STANDARD_SKILLS.map((std) => [std.key, std]));
const STANDARD_BY_NAME = new Map(STANDARD_SKILLS.map((std) => [std.name, std]));
export const FORMULA_LABELS: Record<NonNullable<StandardSkill["formula"]>, string> = { dex2: "DEX×2", edu5: "EDU×5" };

/** 能力値で決まる初期値も含めた、標準技能の初期値。能力値が空なら null。恒久の値（基本値＋補正値）を使う。 */
export function standardBase(std: StandardSkill, data: LibraryCharacterData): number | null {
  if (!std.formula) return std.base;
  const value = permanentAbility(data.abilities[std.formula === "dex2" ? "dex" : "edu"]);
  return value === null ? null : value * (std.formula === "dex2" ? 2 : 5);
}

// ---------- 戸鈴高等学校探索者（2026-12-16 夏目さんの決定） ----------
export const TOSUZU_TAG = "戸鈴高校";
export const TOSUZU_OCCUPATION = "学生";
export const TOSUZU_GRADES = ["1年", "2年", "3年"];
export const TOSUZU_CLASSES = ["A組", "B組", "C組", "D組", "E組"];
/** 回避・隠れる・忍び歩きの「その他」に固定で入る値（夏目さん「固定でいい」）。 */
export const TOSUZU_BONUS = 15;
export const TOSUZU_LOCKED_KEYS = new Set(["dodge", "hide", "stealth"]);
/** 「戸鈴高校」タグがあれば戸鈴高等学校探索者として扱う（見分け方は Issue #36 で相談中）。全角などの書き方の違いは同じとみなす。 */
export const isTosuzu = (character: Pick<LibraryCharacter, "tags">) =>
  character.tags.some((tag) => tag.normalize("NFKC").trim() === TOSUZU_TAG);
const dice = (count: number, sides: number, bonus = 0): DiceFormula =>
  ({ dice: count, sides, bonus, label: `${count}d${sides}${bonus ? `+${bonus}` : ""}` });
/** 戸鈴の能力値の式: EDU・SIZ は 2d6+3（年齢による下限は見ない）、INT は一般と同じ 2d6+6、ほかは 3d6。 */
export const TOSUZU_ABILITY_ROLLS: Record<AbilityKey, DiceFormula> = {
  str: dice(3, 6), con: dice(3, 6), pow: dice(3, 6), dex: dice(3, 6), app: dice(3, 6), siz: dice(2, 6, 3), int: dice(2, 6, 6), edu: dice(2, 6, 3),
};
/** 戸鈴の式のボタン（3d6・2d6+6・2d6+3）。 */
export const TOSUZU_ROLL_FORMULAS: DiceFormula[] = [dice(3, 6), dice(2, 6, 6), dice(2, 6, 3)];
/** 戸鈴の式で出せる範囲から外れた能力値。いあきゃら取り込みの注意に使う。 */
export function tosuzuOutOfRange(abilities: Record<AbilityKey, number>): { key: AbilityKey; text: string }[] {
  return (Object.keys(TOSUZU_ABILITY_ROLLS) as AbilityKey[]).flatMap((key) => {
    const f = TOSUZU_ABILITY_ROLLS[key], min = f.dice + f.bonus, max = f.dice * f.sides + f.bonus, value = abilities[key];
    return value < min || value > max ? [{ key, text: `${ABILITY_LABELS[key]} ${value}（${f.label} は ${min}〜${max}）` }] : [];
  });
}

// ---------- 技能の表 ----------
/** 画面の1行。標準技能はポイントが0でも並べる（夏目さんの決定「全技能を並べる」）。 */
export interface SkillRow {
  skill: Skill;
  /** 標準技能の行なら、その定義。 */
  std: StandardSkill | null;
  /** 分野違いで足した2つ目以降の行。 */
  extra: boolean;
  /** 戸鈴の固定の +15（その他を変えられない）。 */
  locked: boolean;
  /** 保存されている技能から作った行か。 */
  stored: boolean;
}
export type NewId = () => string;

function blankSkill(std: StandardSkill, data: LibraryCharacterData, newId: NewId): Skill {
  return {
    id: newId(), key: std.key, name: std.name, category: std.category, specialty: std.specialty ?? null,
    baseValue: standardBase(std, data) ?? 0, occupationPoints: 0, interestPoints: 0, growthPoints: 0, otherPoints: 0,
    growthChecked: false, isCustom: false,
  };
}

/**
 * 保存されている技能と標準技能の一覧を合わせて、画面の行を作る。
 * 分野違いの2つ目以降は、契約が決まるまで key=null・isCustom=false・名前は標準技能の名前で保存する（key の重複を避けるため。Issue #36 の3）。
 */
export function skillRows(data: LibraryCharacterData, tosuzu: boolean, newId: NewId): SkillRow[] {
  const used = new Set<Skill>();
  const rows: SkillRow[] = [];
  for (const std of STANDARD_SKILLS) {
    const locked = tosuzu && TOSUZU_LOCKED_KEYS.has(std.key);
    const primary = data.skills.find((skill) => skill.key === std.key && !used.has(skill));
    if (primary) used.add(primary);
    const skill = primary ? { ...primary } : blankSkill(std, data, newId);
    if (locked) skill.otherPoints = TOSUZU_BONUS;
    rows.push({ skill, std, extra: false, locked, stored: !!primary });
    if (std.specialty === undefined) continue;
    for (const extra of data.skills.filter((x) => !used.has(x) && x.key === null && !x.isCustom && x.name === std.name)) {
      used.add(extra);
      rows.push({ skill: { ...extra }, std, extra: true, locked: false, stored: true });
    }
  }
  // 一覧にない技能（自由に足した技能・知らない key の技能）は、それぞれの分けの最後に並べる。
  for (const skill of data.skills) if (!used.has(skill)) rows.push({ skill: { ...skill }, std: null, extra: false, locked: false, stored: true });
  return rows;
}

/**
 * 行の初期値。能力値で決まる技能（回避・母国語）はいつも計算する。ほかの標準技能は、保存されている行なら保存された値
 * （前の版から移した値を変えないため）、まだ無い行なら一覧の値。自由に足した技能は保存された値。
 */
export const rowBase = (row: SkillRow, data: LibraryCharacterData): number | null =>
  row.std && (row.std.formula || !row.stored) ? standardBase(row.std, data) : row.skill.baseValue;
export const rowTotal = (row: SkillRow, data: LibraryCharacterData): number => {
  const k = row.skill;
  return (rowBase(row, data) ?? 0) + k.occupationPoints + k.interestPoints + k.growthPoints + k.otherPoints;
};
/** ポイントを振った技能か。戸鈴の固定の +15 だけでは数えない。 */
export const isAcquired = (row: SkillRow): boolean => {
  const k = row.skill;
  return k.occupationPoints + k.interestPoints + k.growthPoints > 0 || (k.otherPoints > 0 && !row.locked);
};
/** 行の表示名（分野つき）。 */
export const rowLabel = (row: SkillRow, nativeLanguageName = "日本語"): string =>
  row.std?.key === "nativeLanguage" ? `母国語（${nativeLanguageName}）` : row.skill.specialty ? `${row.skill.name}（${row.skill.specialty}）` : row.skill.name;

/**
 * 画面の行から保存する技能の配列を作る。保存するのは、もともと保存されていた行・自由に足した行・分野違いの行・
 * ポイントを振った行・戸鈴の固定の行。初期値のまま（ポイント0）の標準技能は保存しない（範囲は Issue #36 の4で相談中）。
 */
export function rowsToSkills(rows: SkillRow[], data: LibraryCharacterData): Skill[] {
  return rows.filter((row) => row.stored || row.extra || row.locked || !row.std || isAcquired(row) || row.skill.otherPoints !== 0)
    .map((row) => {
      const skill = { ...row.skill };
      if (row.std) {
        skill.name = row.std.name;
        skill.category = row.std.category;
        skill.key = row.extra ? null : row.std.key;
        skill.isCustom = false;
        skill.baseValue = rowBase(row, data) ?? 0;
      }
      if (row.locked) skill.otherPoints = TOSUZU_BONUS;
      return skill;
    });
}

/** 保存の前に、能力値で決まる初期値と戸鈴の固定の +15 をそろえる。足りない固定の行は足す。 */
export function normalizeSkills(data: LibraryCharacterData, tosuzu: boolean, newId: NewId): void {
  const next = rowsToSkills(skillRows(data, tosuzu, newId), data);
  if (JSON.stringify(next) !== JSON.stringify(data.skills)) data.skills = next;
}

/** 新しく作った戸鈴探索者の初期値: 職業は学生、タグは「戸鈴高校」と「1年A組」の形の2つ、固定の +15。 */
export function startTosuzu(data: LibraryCharacterData, grade: string, klass: string, newId: NewId): string[] {
  data.occupation = TOSUZU_OCCUPATION;
  normalizeSkills(data, true, newId);
  return [TOSUZU_TAG, grade + klass];
}

/** 残りポイント。合計が出せないとき（能力値が空）は null。 */
export function pointsLeft(data: LibraryCharacterData): { occupationTotal: number | null; interestTotal: number | null; occupationLeft: number | null; interestLeft: number | null } {
  const ot = occupationTotal(data), it = interestTotal(data);
  const spent = (key: "occupationPoints" | "interestPoints") => data.skills.reduce((sum, skill) => sum + skill[key], 0);
  return {
    occupationTotal: ot, interestTotal: it,
    occupationLeft: ot === null ? null : ot - spent("occupationPoints"),
    interestLeft: it === null ? null : it - spent("interestPoints"),
  };
}

// ---------- 技能名の読み替え（2026-12-16 夏目さんの指定） ----------
const ALIASES: Record<string, string> = {
  "こぶし": "fighting", "パンチ": "fighting", "こぶし(パンチ)": "fighting", "ほかの言語": "otherLanguage", "クトゥルフ": "cthulhuMythos",
  "クトゥルフ神話技能": "cthulhuMythos", "図書館利用": "libraryUse",
  "制作": "craft", "組みつき": "grapple", "しのび歩き": "stealth", "コンピュータ": "computer",
};
/** 技能名から標準技能を探す。分野つきの書き方（「他の言語〈英語〉」）も読む。見つからなければ key は null。 */
export function resolveSkillName(raw: string, specialty: string | null): { key: string | null; name: string; specialty: string | null; alias: string | null } {
  const name = raw.replace(/\s/g, "").replace(/\(/g, "（").replace(/\)/g, "）");
  const keyOf = (n: string) => ALIASES[n] ?? ALIASES[n.replace(/（/g, "(").replace(/）/g, ")")] ?? STANDARD_BY_NAME.get(n)?.key ?? null;
  const hit = (n: string, key: string, sp: string | null) => {
    const std = STANDARD_BY_KEY.get(key)!;
    return { key, name: std.name, specialty: sp, alias: n !== std.name ? `${n} → ${std.name}` : null };
  };
  const hasSpecialty = (key: string | null) => !!key && (key === "nativeLanguage" || STANDARD_BY_KEY.get(key)?.specialty !== undefined);
  const direct = keyOf(name);
  if (direct && (specialty === null || hasSpecialty(direct))) return hit(name, direct, specialty);
  const m = name.match(/^(.+?)[〈<＜（](.*)[〉>＞）]$/u);
  if (m && specialty === null && hasSpecialty(keyOf(m[1]!))) return hit(m[1]!, keyOf(m[1]!)!, m[2]!);
  return { key: null, name: raw.trim().replace(/[<＜]/g, "〈").replace(/[>＞]/g, "〉"), specialty: null, alias: null };
}
