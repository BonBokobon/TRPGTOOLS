import type { BoardCharacter } from "../../shared/models";
import { effectiveAbility } from "../characters/logic";
import { isHidden, type PresentedCharacter, type Viewer } from "./state";

export function canSeeDex(c: PresentedCharacter, viewer: Viewer): c is BoardCharacter {
  return !isHidden(c) && (c.creatorPlayerId === viewer.playerId ||
    (c.secretPresentation === "name-and-portrait" && c.libraryVisibility === "everyone"));
}

export function initiativeDex(c: PresentedCharacter, viewer: Viewer): number | null {
  if (!canSeeDex(c, viewer)) return null;
  const dex = c.snapshot.abilities.dex;
  return dex ? effectiveAbility(dex) : null;
}

/** 表示用のコピーだけを並べる。発言者・立ち絵の並びは変えない。 */
export function dexOrder(characters: readonly PresentedCharacter[], viewer: Viewer): PresentedCharacter[] {
  const scores = new Map(characters.map(c => [c.id, initiativeDex(c, viewer)]));
  return [...characters].sort((a, b) => {
    const left = scores.get(a.id) ?? -Infinity;
    const right = scores.get(b.id) ?? -Infinity;
    if (left !== right) return right - left;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export function moveCharacter(ids: readonly string[], id: string, delta: -1 | 1): string[] {
  const index = ids.indexOf(id);
  const next = [...ids];
  const target = index + delta;
  if (index >= 0 && target >= 0 && target < ids.length) {
    next[index] = ids[target]!;
    next[target] = id;
  }
  return next;
}

/** §13.5 匿名化で札を動かさない。名前・数値は保持せず、直前の札の位置だけを使う。 */
export function keepConcealedSlots(sorted: PresentedCharacter[], previous: readonly (string | null)[], viewer: Viewer): PresentedCharacter[] {
  const hidden = new Map(sorted.filter(c => !canSeeDex(c, viewer)).map(c => [c.id, c]));
  const slots = new Map<number, PresentedCharacter>();
  previous.slice(0, sorted.length).forEach((id, i) => {
    if (id === null) return;
    const c = hidden.get(id);
    if (c) slots.set(i, c);
  });
  const fixed = new Set(slots.values());
  const rest = sorted.filter(c => !fixed.has(c));
  let next = 0;
  return sorted.map((_, i) => slots.get(i) ?? rest[next++]!);
}

export function orderKey(roomId: string, playerId: string): string {
  return "trpgtools.board.order." + JSON.stringify([roomId, playerId]);
}

export function readOrder(json: string | null): string[] | null {
  if (!json) return null;
  try {
    const ids: unknown = JSON.parse(json);
    if (Array.isArray(ids) && ids.length && ids.every(id => typeof id === "string" && id.length > 0)
        && new Set(ids).size === ids.length) return ids;
  } catch { /* 壊れた設定はDEX順に戻す */ }
  return null;
}

/** 取り除かれた札は忘れ、初見の札は受信順で末尾へ加える。 */
export function manualRows(rows: readonly PresentedCharacter[], ids: readonly string[]): PresentedCharacter[] {
  const remaining = new Map(rows.map(c => [c.id, c]));
  const ordered: PresentedCharacter[] = [];
  for (const id of ids) {
    const row = remaining.get(id);
    if (row) {
      ordered.push(row);
      remaining.delete(id);
    }
  }
  return [...ordered, ...remaining.values()];
}
