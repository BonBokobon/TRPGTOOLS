// ココフォリアのコマ形式（クリップボード）への書き出し。画面だけの機能で、サーバーには何も送らない。
// 形式は公式のクリップボードAPI（https://docs.ccfolia.com/developer-api/clipboard-api）に合わせる:
//   { kind: "character", data: { name, initiative, status[{label,value,max}], params[{label,value}], commands, ... } }
// data の項目はすべて省略できる。立ち絵（iconUrl）は外部の画像を入れられないので含めない。
import type { AbilityKey, LibraryCharacter } from "../../shared/models";
import { ABILITY_KEYS, ABILITY_LABELS, derivedEffective, effectiveAbility, previewDerived, previewEffective, skillValue } from "./logic";

export interface CcfoliaStatus { label: string; value: number; max: number }
export interface CcfoliaParam { label: string; value: string }
export interface CcfoliaPiece {
  kind: "character";
  data: {
    name: string; initiative: number;
    status: CcfoliaStatus[]; params: CcfoliaParam[]; commands: string;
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

/** 技能の表示名。専門があれば「運転（自動車）」のようにつなぐ。 */
export const skillLabel = (name: string, specialty: string | null) =>
  specialty && specialty.trim() ? `${name}（${specialty.trim()}）` : name;

export function toCcfoliaPiece(character: LibraryCharacter): CcfoliaPiece {
  const data = character.data;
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
  const db = derived.damageBonus.manualOverride ?? preview.damageBonus ?? (derived.damageBonus.automatic || null);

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
  const dbSigned = db === null ? null : signedDamageBonus(db);
  if (db) params.push({ label: "DB", value: dbSigned ?? db });

  // チャットパレット。能力値・SAN・幸運は {ラベル} で参照し、ココフォリア側で値を変えても追従させる。
  const lines: string[] = [];
  if (status.some((s) => s.label === "SAN")) lines.push("CCB<={SAN} 【正気度ロール】");
  if (idea !== null) lines.push(`CCB<=${idea} 【アイデア】`);
  if (luck !== null) lines.push("CCB<={幸運} 【幸運】");
  if (knowledge !== null) lines.push(`CCB<=${knowledge} 【知識】`);
  for (const skill of data.skills) lines.push(`CCB<=${skillValue(skill)} 【${skillLabel(skill.name, skill.specialty)}】`);
  // 基本攻撃のダメージ。DB は符号付き（+1D4 / -1D4 / +0）で持つので「1d3{DB}」のまま式になる。
  // DB が式として読めないとき（手で決めた値が数式でない等）は、DB を付けずに書く。
  for (const [label, dice] of UNARMED_ATTACKS) lines.push(`${dice}${dbSigned ? "{DB}" : ""} 【${label}ダメージ】`);
  for (const key of ABILITY_KEYS) {
    if (ability(key) === null) continue;
    const label = ABILITY_LABELS[key];
    lines.push(`CCB<={${label}}*5 【${label} × 5】`);
  }

  return {
    kind: "character",
    data: {
      name: character.name,
      initiative: ability("dex") ?? 0,
      status, params,
      commands: lines.join("\n"),
    },
  };
}

export const ccfoliaText = (character: LibraryCharacter) => JSON.stringify(toCcfoliaPiece(character));
