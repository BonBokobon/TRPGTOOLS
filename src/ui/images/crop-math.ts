/**
 * アップロード前の切り抜き（トリミング）の計算。画面の大きさに依存しないよう、
 * 状態は「元画像の中の中心座標」と「拡大率（枠いっぱい = 1）」で持つ。
 */
export interface CropState { cx: number; cy: number; zoom: number }
export interface Size { width: number; height: number }
export interface Rect { x: number; y: number; width: number; height: number }

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 5;
/** 書き出す画像の長辺の上限。立ち絵は大きく表示しても幅400px程度なので十分な大きさ。 */
export const MAX_OUTPUT_EDGE = 2400;

/** 枠（縦横比 aspect = 幅/高さ）を、拡大率1で隙間なく覆う元画像上の範囲の大きさ。 */
export function viewSize(image: Size, aspect: number, zoom: number): Size {
  const fitWidth = Math.min(image.width, image.height * aspect);
  const width = fitWidth / zoom;
  return { width, height: width / aspect };
}

/** 枠が画像の外にはみ出さないよう中心と拡大率を収める。 */
export function clampCrop(image: Size, aspect: number, state: CropState): CropState {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number.isFinite(state.zoom) ? state.zoom : MIN_ZOOM));
  const view = viewSize(image, aspect, zoom);
  const clamp = (value: number, half: number, total: number) => Math.min(total - half, Math.max(half, Number.isFinite(value) ? value : total / 2));
  return { zoom, cx: clamp(state.cx, view.width / 2, image.width), cy: clamp(state.cy, view.height / 2, image.height) };
}

/** 最初の状態：横は中央、縦は上詰め（顔が上にある立ち絵が多いので）。 */
export function initialCrop(image: Size, aspect: number): CropState {
  const view = viewSize(image, aspect, 1);
  return clampCrop(image, aspect, { zoom: 1, cx: image.width / 2, cy: view.height / 2 });
}

/** 切り抜く範囲（元画像の座標・整数）。 */
export function cropRect(image: Size, aspect: number, state: CropState): Rect {
  const s = clampCrop(image, aspect, state);
  const view = viewSize(image, aspect, s.zoom);
  const x = Math.max(0, Math.round(s.cx - view.width / 2));
  const y = Math.max(0, Math.round(s.cy - view.height / 2));
  return { x, y, width: Math.min(image.width - x, Math.round(view.width)), height: Math.min(image.height - y, Math.round(view.height)) };
}

/** 書き出す大きさ。長辺が上限を超えるときだけ縮める。 */
export function outputSize(rect: Rect): Size {
  const scale = Math.min(1, MAX_OUTPUT_EDGE / Math.max(rect.width, rect.height));
  return { width: Math.max(1, Math.round(rect.width * scale)), height: Math.max(1, Math.round(rect.height * scale)) };
}

/** 画面上でドラッグした量（CSS px）を、枠の幅 frameWidth のときの元画像上の移動量に直す。 */
export function panBy(image: Size, aspect: number, state: CropState, frameWidth: number, dx: number, dy: number): CropState {
  const view = viewSize(image, aspect, state.zoom);
  const perPixel = view.width / frameWidth;
  return clampCrop(image, aspect, { ...state, cx: state.cx - dx * perPixel, cy: state.cy - dy * perPixel });
}

/** 書き出す形式。PNG と WebP はそのまま、JPEG は JPEG、GIF は（動かなくなるので）PNG。 */
export function outputType(type: string): "image/png" | "image/jpeg" | "image/webp" {
  return type === "image/jpeg" ? "image/jpeg" : type === "image/webp" ? "image/webp" : "image/png";
}

/** 書き出したファイルの名前。形式が変わったら拡張子を合わせる。 */
export function croppedName(name: string, type: string): string {
  const ext = type === "image/jpeg" ? "jpg" : type === "image/webp" ? "webp" : "png";
  const base = name.replace(/\.[^.]+$/, "") || "image";
  return `${base}.${ext}`;
}
