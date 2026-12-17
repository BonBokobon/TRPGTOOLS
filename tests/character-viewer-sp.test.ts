import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("閲覧画面のスマホ表示（基本情報を2列の表に）", () => {
  const css = readFileSync(new URL("../src/ui/characters/characters.css", import.meta.url), "utf8");
  const block = css.slice(css.indexOf("/* スマホの閲覧画面では「基本情報」"));
  it("スマホ幅でだけ、最初の区画を項目名と値の2列・罫線つきにする", () => {
    expect(block).toMatch(/^[^\n]*\n@media \(max-width:640px\)\{/);
    expect(block).toContain(".ce-viewer-section:first-child dl{grid-template-columns:minmax(5.5em,max-content) minmax(0,1fr);gap:0;border:1px solid var(--ce-line)}");
    expect(block).toContain(".ce-viewer-section:first-child dt{border-right:1px solid var(--ce-line);background:var(--ce-soft)}");
  });
});
