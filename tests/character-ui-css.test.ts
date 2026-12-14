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
