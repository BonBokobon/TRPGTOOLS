import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("閲覧画面のスマホ表示（基本情報を2列の表に）", () => {
  const css = readFileSync(new URL("../src/ui/characters/characters.css", import.meta.url), "utf8");
  const block = css.slice(css.indexOf("/* スマホの閲覧画面では「基本情報」"));
  it("スマホ幅でだけ、基本情報の区画を項目名と値の2列・罫線つきにする", () => {
    expect(block).toMatch(/^[^\n]*\n@media \(max-width:640px\)\{/);
    expect(block).toContain(".ce-viewer-basic dl{grid-template-columns:minmax(5.5em,max-content) minmax(0,1fr);gap:0;border:1px solid var(--ce-line)}");
    expect(block).toContain(".ce-viewer-basic dt{border-right:1px solid var(--ce-line);background:var(--ce-soft)}");
  });
});

describe("閲覧画面の PC 表示（派生値まで3列で立ち絵の右に）", () => {
  const css = readFileSync(new URL("../src/ui/characters/characters.css", import.meta.url), "utf8");
  const editor = readFileSync(new URL("../src/ui/characters/editor.ts", import.meta.url), "utf8");
  it("基本情報・能力値・派生値を右の3列にし、残りは幅いっぱいに出す", async () => {
    const { VIEWER_TOP_SECTIONS } = await import("../src/ui/characters/viewer");
    expect(VIEWER_TOP_SECTIONS).toEqual(["基本情報", "能力値", "派生値"]);
    expect(css).toContain("@media (min-width:900px){.ce-viewer-top{grid-template-columns:repeat(3,minmax(0,1fr));gap:12px 20px}}");
    expect(css).toContain(".ce-viewer-rest{grid-column:1/-1}");
    expect(editor).toContain('"ce-viewer-sections ce-viewer-top"');
    expect(editor).toContain('"ce-viewer-section ce-viewer-basic"');
  });
});

describe("編集画面の基本タブ（職業〜肌の色はスマホで2列）", () => {
  const css = readFileSync(new URL("../src/ui/characters/characters.css", import.meta.url), "utf8");
  const editor = readFileSync(new URL("../src/ui/characters/editor.ts", import.meta.url), "utf8");
  it("職業から肌の色までを囲み、PC では並びを変えず、スマホでだけ2列にする", () => {
    const pair = editor.slice(editor.indexOf('h("div", { className: "ce-pair" }'), editor.indexOf("imageColorField(),"));
    const labels = [...pair.matchAll(/field\("([^"]+)"/g)].map((m) => m[1]);
    expect(labels).toEqual(["職業", "状態", "年齢", "性別", "身長", "体重", "出身", "誕生日", "髪の色", "瞳の色", "肌の色"]);
    expect(css).toContain(".ce-pair{display:contents}");
    expect(css).toContain("@media (max-width:640px){.ce-pair{grid-column:1/-1;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 12px}}");
  });
});
