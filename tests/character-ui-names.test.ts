import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// 画面の名前は「キャラクター管理画面」（夏目さんの指定 2026-12-15。以前は「キャラ庫」）。
const files = ["src/ui/characters/characters.html", "src/ui/characters/list.ts", "src/ui/characters/editor.ts", "src/ui/images/images.html"];

describe("画面の名前", () => {
  it("画面に出る文字に「キャラ庫」が残っていない", () => {
    for (const f of files) expect(readFileSync(f, "utf8"), f).not.toContain("キャラ庫");
  });
  it("タイトル・見出し・戻るボタン・画像ライブラリからのリンクが「キャラクター管理画面」", () => {
    const html = readFileSync("src/ui/characters/characters.html", "utf8");
    expect(html).toContain("<title>キャラクター管理画面</title>");
    // ログイン画面の見出しは一覧と同じ形（夏目さんの指定 2026-12-19）
    expect(html).toContain('<p class="ce-kicker">キャラクター管理画面</p><h1 class="ce-title ce-title-en" lang="en">CHARACTER LIBRARY</h1>');
    expect(readFileSync("src/ui/characters/list.ts", "utf8")).toContain('textContent: "キャラクター管理画面"');
    const editor = readFileSync("src/ui/characters/editor.ts", "utf8");
    expect(editor).toContain('"← キャラクター管理画面"');
    expect(editor).toContain('"キャラクター管理画面へ戻る"');
    expect(readFileSync("src/ui/images/images.html", "utf8")).toContain(">キャラクター管理画面へ<");
  });
  it("上の帯は盤面へのリンクと画像ライブラリ、退出は小さいボタン（盤面の帯にそろえる。夏目さんの指定 2026-12-19）", () => {
    const html = readFileSync("src/ui/characters/characters.html", "utf8");
    expect(html).toContain('<a href="board.html">盤面</a>');
    expect(html).toContain('<button type="button" id="logout" class="ce-small">退出</button>');
  });
});
