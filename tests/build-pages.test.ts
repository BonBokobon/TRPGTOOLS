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
    execFileSync(process.execPath, ["tests/helpers/image-codecs.mjs"], { timeout: 30000, stdio: "pipe" });
    for (const page of ["index.html", "qa.html"]) {
      expect(readFileSync(`dist/${page}`)).toEqual(readFileSync(page));
    }
    // 画像ライブラリとキャラ庫の画面が参照するファイルがそろっていること。
    for (const page of ["images.html", "characters.html", "board.html"]) {
      const html = readFileSync(`dist/images/${page}`, "utf8");
      for (const [, reference] of html.matchAll(/(?:src|href)="([^"#]+)"/g)) {
        expect(existsSync(`dist/images/${reference}`), `${page}: ${reference}`).toBe(true);
      }
    }
    const wasm = readdirSync("dist/images").filter((name) => name.endsWith(".wasm"));
    expect(wasm).toHaveLength(3);
    const worker = readFileSync("dist/images/optimize.worker.js", "utf8");
    expect(worker).toContain(wasm.find(name => name.startsWith("squoosh_oxipng_bg-"))!);
    expect(worker).toContain("jpegtran-static.js");
    expect(worker).not.toMatch(/gifsicle|--lossy|_run_gif/i);
    expect(readFileSync("dist/images/gifsicle.worker.js", "utf8")).toContain("gifsicle.js");
    for (const ext of ["js", "wasm"]) {
      for (const [dir, name] of [["node_modules/gifsicle-wasm/dist", "gifsicle"], ["vendor/jpegtran", "jpegtran-static"]]) {
        expect(readFileSync(`dist/images/${name}.${ext}`).equals(readFileSync(`${dir}/${name}.${ext}`))).toBe(true);
      }
    }
    for (const name of ["oxipng.txt", "gifsicle.txt", "LICENSE.md.txt", "README.ijg.txt"]) {
      expect(existsSync("dist/images/licenses/" + name)).toBe(true);
      expect(readFileSync("dist/index.html", "utf8")).toContain("images/licenses/" + name);
    }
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
      expect(readFileSync(`dist/images/${bundle}`, "utf8"), bundle).not.toMatch(/\.wasm|oxipng_bg|gifsicle\.js|_run_gifsicle|jpegtran-static|WebAssembly\.instantiate/);
    }
  });
});
