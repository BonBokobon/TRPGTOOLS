// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error 型は入れていない
import { JSDOM } from "jsdom";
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
    expect(copies()).toEqual(["TOPページ", "変数", "部屋一覧", "キャラクター管理画面"]);
    $("menu-open").click();
    expect($("menu-list").hidden).toBe(true);
    $("invite-open").hidden = false;
    $("menu-open").click();
    expect(copies()).toEqual(["TOPページ", "変数", "部屋一覧", "キャラクター管理画面", "PLを招待"]);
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
  it("ログを広げる: 見出しは見せず、送り先はつまみの行。ダイスコマンドは発言欄のいちばん下のまま", () => {
    const c = css("src/ui/board/board.css");
    expect(c).toContain(".bd-composer > .bd-composer-fold{grid-area:1/1}");
    expect(c).toMatch(/\.bd-composer-target:not\(\[data-note=true\]\)\{grid-area:1\/1;/);
    const html = readFileSync("src/ui/board/board.html", "utf8"), form = html.slice(html.indexOf('<form id="composer"'), html.indexOf("</form>", html.indexOf('<form id="composer"')));
    expect(form.trimEnd().endsWith(">ダイスコマンド</button>")).toBe(true);
  });
  it("ダイアログや目次を開いている間は、後ろのページを止める", () => {
    for (const f of ["index.html", "src/ui/characters/characters.css"]) expect(css(f), f).toContain("html:has(dialog[open]){overflow:hidden}");
    expect(css("manual/assets/manual.css")).toMatch(/\.side\{position:fixed;[^}]*height:calc\(100dvh - 64px\);[^}]*overscroll-behavior:contain/);
    expect(css("manual/assets/manual.css")).toContain("html:has(body.menu-open){overflow:hidden}");
  });
  it("マニュアルの目次は、開いている間だけ外をなぞる動きを止め、中は動かせる。選ぶと閉じる", () => {
    const w = new JSDOM(readFileSync("manual/pl/chat.html", "utf8").replace(/<script src[^>]*><\/script>/, ""), { runScripts: "outside-only" }).window;
    const doc = w.document, side = doc.getElementById("side")!;
    w.eval(readFileSync("manual/assets/nav.js", "utf8"));
    let fixed = true, tall = true;
    w.getComputedStyle = (() => ({ position: fixed ? "fixed" : "sticky" })) as never;
    Object.defineProperty(side, "scrollHeight", { get: () => tall ? 2000 : 100 });
    Object.defineProperty(side, "clientHeight", { get: () => 500 });
    const stopped = (target: Element, fingers = 1) => {
      const e = new w.Event("touchmove", { bubbles: true, cancelable: true });
      Object.assign(e, { touches: { length: fingers } });
      target.dispatchEvent(e);
      return e.defaultPrevented;
    };
    const main = doc.querySelector("main")!, link = side.querySelector("a")!;
    expect(stopped(main)).toBe(false);
    doc.getElementById("menu")!.click();
    expect([stopped(main), stopped(link), stopped(main, 2)]).toEqual([true, false, false]);
    tall = false; expect(stopped(link)).toBe(true);
    fixed = false; expect(stopped(main)).toBe(false); // PC では目次がいつも出ているので、止めない
    fixed = true;
    side.addEventListener("click", (e: Event) => e.preventDefault());
    link.click();
    expect(doc.body.classList.contains("menu-open")).toBe(false);
    expect(stopped(main)).toBe(false);
  });
  it("マニュアルの帯は、版の数字だけを分けて書く（スマホで省く）", () => {
    for (const f of ["index.html", "manual/index.html", "manual/pl/chat.html"]) expect(readFileSync(f, "utf8"), f).toContain('<span class="en">Cheese Nan<span class="ver"> Ver4.0.0β</span></span>');
  });
});
