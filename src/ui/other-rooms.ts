/**
 * 「他の部屋にもいる」表示（SPEC 3.11 / Issue #55）。everyone キャラだけに出す。
 * 出す場所は盤面の「連れてくる」画面と、キャラクター管理画面のキャラのページの2か所（SPEC 3.11）。
 * いま接続しているのは「連れてくる」画面だけ。キャラクター管理画面側は残件（TASKS.md）。
 * 数は認証済みの GET /api/characters/:id/other-rooms から取得する。サーバーは部屋ID・部屋名を返さず、公開状態の件数だけ返す。
 * 取得は「連れてくる」画面を開いたときだけ（キャラ庫の読み込みのたびには呼ばない。契約 12.2）。
 */
export type OtherRoomsSource = (libraryCharacterId: string) => number | null;
export const noOtherRooms: OtherRoomsSource = () => null;

/** creator-only のキャラは、部屋にいること自体を出さない。 */
export function otherRoomsCount(character: { id: string; visibility: "everyone" | "creator" }, source: OtherRoomsSource): number | null {
  return character.visibility === "everyone" ? source(character.id) : null;
}

export const otherRoomsLabel = (count: number | null) => count && count > 0 ? `他の部屋にもいます（${count}部屋）` : null;

/**
 * 「連れてくる」画面を開いたときに、everyone キャラの件数だけを取りに行く。creator-only は呼ばない（本人にも出さない）。
 * 1件ずつ失敗しても、そのキャラは何も出さないだけにする。
 */
export async function fetchOtherRooms(
  characters: readonly { id: string; visibility: "everyone" | "creator" }[],
  fetchCount: (libraryCharacterId: string) => Promise<{ count: number | null }>,
): Promise<OtherRoomsSource> {
  const targets = characters.filter((c) => c.visibility === "everyone");
  if (!targets.length) return noOtherRooms;
  const counts = await Promise.all(targets.map(async (c) => {
    try {
      const { count } = await fetchCount(c.id);
      return [c.id, typeof count === "number" ? count : null] as const;
    } catch {
      return [c.id, null] as const;
    }
  }));
  const byId = new Map(counts);
  return (id) => byId.get(id) ?? null;
}
