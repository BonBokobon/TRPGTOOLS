import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../src/ui/characters/characters.css", import.meta.url), "utf8");
const rule = (selector: string) => {
  const match = css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.[\]()]/g, "\\$&")}\\{([^}]*)\\}`));
  if (!match) throw new Error(`no rule for ${selector}`);
  return match[1]!;
};

describe("編集画面のタブ", () => {
  // 全体に min-width:0 を掛けているので、何もしないとスマホでタブが縮んで文字が重なる。
  it("タブは縮まず、文字の幅＋左右12pxを取る", () => {
    const button = rule(".ce-tabs button");
    expect(button).toContain("flex:0 0 auto");
    expect(button).toContain("min-width:max-content");
    expect(button).toContain("padding:6px 12px");
    expect(button).toContain("white-space:nowrap");
  });
  it("入りきらないときはタブの列が横にスクロールする", () => {
    expect(rule(".ce-tabs")).toContain("overflow-x:auto");
  });
  it("狭い画面用の指定でタブの幅を上書きしていない", () => {
    const media = css.slice(css.indexOf("@media (max-width"));
    expect(media).not.toMatch(/\.ce-tabs button\{[^}]*(?:flex|min-width|padding)/);
  });
});

describe("保存していない変更の知らせ", () => {
  it("太字で強調の色（夏目さんの指定）", () => {
    expect(rule(".ce-status[data-kind=dirty]")).toBe("color:var(--ce-accent);font-weight:700");
  });
});

describe("作成者だけにするときの注意", () => {
  it("赤い文字だけで、塗りはない（夏目さんの指定）", () => {
    expect(rule(".ce-warn")).toBe("margin:0;color:var(--ce-bad);font-weight:700");
  });
});

describe("保存ボタンの追従", () => {
  it("変更があるときだけ浮かせ、削除ボタンの下に余白を足す（夏目さんの指定）", () => {
    expect(rule(".ce-head-actions[data-dirty]")).toContain("position:fixed");
    expect(rule(".ce-foot[data-dirty]")).toBe("padding-bottom:96px");
    expect(css).not.toContain(".ce-head-actions:has(.ce-primary)");
  });
});

describe("状態のバッジ", () => {
  it("死亡は赤地（#FF0000、夏目さんの指定）", () => {
    const dead = rule(".ce-badge-dead");
    expect(dead).toContain("background:#FF0000");
    expect(dead).toContain("border-color:#FF0000");
    expect(dead).toContain("color:#100F0F"); // Flexoki black。#FF0000 との差は 4.79:1
  });
  it("死亡のキャラは名前も赤字（一覧と編集画面）", () => {
    expect(rule(".cl-name.ce-dead-name,.ce-title.ce-dead-name")).toBe("color:#FF0000");
  });
  it("赤と文字のコントラストが 4.5:1 以上（ダークモードのみ）", () => {
    const vars = (block: string) => Object.fromEntries(Array.from(block.matchAll(/--ce-([a-z-]+):#([0-9a-f]{6}|[0-9a-f]{3})\b/gi))
      .map((m) => [m[1], "#" + (m[2]!.length === 3 ? m[2]!.replace(/./g, (c) => c + c) : m[2])]));
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };
    const root = css.indexOf(":root{");
    const dark = vars(css.slice(root, css.indexOf("}", root) + 1));
    for (const theme of [dark]) {
      expect(ratio(theme["bad"]!, theme["bg"]!)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(theme["accent"]!, theme["bg"]!)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(theme["on"]!, theme["accent"]!)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(theme["draft"]!, theme["draft-bg"]!)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(theme["warn"]!, theme["warn-bg"]!)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("ダークモードのみ（夏目さんの指定）", () => {
  it("明るい配色への切り替えを持たない", () => {
    expect(css).not.toContain("prefers-color-scheme");
    expect(rule(":root")).toContain("color-scheme:dark;");
    expect(rule(":root")).toContain("--ce-bg:#100F0F");
  });
});

describe("立ち絵の枠", () => {
  it("横1:縦2", () => {
    expect(rule(".ce-portrait-frame")).toContain("aspect-ratio:1/2");
    expect(rule(".ce-portrait-frame")).toContain("position:relative");
  });
  it("選ぶボタンは枠の右下に重なる丸で、指で押せる大きさ", () => {
    const add = rule(".ce-portrait-add");
    expect(add).toContain("position:absolute");
    expect(add).toMatch(/right:\d+px/);
    expect(add).toMatch(/bottom:\d+px/);
    expect(add).toContain("border-radius:50%");
    const size = Number(add.match(/width:(\d+)px/)?.[1]);
    expect(size).toBeGreaterThanOrEqual(44);
    expect(add).toContain(`height:${size}px`);
  });
  it("スマホでは main の左右余白ぶんはみ出して画面幅いっぱい", () => {
    const media = css.slice(css.indexOf("@media (max-width"));
    const pad = css.match(/\nmain\{[^}]*padding:\S+ (max\([^)]*\))/)?.[1];
    expect(pad).toBe("max(16px,3vw)");
    expect(media).toContain(`.ce-portrait-frame{margin-inline:calc(-1 * ${pad})`);
  });
});

describe("名前とタブのあいだ（スマホ）", () => {
  const media = () => css.slice(css.indexOf("@media (max-width"));
  it("PCは状態の行の高さを取っておくまま", () => {
    expect(rule(".ce-status")).toContain("min-height:1.6em");
    expect(rule(".ce-tabs")).toContain("margin:4px 0 16px");
  });
  it("スマホでは空の状態の行を畳み、タブの上を24pxにする（文があるときは今まで通り）", () => {
    const m = media();
    expect(m).toContain(".ce-status{min-height:0}");
    expect(m).toContain(".ce-status:empty{display:none}");
    expect(m).toContain(".ce-tabs{margin-top:24px}");
    expect(m).toContain(".ce-status:not(:empty)~.ce-tabs{margin-top:4px}");
  });
});

describe("隠す項目の切り替え", () => {
  it("丸いつまみがオフで左、オンで右に動き、オンのときだけ「非表示」と出る", () => {
    const base = rule("input[type=checkbox].ce-hide-toggle");
    expect(base).toContain("appearance:none");
    expect(base).toContain("border-radius:99px");
    expect(rule("input[type=checkbox].ce-hide-toggle::before")).toContain("border-radius:50%");
    expect(rule("input[type=checkbox].ce-hide-toggle:checked::before")).toContain("transform:translateX(46px)");
    expect(rule("input[type=checkbox].ce-hide-toggle::after")).toContain('content:""');
    expect(rule("input[type=checkbox].ce-hide-toggle:checked::after")).toContain('content:"非表示"');
    expect(rule("input[type=checkbox].ce-hide-toggle:checked")).toContain("background:var(--ce-bad)"); // オンは赤（夏目さんの指定）
  });
});

describe("キャラ庫のカード（Figma のキャラカードを参考に）", () => {
  it("黒い板の四隅を斜めに落とし、縦横 1:3（夏目さんの指定で縦長に）", () => {
    const plate = rule(".cl-plate");
    expect(plate).toContain("aspect-ratio:1/3");
    expect(plate).toContain("background:#100F0F");
    expect(plate).toMatch(/clip-path:polygon\(/);
  });
  it("斜めの切り落としは板だけにかけ、押せる範囲のフォーカス枠は欠けない", () => {
    expect(rule(".cl-card")).not.toContain("clip-path");
    expect(rule(".cl-card:focus-visible")).toContain("outline:3px solid var(--ce-accent)");
  });
  it("PC は6列、スマホは3列（夏目さんの指定）", () => {
    expect(rule(".cl-grid")).toContain("grid-template-columns:repeat(6,minmax(0,1fr))");
    const media = css.slice(css.indexOf("@media (max-width:720px)"));
    expect(media).toContain(".cl-grid{grid-template-columns:repeat(3,minmax(0,1fr))");
  });
  it("Blanka は英字の見出しだけ（夏目さんの指定）", () => {
    expect(css).toContain('@font-face{font-family:"Blanka";src:url(fonts/blanka-regular.woff2) format("woff2")');
    expect(css).not.toContain('--ce-font:"Blanka",');
    expect(rule(".ce-title-en")).toContain('font-family:"Blanka",var(--ce-font)');
    // 字間は .06em の1.2倍をさらに倍（夏目さんの指定）
    expect(rule(".ce-title-en")).toContain("letter-spacing:.144em");
  });
  it("縁に白い1pxの線（斜めの辺にも）", () => {
    expect(rule(".cl-plate")).toContain("--cl-edge:#FFFCF0;");
    expect(rule(".cl-plate::after")).toContain("box-shadow:inset 0 0 0 1px var(--cl-edge)");
    expect(rule(".cl-plate::after")).toContain("linear-gradient(to bottom right,var(--cl-edge) calc(50% + 1px),transparent 0)");
  });
  it("死亡は縁が赤（夏目さんの指定）", () => {
    expect(rule(".cl-card-dead .cl-plate")).toBe("--cl-edge:#FF0000");
  });
  it("死亡の名前は赤のまま", () => {
    expect(rule(".cl-name.ce-dead-name")).toBe("color:#FF0000");
  });
});

describe("ボタンの面取り（夏目さんの指定）", () => {
  it("四角いボタンは四隅を斜めに落とし、斜めの辺にも線を描く", () => {
    expect(rule("button")).toMatch(/clip-path:polygon\(var\(--ce-btn-cut\) 0/);
    expect(rule("button")).toContain("border-radius:0");
    expect(rule("button::after")).toContain("linear-gradient(to bottom right,var(--ce-btn-line)");
  });
  it("縦の余白は以前の半分（夏目さんの指定）", () => {
    expect(rule("button")).toContain("min-height:34px;padding:3px 14px");
    expect(rule(".ce-small")).toContain("min-height:28px;padding:1px 10px");
    expect(rule(".ce-head-actions[data-dirty] .ce-primary")).toContain("min-height:36px");
  });
  it("フォーカス枠は内側に描き、切れない", () => {
    expect(rule("button:focus-visible")).toBe("outline-offset:-5px");
  });
  it("丸いボタン・枠のないボタン・タブ・カードは面取りしない", () => {
    expect(rule(".cl-card,.ce-back,.ce-portrait-add,.ce-tabs button")).toBe("clip-path:none");
  });
  it("入力欄・各セクションなどの枠も面取りし、斜めの辺に線を描く（夏目さんの指定）", () => {
    const sel = "input:not([type=checkbox]):not([type=radio]),select,textarea,.ce-section,.cl-create,.ce-conflict,.ce-row,.ce-dialog,.ce-badge,.ce-notice,.ce-draft";
    expect(rule(sel)).toContain("border-radius:0");
    expect(rule(sel)).toMatch(/clip-path:polygon\(var\(--ce-box-cut\) 0/);
    expect(rule(sel)).toContain("linear-gradient(to bottom right,var(--ce-box-line) calc(50% + var(--ce-box-w)),transparent 0)");
    expect(rule("input:not([type=checkbox]):not([type=radio]):focus-visible,select:focus-visible,textarea:focus-visible")).toBe("outline-offset:-4px");
  });
  it("吹き出しだけは丸いまま（夏目さんの指定）", () => {
    expect(rule(".ce-toast")).toContain("border-radius:16px 16px 4px 16px");
  });
  it("スマホでは一覧のカードの更新日時を隠す", () => {
    const media = css.slice(css.indexOf("@media (max-width:720px)"));
    expect(media).toContain(".cl-updated{display:none}");
  });
});

describe("追加ボタンのある項目の行（夏目さんの指定）", () => {
  it("各行の下に12pxの余白をつけ、行の間もその余白で空ける", () => {
    expect(rule(".ce-row")).toContain("margin:0 0 12px");
    expect(rule(".ce-rows")).toContain("gap:0");
  });
});

describe("編集画面の見出し（夏目さんの指定）", () => {
  it("戻る・保存のボタンを名前のベースラインに揃える（使えないブラウザでは下揃え）", () => {
    const r = rule(".ce-head");
    expect(r).toContain("align-items:flex-end;align-items:last baseline");
    expect(r).not.toContain("align-items:center");
  });
});
