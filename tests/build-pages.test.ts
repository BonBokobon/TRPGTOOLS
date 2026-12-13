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
    const html = readFileSync("dist/images/images.html", "utf8");
    for (const [, reference] of html.matchAll(/(?:src|href)="([^"#]+)"/g)) {
      expect(existsSync(`dist/images/${reference}`), reference).toBe(true);
    }
    const wasm = readdirSync("dist/images").filter((name) => name.endsWith(".wasm"));
    expect(wasm).toHaveLength(1);
    expect(readFileSync("dist/images/optimize.worker.js", "utf8")).toContain(wasm[0]);
    // 画面側のバンドルには WASM を読み込むコードを入れない。
    expect(readFileSync("dist/images/main.js", "utf8")).not.toMatch(/\.wasm|oxipng_bg/);
  });
});
