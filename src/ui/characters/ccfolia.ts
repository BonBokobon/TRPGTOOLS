// ココフォリアのコマ形式（クリップボード）への書き出し。画面だけの機能で、サーバーには何も送らない。
// 形式は公式のクリップボードAPI（https://docs.ccfolia.com/developer-api/clipboard-api）に合わせる:
//   { kind: "character", data: { name, initiative, status[{label,value,max}], params[{label,value}], commands, ... } }
// data の項目はすべて省略できる。立ち絵（iconUrl）は外部の画像を入れられないので含めない。
import type { AbilityKey, LibraryCharacter, LibraryCharacterData } from "../../shared/models";
import { calculateDamageBonusExpression, isValidDamageBonusModifier } from "../../shared/damage-bonus";
import { normalizeImageColor } from "./image-color";
import { ABILITY_KEYS, ABILITY_LABELS, derivedEffective, effectiveAbility, previewDamageBonus, previewDerived, previewEffective, skillValue } from "./logic";

export interface CcfoliaStatus { label: string; value: number; max: number }
export interface CcfoliaParam { label: string; value: string }
export interface CcfoliaPiece {
  kind: "character";
  data: {
    name: string; initiative: number;
    status: CcfoliaStatus[]; params: CcfoliaParam[]; commands: string;
    /** コマの色（発言の名前の色）。イメージカラーがあるときだけ入れる（夏目さんの指定 2026-12-15）。 */
    color?: string;
  };
}

/** 素手の基本攻撃（CoC6）。組み付きはダメージを振らないので含めない。 */
export const UNARMED_ATTACKS: [string, string][] = [["こぶし", "1d3"], ["キック", "1d6"], ["頭突き", "1d4"]];

/**
 * DB を「1d3{DB}」にそのまま続けられる符号付きの形にする。0 は +0、符号なしは + を付ける。
 * 数式として読めない値（例: 「なし」）は null。
 */
export function signedDamageBonus(db: string): string | null {
  const text = db.trim().replace(/\s+/g, "").replace(/[ＤｄＤ]/g, "D").replace(/[＋]/g, "+").replace(/[－−ー]/g, "-")
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  if (!/^[+-]?\d+(?:[dD]\d+)?$/.test(text)) return null;
  const signed = /^[+-]/.test(text) ? text : `+${text}`;
  return signed.replace(/d/g, "D");
}

/**
 * 前の版で手入力した DB（legacyOverride）を「1d3{DB}」に続けられる形にする。
 * 単純な値は符号付きにそろえ、ダイスの式として読めるものは先頭に符号を補う。読めない値（例: 「なし」）は null。
 */
export function legacyDamageBonus(db: string): string | null {
  const simple = signedDamageBonus(db);
  if (simple) return simple;
  const text = db.trim();
  if (!text || !isValidDamageBonusModifier(text)) return null;
  return /^[+-]/u.test(text) ? text : `+${text}`;
}

/** 技能の表示名。専門があれば「運転（自動車）」のようにつなぐ。 */
export const skillLabel = (name: string, specialty: string | null) =>
  specialty && specialty.trim() ? `${name}（${specialty.trim()}）` : name;

