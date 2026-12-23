// 盤面の拡大率のスライダー（夏目 12-23「ここだけスライダーにしたい。ボタンは残しで。」）。
// 25%〜400% は 2 の累乗の幅（-2〜+2）で動かす。真ん中が 100% になり、縮小側と拡大側を同じ手ざわりで動かせる。
import { MAX_SCALE, MIN_SCALE } from "./viewport";

export const ZOOM_SLIDER_MIN = Math.log2(MIN_SCALE);
export const ZOOM_SLIDER_MAX = Math.log2(MAX_SCALE);
export const ZOOM_SLIDER_STEP = 0.01;

export const scaleToSlider = (scale: number) =>
  Math.min(ZOOM_SLIDER_MAX, Math.max(ZOOM_SLIDER_MIN, Math.log2(scale)));

export const sliderToScale = (value: number) => {
  const v = Number.isFinite(value) ? value : 0;
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, 2 ** v));
};

export const zoomPercent = (scale: number) => `${Math.round(scale * 100)}%`;
