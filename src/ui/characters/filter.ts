import type { CharacterStatus, LibraryCharacter } from "../../shared/models";
import { STATUS_LABELS, hasNpcTag, matchesQuery } from "./logic";
import { isTosuzu } from "./skills";

// キャラクター管理画面の絞り込み（Issue #48 / TASKS 1-3）。
// 「分類」（すべて・作成中・自探索者・戸鈴高校・NPC）と「状態」（すべて・生存・死亡・引退・行方不明）は別々に選べ、
// 両方を選んだときは両方に合うキャラだけを出す（AND）。片方を変えても、もう片方の選択は消さない。
// どちらの列も複数選べ、押すたびに付け外しする。「すべて」を押すとその列の選択を全部外す（夏目さんの指定 2026-12-17）。
// 分類は1人がいくつも当てはまるので、選んだ分類すべてに当てはまるキャラだけを出す（AND。例: 自探索者＋戸鈴高校＝自分の戸鈴探索者）。
// 状態は1人に1つなので、選んだ状態のどれかのキャラを出す（OR。例: 生存＋行方不明）。
// 選んだ絞り込みは並び順と同じく、次に開いたときも使う。検索の文字は保存しない。

export type KindFilter = "all" | "draft" | "mine" | "tosuzu" | "npc";
/** 分類のうち「すべて」以外。 */
export type KindKey = Exclude<KindFilter, "all">;
export type StatusFilter = "all" | CharacterStatus;
/** 空の列は「すべて」。 */
export interface ListFilter { kinds: KindKey[]; statuses: CharacterStatus[]; }

export const DEFAULT_FILTER: ListFilter = { kinds: [], statuses: [] };

// 「戸鈴高校」は NPC の左（夏目さんの指定 2026-12-16）。
export const KIND_FILTERS: [KindFilter, string][] = [["all", "すべて"], ["draft", "作成中"], ["mine", "自探索者"], ["tosuzu", "戸鈴高校"], ["npc", "NPC"]];
export const STATUS_FILTERS: [StatusFilter, string][] = [
  ["all", "すべて"], ["alive", STATUS_LABELS.alive], ["dead", STATUS_LABELS.dead], ["retired", STATUS_LABELS.retired], ["missing", STATUS_LABELS.missing],
];

/** 列の選択を画面の並び順にそろえ、重複・「すべて」・読めない値を除く。 */
function ordered<V extends string>(options: [V | "all", string][], picked: readonly unknown[]): V[] {
  return options.map(([value]) => value).filter((value): value is V => value !== "all" && picked.includes(value));
}
const listOf = <V extends string>(options: [V | "all", string][], many: unknown, one: unknown): V[] =>
  Array.isArray(many) ? ordered(options, many) : typeof one === "string" ? ordered(options, [one]) : [];

/**
 * 保存しておいた絞り込みを読む。読めない部分は「すべて」に戻す（片方だけ壊れていても、もう片方は残す）。
 * 1つずつしか選べなかったころの保存（{ kind: "mine", status: "dead" }）も読める。
 */
export function parseListFilter(value: string | null | undefined): ListFilter {
  let saved: unknown = null;
  try { saved = value ? JSON.parse(value) : null; } catch { saved = null; }
  const record = saved && typeof saved === "object" ? saved as Record<string, unknown> : {};
  return {
    kinds: listOf<KindKey>(KIND_FILTERS as [KindKey | "all", string][], record.kinds, record.kind),
    statuses: listOf<CharacterStatus>(STATUS_FILTERS as [CharacterStatus | "all", string][], record.statuses, record.status),
  };
}
/** 片方だけを変えた新しい絞り込み。もう片方の選択はそのまま残す。 */
export const withFilter = (filter: ListFilter, next: Partial<ListFilter>): ListFilter => ({ ...filter, ...next });
/** 列のボタンを押したときの新しい選択。「すべて」で全部外し、ほかは押すたびに付け外しする。 */
export function togglePick<V extends string>(options: [V | "all", string][], picked: readonly V[], pressed: V | "all"): V[] {
  if (pressed === "all") return [];
  return ordered(options, picked.includes(pressed) ? picked.filter((v) => v !== pressed) : [...picked, pressed]);
}
export const toggleKind = (kinds: readonly KindKey[], pressed: KindFilter) => togglePick(KIND_FILTERS as [KindKey | "all", string][], kinds, pressed);
export const toggleStatus = (statuses: readonly CharacterStatus[], pressed: StatusFilter) => togglePick(STATUS_FILTERS as [CharacterStatus | "all", string][], statuses, pressed);
/** ボタンが押された状態か。「すべて」はその列で何も選んでいないとき。 */
export const isPicked = <V extends string>(picked: readonly V[], value: V | "all") => value === "all" ? picked.length === 0 : picked.includes(value);
export const listFilterValue = (filter: ListFilter) => JSON.stringify({ kinds: filter.kinds, statuses: filter.statuses });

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
/** 選んだ状態のどれかに当たるか（何も選んでいなければ全員）。 */
const matchesStatuses = (character: LibraryCharacter, statuses: readonly CharacterStatus[]) => !statuses.length || statuses.includes(character.status);

/** 検索の文字・分類・状態のすべてに合うキャラだけを、元の順のまま返す。 */
export function filterCharacters(characters: LibraryCharacter[], filter: ListFilter, query: string, playerId: string): LibraryCharacter[] {
  return characters.filter((c) => filter.kinds.every((kind) => matchesKind(c, kind, playerId)) && matchesStatuses(c, filter.statuses) && matchesQuery(c, query));
}

/** いま効いている条件の名前（画面の「条件: 」の後ろに並べる）。何も選んでいなければ空。 */
export function activeConditions(filter: ListFilter, query: string): string[] {
  const labels: string[] = [];
  for (const kind of filter.kinds) labels.push(KIND_FILTERS.find(([k]) => k === kind)![1]);
  for (const status of filter.statuses) labels.push(STATUS_FILTERS.find(([s]) => s === status)![1]);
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

/** 絞り込みを開け閉めするボタンの文字。選んでいる分類と状態の数を添える（0なら添えない）。 */
export function filterToggleLabel(filter: ListFilter): string {
  const count = filter.kinds.length + filter.statuses.length;
  return count ? `絞り込み（${count}）` : "絞り込み";
}
