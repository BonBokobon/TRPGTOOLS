/**
 * 「他の部屋にもいる」表示（SPEC 3.11 / Issue #55）。everyone キャラだけに出す。
 * 出す場所は盤面の「連れてくる」画面と、キャラクター管理画面のキャラのページの2か所。
 * 数を返すサーバーの API はまだ無い（PR #56 の仮置き）。決まるまでは画面の外から差し込み、ふだんは常に null（何も出さない）。
 */
export type OtherRoomsSource = (libraryCharacterId: string) => number | null;
export const noOtherRooms: OtherRoomsSource = () => null;

/** creator-only のキャラは、部屋にいること自体を出さない。 */
export function otherRoomsCount(character: { id: string; visibility: "everyone" | "creator" }, source: OtherRoomsSource): number | null {
  return character.visibility === "everyone" ? source(character.id) : null;
}

export const otherRoomsLabel = (count: number | null) => count && count > 0 ? `他の部屋にもいます（${count}部屋）` : null;