/** 盤面でも使う。キャラ庫や表示名・立ち絵の取得に依存しない。 */
export function rollCommands(data: Pick<LibraryCharacterData, "abilities" | "derived" | "skills">) {
  const preview = previewDerived(data);
  const effective = previewEffective(data);
  const derived = data.derived;
  const ability = (key: AbilityKey) => effectiveAbility(data.abilities[key]);
  // 画面と同じ「使う値」（自動＋派生値の修整値）。能力値が空で計算できないときはサーバーの自動値に修整値を足す。
  const use = (value: number | null, server: { automatic: number | null; modifier: number }, capAt99: boolean) =>
    value ?? derivedEffective(server.automatic, server.modifier, capAt99);

  const hpMax = use(effective.hpMax, derived.hp.max, false);
  const mpMax = use(effective.mpMax, derived.mp.max, false);
  const sanMax = effective.sanMax;
  const idea = use(effective.idea, derived.idea, true);
  const luck = use(effective.luck, derived.luck, true);
  const knowledge = use(effective.knowledge, derived.knowledge, true);
  // DB は画面の「使う値」と同じ共有の計算（自動＋補正値。補正値が空で前の版の値があればその値）。
  // 能力値が空で見込みが出せないときは、サーバーの自動値で同じ計算をする。
  const savedDb = derived.damageBonus;
  const db = previewDamageBonus(data).used
    ?? (savedDb.automatic ? calculateDamageBonusExpression(savedDb.automatic, savedDb.modifier, savedDb.legacyOverride) : null);
  const usingLegacy = savedDb.legacyOverride !== null && !savedDb.modifier.trim();

  // 現在値が空なら、保存時の既定と同じ考え方で埋める（HP・MPは最大値、SANはPOW×5）。
  const status: CcfoliaStatus[] = [];
  const resource = (label: string, current: number | null, fallback: number | null, max: number | null) => {
    const value = current ?? fallback;
    if (value === null && max === null) return;
    status.push({ label, value: value ?? 0, max: max ?? value ?? 0 });
  };
  resource("HP", derived.hp.current, hpMax, hpMax);
  resource("MP", derived.mp.current, mpMax, mpMax);
  // SAN の上限は、書き出す SAN の値と同じにする（ココフォリア書き出しのときだけ。アプリ内の最大値は変えない）。
  // 現在値が空なら保存時の初期値と同じ POW×5（SAN 最大を超えない）。POW も空なら SAN は出さない。
  const sanValue = derived.san.current ?? (preview.luck === null || sanMax === null ? null : Math.min(preview.luck, sanMax));
  if (sanValue !== null) resource("SAN", sanValue, null, sanValue);

  // アイデアと知識はパラメータにせず、技能と同じく値をそのまま書く（ユーザーの指定）。幸運はパラメータで参照する。
  const params: CcfoliaParam[] = [];
  for (const key of ABILITY_KEYS) {
    const value = ability(key);
    if (value !== null) params.push({ label: ABILITY_LABELS[key], value: String(value) });
  }
  if (luck !== null) params.push({ label: "幸運", value: String(luck) });
  const dbSigned = db === null ? null : usingLegacy ? legacyDamageBonus(db) : db === "0" ? "+0" : db;
  if (db) params.push({ label: "DB", value: dbSigned ?? db });

  // チャットパレット。能力値・SAN・幸運は {ラベル} で参照し、ココフォリア側で値を変えても追従させる。
  const lines: { id: string; head: string; label: string }[] = [];
  if (status.some((s) => s.label === "SAN")) lines.push({ id: "san", head: "CCB<={SAN}", label: "正気度ロール" });
  if (idea !== null) lines.push({ id: "idea", head: `CCB<=${idea}`, label: "アイデア" });
  if (luck !== null) lines.push({ id: "luck", head: "CCB<={幸運}", label: "幸運" });
  if (knowledge !== null) lines.push({ id: "knowledge", head: `CCB<=${knowledge}`, label: "知識" });
  for (const skill of data.skills) lines.push({
    id: "skill:" + skill.id, head: `CCB<=${skillValue(skill)}`, label: skillLabel(skill.name, skill.specialty),
  });
  for (const [label, dice] of UNARMED_ATTACKS) lines.push({
    id: "attack:" + dice, head: dice + (dbSigned ? "{DB}" : ""), label: label + "ダメージ",
  });
  for (const key of ABILITY_KEYS) {
    if (ability(key) !== null) lines.push({ id: key, head: `CCB<={${ABILITY_LABELS[key]}}*5`, label: `${ABILITY_LABELS[key]} × 5` });
  }
  return { status, params, lines, initiative: ability("dex") ?? 0 };
}

export function toCcfoliaPiece(character: LibraryCharacter): CcfoliaPiece {
  const { status, params, lines, initiative } = rollCommands(character.data);
  const color = normalizeImageColor(character.data.imageColor ?? "");
  return {
    kind: "character",
    data: {
      name: character.name,
      initiative,
      status, params,
      commands: lines.map(line => `${line.head} 【${line.label}】`).join("\n"),
      ...(color ? { color } : {}),
    },
  };
}

export const ccfoliaText = (character: LibraryCharacter) => JSON.stringify(toCcfoliaPiece(character));
