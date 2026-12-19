// ダイスのボタンの絵（夏目 12-18）。夏目さんからもらった Figma「Cheese Nan Ver3.0」COMMANDS の素材（SVG）をそのまま使い、
// CSS のマスクで白く塗る（「色は白にして」）。置く位置と大きさは Figma の 96 四方の枠での位置に合わせる。
import d3 from "./dice-icons/d3.svg";
import d4 from "./dice-icons/d4.svg";
import d6 from "./dice-icons/d6.svg";
import d8 from "./dice-icons/d8.svg";
import d10 from "./dice-icons/d10.svg";
import d12 from "./dice-icons/d12.svg";
import d20 from "./dice-icons/d20.svg";
import d100 from "./dice-icons/d100.svg";

/** 96 四方の枠の中での位置と大きさ（Figma の値）。 */
export interface DiceArtPart { src: string; x: number; y: number; w: number; h: number }

export const DICE_ART: Record<number, DiceArtPart[]> = {
  3: [{ src: d3, x: 3.1, y: 11.4, w: 88, h: 81 }],
  4: [{ src: d4, x: -2, y: 13, w: 96, h: 83 }],
  6: [{ src: d6, x: 8, y: 10, w: 80, h: 80 }],
  8: [{ src: d8, x: 7, y: 11, w: 80, h: 80 }],
  10: [{ src: d10, x: 8, y: 11, w: 79, h: 80 }],
  12: [{ src: d12, x: 7, y: 11, w: 80, h: 80 }],
  20: [{ src: d20, x: -1.2, y: 11, w: 95, h: 80 }],
  100: [{ src: d100, x: 7, y: 17, w: 47.25, h: 48 }, { src: d100, x: 40, y: 43, w: 47.25, h: 48 }],
};

const pct = (n: number) => `${(n / 96 * 100).toFixed(3)}%`;

/** ダイスのボタンに入れる絵と、右上の面の数。読み上げはボタンの aria-label に任せる。 */
/** CSS の url() に入れられる形にする。SVG のデータURLは " と # がそのままだと壊れるので、中身を符号化し直す。 */
export function cssImageUrl(src: string): string {
  const head = "data:image/svg+xml,";
  if (!src.startsWith(head)) return `url("${src.replace(/"/g, "%22")}")`;
  let body = src.slice(head.length);
  try { body = decodeURIComponent(body); } catch { /* 符号化されていなければそのまま */ }
  return `url("${head}${encodeURIComponent(body)}")`;
}

export function diceIcon(sides: number): HTMLElement {
  const box = document.createElement("span");
  box.className = "bd-dice-icon";
  box.setAttribute("aria-hidden", "true");
  for (const part of DICE_ART[sides] ?? []) {
    const piece = document.createElement("span");
    piece.className = "bd-dice-part";
    piece.style.left = pct(part.x);
    piece.style.top = pct(part.y);
    piece.style.width = pct(part.w);
    piece.style.height = pct(part.h);
    piece.style.setProperty("--bd-dice-art", cssImageUrl(part.src));
    box.appendChild(piece);
  }
  const label = document.createElement("span");
  label.className = "bd-dice-sides";
  label.textContent = String(sides);
  box.appendChild(label);
  return box;
}
