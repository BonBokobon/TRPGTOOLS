// 画像ライブラリUIのビルド。出力の dist-ui/ は build-pages.mjs が dist/images/ へコピーする。
import { build } from "esbuild";
import { cp, rm } from "node:fs/promises";

const output = new URL("../dist-ui/", import.meta.url);
await rm(output, { recursive: true, force: true });
await build({
  entryPoints: ["src/ui/images/main.ts", "src/ui/images/optimize.worker.ts"],
  bundle: true, format: "esm", target: "es2022", minify: true,
  outdir: "dist-ui", entryNames: "[name]", loader: { ".wasm": "file" }, logLevel: "info",
});
await cp(new URL("../src/ui/images/images.html", import.meta.url), new URL("images.html", output));
