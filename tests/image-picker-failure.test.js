// @vitest-environment jsdom
import { File as NodeFile } from "node:buffer";
import { afterEach, expect, it, vi } from "vitest";
import { createImagePicker } from "../src/ui/images/picker";
import { createLock } from "../src/ui/images/lock";
import { ImageOptimizationError } from "../src/shared/image-optimization-error";
import { optimizeInWorker } from "../src/ui/images/optimize-client";

vi.mock("../src/ui/images/optimize-client", () => ({ optimizeInWorker: vi.fn() }));
let picker;
afterEach(() => {
  picker.destroy();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  document.body.replaceChildren();
});

function select(file) {
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const root = document.body.appendChild(document.createElement("div"));
  const api = { list: async () => [], upload: vi.fn(async () => ({ id: "1", filename: "x", sizeBytes: 1 })) };
  picker = createImagePicker(root, { api, lock: createLock(), urls: { clear() {} } });
  root.querySelector(".ip-drop").ondrop({ preventDefault() {}, dataTransfer: { files: [file] } });
  return { status: root.querySelector(".ip-status"), api };
}

it.each(["METADATA_UNREADABLE", "UNSUPPORTED_FORMAT", "INPUT_TOO_LARGE", "INVALID_PNG",
  "DIMENSIONS_EXCEEDED", "OPTIMIZATION_TIMEOUT", "OUTPUT_TOO_LARGE", "OPTIMIZATION_FAILED"])(
  "stops before upload and renders %s without the shared suffix", async code => {
    optimizeInWorker.mockRejectedValueOnce(new ImageOptimizationError(code, "internal"));
    const { status, api } = select(new File(["broken"], "x.gif", { type: "image/gif" }));
    expect(status.textContent).not.toContain("画像を軽くしています");
    await vi.waitFor(() => expect(status.dataset.code).toBe(code));
    expect(api.upload).not.toHaveBeenCalled();
    expect(status.textContent).not.toContain("アップロードはしていません。");
    if (code === "METADATA_UNREADABLE") {
      expect(status.querySelector("strong").textContent).toBe("アップロードできませんでした");
      expect(status.querySelector("p").textContent).toBe("画像データを処理できませんでした。画像を確認し、書き出し直してから選び直してください。");
      expect([...status.querySelectorAll("button")].map(b => b.textContent)).toEqual(["選び直す", "閉じる"]);
    }
  });

it("sends only the cleaned WebP even when no compression dialog is shown", async () => {
  const clean = new File(["clean"], "x.webp", { type: "image/webp" });
  optimizeInWorker.mockResolvedValueOnce(clean);
  const { status, api } = select(new File([new Uint8Array(3_000_001)], "x.webp", { type: "image/webp" }));
  expect(status.textContent).not.toContain("画像を軽くしています");
  await vi.waitFor(() => expect(api.upload).toHaveBeenCalledTimes(1));
  expect(api.upload.mock.calls[0][0]).toBe(clean);
});

it.each(["image/png", "image/jpeg", "image/gif"])("requires confirmation for %s on touch devices and handles cancellation", async type => {
  optimizeInWorker.mockImplementationOnce((file, signal) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  }));
  const { status, api } = select(new NodeFile([new Uint8Array(3_000_001)], "large", { type }));
  await vi.waitFor(() => expect(status.dataset.state).toBe("confirm"));
  expect(status.querySelector("p").textContent).toBe(type === "image/gif"
    ? "色がわずかに変わることがあります。透過と動きはそのままです。端末によって1分以上かかることがあります。"
    : "画質は変わりません。端末によって1分以上かかることがあります。");
  expect(optimizeInWorker).not.toHaveBeenCalled();
  status.querySelector("button").click();
  expect(status.textContent).toContain("画像を軽くしています");
  status.querySelector("button").click();
  await vi.waitFor(() => expect(status.dataset.state).toBe("idle"));
  expect(api.upload).not.toHaveBeenCalled();
});
