// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setupMenu } from "../src/ui/menu";

// 上の帯のメニュー（夏目 2027-01-02）。
const $ = <T extends HTMLElement = HTMLButtonElement>(id: string) => document.getElementById(id) as unknown as T;
const copies = () => Array.from($("menu-copies").children).map((x) => x.textContent);

function mount(file: string) {
  const html = readFileSync(file, "utf8");
  document.body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.indexOf("<script type=\"module\""));
  $("app").hidden = false;
  setupMenu();
}

describe("盤面のメニュー", () => {
  beforeEach(() => mount("src/ui/board/board.html"));

  it("開くたびに、帯のリンクとボタンを同じ順で写す。出ていないものは写さない", () => {
    expect($("menu-list").hidden).toBe(true);
    $("menu-open").click();
    expect($("menu-open").getAttribute("aria-expanded")).toBe("true");
    expect(copies()).toEqual(["TOPページ", "変数", "キャラクター管理画面"]);
    $("menu-open").click();
    expect($("menu-list").hidden).toBe(true);
    $("invite-open").hidden = false;
    $("menu-open").click();
    expect(copies()).toEqual(["TOPページ", "変数", "キャラクター管理画面", "PLを招待"]);
  });
  it("写したボタンは元のボタンを押し、押せない状態も元に合わせる", () => {
    const pressed = vi.fn();
    $("room-variables").onclick = pressed;
    $("menu-open").click();
    ($("menu-copies").children[1] as HTMLButtonElement).click();
    expect(pressed).toHaveBeenCalledTimes(1);
    expect($("menu-list").hidden).toBe(true);
    $("room-variables").disabled = true;
    $("menu-open").click();
    expect(($("menu-copies").children[1] as HTMLButtonElement).disabled).toBe(true);
  });
  it("Esc と外を押したときに閉じる", () => {
    $("menu-open").click();
    $("menu-list").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect($("menu-list").hidden).toBe(true);
    expect(document.activeElement).toBe($("menu-open"));
    $("menu-open").click();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect($("menu-list").hidden).toBe(true);
  });
  it("変数は場面名の隣、ノートは立ち絵のボタンの隣、チャットの上はダイス履歴・成長チェック・ログ保存だけ", () => {
    expect(document.querySelector(".bd-room")!.nextElementSibling!.id).toBe("room-variables");
    expect($("portraits-toggle").nextElementSibling!.id).toBe("memo-toggle");
    expect(Array.from(document.querySelectorAll(".bd-chat-tools button")).map((b) => b.textContent)).toEqual(["ダイス履歴", "成長チェック", "ログ保存"]);
    expect($("dice-check").textContent).toBe("結果を確認");
  });
});

it("TOPは、盤面・キャラクター管理画面・画像ライブラリを、だれのものかで分けて並べる（夏目 2027-01-02）", () => {
  const html = readFileSync("index.html", "utf8");
  const go = html.slice(html.indexOf('<div class="go">'));
  expect([...go.matchAll(/<h3>([^<]+)<\/h3><a[^>]*href="([^"]+)"/g)].map((m) => [m[1], m[2]])).toEqual([
    ["部屋ごと", "images/board.html"], ["みんなで共通", "images/characters.html"], ["自分だけ", "images/images.html"]]);
});

describe("スマホの表示崩れ（夏目 2027-01-02）", () => {
  const css = (f: string) => readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  it("ダイアログの高さの上限は、今見えている高さで決める", () => {
    expect(css("src/ui/characters/characters.css")).toMatch(/\.ce-dialog\{[^}]*max-height:calc\(100dvh - 24px\)/);
    for (const f of ["src/ui/board/board.css", "src/ui/characters/characters.css"]) expect(css(f).match(/[\d.]+vh/g) ?? [], f).toEqual(f.includes("characters") ? ["100vh"] : []);
  });
  it("お知らせは発言欄の今の高さの上に出す", () => {
    expect(css("src/ui/board/board.css")).toContain(".bd-notice{top:auto;bottom:calc(var(--bd-composer-h,200px) + 8px)}");
  });
  it("マニュアルの帯は、版の数字だけを分けて書く（スマホで省く）", () => {
    for (const f of ["index.html", "manual/index.html", "manual/pl/chat.html"]) expect(readFileSync(f, "utf8"), f).toContain('<span class="en">Cheese Nan<span class="ver"> Ver4.0.0β</span></span>');
  });
});
