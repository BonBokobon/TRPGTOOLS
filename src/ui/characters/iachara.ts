import type { AbilityKey, LibraryCharacter, SkillCategory } from "../../shared/models";
import { ABILITY_KEYS, damageBonus } from "./logic";
import {
  STANDARD_BY_KEY, TOSUZU_BONUS, TOSUZU_LOCKED_KEYS, TOSUZU_OCCUPATION, resolveSkillName, rowsToSkills, skillRows, type NewId,
} from "./skills";

/**
 * いあきゃらの閲覧ページから取り込む（2026-12-16 夏目さんの決定「リンクを基本に。」）。DOM に依存しない部分。
 * 閲覧ページを読むのはサーバー（Cloudflare Browser Rendering の案、未検証）。画面はその結果（IacharaSheet）を受け取って確認画面を出す。
 * 読み取りの形・エンドポイントは Issue #36 で相談中。
 */
export interface IacharaSkill {
  /** いあきゃらの技能名（例: 「他の言語〈英語〉」「運転(原付二種)」）。 */
  name: string;
  /** 分野の欄が別にあるときの分野。 */
  specialty: string | null;
  base: number; occupation: number; interest: number; growth: number; other: number; total: number;
}
export interface IacharaSheet {
  name: string;
  /** 基本情報（ラベルと値）。例: ["職業", "刑事"]。 */
  info: [string, string][];
  abilities: Record<AbilityKey, number>;
  derived: { san: number; hp: number; mp: number; damageBonus: string; idea: number; luck: number; knowledge: number };
  skills: IacharaSkill[];
  /** 立ち絵の画像の場所（なければ null）。 */
  portraitUrl: string | null;
}

