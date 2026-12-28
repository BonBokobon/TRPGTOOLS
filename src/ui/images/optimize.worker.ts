import { imageOptimizationErrorCode } from "../../shared/image-optimization-error";
import { optimizeImageForUpload } from "../../shared/image-optimizer";
import type { Bytes } from "../../shared/images/binary";

const scope = self as unknown as {
  onmessage: (event: MessageEvent<File | ArrayBuffer>) => void;
  postMessage(message: unknown, transfer?: ArrayBuffer[]): void;
};

function compressGif(input: Bytes) {
  return new Promise<Bytes>((resolve, reject) => {
    scope.onmessage = ({ data }) => {
      if (data instanceof ArrayBuffer && data.byteLength) resolve(new Uint8Array(data));
      else reject(new Error("No GIF output"));
    };
    // Keep the clean fallback. Never transfer the backing buffer of a subarray.
    const bytes = input.slice().buffer;
    scope.postMessage(bytes, [bytes]);
  });
}

scope.onmessage = async ({ data }) => {
  if (data instanceof ArrayBuffer) return;
  try {
    scope.postMessage({ ok: true, file: await optimizeImageForUpload(data, compressGif) });
  } catch (error) {
    scope.postMessage({ ok: false, code: imageOptimizationErrorCode(error) });
  }
};
