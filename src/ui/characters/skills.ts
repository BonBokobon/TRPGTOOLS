import type { AbilityKey, CharacterTemplate, LibraryCharacter, LibraryCharacterData, Skill } from "../../shared/models";
import {
  SKILL_CATEGORIES, STANDARD_SKILLS, STANDARD_SKILL_BY_KEY, STANDARD_SKILL_BY_NAME, effectiveSkillBaseValue, normalizeSkillName,
  skillPointsRemaining, standardSkillBaseValue, type StandardSkill,
} from "../../shared/skills";
import { ABILITY_KEYS, ABILITY_LABELS, type DiceFormula } from "./logic";

/**
 * 技能の内訳入力（TASKS 1-2）と戸鈴高等学校探索者で使う、DOM に依存しない部品。
 * 標準技能の一覧・初期値の計算は共有の src/shared/skills.ts（契約 3.3、WorkerとUIで共通の正本）を使う。
 */
export { SKILL_CATEGORIES, STANDARD_SKILLS, type StandardSkill };
export const STANDARD_BY_KEY = STANDARD_SKILL_BY_KEY;
export const FORMULA_LABELS: Record<NonNullable<StandardSkill["formula"]>, string> = { dex2: "DEX×2", edu5: "EDU×5" };
/** 分野を持てる標準技能（契約 3.3.2）。共有の一覧で specialty を持つ技能と同じ。 */
export const hasSpecialty = (std: StandardSkill | null | undefined): boolean => std?.specialty !== undefined;

/** 能力値で決まる初期値も含めた、標準技能の初期値（補正前）。能力値が空なら null。恒久の値（基本値＋補正値）を使う。 */
export const standardBase = (std: StandardSkill, data: LibraryCharacterData): number | null => standardSkillBaseValue(std, data.abilities);

// ---------- 戸鈴高等学校探索者（2026-12-16 夏目さんの決定、契約 3.6） ----------
export const TOSUZU_TAG = "戸鈴高校";
export const TOSUZU_OCCUPATION = "学生";
export const TOSUZU_GRADES: [1 | 2 | 3, string][] = [[1, "1年"], [2, "2年"], [3, "3年"]];
export const TOSUZU_CLASSES: ["A" | "B" | "C" | "D" | "E", string][] = [["A", "A組"], ["B", "B組"], ["C", "C組"], ["D", "D組"], ["E", "E組"]];
/** 回避・隠れる・忍び歩きの「その他」に固定で入る値（夏目さん「固定でいい」）。 */
export const TOSUZU_BONUS = 15;
export const TOSUZU_LOCKED_KEYS = new Set(["dodge", "hide", "stealth"]);

/** 探索者の種類（契約 3.6 の LibraryCharacter.template）。サーバーが管理し、PATCH では変えない。型は共有のもの。 */
export type { CharacterTemplate };
type WithTemplate = Pick<LibraryCharacter, "template">;
/** 探索者の種類。戸鈴かどうかはタグではなく、サーバーが返す template で見分ける（契約 3.6）。 */
export const templateOf = (character: WithTemplate): CharacterTemplate => character.template;
export const isTosuzu = (character: WithTemplate) => templateOf(character).type === "tosuzu";
/** 一覧やカードに出す学年・クラス（例: 「1年A組」）。分からなければ空。 */
export function tosuzuClassLabel(template: CharacterTemplate): string {
  if (template.type !== "tosuzu" || template.grade === null || template.class === null) return "";
  return `${template.grade}年${template.class}組`;
}
const dice = (count: number, sides: number, bonus = 0): DiceFormula =>
  ({ dice: count, sides, bonus, label: `${count}d${sides}${bonus ? `+${bonus}` : ""}` });
/** 戸鈴の能力値の式: EDU・SIZ は 2d6+3（年齢による下限は見ない）、INT は一般と同じ 2d6+6、ほかは 3d6。 */
export const TOSUZU_ABILITY_ROLLS: Record<AbilityKey, DiceFormula> = {
  str: dice(3, 6), con: dice(3, 6), pow: dice(3, 6), dex: dice(3, 6), app: dice(3, 6), siz: dice(2, 6, 3), int: dice(2, 6, 6), edu: dice(2, 6, 3),
};
/** 「能力値をまとめて振る」の下に小さく出す、戸鈴の能力値ごとの式（夏目さんの依頼 2026-12-17）。 */
export const tosuzuFormulaText = (): string =>
  `${ABILITY_KEYS.map((key) => `${ABILITY_LABELS[key]} ${TOSUZU_ABILITY_ROLLS[key].label}`).join("・")}（EDU は年齢による下限なし）`;
/** 戸鈴の能力値の式を開くリンクの文字（夏目さんの指定のまま）。 */
export const TOSUZU_FORMULA_LINK = "戸鈴高等学校探索者の基本能力値について";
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
  /** 分野違いで足した2つ目以降の行（同じ標準技能の key のまま保存する。契約 3.3.2）。 */
  extra: boolean;
  /** 戸鈴の固定の +15（その他を変えられない）。 */
  locked: boolean;
  /** 保存されている技能から作った行か（クトゥルフ神話の行を消さないために使う）。 */
  stored: boolean;
}
export type NewId = () => string;

