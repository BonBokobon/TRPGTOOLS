import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// 画面の名前は「キャラクター管理画面」（夏目さんの指定 2026-12-15。以前は「キャラ庫」）。
const files = ["src/ui/characters/characters.html", "src/ui/characters/list.ts", "src/ui/characters/editor.ts", "src/ui/images/images.html"];
// 盤面の手動反映の画面（ボタン・確認ダイアログ・差分の項目名）。「修整値」も「補正値」に統一済み（夏目さんの指定）。
const boardFiles = ["src/ui/board/sync-dialog.ts", "src/ui/board/manual-sync.ts"];
/** 注記（// や /* の行、HTML のコメント）を除いた、画面に出うる文字だけ。 */
const visible = (f: string) => readFileSync(f, "utf8").split("\n")
  .filter((line) => !/^\s*(\/\/|\*|\/\*|<!--)/.test(line)).join("\n");

describe("画面の名前", () => {
  it("画面に出る文字に「キャラ庫」が残っていない", () => {
    for (const f of files) expect(readFileSync(f, "utf8"), f).not.toContain("キャラ庫");
  });
  it("盤面の手動反映の画面にも「キャラ庫」「修整値」が残っていない", () => {
    for (const f of [...boardFiles, "src/ui/board/board.ts", "src/ui/board/board.html"]) {
      expect(visible(f), f).not.toContain("キャラ庫");
      expect(visible(f), f).not.toContain("修整値");
    }
    expect(readFileSync("src/ui/board/board.ts", "utf8")).toContain('button("キャラクター管理画面へ反映…"');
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
    // 画像ライブラリの上の帯は、盤面の帯と同じ「キャラクター管理画面」（夏目さんの指定 2026-12-24）。
    expect(readFileSync("src/ui/images/images.html", "utf8")).toContain(">キャラクター管理画面</a>");
  });
  it("3つの画面の帯は、TOPへのロゴと、画像ライブラリ・ログアウトの入った自分の名前のメニュー（夏目 2027-01-02）", () => {
    expect(readFileSync("src/ui/characters/characters.html", "utf8")).toContain('<a href="board.html" data-menu="">盤面</a>');
    for (const file of ["src/ui/characters/characters.html", "src/ui/images/images.html", "src/ui/board/board.html"]) {
      const html = readFileSync(file, "utf8");
      expect(html.match(/class="ce-logo"[^>]* href="\.\.\/index\.html"/g), file).toHaveLength(2); // 入室画面と帯
      const menu = html.slice(html.indexOf('id="menu-list"'), html.indexOf("</nav>", html.indexOf('id="menu-list"')));
      expect(menu, file).toMatch(/<a href="images\.html"[^>]*>画像ライブラリ<\/a>/);
      expect(menu, file).toContain('<button type="button" id="logout">ログアウト</button>');
    }
  });
});
