import type { AbilityKey, LibraryCharacter, SkillCategory } from "../../shared/models";
import { ABILITY_KEYS, damageBonus } from "./logic";
import { normalizeSkillName } from "../../shared/skills";
import {
  STANDARD_BY_KEY, TOSUZU_BONUS, TOSUZU_LOCKED_KEYS, TOSUZU_OCCUPATION, resolveSkillName, rowsToSkills, skillRows, tosuzuOutOfRange, type NewId,
} from "./skills";

/**
 * いあきゃらの閲覧ページから取り込む（2026-12-16 夏目さんの決定「リンクを基本に。」）。DOM に依存しない部分。
 * 閲覧ページを読むのはサーバー（契約 5.7 の POST /api/characters/:id/iachara-preview）。このAPIはキャラを変えず、読み取った結果だけ返す。
 * 画面はその結果を確認画面に出し、利用者が確かめてから通常の PATCH で保存する。
 * 返ってくる形は画面側の案（下の IacharaSheet）で、サーバーの PR #45 もこの形に合わせている。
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
  /** 立ち絵の一時データURI（なければ null）。 */
  portraitUrl: string | null;
  /** 読み取りの注意（例: 立ち絵を取り込めなかったときの "portrait-unavailable"）。古い形では無いことがある。 */
  warnings?: string[];
}

/** 旧サーバーの未対応警告も安全側で扱う。 */
export const PORTRAIT_NOT_IMPORTED = "portrait-not-imported";

