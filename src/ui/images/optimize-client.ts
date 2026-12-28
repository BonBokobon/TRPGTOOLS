import { ImageOptimizationError, type ImageOptimizationErrorCode } from "../../shared/image-optimization-error";

import { DEFAULT_TIMEOUT_MS } from "../../shared/image-limits";
export { DEFAULT_TIMEOUT_MS };

type Reply = { ok: true; file: File } | { ok: false; code: ImageOptimizationErrorCode };

/**
 * 最適化を別スレッドで実行する。WASM の処理中はそのスレッドのタイマーが動かないので、
 * 時間切れと中止はこちら側で Worker を終了させて実現する。
 */
export function optimizeInWorker(file: File, signal: AbortSignal, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<File> {
  return new Promise((resolve, reject) => {
    let worker: Worker | undefined, gif: Worker | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (done: () => void) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      worker?.terminate();
      gif?.terminate();
      done();
    };
    const fail = (code: ImageOptimizationErrorCode) => finish(() => reject(new ImageOptimizationError(code, code)));
    const onAbort = () => finish(() => reject(new DOMException("aborted", "AbortError")));
    if (signal.aborted) return onAbort();
    try {
      worker = new Worker(new URL("./optimize.worker.js", import.meta.url), { type: "module" });
      worker.onmessage = (event: MessageEvent<Reply | ArrayBuffer>) => {
        const reply = event.data;
        if (reply instanceof ArrayBuffer) {
          try {
            gif = new Worker(new URL("./gifsicle.worker.js", import.meta.url));
            gif.onerror = gif.onmessageerror = () => fail("OPTIMIZATION_FAILED");
            gif.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
              if (!(data instanceof ArrayBuffer) || !data.byteLength) return fail("OPTIMIZATION_FAILED");
              worker?.postMessage(data, [data]);
            };
            gif.postMessage(reply, [reply]);
          } catch { fail("OPTIMIZATION_FAILED"); }
          return;
        }
        if (reply.ok) finish(() => resolve(reply.file));
        else fail(reply.code);
      };
      worker.onerror = () => fail("OPTIMIZATION_FAILED");
      worker.onmessageerror = () => fail("OPTIMIZATION_FAILED");
      timer = setTimeout(() => fail("OPTIMIZATION_TIMEOUT"), timeoutMs);
      signal.addEventListener("abort", onAbort);
      worker.postMessage(file);
    } catch {
      fail("OPTIMIZATION_FAILED");
    }
  });
}
