// 盤面の立ち絵の「身長」（夏目 12-19「盤面の立ち絵をクリックすると 身長 高・中・低 が選択できるようにして」）。
// 選んだ身長で立ち絵の高さを変える。足元はそろえたまま、低いキャラほど頭の位置が下がる。
// 今は自分の画面だけに覚える（ほかの人にも同じ身長で見せるには、盤面のキャラに記録する仕組みがサーバーに要る）。
export type PortraitHeight = "high" | "mid" | "low";
export const PORTRAIT_HEIGHTS: { key: PortraitHeight; label: string; scale: number }[] = [
  { key: "high", label: "高", scale: 1 },
  { key: "mid", label: "中", scale: 0.88 },
  { key: "low", label: "低", scale: 0.76 },
];
/** 選んでいないキャラは「中」。 */
export const DEFAULT_PORTRAIT_HEIGHT: PortraitHeight = "mid";

export const heightScale = (key: PortraitHeight) => PORTRAIT_HEIGHTS.find((x) => x.key === key)!.scale;
export const heightLabel = (key: PortraitHeight) => PORTRAIT_HEIGHTS.find((x) => x.key === key)!.label;

/** localStorage に入れた JSON を読む。壊れていたり、知らない値なら捨てる。 */
export function readHeights(json: string | null): Record<string, PortraitHeight> {
  const out: Record<string, PortraitHeight> = {};
  if (!json) return out;
  try {
    const raw: unknown = JSON.parse(json);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
    for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
      if (PORTRAIT_HEIGHTS.some((x) => x.key === value)) out[id] = value as PortraitHeight;
    }
  } catch { /* 読めなければ全員「中」 */ }
  return out;
}
