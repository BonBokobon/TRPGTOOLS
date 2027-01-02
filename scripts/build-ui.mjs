// 画像ライブラリ・キャラ庫・盤面・部屋一覧のUIと、TOPページのログイン（top.js）のビルド。出力の dist-ui/ は build-pages.mjs が dist/images/ へコピーする。
// 画面は同じフォルダに置き（ログインも共有）、画像の最適化 Worker と WASM を共有する。
import { build } from "esbuild";
import { cp, rm } from "node:fs/promises";

const output = new URL("../dist-ui/", import.meta.url);
await rm(output, { recursive: true, force: true });
await build({
  entryPoints: ["src/ui/images/main.ts", "src/ui/images/optimize.worker.ts", "src/ui/images/gifsicle.worker.ts", "src/ui/characters/characters.ts", "src/ui/board/board.ts", "src/ui/rooms/rooms.ts", "src/ui/top.ts"],
  bundle: true, format: "esm", target: "es2022", minify: true,
  // 入室フォームの「APIのURL」に最初に入れておく値（src/ui/login-api.ts）。ビルドのときに TRPGTOOLS_API_URL があれば使い、なければ空。
  define: { __GOOGLE_CLIENT_ID__: JSON.stringify(process.env.GOOGLE_CLIENT_ID ?? ""), __TRPGTOOLS_API_URL__: JSON.stringify(process.env.TRPGTOOLS_API_URL ?? "") },
  outdir: "dist-ui", entryNames: "[name]", loader: { ".wasm": "file", ".woff2": "file", ".webp": "file", ".mp3": "file", ".svg": "dataurl", ".png": "file" }, logLevel: "info",
});
await cp(new URL("../src/ui/images/images.html", import.meta.url), new URL("images.html", output));
await cp(new URL("../src/ui/characters/characters.html", import.meta.url), new URL("characters.html", output));
await cp(new URL("../src/ui/board/board.html", import.meta.url), new URL("board.html", output));
await cp(new URL("../src/ui/rooms/rooms.html", import.meta.url), new URL("rooms.html", output));

// Copy the upstream JS and WASM pairs verbatim. Only the dedicated classic
// worker imports the Gifsicle script. The main optimizer loads jpegtran as ESM.
for (const name of ["gifsicle.js", "gifsicle.wasm"]) {
  await cp(new URL("../node_modules/gifsicle-wasm/dist/" + name, import.meta.url), new URL(name, output));
}
for (const name of ["jpegtran-static.js", "jpegtran-static.wasm"]) {
  await cp(new URL("../vendor/jpegtran/" + name, import.meta.url), new URL(name, output));
}
await cp(new URL("../vendor/licenses/", import.meta.url), new URL("licenses/", output), { recursive: true });
for (const name of ["LICENSE.md", "README.ijg"]) {
  await cp(new URL("../vendor/jpegtran/" + name, import.meta.url), new URL("licenses/" + name + ".txt", output));
}
