/**
 * 「他の部屋にもいる」表示（SPEC 3.11 / Issue #55）。everyone キャラだけに出す。
 * 出す場所は盤面の「連れてくる」画面と、キャラクター管理画面のキャラのページの2か所。
 * 数は認証済みの GET /api/characters/:id/other-rooms から取得する。サーバーは部屋ID・部屋名を返さず、公開状態の件数だけ返す。
 */
export type OtherRoomsSource = (libraryCharacterId: string) => number | null;
export const noOtherRooms: OtherRoomsSource = () => null;

/** creator-only のキャラは、部屋にいること自体を出さない。 */
export function otherRoomsCount(character: { id: string; visibility: "everyone" | "creator" }, source: OtherRoomsSource): number | null {
  return character.visibility === "everyone" ? source(character.id) : null;
}

export const otherRoomsLabel = (count: number | null) => count && count > 0 ? `他の部屋にもいます（${count}部屋）` : null;
