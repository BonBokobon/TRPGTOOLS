import type { CharacterStatus, LibraryCharacter } from "../../shared/models";
import { STATUS_LABELS, hasNpcTag, matchesQuery } from "./logic";
import { isTosuzu } from "./skills";

// キャラクター管理画面の絞り込み（Issue #48 / TASKS 1-3）。
// 「分類」（すべて・作成中・自探索者・戸鈴高校・NPC）と「状態」（すべて・生存・死亡・引退・行方不明）は別々に選べ、
// 両方を選んだときは両方に合うキャラだけを出す（AND）。片方を変えても、もう片方の選択は消さない。
// 選んだ絞り込みは並び順と同じく、次に開いたときも使う。検索の文字は保存しない。

export type KindFilter = "all" | "draft" | "mine" | "tosuzu" | "npc";
export type StatusFilter = "all" | CharacterStatus;
export interface ListFilter { kind: KindFilter; status: StatusFilter; }

export const DEFAULT_FILTER: ListFilter = { kind: "all", status: "all" };

// 「戸鈴高校」は NPC の左（夏目さんの指定 2026-12-16）。
export const KIND_FILTERS: [KindFilter, string][] = [["all", "すべて"], ["draft", "作成中"], ["mine", "自探索者"], ["tosuzu", "戸鈴高校"], ["npc", "NPC"]];
export const STATUS_FILTERS: [StatusFilter, string][] = [
  ["all", "すべて"], ["alive", STATUS_LABELS.alive], ["dead", STATUS_LABELS.dead], ["retired", STATUS_LABELS.retired], ["missing", STATUS_LABELS.missing],
];

const isKind = (value: unknown): value is KindFilter => KIND_FILTERS.some(([k]) => k === value);
const isStatus = (value: unknown): value is StatusFilter => STATUS_FILTERS.some(([s]) => s === value);

/** 保存しておいた絞り込みを読む。読めない部分は「すべて」に戻す（片方だけ壊れていても、もう片方は残す）。 */
export function parseListFilter(value: string | null | undefined): ListFilter {
  let saved: unknown = null;
  try { saved = value ? JSON.parse(value) : null; } catch { saved = null; }
  const record = saved && typeof saved === "object" ? saved as Record<string, unknown> : {};
  return { kind: isKind(record.kind) ? record.kind : DEFAULT_FILTER.kind, status: isStatus(record.status) ? record.status : DEFAULT_FILTER.status };
}
/** 片方だけを変えた新しい絞り込み。もう片方の選択はそのまま残す。 */
export const withFilter = (filter: ListFilter, next: Partial<ListFilter>): ListFilter => ({ ...filter, ...next });
export const listFilterValue = (filter: ListFilter) => JSON.stringify({ kind: filter.kind, status: filter.status });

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
  return characters.filter((c) => matchesKind(c, filter.kind, playerId) && matchesStatus(c, filter.status) && matchesQuery(c, query));
}

/** いま効いている条件の名前（画面の「条件: 」の後ろに並べる）。何も選んでいなければ空。 */
export function activeConditions(filter: ListFilter, query: string): string[] {
  const labels: string[] = [];
  if (filter.kind !== "all") labels.push(KIND_FILTERS.find(([k]) => k === filter.kind)![1]);
  if (filter.status !== "all") labels.push(STATUS_FILTERS.find(([s]) => s === filter.status)![1]);
  const q = query.trim();
  if (q) labels.push(`「${q}」`);
  return labels;
}

/**
 * 一覧に1人も出ないときの文。キャラがいて条件で0人になったときは、条件の行にある「条件を解除」へ案内する
 * （解除のボタンは条件の行の1つだけにする: ぼんさんのレビュー）。
 */
export const emptyListMessage = (total: number) => total > 0
  ? "条件に合うキャラはいません。上の「条件を解除」で全員に戻せます。"
  : "まだキャラがいません。「新しく作る」から名前だけで作れます。";
/** 条件の行に出す文（読み上げもこの文だけ）。 */
export const conditionSummary = (conditions: string[], total: number, shown: number) =>
  `条件: ${conditions.join("・")}　全${total}人中 ${shown}人`;
