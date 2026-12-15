import { describe, expect, it } from "vitest";
import { MAX_OUTPUT_EDGE, clampCrop, cropRect, croppedName, initialCrop, outputSize, outputType, panBy } from "../src/ui/images/crop-math";

const aspect = 1 / 2; // 立ち絵の枠

describe("切り抜きの計算", () => {
  it("横長の画像は、高さいっぱい・横は中央から始まる", () => {
    const image = { width: 2000, height: 1000 };
    expect(cropRect(image, aspect, initialCrop(image, aspect))).toEqual({ x: 750, y: 0, width: 500, height: 1000 });
  });
  it("縦長の画像は、幅いっぱい・上詰めから始まる", () => {
    const image = { width: 600, height: 2000 };
    expect(cropRect(image, aspect, initialCrop(image, aspect))).toEqual({ x: 0, y: 0, width: 600, height: 1200 });
  });
  it("拡大すると範囲が狭くなり、枠は画像の外に出ない", () => {
    const image = { width: 600, height: 2000 };
    const rect = cropRect(image, aspect, { zoom: 2, cx: 0, cy: 99999 });
    expect(rect).toEqual({ x: 0, y: 1400, width: 300, height: 600 });
  });
  it("拡大率は1〜5に収める", () => {
    const image = { width: 600, height: 2000 };
    expect(clampCrop(image, aspect, { zoom: 0.2, cx: 300, cy: 600 }).zoom).toBe(1);
    expect(clampCrop(image, aspect, { zoom: 99, cx: 300, cy: 600 }).zoom).toBe(5);
  });
  it("ドラッグした分だけ画像が動く（右へドラッグすると範囲は左へ）", () => {
    const image = { width: 2000, height: 1000 };
    const start = initialCrop(image, aspect); // 範囲の幅500を枠の幅250pxで表示 → 1px = 2
    const moved = panBy(image, aspect, start, 250, 50, 0);
    expect(moved.cx).toBe(start.cx - 100);
  });
  it("大きすぎる範囲は長辺を上限まで縮めて書き出す", () => {
    expect(outputSize({ x: 0, y: 0, width: 3000, height: 6000 })).toEqual({ width: MAX_OUTPUT_EDGE / 2, height: MAX_OUTPUT_EDGE });
    expect(outputSize({ x: 0, y: 0, width: 300, height: 600 })).toEqual({ width: 300, height: 600 });
  });
  it("形式と名前：GIF は PNG にし、拡張子を合わせる", () => {
    expect(outputType("image/gif")).toBe("image/png");
    expect(outputType("image/jpeg")).toBe("image/jpeg");
    expect(croppedName("cat.gif", "image/png")).toBe("cat.png");
    expect(croppedName("photo.JPG", "image/jpeg")).toBe("photo.jpg");
  });
});
