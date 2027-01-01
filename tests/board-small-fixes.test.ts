import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync("src/ui/board/board.css", "utf8");
const html = readFileSync("src/ui/board/board.html", "utf8");

it("スマホのズームは盤面の上端から64pxに留め、284pxより低い盤面でだけスライダーを縮める（2027-01-01 閑決定）", () => {
  const sp = css.slice(css.indexOf("@media (max-width:760px){\n  .bd-header"));
  expect(sp).toContain(".bd-zoom{top:64px;display:flex;flex-direction:column;align-items:center;max-height:calc(100% - 72px)}");
  expect(sp).toContain(".bd-zoom .bd-zoom-range{flex:0 1 96px;height:auto;min-height:24px}");
  // 中身の高さ: ＋36・－36・100%28・スライダー96＋余白4・すき間4×3 = 212。上64と下8を足すと284。
  expect(36 + 36 + 28 + 96 + 4 + 4 * 3 + 64 + 8).toBe(284);
});
it("タブの名前・表示名の欄は、タブの文字の幅の上限（10em）を受けない", () => {
  expect(html.match(/<label class="bd-form-name">/g)).toHaveLength(2);
  expect(html).not.toContain('<label class="bd-chat-tab-name">');
  expect(css.match(/\.bd-chat-tab-name\{[^}]*\}/g)).toEqual([".bd-chat-tab-name{max-width:10em;overflow:hidden;text-overflow:ellipsis}"]);
});
it("キャラの値の画面の説明は、マニュアルの「ステータスの変更」への1行のリンクにする（夏目 2027-01-01）", () => {
  expect(html).toContain('<a href="../manual/pl/status.html" target="_blank" rel="noopener">ステータスの変更</a>');
  expect(html).not.toContain("ここで変えるのは盤面の値だけです");
  expect(readFileSync("manual/pl/status.html", "utf8")).toContain("盤面から外すと消えます");
});
it("TOPとマニュアルの名前・バージョンをそろえ、目次の使える機能に「実装予定」を残さない（夏目 2027-01-01）", () => {
  const top = readFileSync("index.html", "utf8"), nav = readFileSync("manual/assets/nav.js", "utf8");
  expect(top).toContain("<title>Cheese Nan Ver4.0.0β</title>");
  expect(top).not.toMatch(/Ver\.4|後対応|部屋ID/);
  for (const text of [nav, readFileSync("manual/index.html", "utf8")]) expect(text).not.toContain("TRPGTOOLS");
  for (const [title, href] of [["追加チャットパレット", "manual/pl/palette.html#paste"], ["ルーム変数", "manual/pl/dice-commands.html#variables"]]) {
    expect(nav).toContain(`{ title: "${title}", href: "${href}", part: true }`);
    const [file, id] = href.split("#");
    expect(readFileSync(file, "utf8")).toContain(`id="${id}"`);
  }
});
