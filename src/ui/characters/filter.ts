import type { CharacterStatus, LibraryCharacter } from "../../shared/models";
import { STATUS_LABELS, hasNpcTag, matchesQuery } from "./logic";
import { isTosuzu } from "./skills";

// キャラクター管理画面の絞り込み（Issue #48 / TASKS 1-3）。
// 「分類」（すべて・作成中・自探索者・戸鈴高校・NPC）と「状態」（すべて・生存・死亡・引退・行方不明）は別々に選べ、
// 両方を選んだときは両方に合うキャラだけを出す（AND）。片方を変えても、もう片方の選択は消さない。
// 分類は複数選べる（夏目さんの指定 2026-12-17）。選んだ分類すべてに当てはまるキャラだけを出す（AND。例: 自探索者＋戸鈴高校＝自分の戸鈴探索者）。
// 分類を1つも選んでいないときが「すべて」。状態は1人に1つなので、今までどおり1つだけ選ぶ。
// 選んだ絞り込みは並び順と同じく、次に開いたときも使う。検索の文字は保存しない。

export type KindFilter = "all" | "draft" | "mine" | "tosuzu" | "npc";
/** 分類のうち「すべて」以外。 */
export type KindKey = Exclude<KindFilter, "all">;
export type StatusFilter = "all" | CharacterStatus;
/** kinds が空なら分類は「すべて」。 */
export interface ListFilter { kinds: KindKey[]; status: StatusFilter; }

export const DEFAULT_FILTER: ListFilter = { kinds: [], status: "all" };

// 「戸鈴高校」は NPC の左（夏目さんの指定 2026-12-16）。
export const KIND_FILTERS: [KindFilter, string][] = [["all", "すべて"], ["draft", "作成中"], ["mine", "自探索者"], ["tosuzu", "戸鈴高校"], ["npc", "NPC"]];
export const STATUS_FILTERS: [StatusFilter, string][] = [
  ["all", "すべて"], ["alive", STATUS_LABELS.alive], ["dead", STATUS_LABELS.dead], ["retired", STATUS_LABELS.retired], ["missing", STATUS_LABELS.missing],
];

const isKindKey = (value: unknown): value is KindKey => value !== "all" && KIND_FILTERS.some(([k]) => k === value);
/** 分類を画面の並び順にそろえ、重複と読めない値を除く。 */
const orderKinds = (kinds: readonly unknown[]): KindKey[] =>
  KIND_FILTERS.map(([k]) => k).filter((k): k is KindKey => k !== "all" && kinds.includes(k));
const isStatus = (value: unknown): value is StatusFilter => STATUS_FILTERS.some(([s]) => s === value);

/**
 * 保存しておいた絞り込みを読む。読めない部分は「すべて」に戻す（片方だけ壊れていても、もう片方は残す）。
 * 分類を1つだけ選べたころの保存（{ kind: "mine" }）も読める。
 */
export function parseListFilter(value: string | null | undefined): ListFilter {
  let saved: unknown = null;
  try { saved = value ? JSON.parse(value) : null; } catch { saved = null; }
  const record = saved && typeof saved === "object" ? saved as Record<string, unknown> : {};
  const kinds = Array.isArray(record.kinds) ? orderKinds(record.kinds) : isKindKey(record.kind) ? [record.kind] : [];
  return { kinds, status: isStatus(record.status) ? record.status : DEFAULT_FILTER.status };
}
/** 片方だけを変えた新しい絞り込み。もう片方の選択はそのまま残す。 */
export const withFilter = (filter: ListFilter, next: Partial<ListFilter>): ListFilter => ({ ...filter, ...next });
/** 分類のボタンを押したときの新しい選択。「すべて」で全部外し、ほかは押すたびに付け外しする。 */
export function toggleKind(kinds: readonly KindKey[], pressed: KindFilter): KindKey[] {
  if (pressed === "all") return [];
  return orderKinds(kinds.includes(pressed) ? kinds.filter((k) => k !== pressed) : [...kinds, pressed]);
}
/** 分類のボタンが押された状態か。「すべて」は分類を1つも選んでいないとき。 */
export const isKindPressed = (kinds: readonly KindKey[], kind: KindFilter) => kind === "all" ? kinds.length === 0 : kinds.includes(kind);
export const listFilterValue = (filter: ListFilter) => JSON.stringify({ kinds: filter.kinds, status: filter.status });

export function matchesKind(character: LibraryCharacter, kind: KindFilter, playerId: string): boolean {
  switch (kind) {
    case "all": return true;
    case "draft": return character.isDraft;
    case "mine": return character.creatorPlayerId === playerId;
    case "tosuzu": return isTosuzu(character);
    case "npc": return hasNpcTag(character);
  }
}
export const matchesStatus = (character: LibraryCharacter, status: StatusFilter) => status === "all" || character.status === status;

/** 検索の文字・分類・状態のすべてに合うキャラだけを、元の順のまま返す。 */
export function filterCharacters(characters: LibraryCharacter[], filter: ListFilter, query: string, playerId: string): LibraryCharacter[] {
  return characters.filter((c) => filter.kinds.every((kind) => matchesKind(c, kind, playerId)) && matchesStatus(c, filter.status) && matchesQuery(c, query));
}

/** いま効いている条件の名前（画面の「条件: 」の後ろに並べる）。何も選んでいなければ空。 */
export function activeConditions(filter: ListFilter, query: string): string[] {
  const labels: string[] = [];
  for (const kind of filter.kinds) labels.push(KIND_FILTERS.find(([k]) => k === kind)![1]);
  if (filter.status !== "all") labels.push(STATUS_FILTERS.find(([s]) => s === filter.status)![1]);
  const q = query.trim();
  if (q) labels.push(`「${q}」`);
  return labels;
}

/**
 * 一覧に1人も出ないときの文。絞り込みの結果0人のときは何も出さない（夏目さんの指定 2026-12-17）。
 * そのときも上の条件の行に「全○人中 0人」と「条件を解除」が出る。キャラがまだいないときだけ作り方を案内する。
 */
export const emptyListMessage = (total: number): string | null => total > 0
  ? null
  : "まだキャラがいません。「新しく作る」から名前だけで作れます。";
/** 条件の行に出す文（読み上げもこの文だけ）。 */
export const conditionSummary = (conditions: string[], total: number, shown: number) =>
  `条件: ${conditions.join("・")}　全${total}人中 ${shown}人`;