function blankSkill(std: StandardSkill, data: LibraryCharacterData, newId: NewId): Skill {
  return {
    id: newId(), key: std.key, name: std.name, category: std.category, specialty: std.specialty ?? null,
    baseValue: standardBase(std, data) ?? 0, baseValueAdjustment: 0, occupationPoints: 0, interestPoints: 0, growthPoints: 0, otherPoints: 0,
    growthChecked: false, isCustom: false,
  };
}
const withAdjustment = (skill: Skill): Skill => ({ ...skill, baseValueAdjustment: skill.baseValueAdjustment ?? 0 });

/**
 * 保存されている技能と標準技能の一覧を合わせて、画面の行を作る。
 * 同じ標準技能の2つ目以降（分野違い）は、その標準技能のすぐ下に並べる。
 * 前の版で key=null・isCustom=false で保存した分野違いの行も、同じ標準技能の行として読む（保存すると key が付く）。
 */
export function skillRows(data: LibraryCharacterData, tosuzu: boolean, newId: NewId): SkillRow[] {
  const used = new Set<Skill>();
  const rows: SkillRow[] = [];
  for (const std of STANDARD_SKILLS) {
    const locked = tosuzu && TOSUZU_LOCKED_KEYS.has(std.key);
    const same = data.skills.filter((skill) => !skill.isCustom && (skill.key === std.key || (skill.key === null && hasSpecialty(std) && skill.name === std.name)));
    const primary = same.find((skill) => skill.key === std.key);
    if (primary) used.add(primary);
    const skill = primary ? withAdjustment(primary) : blankSkill(std, data, newId);
    if (locked) skill.otherPoints = TOSUZU_BONUS;
    rows.push({ skill, std, extra: false, locked, stored: !!primary });
    for (const extra of same.filter((x) => !used.has(x))) {
      used.add(extra);
      rows.push({ skill: withAdjustment(extra), std, extra: true, locked: false, stored: true });
    }
  }
  // 一覧にない技能（自由に足した技能・知らない key の技能）は、それぞれの分けの最後に並べる。
  for (const skill of data.skills) if (!used.has(skill)) rows.push({ skill: withAdjustment(skill), std: null, extra: false, locked: false, stored: true });
  return rows;
}

/** 行の初期値（補正前）。標準技能は共有の一覧の値（能力値で決まる技能は計算する）。自由に足した技能は保存された値。 */
export const rowBase = (row: SkillRow, data: LibraryCharacterData): number | null =>
  row.std ? standardBase(row.std, data) : row.skill.baseValue;
/** 補正後の初期値。0より下にはしない（契約 3.3）。 */
export const rowEffectiveBase = (row: SkillRow, data: LibraryCharacterData): number | null => {
  const base = rowBase(row, data);
  return base === null ? null : effectiveSkillBaseValue({ baseValue: base, baseValueAdjustment: row.skill.baseValueAdjustment });
};
export const rowTotal = (row: SkillRow, data: LibraryCharacterData): number => {
  const k = row.skill;
  return Math.max(0, (rowEffectiveBase(row, data) ?? 0) + k.occupationPoints + k.interestPoints + k.growthPoints + k.otherPoints);
};
/** ポイントを振った技能か。戸鈴の固定の +15 だけでは数えない。 */
export const isAcquired = (row: SkillRow): boolean => {
  const k = row.skill;
  return k.occupationPoints + k.interestPoints + k.growthPoints > 0 || (k.otherPoints !== 0 && !row.locked);
};
/** 行の表示名（分野つき）。母国語は探索者ごとの言語名を付ける（契約 3.4）。 */
export const rowLabel = (row: SkillRow, nativeLanguageName = "日本語"): string =>
  row.std?.key === "nativeLanguage" ? `母国語（${nativeLanguageName}）` : row.skill.specialty ? `${row.skill.name}（${row.skill.specialty}）` : row.skill.name;

/**
 * 標準技能の行に、保存しておく情報があるか（契約 3.3.3。サーバーの判定と同じ）。
 * ただし1行目の分野が一覧の初期の分野（運転の「自動車」）のままなら、分野だけでは保存しない。
 * 画面は一覧から同じ行を作り直せるので、ポイントを振っていない運転を全員分保存しないため。
 */
function hasMeaning(row: SkillRow, specialty: string | null): boolean {
  const k = row.skill;
  const defaultSpecialty = row.std?.specialty ? normalizeSkillName(row.std.name, row.std.specialty).specialty : null;
  const meaningfulSpecialty = specialty !== null && (row.extra || specialty !== defaultSpecialty);
  return k.baseValueAdjustment !== 0 || k.occupationPoints !== 0 || k.interestPoints !== 0 || k.growthPoints !== 0 || k.otherPoints !== 0 ||
    k.growthChecked || meaningfulSpecialty || row.locked || (row.std?.key === "cthulhuMythos" && row.stored);
}

