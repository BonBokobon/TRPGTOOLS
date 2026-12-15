/**
 * キャラのイメージカラー（夏目さんの指定 2026-12-15・閑さん承認。契約は #33：`#RRGGBB` を大文字で保存、未設定は null）。
 * 設定したキャラの編集画面では、アクセントカラーをこの色に合わせる。
 * 画面の背景は暗い（--ce-bg #100F0F）ので、暗すぎて読めない色は少し明るくして使う。
 */

/** 画面の背景色（characters.css の --ce-bg と同じ）。 */
export const PAGE_BACKGROUND = "#100F0F";
/** アクセントを文字に使うときに必要なコントラスト比（WCAG AA、通常の文字）。 */
export const MIN_CONTRAST = 4.5;

/** "#RRGGBB"（大文字）にそろえる。形が違えば null。"#rgb" も受け付ける。 */
export function normalizeImageColor(value: string): string | null {
  const text = value.trim().replace(/^＃/, "#");
  const short = /^#?([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(text);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toUpperCase();
  const long = /^#?([0-9a-f]{6})$/i.exec(text);
  return long ? `#${long[1]}`.toUpperCase() : null;
}

type Rgb = [number, number, number];
const toRgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const toHex = (rgb: Rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`.toUpperCase();

/** 相対輝度（WCAG 2.x）。 */
function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** 2色のコントラスト比（1〜21）。 */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(toRgb(a)), luminance(toRgb(b))].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

export interface Accent {
  /** 画面で使う色。暗い背景で読めるように、必要なら白に寄せて明るくした色。 */
  color: string;
  /** 元の色から明るくしたか。 */
  adjusted: boolean;
}

/**
 * イメージカラーから、画面のアクセントに使う色を決める。
 * 背景とのコントラストが 4.5:1 に届かないときは、色味を残したまま白に少しずつ寄せる。
 * この色はボタンの塗りにも使い、塗りの上の文字は背景と同じ黒（--ce-on）のまま読める（同じ 4.5:1 以上になる）。
 */
export function accentFor(imageColor: string): Accent {
  const rgb = toRgb(imageColor);
  if (contrastRatio(imageColor, PAGE_BACKGROUND) >= MIN_CONTRAST) return { color: imageColor, adjusted: false };
  for (let step = 1; step <= 100; step++) {
    const t = step / 100;
    const mixed = toHex(rgb.map((v) => v + (255 - v) * t) as Rgb);
    if (contrastRatio(mixed, PAGE_BACKGROUND) >= MIN_CONTRAST) return { color: mixed, adjusted: true };
  }
  return { color: "#FFFFFF", adjusted: true };
}

/**
 * キャラカードの丸に重ねる色（夏目さんの指定 2026-12-15）。
 * イメージカラーの明るさ（HSB の B、0〜100）を +20 し、100 を超えない。色相と彩度はそのまま。
 * カードではこの色を乗算・不透明度80%で重ねる（CSS 側）。
 */
export function cardTintFor(imageColor: string): string {
  const [r, g, b] = toRgb(imageColor).map((v) => v / 255) as Rgb;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const v = max;
  const s = max === 0 ? 0 : (max - min) / max;
  let hue = 0;
  if (max !== min) {
    const d = max - min;
    hue = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  }
  const v2 = Math.min(1, v + 0.2);
  const c = v2 * s;
  const x = c * (1 - Math.abs((hue % 2) - 1));
  const m = v2 - c;
  const [r1, g1, b1] = hue < 1 ? [c, x, 0] : hue < 2 ? [x, c, 0] : hue < 3 ? [0, c, x] : hue < 4 ? [0, x, c] : hue < 5 ? [x, 0, c] : [c, 0, x];
  return toHex([(r1 + m) * 255, (g1 + m) * 255, (b1 + m) * 255]);
}
