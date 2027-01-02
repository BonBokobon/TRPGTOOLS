import { publicSheet } from "../../shared/spoiler";
// ほかのユーザーが閲覧したときの見え方（夏目さんの依頼 2026-12-17）。
// 非表示項目設定（displaySettings.hiddenFields・hiddenFreeFieldIds）で隠した項目を除き、見る人の画面に出る項目だけを並べる。
// 常に表示する項目（名前・立ち絵・職業・状態・能力値・派生値・技能）は隠せない（契約 3.5）。
// 盤面の「？？？」の見せ方（secretPresentation）は卓ごとの設定なので、ここには含めない。
import type { CharacterFieldKey, LibraryCharacter } from "../../shared/models";
import { ABILITY_KEYS, ABILITY_LABELS, HIDEABLE_FIELDS, STATUS_LABELS, effectiveAbility, previewDamageBonus, previewEffective } from "./logic";
import { isAcquired, isTosuzu, rowEffectiveBase, rowLabel, rowTotal, skillRows } from "./skills";

export interface ViewerRow { label: string; value: string; }
/** 表で出す区画の中身（技能の内訳など）。数字のない欄は空文字。 */
export interface ViewerTable { headers: string[]; rows: string[][]; }
export interface ViewerSection { title: string; rows: ViewerRow[]; table?: ViewerTable; }
export interface ViewerPreview {
  /** 公開範囲が「作成者のみ」なら、ほかのユーザーにはこのキャラ自体が見えない。 */
  hiddenFromOthers: boolean;
  sections: ViewerSection[];
  /** 非表示にしたので出ない項目の数（決まった項目＋追記事項）。 */
  hiddenCount: number;
}

const EMPTY = "—";
/** 技能の表の見出し（夏目さんの指定 2026-12-17）。 */
export const SKILL_TABLE_HEADERS = ["技能", "初期値", "職業", "興味", "成長", "その他", "合計"];
const textOf = (value: string | number | null | undefined): string =>
  value === null || value === undefined || String(value).trim() === "" ? EMPTY : String(value);
const joinParts = (...parts: (string | null | undefined | false)[]) => parts.filter((p): p is string => !!p && p.trim() !== "").join("、");
const labelOf = (key: CharacterFieldKey) => HIDEABLE_FIELDS.find((f) => f.key === key)?.label ?? key;
/** 名前のあとに、空でない補足を（）でまとめる。 */
const withNote = (name: string, ...notes: (string | null | undefined | false)[]) => {
  const note = joinParts(...notes);
  return `${textOf(name)}${note ? `（${note}）` : ""}`;
};
const pair = (current: number | null, max: number | null) => `${current ?? EMPTY} / ${max ?? EMPTY}`;
/** 武器の耐久力・弾数。どちらも空なら出さない。言葉は編集画面に合わせる（夏目 2027-01-02）。武器と不動産のメモは出さない。 */
const filledPair = (label: string, v: { current: number | null; max: number | null }) =>
  v.current === null && v.max === null ? null : `${label} ${pair(v.current, v.max)}`;

