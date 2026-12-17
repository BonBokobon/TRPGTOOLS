import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("閲覧画面のスマホ表示（基本情報を2列の表に）", () => {
  const css = readFileSync(new URL("../src/ui/characters/characters.css", import.meta.url), "utf8");
  const block = css.slice(css.indexOf("/* スマホの閲覧画面では「基本情報」"));
  it("スマホ幅でだけ、最初の区画を項目名と値の2列・罫線つきにする", () => {
    expect(block).toMatch(/^[^\n]*\n@media \(max-width:640px\)\{/);
    expect(block).toContain(".ce-viewer-sections>.ce-viewer-section:first-child dl{grid-template-columns:minmax(5.5em,max-content) minmax(0,1fr);gap:0;border:1px solid var(--ce-line)}");
    expect(block).toContain(".ce-viewer-sections>.ce-viewer-section:first-child dt{border-right:1px solid var(--ce-line);background:var(--ce-soft)}");
  });
});

describe("編集画面の基本タブ（職業〜肌の色は2列）", () => {
  const css = readFileSync(new URL("../src/ui/characters/characters.css", import.meta.url), "utf8");
  const editor = readFileSync(new URL("../src/ui/characters/editor.ts", import.meta.url), "utf8");
  it("職業から肌の色までを囲み、PC でもスマホでも職業〜肌の色だけを2列にする", () => {
    const pair = editor.slice(editor.indexOf('h("div", { className: "ce-basic-pair" }'), editor.indexOf("imageColorField(),"));
    const labels = [...pair.matchAll(/field\("([^"]+)"/g)].map((m) => m[1]);
    expect(labels).toEqual(["職業", "状態", "性別", "年齢", "身長", "体重", "出身", "誕生日", "髪の色", "瞳の色", "肌の色"]);
    expect(css).toContain(".ce-basic-pair{grid-column:1/-1;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 14px}");
    expect(css).not.toContain(".ce-basic-top>.ce-grid{grid-template-columns:repeat(2");
    // ほかの欄で使う .ce-pair（現在値／最大値の組）に上書きされないよう、専用の名前にする。
    expect(editor).not.toContain('h("div", { className: "ce-pair" },\n          field("職業"');
  });
});

describe("閲覧画面で派生値を能力値の右に（夏目さんの指定 2026-12-17）", () => {
  const css = readFileSync(new URL("../src/ui/characters/characters.css", import.meta.url), "utf8");
  const editor = readFileSync(new URL("../src/ui/characters/editor.ts", import.meta.url), "utf8");
  it("能力値と派生値が続くときは、ひとつの囲みで2列に並べる", () => {
    expect(editor).toContain('section.title === "能力値" && next?.title === "派生値"');
    expect(editor).toContain('h("div", { className: "ce-viewer-duo" }, sectionEl(section), sectionEl(next))');
    expect(css).toContain(".ce-viewer-duo{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 20px;align-items:start}");
  });
});
