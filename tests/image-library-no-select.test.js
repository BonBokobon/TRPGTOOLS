// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { createImagePicker } from "../src/ui/images/picker";
import { createLock } from "../src/ui/images/lock";
import { createUrlCache } from "../src/ui/images/url-cache";

let picker;
afterEach(() => { picker?.destroy(); vi.unstubAllGlobals(); document.body.replaceChildren(); });

// 画像ライブラリの画面は画像の整理だけ。立ち絵はキャラ編集で付ける（夏目さんの指定）。
it("選ぶ先を渡さないと「立ち絵にする」を出さず、削除はできる", async () => {
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }));
  const root = document.body.appendChild(document.createElement("div"));
  const api = {
    list: vi.fn(async () => [{ id: "a1", filename: "立ち絵.png", sizeBytes: 1000 }]),
    upload: vi.fn(), remove: vi.fn(async () => ({})),
  };
  picker = createImagePicker(root, { api, urls: createUrlCache(async () => new Blob()), lock: createLock() });
  await vi.waitFor(() => expect(root.querySelector(".ip-item")).toBeTruthy());
  root.querySelector(".ip-item").click();
  const buttons = [...root.querySelectorAll(".ip-detail button")].map((b) => b.textContent);
  expect(buttons).toEqual(["削除"]);
  expect(root.querySelector("[data-needs=select]")).toBeNull();
});
