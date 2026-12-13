import { ImageOptimizationError, type ImageOptimizationErrorCode } from "../../shared/image-optimization-error";

/** src/shared/image-optimizer.ts の DEFAULT_OPTIMIZATION_TIMEOUT_MS と同じ値
 *  （import すると画面側のバンドルに WASM が入るので写している。テストで一致を確認）。 */
export const DEFAULT_TIMEOUT_MS = 120_000;

type Reply = { ok: true; file: File } | { ok: false; code: ImageOptimizationErrorCode };

/**
 * 最適化を別スレッドで実行する。WASM の処理中はそのスレッドのタイマーが動かないので、
 * 時間切れと中止はこちら側で Worker を終了させて実現する。
 */
export function optimizeInWorker(file: File, signal: AbortSignal, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<File> {
  return new Promise((resolve, reject) => {
    let worker: Worker | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (done: () => void) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      worker?.terminate();
      done();
    };
    const fail = (code: ImageOptimizationErrorCode) => finish(() => reject(new ImageOptimizationError(code, code)));
    const onAbort = () => finish(() => reject(new DOMException("aborted", "AbortError")));
    if (signal.aborted) return onAbort();
    try {
      worker = new Worker(new URL("./optimize.worker.js", import.meta.url), { type: "module" });
      worker.onmessage = (event: MessageEvent<Reply>) => {
        const reply = event.data;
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
