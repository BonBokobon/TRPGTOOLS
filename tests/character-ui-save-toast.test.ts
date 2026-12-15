import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// 保存に成功したら「保存しました」の吹き出しを出す（夏目さんの指定 2026-12-15）。
describe("保存成功の吹き出し", () => {
  it("保存の成功時だけ「保存しました」の吹き出しを出す", () => {
    const src = readFileSync("src/ui/characters/editor.ts", "utf8");
    const ok = src.indexOf("setStatus(`保存しました。");
    const toast = src.indexOf('showToast(h("span", { className: "ce-toast-text", textContent: "保存しました" }))');
    const failure = src.indexOf("} catch (error) {", ok);
    expect(ok).toBeGreaterThan(0);
    expect(toast).toBeGreaterThan(ok);
    expect(toast).toBeLessThan(failure);
  });
});

// 前の版で手入力したダメージボーナスに「自動の値に戻す」ボタンは置かない（夏目さんの指定 2026-12-15）。
describe("ダメージボーナスの前の版の値", () => {
  it("「自動の値に戻す」ボタンがない", () => {
    expect(readFileSync("src/ui/characters/editor.ts", "utf8")).not.toContain('button("自動の値に戻す"');
  });
});
