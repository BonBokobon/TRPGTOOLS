import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("閲覧画面のスマホ表示（基本情報を2列の表に）", () => {
  const css = readFileSync(new URL("../src/ui/characters/characters.css", import.meta.url), "utf8");
  const block = css.slice(css.indexOf("/* スマホの閲覧画面では「基本情報」"));
  it("スマホ幅でだけ、基本情報の区画を項目名と値の2列・罫線つきにする", () => {
    expect(block).toMatch(/^[^\n]*\n@media \(max-width:640px\)\{/);
    expect(block).toContain(".ce-viewer-basic .ce-viewer-section dl{grid-template-columns:minmax(5.5em,max-content) minmax(0,1fr);gap:0;border:1px solid var(--ce-line)}");
    expect(block).toContain(".ce-viewer-basic .ce-viewer-section dt{border-right:1px solid var(--ce-line);background:var(--ce-soft)}");
  });
});

describe("編集画面の基本タブ（職業〜肌の色は2列）", () => {
  const css = readFileSync(new URL("../src/ui/characters/characters.css", import.meta.url), "utf8");
  const editor = readFileSync(new URL("../src/ui/characters/editor.ts", import.meta.url), "utf8");
  it("職業から肌の色までを囲み、PC でもスマホでも職業〜肌の色だけを2列にする", () => {
    const pair = editor.slice(editor.indexOf('h("div", { className: "ce-pair" }'), editor.indexOf("imageColorField(),"));
    const labels = [...pair.matchAll(/field\("([^"]+)"/g)].map((m) => m[1]);
    expect(labels).toEqual(["職業", "状態", "年齢", "性別", "身長", "体重", "出身", "誕生日", "髪の色", "瞳の色", "肌の色"]);
    expect(css).toContain(".ce-pair{grid-column:1/-1;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 14px}");
    expect(css).not.toContain(".ce-basic-top>.ce-grid{grid-template-columns:repeat(2");
  });
});

describe("閲覧画面で基本情報を立ち絵の右に（夏目さんの指定 2026-12-17）", () => {
  const css = readFileSync(new URL("../src/ui/characters/characters.css", import.meta.url), "utf8");
  const editor = readFileSync(new URL("../src/ui/characters/editor.ts", import.meta.url), "utf8");
  it("基本情報だけを別の囲みにし、スマホでも立ち絵の右に置いて残りは下へ出す", () => {
    expect(editor).toContain('"ce-viewer-sections ce-viewer-basic"');
    expect(editor).toContain('"ce-viewer-sections ce-viewer-rest"');
    expect(css).toContain('.ce-viewer-sheet{grid-template-areas:"portrait basic" "portrait rest";grid-template-rows:auto 1fr}');
    expect(css).toContain('grid-template-areas:"portrait basic" "rest rest"');
  });
});
