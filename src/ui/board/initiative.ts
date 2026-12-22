import { effectiveAbility } from "../characters/logic";
import { isHidden, type PresentedCharacter } from "./state";

export function initiativeDex(c: PresentedCharacter): number | null {
  if (isHidden(c)) return null;
  const dex = c.snapshot.abilities.dex;
  return dex ? effectiveAbility(dex) : null;
}

/** 表示用のコピーだけを並べる。発言者・立ち絵の並びは変えない。 */
export function dexOrder(characters: readonly PresentedCharacter[]): PresentedCharacter[] {
  const scores = new Map(characters.map(c => [c.id, initiativeDex(c)]));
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
export function keepConcealedSlots(sorted: PresentedCharacter[], previous: readonly (string | null)[]): PresentedCharacter[] {
  const hidden = new Map(sorted.filter(isHidden).map(c => [c.id, c]));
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
