import optimise, { init } from "@jsquash/oxipng/optimise";
// Wrangler bundles this static import as a WebAssembly.Module.
// @ts-expect-error The upstream package declaration describes WASM exports, not Wrangler's module import.
import OXIPNG_WASM from "@jsquash/oxipng/codec/pkg/squoosh_oxipng_bg.wasm";

let initialized: Promise<void> | undefined;

export async function optimizePng(input: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  initialized ??= init(OXIPNG_WASM as unknown as WebAssembly.Module).then(() => undefined);
  await initialized;
  const source = input.slice().buffer as ArrayBuffer;
  const result = await optimise(source, { level: 6, interlace: false, optimiseAlpha: true });
  return new Uint8Array(result);
}
