import optimise, { init } from "@jsquash/oxipng/optimise";
import OXIPNG_WASM from "@jsquash/oxipng/codec/pkg/squoosh_oxipng_bg.wasm";

let initialized: Promise<void> | undefined;

export async function optimizePng(input: Uint8Array): Promise<Uint8Array> {
  initialized ??= init(OXIPNG_WASM).then(() => undefined);
  await initialized;
  const source = input.slice().buffer as ArrayBuffer;
  const result = await optimise(source, { level: 6, interlace: false, optimiseAlpha: true });
  return new Uint8Array(result);
}
