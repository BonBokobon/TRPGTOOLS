import { afterEach, describe, expect, it, vi } from "vitest";
import { optimizeWithinLimit } from "../src/ui/images/flow";
import { DEFAULT_TIMEOUT_MS, optimizeInWorker } from "../src/ui/images/optimize-client";

type FakeWorker = { onmessage?: (event: { data: unknown }) => void; onerror?: () => void; terminated: boolean };
function stubWorker(respond: (worker: FakeWorker) => void) {
  const created: FakeWorker[] = [];
  vi.stubGlobal("Worker", class {
    terminated = false;
    constructor() { created.push(this as unknown as FakeWorker); }
    terminate() { this.terminated = true; }
    postMessage() { respond(this as unknown as FakeWorker); }
  });
  return created;
}
const file = new File([new Uint8Array(1)], "a.png", { type: "image/png" });
const run = (timeoutMs?: number, signal = new AbortController().signal) => optimizeInWorker(file, signal, timeoutMs);

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("optimizer worker client", () => {
  it("keeps the error code returned by the worker", async () => {
    stubWorker((worker) => queueMicrotask(() => worker.onmessage?.({ data: { ok: false, code: "DIMENSIONS_EXCEEDED" } })));
    await expect(run()).rejects.toMatchObject({ code: "DIMENSIONS_EXCEEDED" });
  });
  it("reports OPTIMIZATION_TIMEOUT and terminates the worker", async () => {
    vi.useFakeTimers();
    const created = stubWorker(() => {});
    const result = expect(run(1000)).rejects.toMatchObject({ code: "OPTIMIZATION_TIMEOUT" });
    await vi.advanceTimersByTimeAsync(1000);
    await result;
    expect(created[0].terminated).toBe(true);
  });
  it("reports OPTIMIZATION_FAILED when the worker cannot start or crashes", async () => {
    stubWorker((worker) => queueMicrotask(() => worker.onerror?.()));
    await expect(run()).rejects.toMatchObject({ code: "OPTIMIZATION_FAILED" });
    vi.stubGlobal("Worker", class { constructor() { throw new Error("blocked"); } });
    await expect(run()).rejects.toMatchObject({ code: "OPTIMIZATION_FAILED" });
  });
  it("aborts without an error code", async () => {
    const created = stubWorker(() => {});
    const controller = new AbortController();
    const result = expect(run(undefined, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await result;
    expect(created[0].terminated).toBe(true);
  });
  it("does not pass on an output that is still over 10 MB", async () => {
    const big = new File([new Uint8Array(10_000_001)], "big.png", { type: "image/png" });
    await expect(optimizeWithinLimit(big, async (input) => input)).rejects.toMatchObject({ code: "OUTPUT_TOO_LARGE" });
  });
  it.each(["timeout", "abort"])("terminates both workers on GIF %s", async reason => {
    vi.useFakeTimers();
    const workers = stubWorker(w => {
      if (workers.length === 1) w.onmessage?.({ data: new ArrayBuffer(8) });
    });
    const controller = new AbortController();
    const result = expect(optimizeInWorker(new File(["gif"], "a.gif", { type: "image/gif" }), controller.signal))
      .rejects.toMatchObject(reason === "abort" ? { name: "AbortError" } : { code: "OPTIMIZATION_TIMEOUT" });
    expect(workers).toHaveLength(2);
    expect(DEFAULT_TIMEOUT_MS).toBe(120_000);
    if (reason === "abort") controller.abort();
    else await vi.advanceTimersByTimeAsync(DEFAULT_TIMEOUT_MS);
    await result;
    expect(workers.every(w => w.terminated)).toBe(true);
  });
});