const VIEW_LINK = /^(?:https?:\/\/)?(www\.)?iachara\.com\/view\/(\d+)\/?(?:[?#].*)?$/i;

/** いあきゃらの閲覧リンクから番号を取り出す。閲覧リンクでなければ null。 */
/**
 * プレビューの立ち絵の欄。読み込んだときに送った includePortrait の値で決める（いまのチェックの状態では決めない）。
 * none: 立ち絵を頼まなかった / unavailable: 頼んだがサーバーが取り込めなかった / show: 立ち絵を出す
 */
export type PortraitPreview = { kind: "none" } | { kind: "unavailable" } | { kind: "show"; url: string };
export function portraitPreview(sheet: IacharaSheet, includePortrait: boolean): PortraitPreview {
  if (!includePortrait) return { kind: "none" };
  if (!sheet.portraitUrl || !/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/.test(sheet.portraitUrl) ||
      sheet.warnings?.some(w => w === PORTRAIT_NOT_IMPORTED || w === "portrait-unavailable")) return { kind: "unavailable" };
  return { kind: "show", url: sheet.portraitUrl };
}

/** 読み込みの結果。stale は、読み込み中にリンクや立ち絵の指定が変わったので捨てた結果。 */
export type IacharaLoadResult =
  | { status: "loaded"; sheet: IacharaSheet; includePortrait: boolean }
  | { status: "invalid-link" }
  | { status: "failed"; error: unknown }
  | { status: "stale" };

/**
 * いあきゃら取り込みの画面の状態（リンク・立ち絵の指定・読み込んだ結果）。
 * - 立ち絵の指定は最初は外しておく（夏目さんの指定）。
 * - リンクや立ち絵の指定を変えたら、読み込んだ結果を無効にする（確定できなくなる）。変えただけでは読み込まない。
 * - 読み込みは load() のときだけ。そのときのリンクと指定を固定して送り、途中で変わったら結果を捨てる。
 */
export function iacharaImportSession(read: (link: string, includePortrait: boolean) => Promise<IacharaSheet>) {
  let url = "";
  let includePortrait = false;
  let ticket = 0;
  let loaded: { sheet: IacharaSheet; includePortrait: boolean } | null = null;
  const invalidate = () => { ticket++; const had = loaded !== null; loaded = null; return had; };
  return {
    get includePortrait() { return includePortrait; },
    get loaded() { return loaded; },
    get canConfirm() { return loaded !== null; },
    /** 変わったときは true（いまのプレビューを消す）。 */
    setUrl(value: string): boolean { if (value === url) return false; url = value; invalidate(); return true; },
    setIncludePortrait(value: boolean): boolean { if (value === includePortrait) return false; includePortrait = value; invalidate(); return true; },
    async load(): Promise<IacharaLoadResult> {
      invalidate();
      const mine = ticket;
      const link = iacharaViewUrl(url);
      if (!link) return { status: "invalid-link" };
      const sentPortrait = includePortrait;
      try {
        const sheet = await read(link, sentPortrait);
        if (mine !== ticket) return { status: "stale" };
        loaded = { sheet, includePortrait: sentPortrait };
        return { status: "loaded", sheet, includePortrait: sentPortrait };
      } catch (error) {
        if (mine !== ticket) return { status: "stale" };
        return { status: "failed", error };
      }
    },
  };
}

export function iacharaViewId(url: string): string | null {
  return url.trim().match(VIEW_LINK)?.[2] ?? null;
}

/**
 * サーバーへ送る閲覧リンク。サーバーは https で、? や # の付かない形だけ受け付ける（PR #45）。
 * 貼られたリンクが http だったり、末尾に ? や # が付いていたりしても、ここで https の形にそろえる。閲覧リンクでなければ null。
 */
export function iacharaViewUrl(url: string): string | null {
  const match = url.trim().match(VIEW_LINK);
  return match ? `https://${match[1] ? "www." : ""}iachara.com/view/${match[2]}` : null;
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
  /**
   * 初期値の補正（baseValueAdjustment、契約 3.3・5.7）。いあきゃらの初期値がこちらより小さい標準技能だけ、差（マイナス）が入る。
   * 確認画面で利用者が直せる。補正後の初期値は0より下にしない。
   */
  adjustment: number;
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
      adjustment: std && source.base < ourBase ? source.base - ourBase : 0,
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

/**
 * 戸鈴のキャラを取り込むとき、能力値が戸鈴の式の範囲外か、派生値がこちらの計算と違えば、プレビューの一番上にこの一文だけ出す。
 * 差の中身は説明しない（夏目さんの指定 2026-12-17）。「このまま取り込みを行う」のチェックはこれまでどおり。
 */
export const TOSUZU_TEMPLATE_DIFF_NOTE = "戸鈴高校探索者制作テンプレートと差異があります。数値に問題がないか以下の結果を確認してください。";
export const tosuzuTemplateDiffers = (sheet: IacharaSheet) => tosuzuOutOfRange(sheet.abilities).length > 0 || derivedMismatches(sheet).length > 0;

/** 初期値の補正があるか（いあきゃらの初期値がこちらより小さい技能）。 */
export const hasLowerBase = (skills: ImportSkill[]) => skills.some((skill) => !!skill.key && skill.source.base < skill.ourBase);
/** 補正後の初期値が0より下になる補正（直すまで取り込まない）。 */
export const badAdjustment = (skill: ImportSkill) => !Number.isSafeInteger(skill.adjustment) || skill.ourBase + skill.adjustment < 0;

/**
 * 確定する前に止める理由。
 * - 範囲外の能力値は「このまま取り込みを行う」を選ぶまで（夏目さんの指定）。
 * - 一覧にない技能は分けを選ぶまで（未分類が1つでもあれば確定しない。契約 5.7）。
 * - 初期値がこちらより小さい技能は、補正値を確かめて「補正値を確認しました」を選ぶまで（閑さんの決定7、契約 5.7）。
 */
/**
 * 取り込むと同じ技能が2行になる行（2行目以降）。保存時の重複禁止（契約 3.3.3、skillProblem）と同じ見分け方:
 * 標準技能は key と分野、追加技能は名前と分野（どちらも NFKC・前後の空白を除いた形）。
 */
export function duplicateImportSkills(skills: ImportSkill[]): number[] {
  const seen = new Set<string>();
  const duplicates: number[] = [];
  skills.forEach((skill, index) => {
    const { name, specialty } = normalizeSkillName(skill.name, skill.specialty);
    const identity = skill.key !== null ? `standard:${skill.key}:${specialty ?? ""}` : `custom:${name}:${specialty ?? ""}`;
    if (seen.has(identity)) duplicates.push(index); else seen.add(identity);
  });
  return duplicates;
}

export function importBlocker(skills: ImportSkill[], categories: Map<number, SkillCategory>, outOfRange: boolean, rangeAccepted: boolean, adjustmentChecked = false):
  { kind: "range" } | { kind: "category"; index: number } | { kind: "adjustment"; index: number } | { kind: "duplicate"; index: number } | null {
  if (outOfRange && !rangeAccepted) return { kind: "range" };
  // 同じ技能が2行あると保存で止まるので、取り込みの確定の時点で止める（PR #37 のレビュー）。
  const duplicate = duplicateImportSkills(skills)[0];
  if (duplicate !== undefined) return { kind: "duplicate", index: duplicate };
  const index = skills.findIndex((skill, i) => !skill.key && !categories.has(i));
  if (index >= 0) return { kind: "category", index };
  const bad = skills.findIndex(badAdjustment);
  if (bad >= 0) return { kind: "adjustment", index: bad };
  if (hasLowerBase(skills) && !adjustmentChecked) return { kind: "adjustment", index: skills.findIndex((skill) => !!skill.key && skill.source.base < skill.ourBase) };
  return null;
}

/**
 * 取り込みを作業中のキャラに書き込む（保存は呼び出し側）。
 * - 名前・基本情報・能力値（補正値は0）。戸鈴は職業を必ず「学生」にし、タグは変えない。
 * - HP・MP・アイデア・幸運・知識は、いあきゃらの値との差を補正値に入れる（DB は入れない）。HP・MP・SAN の現在値はいあきゃらの値。
 * - 技能は表を作り直して内訳を入れる。こちらより初期値が大きい技能は差をその他に足し、小さい技能は差を初期値の補正に入れる（契約 5.7）。
 *   一覧にない技能は選んだ分けの追加技能にする。同じ標準技能の分野違いは、同じ key の行を足す。
 * - 戸鈴の回避・隠れる・忍び歩きのその他は固定の 15 のまま。
 */
export function applyIacharaImport(work: LibraryCharacter, sheet: IacharaSheet, categories: Map<number, SkillCategory>, tosuzu: boolean, newId: NewId,
  items: ImportSkill[] = importSkills(sheet, tosuzu)): void {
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
  items.forEach((item, index) => {
    const src = item.source;
    // 母国語の分野（例: 英語）は、技能の分野ではなく探索者ごとの言語名に入れる（契約 3.4）。
    if (item.key === "nativeLanguage" && item.specialty?.trim()) data.nativeLanguageName = item.specialty.trim();
    if (!item.key) {
      rows.push({ skill: { id: newId(), key: null, name: item.name, category: categories.get(index) ?? "knowledge", specialty: null,
        baseValue: src.base, baseValueAdjustment: 0, occupationPoints: src.occupation, interestPoints: src.interest, growthPoints: src.growth, otherPoints: src.other,
        growthChecked: false, isCustom: true }, std: null, extra: false, locked: false, stored: true });
      return;
    }
    let row = rows.find((r) => r.std?.key === item.key && !r.extra)!;
    if (used.has(row)) {
      const extra = { skill: { ...row.skill, id: newId(), specialty: item.specialty ?? "", baseValueAdjustment: 0, occupationPoints: 0, interestPoints: 0, growthPoints: 0, otherPoints: 0, growthChecked: false },
        std: row.std, extra: true, locked: false, stored: false };
      rows.splice(rows.indexOf(row) + 1 + rows.filter((r) => r.extra && r.std === row.std).length, 0, extra);
      row = extra;
    }
    used.add(row);
    if (item.specialty !== null && row.skill.specialty !== null) row.skill.specialty = item.specialty;
    row.skill.baseValueAdjustment = item.adjustment;
    row.skill.occupationPoints = src.occupation; row.skill.interestPoints = src.interest; row.skill.growthPoints = src.growth;
    row.skill.otherPoints = row.locked ? TOSUZU_BONUS : src.other + Math.max(0, src.base - item.ourBase);
  });
  // 能力値で決まる初期値（回避・母国語）は、取り込んだ能力値で計算し直す（rowsToSkills がする）。
  data.skills = rowsToSkills(rows, data);
}
