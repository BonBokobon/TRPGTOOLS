// ダイスのボタンの絵（夏目 12-18: Figma「Cheese Nan Ver3.0」の COMMANDS を参考に）。
// 96 四方の枠に、黒い線で多面体を描き、右上に面の数を出す。Figma の素材は取り出せなかったので、見た目を合わせて描き直した。
const SVG_NS = "http://www.w3.org/2000/svg";

type Shape = { lines: string[]; scale?: number; x?: number; y?: number };

/** 10面（d100 では2つ並べる）。 */
const D10 = [
  "M48 10 L84 40 L80 64 L48 88 L16 64 L12 40 Z",
  "M48 10 L32 58 L48 70 L64 58 Z",
  "M12 40 L32 58 M84 40 L64 58 M16 64 L32 58 M80 64 L64 58 M48 70 L48 88",
];

/** 12面: 外側の十角形、内側の五角形、それをつなぐ線。 */
function d12(): string[] {
  const cx = 46, cy = 52;
  const pt = (r: number, deg: number) => {
    const a = (deg - 90) * Math.PI / 180;
    return `${(cx + r * Math.cos(a)).toFixed(1)} ${(cy + r * Math.sin(a)).toFixed(1)}`;
  };
  const outer = Array.from({ length: 10 }, (_, i) => pt(40, i * 36));
  const inner = Array.from({ length: 5 }, (_, i) => pt(19, i * 72));
  const spokes = inner.map((p, i) => `M${p} L${pt(30, i * 72)}`).join(" ");
  const mid = Array.from({ length: 5 }, (_, i) => `M${pt(30, i * 72)} L${pt(40, i * 72 - 36)} M${pt(30, i * 72)} L${pt(40, i * 72 + 36)}`).join(" ");
  return [`M${outer.join(" L")} Z`, `M${inner.join(" L")} Z`, spokes, mid];
}

const SHAPES: Record<number, Shape[]> = {
  3: [{ lines: ["M40 22 Q48 8 56 22 L84 74 Q91 88 76 88 L20 88 Q5 88 12 74 Z"] }],
  4: [{ lines: ["M46 12 L88 84 L8 84 Z", "M46 12 L40 64 L8 84 M40 64 L88 84"] }],
  6: [{ lines: ["M8 10 H86 V88 H8 Z"] }],
  8: [{ lines: ["M46 10 L82 30 L82 70 L46 90 L10 70 L10 30 Z", "M46 10 L82 70 L10 70 Z"] }],
  10: [{ lines: D10 }],
  12: [{ lines: d12() }],
  20: [{ lines: [
    "M46 10 L82 30 L82 70 L46 90 L10 70 L10 30 Z",
    "M46 30 L66 64 L26 64 Z",
    "M46 10 L46 30 M10 30 L46 30 L82 30 M10 30 L26 64 L10 70 M26 64 L46 90 L66 64 M82 30 L66 64 L82 70",
  ] }],
  100: [{ lines: D10, scale: 0.6, x: 2, y: 10 }, { lines: D10, scale: 0.6, x: 36, y: 38 }],
};

/** 面の数ごとの線（テスト用に出す）。 */
export function diceIconLines(sides: number): string[] {
  return (SHAPES[sides] ?? []).flatMap((s) => s.lines);
}

/** ダイスのボタンに入れる絵。読み上げはボタンの aria-label に任せる。 */
export function diceIcon(sides: number): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 96 96");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("class", "bd-dice-icon");
  for (const shape of SHAPES[sides] ?? []) {
    const g = document.createElementNS(SVG_NS, "g");
    if (shape.scale) g.setAttribute("transform", `translate(${shape.x ?? 0} ${shape.y ?? 0}) scale(${shape.scale})`);
    for (const d of shape.lines) {
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("d", d);
      g.appendChild(path);
    }
    svg.appendChild(g);
  }
  const label = document.createElementNS(SVG_NS, "text");
  label.setAttribute("x", "92");
  label.setAttribute("y", "32");
  label.setAttribute("text-anchor", "end");
  label.setAttribute("class", "bd-dice-sides");
  label.textContent = String(sides);
  svg.appendChild(label);
  return svg;
}
