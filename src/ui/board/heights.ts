// 盤面の立ち絵の「身長」（夏目 12-19）。立ち絵を押すとスライダーで 75%〜125% に変えられる
// （「スライダーで調整するようにできる？下限75％、上限１２５％くらいで　高、低のラベルが上下についてるバーをいじる感じ。」）。
// 足元はそろえたまま、立ち絵の高さを変える。100% が今までの大きさ。
// 今は自分の画面だけに覚える（ほかの人にも同じ身長で見せるには、盤面のキャラに記録する仕組みがサーバーに要る）。
export const HEIGHT_MIN = 75;
export const HEIGHT_MAX = 125;
export const HEIGHT_DEFAULT = 100;

/** 範囲の外や半端な値を、75〜125 の整数にする。 */
export function clampHeight(value: number): number {
  if (!Number.isFinite(value)) return HEIGHT_DEFAULT;
  return Math.min(HEIGHT_MAX, Math.max(HEIGHT_MIN, Math.round(value)));
}

/** localStorage に入れた JSON を読む。壊れていたら捨て、範囲の外は端にそろえる。 */
export function readHeights(json: string | null): Record<string, number> {
  const out: Record<string, number> = {};
  if (!json) return out;
  try {
    const raw: unknown = JSON.parse(json);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
    for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof value === "number" && Number.isFinite(value)) out[id] = clampHeight(value);
    }
  } catch { /* 読めなければ全員 100% */ }
  return out;
}
