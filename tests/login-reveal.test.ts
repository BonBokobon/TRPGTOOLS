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
    expect(toggle.getAttribute("aria-label")).toBe("招待コードを隠す");
    input.form!.dispatchEvent(new Event("submit"));
    expect(input.type).toBe("password");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
  });
  it("3つの入室画面は同じ形の見出し・招待コードの言葉・強調の入室ボタン", () => {
    const pages: [string, string, string][] = [
      ["src/ui/board/board.html", "盤面", "PLAY ROOM"],
      ["src/ui/characters/characters.html", "キャラクター管理画面", "CHARACTER LIBRARY"],
      ["src/ui/images/images.html", "画像ライブラリ", "IMAGE LIBRARY"],
    ];
    for (const [file, kicker, title] of pages) {
      const html = readFileSync(file, "utf8");
      expect(html, file).toContain(`<p class="ce-kicker">${kicker}</p><h1 class="ce-title ce-title-en" lang="en">${title}</h1>`);
      expect(html, file).toContain('<label for="token">招待コード</label>');
      expect(html, file).not.toContain("招待トークン");
      expect(html, file).toContain('class="ce-small login-reveal"');
      expect(html, file).toContain('<button id="enter" class="ce-primary">入室</button>');
    }
  });
});
