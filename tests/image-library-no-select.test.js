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

// 詳細は一覧のいちばん下ではなく、選んだ画像と同じ行のすぐ下に出す（夏目さんの指定 2026-12-24）。
it("選んだ画像と同じ行の下に詳細を出す", async () => {
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }));
  const root = document.body.appendChild(document.createElement("div"));
  const list = Array.from({ length: 6 }, (_, i) => ({ id: `a${i}`, filename: `${i}.png`, sizeBytes: 1000 }));
  const api = { list: vi.fn(async () => list), upload: vi.fn(), remove: vi.fn() };
  picker = createImagePicker(root, { api, urls: createUrlCache(async () => new Blob()), lock: createLock() });
  await vi.waitFor(() => expect(root.querySelectorAll(".ip-item").length).toBe(6));
  // 3列の並びにみせる（1行目 a0〜a2、2行目 a3〜a5）
  const lis = [...root.querySelectorAll(".ip-grid > li")];
  lis.forEach((li, i) => Object.defineProperty(li, "offsetTop", { get: () => (i < 3 ? 0 : 100) }));
  root.querySelector('[data-asset="a1"]').click();
  const order = () => [...root.querySelectorAll(".ip-grid > li")].map((li) => li.classList.contains("ip-detail") ? "detail" : li.querySelector(".ip-item").dataset.asset);
  expect(order()).toEqual(["a0", "a1", "a2", "detail", "a3", "a4", "a5"]);
  root.querySelector('[data-asset="a4"]').click();
  expect(order()).toEqual(["a0", "a1", "a2", "a3", "a4", "a5", "detail"]);
  expect(root.querySelector(".ip-detail").textContent).toContain("4.png");
});
