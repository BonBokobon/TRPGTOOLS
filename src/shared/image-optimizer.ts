import optimise, { init } from "@jsquash/oxipng/optimise";
import { ImageOptimizationError } from "./image-optimization-error";
// @ts-expect-error The package exposes the WASM binary as a bundler asset.
import OXIPNG_WASM from "@jsquash/oxipng/codec/pkg/squoosh_oxipng_bg.wasm";

export const MAX_STORED_IMAGE_BYTES = 10_000_000;
export const MAX_OPTIMIZATION_INPUT_BYTES = 25 * 1024 * 1024;
export const DEFAULT_OPTIMIZATION_TIMEOUT_MS = 120_000;

export type ImageOptimizationState = "optimizing" | "complete" | "failed";

let initialized: Promise<void> | undefined;

function assertSafePngDimensions(bytes: ArrayBuffer): void {
  if (bytes.byteLength < 24) throw new ImageOptimizationError("INVALID_PNG", "PNG header is incomplete.");
  const view = new DataView(bytes);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (!width || !height || Math.max(width, height) > 8192 || width * height > 40_000_000) {
    throw new ImageOptimizationError("DIMENSIONS_EXCEEDED", "PNG dimensions exceed 8192 px per side or 40 megapixels. Resize the image and retry.");
  }
}

async function optimizeBytes(input: ArrayBuffer): Promise<ArrayBuffer> {
  initialized ??= init(OXIPNG_WASM as unknown as WebAssembly.Module).then(() => undefined);
  await initialized;
  return optimise(input, { level: 6, interlace: false, optimiseAlpha: true });
}

/**
 * Optimize an oversized PNG in the browser before upload.
 * The caller should display the supplied state to the user. If optimization
 * times out or the result remains too large, this function rejects before upload.
 */
export async function optimizePngForUpload(
  file: File,
  onState?: (state: ImageOptimizationState) => void,
  timeoutMs = DEFAULT_OPTIMIZATION_TIMEOUT_MS,
): Promise<File> {
  if (file.type !== "image/png") {
    if (file.size > MAX_STORED_IMAGE_BYTES) throw new ImageOptimizationError("UNSUPPORTED_FORMAT", "Only PNG images can be optimized; resize this image to 10 MB or less.");
    return file;
  }
  if (file.size <= MAX_STORED_IMAGE_BYTES) return file;
  if (file.size > MAX_OPTIMIZATION_INPUT_BYTES) {
    throw new ImageOptimizationError("INPUT_TOO_LARGE", "This PNG exceeds the 25 MB optimization input limit. Resize it to 25 MB or less and retry.");
  }

  onState?.("optimizing");
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  try {
    const input = await file.arrayBuffer();
    assertSafePngDimensions(input);
    const optimized = await Promise.race([
      optimizeBytes(input),
      new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(() => reject(new ImageOptimizationError("OPTIMIZATION_TIMEOUT", "PNG optimization timed out.")), timeoutMs);
      }),
    ]);
    assertSafePngDimensions(optimized);
    if (optimized.byteLength > MAX_STORED_IMAGE_BYTES) {
      throw new ImageOptimizationError("OUTPUT_TOO_LARGE", "The optimized PNG is still larger than 10 MB. Resize it and retry.");
    }
    onState?.("complete");
    return new File([optimized], file.name, { type: "image/png", lastModified: file.lastModified });
  } catch (error) {
    onState?.("failed");
    if (error instanceof ImageOptimizationError) throw error;
    throw new ImageOptimizationError("OPTIMIZATION_FAILED", "PNG optimization failed. Resize the image to 10 MB or less and retry.", { cause: error });
  } finally {
    if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
  }
}
