import { SKILL_CATEGORIES, STANDARD_SKILL_BY_KEY } from "../../shared/skills";
import { STATUS_LABELS } from "../characters/logic";
import type { BoardCharacter, CharacterStatus, SyncCategory } from "../../shared/models";
import type { Connection, SyncReview } from "./connection";
import type { PresentedCharacter } from "./state";

export const categoryLabels: Record<SyncCategory, string> = {
  currentValues: "現在値・補正値", skills: "技能・成長", inventory: "所持品・武器", status: "状態・傷跡・狂気",
};
export const categories = Object.keys(categoryLabels) as SyncCategory[];

export function pendingCategories(character: PresentedCharacter): SyncCategory[] {
  if ("secret" in character) return [];
  return categories.filter(key => character.syncSummary?.categories[key].changed);
}

export function reviewMatches(character: BoardCharacter, review: SyncReview) {
  return character.id === review.boardCharacterId && character.boardRevision === review.boardRevision &&
    (!character.syncSummary || character.syncSummary.libraryRevision === review.libraryRevision);
}

// 送信時に最新値へ差し替えると、確認後に加わった変更を黙って上書きしてしまう。
export function applyReview(connection: Connection, review: SyncReview, selected: SyncCategory[]) {
  if (!selected.length || selected.some(key => !categories.includes(key)) || new Set(selected).size !== selected.length) {
    throw new Error("反映する分類を選んでください。");
  }
  return connection.send({
    kind: "board-character:sync", boardCharacterId: review.boardCharacterId,
    direction: review.direction, categories: [...selected],
    expectedBoardRevision: review.boardRevision, expectedLibraryRevision: review.libraryRevision,
  });
}

export interface ChangeRow { label: string; before: string; after: string }
const labels: Record<string, string> = {
  hp: "HP", mp: "MP", san: "SAN", hpMax: "HP", mpMax: "MP", idea: "アイデア",
  luck: "幸運", knowledge: "知識", damageBonus: "ダメージボーナス", modifier: "補正値",
  // 中の名前に近い言葉は使わない（夏目 12-28、見直し5-3）。
  legacyPendingValue: "前の版の値", legacyOverride: "前の版の上書き値", nativeLanguageName: "母国語",
  skills: "技能", name: "名前", category: "分類", specialty: "専門", baseValue: "初期値",
  baseValueAdjustment: "初期値補正", occupationPoints: "職業", interestPoints: "興味",
  growthPoints: "成長", otherPoints: "その他", growthChecked: "成長チェック", isCustom: "独自技能",
  key: "標準技能", inventory: "所持品", quantity: "個数", memo: "メモ", weapons: "武器",
  skill: "使用技能", damage: "ダメージ", range: "射程", attacksPerRound: "攻撃回数",
  malfunctionNumber: "故障ナンバー", durability: "耐久値", ammunition: "装弾数", current: "現在", max: "最大",
  status: "状態", scars: "傷跡", insanityRecords: "狂気", type: "種類", description: "内容",
  startedAt: "開始", endedAt: "終了", createdAt: "記録日",
};
type Row = Record<string, unknown>;
const object = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value);
/** 空はどれも「—」、オンとオフは「あり」「なし」（夏目 12-28、見直し5-3）。 */
function display(value: unknown, field: string): string {
  if (typeof value === "string") {
    if (field === "status" && Object.hasOwn(STATUS_LABELS, value)) return STATUS_LABELS[value as CharacterStatus];
    if (field === "category") return SKILL_CATEGORIES.find(([key]) => key === value)?.[1] ?? value;
    if (field === "key") return STANDARD_SKILL_BY_KEY.get(value)?.name ?? value;
  }
  if (value === undefined || value === null || value === "") return "—";
  if (typeof value === "boolean") return value ? "あり" : "なし";
  return String(value);
}

/**
 * 行の追加・削除を後続行の書き換えと混同しない。武器の追加・削除では説明と最大値も表示する。
 * ほかの行の追加・削除は「追加」「削除」の1行だけにし、並び順の変化は1行にまとめる（夏目 12-28、見直し5-1）。
 * 消した行のあとの行が繰り上がるだけなら、並び順の行は出さない。
 */
export function changeRows(review: SyncReview, key: SyncCategory): ChangeRow[] {
  const diff = review.preview.categories[key];
  const rows: ChangeRow[] = [];
  const weapons = new Map([...(diff.weaponChanges?.added ?? []), ...(diff.weaponChanges?.removed ?? [])]
    .map(weapon => [weapon.id, weapon]));
  function visit(label: string, before: unknown, after: unknown, fieldName = "") {
    if (before === after) return;
    if (Array.isArray(before) && Array.isArray(after)) {
      const indexed = (items: Row[]) => new Map(items.map((item, index) => [String(item.id), { item, index }]));
      const left = indexed(before), right = indexed(after);
      for (const id of new Set([...left.keys(), ...right.keys()])) {
        const a = left.get(id), b = right.get(id);
        const name = a?.item.name || b?.item.name || weapons.get(id)?.name;
        const title = label + " " + ((a ?? b)!.index + 1) + (name ? " " + name : "");
        if (!a || !b) {
          rows.push({label: title, before: a ? "あり" : "—", after: b ? "追加" : "削除"});
          if (weapons.has(id)) visit(title, a && weapons.get(id), b && weapons.get(id));
          continue;
        }
        visit(title, weapons.get(id) ?? a.item, weapons.get(id) ?? b.item);
      }
      const order = (items: Row[], other: Map<string, unknown>) => items.map(item => String(item.id)).filter(id => other.has(id));
      if (order(before, right).join("\n") !== order(after, left).join("\n")) rows.push({label: label + " 並び順", before: "—", after: "変わります"});
      return;
    }
    if (object(before) || object(after)) {
      const a = object(before) ? before : {}, b = object(after) ? after : {};
      let unknownIndex = 0;
      for (const field of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (field === "id") continue;
        // 将来追加された項目も、内部キーを出さずに変更前後を区別できるようにする。
        // HP・MP の最大値の補正は「最大値増減」と呼ぶ（キャラクター管理画面の編集欄と同じ。夏目さんの指定）。
        const title = field === "modifier" && (fieldName === "hpMax" || fieldName === "mpMax") ? "最大値増減"
          : Object.hasOwn(labels, field) ? labels[field] : `その他の項目 ${++unknownIndex}`;
        visit([label, title].filter(Boolean).join(" "),
          Object.hasOwn(a, field) ? a[field] : undefined, Object.hasOwn(b, field) ? b[field] : undefined, field);
      }
      return;
    }
    const a = display(before, fieldName), b = display(after, fieldName);
    // 空の書き方をそろえたので、未設定と空欄のように見た目が同じ差は行にしない。
    if (a !== b) rows.push({label, before: a, after: b});
  }
  visit("", diff.before, diff.after);
  if (diff.changed && !rows.length && diff.before !== diff.after) rows.push({label: "画面に出ない値", before: "—", after: "変わります"});
  return rows;
}
