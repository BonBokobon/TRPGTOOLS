// 盤面の拡大・縮小と移動（2026-12-18 夏目さん「ピンチイン・アウトで拡縮」「Figma のように広い画面を移動」）。
// DOM を使わない計算だけをここに置き、テストする。座標は盤面の枠の左上からの px。
export interface View { x: number; y: number; scale: number }
export interface Point { x: number; y: number }
export interface Size { width: number; height: number }

export const MIN_SCALE = 0.25;
export const MAX_SCALE = 4;
/** 盤面を枠の外へ出しきらないよう、少なくともこれだけは枠の中に残す（px）。 */
export const KEEP_VISIBLE = 80;

const clampScale = (scale: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

/** 指定した点（カーソルや2本の指の真ん中）を動かさずに拡大・縮小する。 */
export function zoomAt(view: View, factor: number, at: Point): View {
  const scale = clampScale(view.scale * factor);
  const k = scale / view.scale;
  return { scale, x: at.x - (at.x - view.x) * k, y: at.y - (at.y - view.y) * k };
}

export const panBy = (view: View, dx: number, dy: number): View => ({ ...view, x: view.x + dx, y: view.y + dy });

/** 2本の指の動き。真ん中の移動で動かし、指の間の長さの変化で拡大・縮小する。 */
export function pinch(view: View, before: [Point, Point], after: [Point, Point]): View {
  const mid = (p: [Point, Point]) => ({ x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 });
  const dist = (p: [Point, Point]) => Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
  const a = mid(before);
  const b = mid(after);
  const d0 = dist(before);
  const moved = panBy(view, b.x - a.x, b.y - a.y);
  return d0 > 0 ? zoomAt(moved, dist(after) / d0, b) : moved;
}

/** 盤面が枠から出ていきすぎないよう、位置を戻す。 */
export function clampView(view: View, frame: Size, world: Size, keep = KEEP_VISIBLE): View {
  const w = world.width * view.scale;
  const h = world.height * view.scale;
  const keepX = Math.min(keep, w, frame.width);
  const keepY = Math.min(keep, h, frame.height);
  return {
    scale: view.scale,
    x: Math.min(frame.width - keepX, Math.max(keepX - w, view.x)),
    y: Math.min(frame.height - keepY, Math.max(keepY - h, view.y)),
  };
}

/** 盤面の真ん中を枠の真ん中に合わせる。 */
export function centerView(frame: Size, world: Size, scale = 1): View {
  const s = clampScale(scale);
  return { scale: s, x: (frame.width - world.width * s) / 2, y: (frame.height - world.height * s) / 2 };
}