/** いあきゃらの閲覧リンクから番号を取り出す。閲覧リンクでなければ null。 */
export function iacharaViewId(url: string): string | null {
  return url.trim().match(/^https?:\/\/(?:www\.)?iachara\.com\/view\/(\d+)\/?(?:[?#].*)?$/)?.[1] ?? null;
}

const INFO_FIELDS: Record<string, "furigana" | "occupation" | "age" | "gender" | "height" | "weight" | "origin" | "birthday" | "hairColor" | "eyeColor" | "skinColor"> = {
  "ふりがな": "furigana", "職業": "occupation", "年齢": "age", "性別": "gender", "身長": "height", "体重": "weight", "出身": "origin",
  "誕生日": "birthday", "髪の色": "hairColor", "瞳の色": "eyeColor", "肌の色": "skinColor",
};

/** 取り込む技能の1行（確認画面の表に出す）。 */
export interface ImportSkill {
  source: IacharaSkill;
  key: string | null;
  /** 画面に出す名前（分野つき）。 */
  label: string;
  name: string;
  specialty: string | null;
  /** 読み替えたとき「組みつき → 組み付き」の形。 */
  alias: string | null;
  /** こちらの初期値（一覧にない技能はいあきゃらの初期値）。 */
  ourBase: number;
  /** 戸鈴の固定の +15 の技能か。 */
  locked: boolean;
}
export function importSkills(sheet: IacharaSheet, tosuzu: boolean): ImportSkill[] {
  return sheet.skills.map((source) => {
    const r = resolveSkillName(source.name, source.specialty);
    const std = r.key ? STANDARD_BY_KEY.get(r.key)! : null;
    const ourBase = std ? (std.formula === "dex2" ? sheet.abilities.dex * 2 : std.formula === "edu5" ? sheet.abilities.edu * 5 : std.base) : source.base;
    return {
      source, key: r.key, name: r.name, specialty: r.specialty, alias: r.alias, ourBase,
      label: r.specialty ? `${r.name}（${r.specialty}）` : r.name,
      locked: tosuzu && !!r.key && TOSUZU_LOCKED_KEYS.has(r.key),
    };
  });
}

/** 検証結果: 能力値から出す値といあきゃらの値。正気度は比べない（現在値として取り込み、POW×5 との差は許容。夏目さんの指定）。 */
export interface DerivedCheck { label: string; key: "hp" | "mp" | "damageBonus" | "idea" | "luck" | "knowledge"; ours: number | string; theirs: number | string }
const sameDamageBonus = (a: string, b: string) => a.replace(/^\+?0$/, "0").toUpperCase() === b.replace(/^\+?0$/, "0").toUpperCase();
export function derivedChecks(sheet: IacharaSheet): DerivedCheck[] {
  const a = sheet.abilities, d = sheet.derived;
  return [
    { label: "HP", key: "hp", ours: Math.ceil((a.con + a.siz) / 2), theirs: d.hp },
    { label: "MP", key: "mp", ours: a.pow, theirs: d.mp },
    { label: "DB", key: "damageBonus", ours: damageBonus(a.str + a.siz) ?? "", theirs: d.damageBonus },
    { label: "アイデア", key: "idea", ours: a.int * 5, theirs: d.idea },
    { label: "幸運", key: "luck", ours: a.pow * 5, theirs: d.luck },
    { label: "知識", key: "knowledge", ours: Math.min(a.edu * 5, 99), theirs: d.knowledge },
  ];
}
export const derivedMismatches = (sheet: IacharaSheet) => derivedChecks(sheet).filter((c) =>
  c.key === "damageBonus" ? !sameDamageBonus(String(c.ours), String(c.theirs)) : c.ours !== c.theirs);

/** 確定する前に止める理由。範囲外は「このまま取り込みを行う」を選ぶまで、一覧にない技能は分けを選ぶまで取り込まない。 */
export function importBlocker(skills: ImportSkill[], categories: Map<number, SkillCategory>, outOfRange: boolean, rangeAccepted: boolean):
  { kind: "range" } | { kind: "category"; index: number } | null {
  if (outOfRange && !rangeAccepted) return { kind: "range" };
  const index = skills.findIndex((skill, i) => !skill.key && !categories.has(i));
  return index >= 0 ? { kind: "category", index } : null;
}

/**
 * 取り込みを作業中のキャラに書き込む（保存は呼び出し側）。
 * - 名前・基本情報・能力値（補正値は0）。戸鈴は職業を必ず「学生」にし、タグは変えない。
 * - HP・MP・アイデア・幸運・知識は、いあきゃらの値との差を補正値に入れる（DB は入れない）。HP・MP・SAN の現在値はいあきゃらの値。
 * - 技能は表を作り直して内訳を入れる。こちらより初期値が大きい技能は差をその他に足す。一覧にない技能は選んだ分けの追加技能にする。
 * - 戸鈴の回避・隠れる・忍び歩きのその他は固定の 15 のまま。
 */
export function applyIacharaImport(work: LibraryCharacter, sheet: IacharaSheet, categories: Map<number, SkillCategory>, tosuzu: boolean, newId: NewId): void {
  const data = work.data;
  work.name = sheet.name.trim() || work.name;
  for (const [label, value] of sheet.info) {
    const field = INFO_FIELDS[label];
    if (!field) continue;
    if (field === "age") { const age = Number(value); if (Number.isInteger(age) && age >= 0 && age <= 3000) data.age = age; }
    else if (field === "birthday") data.birthday = value.trim() || null;
    else data[field] = value;
  }
  if (tosuzu) data.occupation = TOSUZU_OCCUPATION;
  for (const key of ABILITY_KEYS) { data.abilities[key].base = sheet.abilities[key]; data.abilities[key].increase = 0; }
  const d = data.derived;
  for (const check of derivedChecks(sheet)) {
    if (check.key === "damageBonus" || typeof check.theirs !== "number" || typeof check.ours !== "number") continue;
    const diff = check.theirs - check.ours;
    if (check.key === "hp" || check.key === "mp") d[check.key].max.modifier = diff; else d[check.key].modifier = diff;
  }
  d.hp.current = sheet.derived.hp; d.mp.current = sheet.derived.mp; d.san.current = sheet.derived.san;

  // 前からあった標準技能（クトゥルフ神話など）は、ポイントが0でも消さない（サーバーはクトゥルフ神話の削除を断る）。
  const had = new Set(data.skills.flatMap((skill) => skill.key ? [skill.key] : []));
  const rows = skillRows({ ...data, skills: [] }, tosuzu, newId);
  for (const row of rows) if (row.std && had.has(row.std.key)) row.stored = true;
  const used = new Set<(typeof rows)[number]>();
  importSkills(sheet, tosuzu).forEach((item, index) => {
    const src = item.source;
    if (item.key === "nativeLanguage" && item.specialty) (data as LibraryCharacter["data"] & { nativeLanguageName: string }).nativeLanguageName = item.specialty;
    if (!item.key) {
      rows.push({ skill: { id: newId(), key: null, name: item.name, category: categories.get(index) ?? "knowledge", specialty: null,
        baseValue: src.base, occupationPoints: src.occupation, interestPoints: src.interest, growthPoints: src.growth, otherPoints: src.other,
        growthChecked: false, isCustom: true }, std: null, extra: false, locked: false, stored: true });
      return;
    }
    let row = rows.find((r) => r.std?.key === item.key && !r.extra)!;
    if (used.has(row)) {
      const extra = { skill: { ...row.skill, id: newId(), specialty: item.specialty ?? "", occupationPoints: 0, interestPoints: 0, growthPoints: 0, otherPoints: 0 },
        std: row.std, extra: true, locked: false, stored: false };
      rows.splice(rows.indexOf(row) + 1 + rows.filter((r) => r.extra && r.std === row.std).length, 0, extra);
      row = extra;
    }
    used.add(row);
    if (item.specialty !== null && row.skill.specialty !== null) row.skill.specialty = item.specialty;
    row.skill.occupationPoints = src.occupation; row.skill.interestPoints = src.interest; row.skill.growthPoints = src.growth;
    row.skill.otherPoints = row.locked ? TOSUZU_BONUS : src.other + Math.max(0, src.base - item.ourBase);
  });
  // 能力値で決まる初期値（回避・母国語）は、取り込んだ能力値で計算し直す（rowsToSkills がする）。
  data.skills = rowsToSkills(rows, data);
}