/**
 * 画面の行から保存する技能の配列を作る（契約 3.3.2・3.3.3）。
 * - 標準技能は key・名前・分け・初期値を共有の一覧にそろえ、分野違いの行も同じ key のまま保存する。
 * - 分野は NFKC と前後の空白をそろえ、空なら null。分野を持てない技能（母国語・クトゥルフ神話など）は null。
 * - 標準技能は、補正値・ポイント・成長チェック・分野のどれかがある行だけ保存する。戸鈴の固定の行と、前から保存されていたクトゥルフ神話は残す。
 * - 自由に足した技能は、ポイントが0でも保存する。
 */
export function rowsToSkills(rows: SkillRow[], data: LibraryCharacterData): Skill[] {
  const out: Skill[] = [];
  for (const row of rows) {
    const skill = { ...row.skill };
    if (row.std) {
      const specialty = hasSpecialty(row.std) ? normalizeSkillName(row.std.name, skill.specialty).specialty : null;
      if (!hasMeaning(row, specialty)) continue;
      Object.assign(skill, { key: row.std.key, name: row.std.name, category: row.std.category, specialty, isCustom: false, baseValue: standardBase(row.std, data) ?? 0 });
      if (row.locked) skill.otherPoints = TOSUZU_BONUS;
    } else {
      const normalized = normalizeSkillName(skill.name, skill.specialty);
      Object.assign(skill, { key: null, isCustom: true, name: normalized.name, specialty: normalized.specialty });
    }
    out.push(skill);
  }
  return out;
}

/** 保存の前に、能力値で決まる初期値と戸鈴の固定の +15 をそろえる。足りない固定の行は足す。 */
export function normalizeSkills(data: LibraryCharacterData, tosuzu: boolean, newId: NewId): void {
  const next = rowsToSkills(skillRows(data, tosuzu, newId), data);
  if (JSON.stringify(next) !== JSON.stringify(data.skills)) data.skills = next;
}

/**
 * 保存する前に知らせる技能の問題。サーバーが断る組み合わせ（契約 3.3.2）を先に見つける。
 * - 名前のない追加技能
 * - 同じ技能（標準技能は key と分野、追加技能は名前と分野）が2つ
 */
export function skillProblem(skills: Skill[], nativeLanguageName = "日本語"): string | null {
  const seen = new Set<string>();
  for (const skill of skills) {
    const { name, specialty } = normalizeSkillName(skill.name, skill.specialty);
    if (skill.key === null && !name) return "名前のない追加技能があります。技能名を入れるか、削除してください。";
    const identity = skill.key !== null ? `standard:${skill.key}:${specialty ?? ""}` : `custom:${name}:${specialty ?? ""}`;
    if (seen.has(identity)) {
      const label = skill.key === "nativeLanguage" ? `母国語（${nativeLanguageName}）` : specialty ? `${name}（${specialty}）` : name;
      return `「${label}」が2つあります。分野を変えるか、1つを削除してください。`;
    }
    seen.add(identity);
  }
  return null;
}

/** 残りポイント。合計が出せないとき（能力値が空）は null。共有の計算（契約 3.3.4）を使う。 */
export function pointsLeft(data: LibraryCharacterData): { occupationTotal: number | null; interestTotal: number | null; occupationLeft: number | null; interestLeft: number | null } {
  const p = skillPointsRemaining(data);
  return { occupationTotal: p.occupationTotal, interestTotal: p.interestTotal, occupationLeft: p.occupationRemaining, interestLeft: p.interestRemaining };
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
  const keyOf = (n: string) => ALIASES[n] ?? ALIASES[n.replace(/（/g, "(").replace(/）/g, ")")] ?? STANDARD_SKILL_BY_NAME.get(n)?.key ?? null;
  const hit = (n: string, key: string, sp: string | null) => {
    const std = STANDARD_BY_KEY.get(key)!;
    return { key, name: std.name, specialty: sp, alias: n !== std.name ? `${n} → ${std.name}` : null };
  };
  const canTakeSpecialty = (key: string | null) => !!key && (key === "nativeLanguage" || hasSpecialty(STANDARD_BY_KEY.get(key)));
  const direct = keyOf(name);
  if (direct && (specialty === null || canTakeSpecialty(direct))) return hit(name, direct, specialty);
  const m = name.match(/^(.+?)[〈<＜（](.*)[〉>＞）]$/u);
  if (m && specialty === null && canTakeSpecialty(keyOf(m[1]!))) return hit(m[1]!, keyOf(m[1]!)!, m[2]!);
  // いあきゃらが分野として切り出した括弧が技能名の一部なら、元の名前で一度だけ探し直す。
  if (specialty?.trim()) return resolveSkillName(`${raw.trim()}（${specialty.trim()}）`, null);
  return { key: null, name: raw.trim().replace(/[<＜]/g, "〈").replace(/[>＞]/g, "〉"), specialty: null, alias: null };
}
