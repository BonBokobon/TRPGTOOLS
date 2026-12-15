import { describe, expect, it } from "vitest";
import { MIN_CONTRAST, PAGE_BACKGROUND, accentFor, contrastRatio, normalizeImageColor } from "../src/ui/characters/image-color";

// イメージカラー（夏目さんの指定 2026-12-15・試作）。
describe("イメージカラー", () => {
  it("#RRGGBB の大文字にそろえる。短い形と全角＃も受け付け、それ以外は null", () => {
    expect(normalizeImageColor("#3aa99f")).toBe("#3AA99F");
    expect(normalizeImageColor("3AA99F")).toBe("#3AA99F");
    expect(normalizeImageColor("#f0a")).toBe("#FF00AA");
    expect(normalizeImageColor("＃ff0000")).toBe("#FF0000");
    for (const bad of ["", "red", "#12345", "#1234567", "#GGGGGG"]) expect(normalizeImageColor(bad), bad).toBeNull();
  });
  it("暗い背景で読める色はそのまま使う", () => {
    expect(accentFor("#3AA99F")).toEqual({ color: "#3AA99F", adjusted: false });
    expect(accentFor("#FFFFFF")).toEqual({ color: "#FFFFFF", adjusted: false });
  });
  it("暗すぎる色は、色味を残して白に寄せ、背景とのコントラストを 4.5:1 以上にする", () => {
    for (const dark of ["#000000", "#100F0F", "#1A237E", "#5E0000", "#24837B"]) {
      const accent = accentFor(dark);
      expect(accent.adjusted, dark).toBe(true);
      expect(contrastRatio(accent.color, PAGE_BACKGROUND), dark).toBeGreaterThanOrEqual(MIN_CONTRAST);
    }
    // 色味が残る: 濃い赤は赤っぽいまま（R が一番大きい）
    const red = accentFor("#5E0000").color;
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(red.slice(i, i + 2), 16));
    expect(r).toBeGreaterThan(g);
    expect(g).toBe(b);
  });
});

// キャラカードの丸に重ねる色（夏目さんの指定 2026-12-15）: 明るさ（HSB の B）+20、上限100。
describe("カードの丸に重ねる色", () => {
  it("明るさを20上げ、色相と彩度は変えない", async () => {
    const { cardTintFor } = await import("../src/ui/characters/image-color");
    expect(cardTintFor("#1A237E")).toBe("#2531B1"); // B 49%→69%
    expect(cardTintFor("#808080")).toBe("#B3B3B3"); // 灰色はそのまま明るく
    expect(cardTintFor("#000000")).toBe("#333333");
  });
  it("明るさは100を超えない", async () => {
    const { cardTintFor } = await import("../src/ui/characters/image-color");
    expect(cardTintFor("#CE5D97")).toBe("#FF73BB"); // B 81%→100%
    expect(cardTintFor("#FF0000")).toBe("#FF0000");
    expect(cardTintFor("#FFFFFF")).toBe("#FFFFFF");
  });
});
