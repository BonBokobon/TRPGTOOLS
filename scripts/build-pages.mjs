import { cp, mkdir, rm } from "node:fs/promises";

const output = new URL("../dist/", import.meta.url);
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await cp(new URL("../index.html", import.meta.url), new URL("index.html", output));
await cp(new URL("../qa.html", import.meta.url), new URL("qa.html", output));
// 画像ライブラリUIとキャラ庫UI（images/characters.html）。先に build:ui で dist-ui/ を作っておく（npm run build:pages がまとめて実行する）。
await cp(new URL("../dist-ui/", import.meta.url), new URL("images/", output), { recursive: true });
console.log("Pages output prepared in dist/ (index.html, qa.html and images/ with images.html, characters.html and board.html).");
