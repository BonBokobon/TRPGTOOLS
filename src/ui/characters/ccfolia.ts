// ココフォリアのコマ形式（クリップボード）への書き出し。画面だけの機能で、サーバーには何も送らない。
// 形式は公式のクリップボードAPI（https://docs.ccfolia.com/developer-api/clipboard-api）に合わせる:
//   { kind: "character", data: { name, initiative, status[{label,value,max}], params[{label,value}], commands, ... } }
// data の項目はすべて省略できる。立ち絵（iconUrl）は外部の画像を入れられないので含めない。
import type { AbilityKey, LibraryCharacter } from "../../shared/models";
import { ABILITY_KEYS, ABILITY_LABELS, effectiveAbility, previewDerived, skillValue } from "./logic";

export interface CcfoliaStatus { label: string; value: number; max: number }
export interface CcfoliaParam { label: string; value: string }
export interface CcfoliaPiece {
  kind: "character";
  data: {
    name: string; initiative: number;
    status: CcfoliaStatus[]; params: CcfoliaParam[]; commands: string;
  };
}

/** 技能の表示名。専門があれば「運転（自動車）」のようにつなぐ。 */
export const skillLabel = (name: string, specialty: string | null) =>
  specialty && specialty.trim() ? `${name}（${specialty.trim()}）` : name;

export function toCcfoliaPiece(character: LibraryCharacter): CcfoliaPiece {
  const data = character.data;
  const preview = previewDerived(data);
  const derived = data.derived;
  const ability = (key: AbilityKey) => effectiveAbility(data.abilities[key]);
  const pick = (manual: number | null, auto: number | null, server: number | null) => manual ?? auto ?? server;

  const hpMax = pick(derived.hp.max.manualOverride, preview.hpMax, derived.hp.max.automatic);
  const mpMax = pick(derived.mp.max.manualOverride, preview.mpMax, derived.mp.max.automatic);
  const sanMax = pick(derived.san.max.manualOverride, preview.sanMax, derived.san.max.automatic);
  const idea = pick(derived.idea.manualOverride, preview.idea, derived.idea.automatic);
  const luck = pick(derived.luck.manualOverride, preview.luck, derived.luck.automatic);
  const knowledge = pick(derived.knowledge.manualOverride, preview.knowledge, derived.knowledge.automatic);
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
  resource("SAN", derived.san.current, luck, sanMax);

  const params: CcfoliaParam[] = [];
  for (const key of ABILITY_KEYS) {
    const value = ability(key);
    if (value !== null) params.push({ label: ABILITY_LABELS[key], value: String(value) });
  }
  const numbered: [string, number | null][] = [["アイデア", idea], ["幸運", luck], ["知識", knowledge]];
  for (const [label, value] of numbered) if (value !== null) params.push({ label, value: String(value) });
  if (db) params.push({ label: "DB", value: db });

  // チャットパレット。能力値・派生値はパラメータを {ラベル} で参照し、ココフォリア側で値を変えても追従させる。
  const lines: string[] = [];
  if (status.some((s) => s.label === "SAN")) lines.push("CCB<={SAN} 【正気度ロール】");
  for (const [label, value] of numbered) if (value !== null) lines.push(`CCB<={${label}} 【${label}】`);
  for (const skill of data.skills) lines.push(`CCB<=${skillValue(skill)} 【${skillLabel(skill.name, skill.specialty)}】`);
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
