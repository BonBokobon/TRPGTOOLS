import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const build = () => execFileSync("npm", ["run", "build:pages"], { stdio: "pipe" });

describe("Pages build", () => {
  it("adds the image UI under dist/images/ and keeps the existing pages", { timeout: 60_000 }, () => {
    build();
    writeFileSync("dist/images/stale.txt", "old");
    build();
    expect(existsSync("dist/images/stale.txt")).toBe(false);
    for (const page of ["index.html", "qa.html"]) {
      expect(readFileSync(`dist/${page}`)).toEqual(readFileSync(page));
    }
    // トップページ（入室の案内）とマニュアル。参照するファイルがそろい、招待リンクは盤面へ送ること（夏目 12-28）。
    const top = readFileSync("dist/index.html", "utf8");
    expect(top).toContain('location.replace("images/board.html"');
    expect(top).toContain("Cheese Nan Ver4.0");
    for (const page of ["index.html", "manual/index.html", "manual/setup/enter.html", "manual/setup/pl-start.html", "manual/setup/kp-start.html", "manual/setup/screen.html", "manual/setup/display-name.html", "manual/pl/dice-commands.html", "manual/pl/character-create.html", "manual/pl/iachara.html", "manual/pl/ccfolia-copy.html", "manual/pl/bring.html", "manual/pl/status.html", "manual/pl/chat.html", "manual/pl/palette.html", "manual/pl/notes.html", "manual/pl/log-save.html"]) {
      const html = readFileSync(`dist/${page}`, "utf8");
      const dir = page.includes("/") ? page.slice(0, page.lastIndexOf("/") + 1) : "";
      for (const [, reference] of html.matchAll(/(?:src|href)="([^"#]+)"/g)) {
        if (/^https?:/.test(reference)) continue;
        expect(existsSync(new URL(reference, `file:///x/dist/${dir}`).pathname.replace("/x/", "")), `${page}: ${reference}`).toBe(true);
      }
    }
    for (const [, font] of readFileSync("dist/manual/assets/manual.css", "utf8").matchAll(/url\(([^)]+\.woff2)\)/g)) {
      expect(existsSync(`dist/manual/assets/${font}`), font).toBe(true);
    }
    // 画像ライブラリとキャラ庫の画面が参照するファイルがそろっていること。
    for (const page of ["images.html", "characters.html", "board.html"]) {
      const html = readFileSync(`dist/images/${page}`, "utf8");
      for (const [, reference] of html.matchAll(/(?:src|href)="([^"#]+)"/g)) {
        expect(existsSync(`dist/images/${reference}`), `${page}: ${reference}`).toBe(true);
      }
    }
    const wasm = readdirSync("dist/images").filter((name) => name.endsWith(".wasm"));
    expect(wasm).toHaveLength(1);
    expect(readFileSync("dist/images/optimize.worker.js", "utf8")).toContain(wasm[0]);
    // キャラ庫の英字フォント（Blanka）はページに埋め込み、CSS から読める場所に置く。
    const fonts = readdirSync("dist/images").filter((name) => name.endsWith(".woff2"));
    expect(fonts).toHaveLength(1);
    expect(readFileSync("dist/images/characters.css", "utf8")).toContain(fonts[0]);
    // 盤面の CSS が参照する画像（？？？のカード）もそろっていること。
    for (const [, asset] of readFileSync("dist/images/board.css", "utf8").matchAll(/url\(["']?\.?\/?([^"')]+\.webp)/g)) {
      expect(existsSync(`dist/images/${asset}`), asset).toBe(true);
    }
    // 画面側のバンドルには WASM を読み込むコードを入れない。
    for (const bundle of ["main.js", "characters.js", "board.js"]) {
      expect(readFileSync(`dist/images/${bundle}`, "utf8"), bundle).not.toMatch(/\.wasm|oxipng_bg/);
    }
  });
});
