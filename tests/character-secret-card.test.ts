import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// 盤面の「？？？」キャラは、作成者以外に Figma の Character Card の画像だけを見せる（夏目さんの指定 2026-12-15・試作）。
describe("「？？？」のカード", () => {
  it("カードは画像だけで、立ち絵・名前・イメージカラーを使わない", () => {
    const src = readFileSync("src/ui/characters/secret-card.ts", "utf8");
    expect(src).toContain('"cl-plate cl-plate-secret"');
    expect(src).not.toMatch(/portraitAssetId|imageColor|\.name\b/);
    expect(readFileSync("src/ui/characters/characters.css", "utf8")).toContain('.cl-plate-secret{background:#000 url("./images/secret-card.webp")');
  });
  it("作成者以外には、anonymous のキャラの中身（立ち絵や色を含む）を送らない", () => {
    const protocol = readFileSync("src/worker/room-protocol.ts", "utf8");
    expect(protocol).toContain('if(c.secretPresentation==="anonymous")return {id:c.id,secret:true,displayName:"？？？"};');
  });
});
