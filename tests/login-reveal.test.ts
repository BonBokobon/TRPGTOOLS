// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { setupReveal } from "../src/ui/login-api";

describe("入室画面（見直し7、夏目 12-28）", () => {
  it("招待コードは目のマークで見せる・隠すを切り替え、入室を押すと隠す", () => {
    document.body.innerHTML = '<form><input id="token" type="password"><button type="button" class="login-reveal"></button><button id="enter">入室</button></form>';
    const input = document.getElementById("token") as HTMLInputElement;
    const toggle = document.querySelector<HTMLButtonElement>(".login-reveal")!;
    setupReveal(input, toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    toggle.click();
    expect(input.type).toBe("text");
    expect(toggle.getAttribute("aria-label")).toBe("入力した内容を隠す");
    input.form!.dispatchEvent(new Event("submit"));
    expect(input.type).toBe("password");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
  });
  it("盤面・キャラクター管理画面・画像ライブラリの入室画面は同じ形の見出し・招待コードの言葉・強調の入室ボタン", () => {
    const pages: [string, string, string][] = [
      ["src/ui/board/board.html", "盤面", "PLAY ROOM"],
      ["src/ui/characters/characters.html", "キャラクター管理画面", "CHARACTER LIBRARY"],
      ["src/ui/images/images.html", "画像ライブラリ", "IMAGE LIBRARY"],
    ];
    for (const [file, kicker, title] of pages) {
      const html = readFileSync(file, "utf8");
      expect(html, file).toContain(`<p class="ce-kicker">${kicker}</p><h1 class="ce-title ce-title-en" lang="en">${title}</h1>`);
      expect(html, file).toContain('<label for="token">招待コードまたは招待リンク</label>');
      expect(html, file).not.toContain("招待トークン");
      expect(html, file).toContain('class="ce-small login-reveal"');
      expect(html, file).toContain('<button id="enter" class="ce-primary">入室</button>');
    }
  });
});

describe("見直し8・9（夏目 12-28）", () => {
  it("盤面の見せ方は「公開範囲設定」で、選択肢は「全体公開」「作成者のみ」", async () => {
    const { PRESENTATION_LABELS, presentationNotes } = await import("../src/ui/board/values");
    expect(PRESENTATION_LABELS).toEqual({ "name-and-portrait": "全体公開", anonymous: "作成者のみ" });
    const html = readFileSync("src/ui/board/board.html", "utf8");
    expect(html).toContain(" の公開範囲設定</h2>");
    expect(html).not.toContain("（ほかの人には名前も立ち絵も隠す）");
    const notes = presentationNotes({ secretPresentation: "name-and-portrait", libraryVisibility: "everyone" } as never, "anonymous");
    expect(notes).toHaveLength(2);
    expect(notes[0]).toContain("名前・立ち絵・イメージカラー・値");
  });
  it("いあきゃら取り込みの表の見出しは技能タブと同じで、行の注意にかっこの「こちら」を出さない", () => {
    const editor = readFileSync("src/ui/characters/editor.ts", "utf8");
    expect(editor).toContain('["技能", "初期値", "職業", "興味", "成長", "その他", "合計", "注意"]');
    expect(editor).not.toContain("（こちら ${item.ourBase}）");
  });
});

it("いあきゃら取り込みの注意の列は表のセルのままにし、並べ方は中の箱でする（行の罫線をそろえる）", () => {
  const css = readFileSync("src/ui/characters/characters.css", "utf8");
  const rule = css.match(/\.sk-ia-notes\{[^}]*\}/)![0];
  expect(rule).not.toContain("display:flex");
  expect(css).toMatch(/\.sk-ia-notes-in\{display:flex/);
  expect(readFileSync("src/ui/characters/editor.ts", "utf8")).toContain('h("td", { className: "sk-ia-notes" }, h("div", { className: "sk-ia-notes-in" }');
});

it("公開範囲設定の保存ボタンは「変更を保存」で、今の設定のままなら押せない", () => {
  expect(readFileSync("src/ui/board/board.html", "utf8")).toContain('<button type="button" id="presentation-ok" class="ce-primary" disabled>変更を保存</button>');
  const ts = readFileSync("src/ui/board/board.ts", "utf8");
  expect(ts).toContain('ok.textContent = switching!.sending ? "保存しています…" : "変更を保存";');
  expect(ts).toContain("ok.disabled = !notes.length ||");
});

describe("ぼんさんのレビュー #114", () => {
  it("ライセンスのページに bcdice-js のライセンスの全文を載せる", () => {
    const page = readFileSync("manual/info/license.html", "utf8").replace(/&quot;/g, '"');
    for (const line of readFileSync("node_modules/bcdice/LICENSE", "utf8").split("\n").map((l) => l.trim()).filter(Boolean)) {
      expect(page).toContain(line);
    }
  });
  it("マニュアルのルーム変数は、KPだけが登録できる今の形で書く", () => {
    const page = readFileSync("manual/pl/dice-commands.html", "utf8");
    expect(page).toContain("登録できるのはKPだけです");
    expect(page).not.toContain("ルーム変数（実装予定）");
  });
});

describe("ライセンスのページの Blanka（夏目 12-28: クレジットだけ）", () => {
  it("Blanka はクレジットだけを載せる", () => {
    const page = readFileSync("manual/info/license.html", "utf8");
    expect(page).toContain("Blanka — Emmeran Richard / Troisième Type");
    expect(page).not.toContain("Pedro");
  });
});

describe("チャットのタブの呼び名（夏目 12-28: 全部「参加者」）", () => {
  it("画面とマニュアルのタブの説明は「参加者」にそろえる", () => {
    for (const file of ["manual/kp/chat-tabs.html", "manual/pl/chat.html", "src/ui/board/board.html"]) {
      const text = readFileSync(file, "utf8").replace(/<!--[\s\S]*?-->/g, "");
      expect(text, file).not.toMatch(/見られる人|見える人/);
    }
  });
  it("タブのダイアログは参加者の下に説明を出さず、消すときの注意はボタンの上に1文で出す", () => {
    const html = readFileSync("src/ui/board/board.html", "utf8");
    const dialog = html.slice(html.indexOf('<dialog id="chat-tab-create"'), html.indexOf("</dialog>", html.indexOf('<dialog id="chat-tab-create"')));
    expect(dialog).not.toContain("いつも参加者に入ります");
    expect(dialog).toContain('<p id="chat-tab-delete-note" class="bd-field-error" role="alert" hidden>全ての履歴が削除されます。</p>');
    expect(dialog.indexOf("chat-tab-delete-note")).toBeLessThan(dialog.indexOf("bd-dialog-actions"));
  });
});
