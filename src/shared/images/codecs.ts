import init, { optimise } from "@jsquash/oxipng/codec/pkg/squoosh_oxipng.js";
// @ts-expect-error esbuild emits a file URL for the WASM asset.
import wasmUrl from "@jsquash/oxipng/codec/pkg/squoosh_oxipng_bg.wasm";
import type { Bytes } from "./binary";

// The high-level jSquash wrapper caches even a rejected initialization promise.
// The single-threaded binding caches only a successfully instantiated module.
export async function oxipng(input: Bytes) {
  await init(wasmUrl);
  return optimise(input, 6, false, true);
}

interface Jpegtran {
  FS: { writeFile(path: string, bytes: Bytes): void; readFile(path: string): Bytes };
  callMain(args: string[]): number;
}

export async function jpegtran(input: Bytes) {
  const url = new URL("./jpegtran-static.js", import.meta.url);
  const create: () => Promise<Jpegtran> = (await import(/* @vite-ignore */ url.href)).default;
  const module = await create();
  module.FS.writeFile("/in.jpg", input);
  if (module.callMain(["-copy", "all", "-outfile", "/out.jpg", "/in.jpg"]) !== 0) {
    throw new Error("jpegtran failed");
  }
  return module.FS.readFile("/out.jpg");
}
