import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync("src/ui/board/board.css", "utf8");
const html = readFileSync("src/ui/board/board.html", "utf8");

it("スマホのズームは盤面の上端から64pxに留め、284pxより低い盤面でだけスライダーを縮める（2027-01-01 閑決定）", () => {
  const sp = css.slice(css.indexOf("  .bd-header{flex-wrap:nowrap"));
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

it("数の欄は入っている桁数に合わせて広がり、縮まない（Issue #65）", () => {
  expect(css).toContain(".bd-num{--bd-num-w:calc(var(--bd-num-len,0)*1ch + 24px);width:max(4.5em,var(--bd-num-w));flex:none;text-align:center}");
  expect(css).toContain(".bd-max-row .bd-num{width:max(6.5em,var(--bd-num-w))}");
  // 欄を作るとき（3か所）・打ったとき（3か所）・± を押したとき（1か所）のどれでも幅を合わせる。
  expect(readFileSync("src/ui/board/board.ts", "utf8").match(/fitNumber\(input\);/g)).toHaveLength(7);
});
it("背の低いスマホでは、発言欄を開いている間だけチャットの道具を畳み、「ダイスコマンド」をつまみの行へ移す", () => {
  const low = css.slice(css.indexOf("@media (max-width:760px) and (max-height:430px){"));
  expect(low).toContain("body:not(.bd-composer-closed):not(.bd-spectator) .bd-chat-head{display:none}");
  expect(low).toContain(".bd-composer > .bd-dice-examples-link{grid-area:1/1;align-self:center;justify-self:end}");
});
it("PCでチャットをしまっている間は、画面の外のタブへ画面ごと横に送られない", () => {
  // 位置は実ブラウザでしか出ないので、指定だけを守る。開いている間は、背の低い画面で発言欄まで送れるように hidden のまま。
  const fold = css.slice(css.indexOf(".bd-chat-fold{display:none}"), css.indexOf("body.bd-chat-closed .bd-chat-fold-arrow"));
  expect(fold).toContain("@media (min-width:761px){");
  expect(fold).toContain("body.bd-chat-closed .bd-app{overflow:clip}");
  expect(css.match(/overflow:clip/g)).toHaveLength(1);
});