export function viewerPreview(character: LibraryCharacter): ViewerPreview {
  const data = character.visibility === "spoiler" ? publicSheet(character.data) : character.data;
  const hidden = new Set(data.displaySettings.hiddenFields);
  const shown = (key: CharacterFieldKey) => !hidden.has(key);
  const field = (key: CharacterFieldKey, value: string | number | null): ViewerRow[] => shown(key) ? [{ label: labelOf(key), value: textOf(value) }] : [];
  /** 項目の一覧（所持品など）。 */
  const list = <T>(key: CharacterFieldKey, items: T[], line: (item: T) => string): ViewerRow[] =>
    !shown(key) ? [] : [{ label: labelOf(key), value: items.length ? items.map(line).join("\n") : EMPTY }];

  const sections: ViewerSection[] = [];
  /** 何も書いていない行は出さない（夏目 2027-01-02）。能力値と、その右に並べる派生値だけは、空でも行を残す。 */
  const push = (title: string, rows: ViewerRow[], keepEmpty = false) => {
    const filled = keepEmpty ? rows : rows.filter((row) => row.value !== EMPTY);
    if (filled.length) sections.push({ title, rows: filled });
  };

  push("基本情報", [
    { label: "名前", value: textOf(character.name) },
    ...field("furigana", data.furigana),
    { label: "職業", value: textOf(data.occupation) },
    { label: "状態", value: STATUS_LABELS[character.status] },
    ...field("age", data.age),
    ...field("gender", data.gender),
    ...field("height", data.height),
    ...field("weight", data.weight),
    ...field("origin", data.origin),
    ...field("hairColor", data.hairColor),
    ...field("eyeColor", data.eyeColor),
    ...field("skinColor", data.skinColor),
    ...field("birthday", data.birthday),
    ...field("personality", data.personality),
    { label: "タグ", value: character.tags.length ? character.tags.join("、") : EMPTY },
  ]);

  push("能力値", ABILITY_KEYS.map((key) => ({ label: ABILITY_LABELS[key], value: textOf(effectiveAbility(data.abilities[key])) })), true);

  const e = previewEffective(data);
  const d = data.derived;
  push("派生値", [
    { label: "HP", value: pair(d.hp.current, e.hpMax) },
    { label: "MP", value: pair(d.mp.current, e.mpMax) },
    { label: "SAN", value: pair(d.san.current, e.sanMax) },
    { label: "アイデア", value: textOf(e.idea) },
    { label: "幸運", value: textOf(e.luck) },
    { label: "知識", value: textOf(e.knowledge) },
    { label: "ダメージボーナス", value: textOf(previewDamageBonus(data).used) },
  ], true);

  const rows = skillRows(data, isTosuzu(character), () => "preview").filter(isAcquired);
  push("技能", rows.map((row) => ({ label: rowLabel(row, data.nativeLanguageName), value: String(rowTotal(row, data)) })));
  // 技能は内訳の表で出す。振っていない欄（0）は空欄にする（夏目さんの指定 2026-12-17）。
  if (rows.length) {
    const points = (n: number) => (n === 0 ? "" : String(n));
    sections[sections.length - 1].table = {
      headers: SKILL_TABLE_HEADERS,
      rows: rows.map((row) => [
        rowLabel(row, data.nativeLanguageName),
        textOf(rowEffectiveBase(row, data)),
        points(row.skill.occupationPoints),
        points(row.skill.interestPoints),
        points(row.skill.growthPoints),
        points(row.skill.otherPoints),
        String(rowTotal(row, data)),
      ]),
    };
  }

  push("所持品・資産", [
    ...list("inventory", data.inventory, (i) => withNote(`${i.name}${i.quantity !== 1 ? ` ×${i.quantity}` : ""}`, i.memo)),
    ...list("weapons", data.weapons, (w) => withNote(w.name, w.skill && `使う技能 ${w.skill}`, w.damage && `ダメージ ${w.damage}`, w.range && `射程 ${w.range}`, w.attacksPerRound && `攻撃回数 ${w.attacksPerRound}`,
      filledPair("耐久力", w.durability), filledPair("弾数", w.ammunition), w.malfunctionNumber && `故障ナンバー ${w.malfunctionNumber}`)),
    ...field("assets", data.assets),
    ...field("income", data.income),
    ...field("cash", data.cash),
    ...list("realEstate", data.realEstate, (r) => joinParts(textOf(r.name), r.address)),
  ]);

  push("人物・経歴", [
    ...field("appearance", data.appearance),
    ...field("familyAndFriends", data.familyAndFriends),
    ...field("backstory", data.backstory),
  ]);

  push("呪文・狂気", [
    ...list("spells", data.spells, (s) => withNote(s.name, s.cost && `コスト ${s.cost}`, s.range && `射程 ${s.range}`, s.rounds && `必要ラウンド数 ${s.rounds}`, s.effect)),
    ...list("mythosEncounters", data.mythosEncounters, (m) => joinParts(m.scenario, m.creature) || EMPTY),
    ...list("mythosItems", data.mythosItems, (m) => withNote(m.name, m.type === "spellbook" ? "魔導書" : "アーティファクト")),
    ...list("scars", data.scars, (s) => textOf(s.description)),
    ...list("insanityRecords", data.insanityRecords, (r) => joinParts(r.type, r.description) || EMPTY),
  ]);

  push("メモ", field("memo", data.memo));

  const hiddenFree = new Set(data.displaySettings.hiddenFreeFieldIds);
  push("追記事項", data.freeFields.filter((f) => !hiddenFree.has(f.id)).map((f) => ({ label: textOf(f.label), value: textOf(f.value) })));

  const hiddenCount = HIDEABLE_FIELDS.filter((f) => hidden.has(f.key)).length + data.freeFields.filter((f) => hiddenFree.has(f.id)).length;
  return { hiddenFromOthers: character.visibility === "creator", sections, hiddenCount };
}
