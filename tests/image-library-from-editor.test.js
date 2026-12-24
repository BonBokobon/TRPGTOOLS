// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { openEditor } from "../src/ui/characters/editor";
import { normalizeLegacyCharacterData } from "../src/worker/characters";

vi.mock("../src/ui/board/connection", () => ({ connectRoom: () => ({ close() {} }) }));
afterEach(() => { document.body.replaceChildren(); });

// キャラ編集から画像ライブラリを、そのキャラの立ち絵を変える画面として開く（夏目さんの案 2026-12-24）。
it.each([["player", false], ["spectator", true]])("キャラ編集に「画像ライブラリで変える」を出す（%s）", async (role, hidden) => {
  const data = normalizeLegacyCharacterData({}, "test");
  const character = { id: "c/1", name: "東雲", template: { type: "general" }, status: "alive", tags: [],
    creatorPlayerId: "me", ownerPlayerId: "me", revision: 1, visibility: "everyone", data };
  const editor = openEditor(document.body, "c/1", { api: { character: async () => character, patchCharacter: vi.fn() },
    urls: { get: async () => "blob:test" }, identity: { player: { id: "me" }, role } });
  try {
    await vi.waitFor(() => expect(document.querySelector(".ce-portrait-library")).toBeTruthy());
    const link = document.querySelector(".ce-portrait-library");
    expect(link.getAttribute("href")).toBe("images.html?character=c%2F1");
    expect(link.textContent).toBe("画像ライブラリで変える");
    expect(link.hidden).toBe(hidden);
  } finally {
    editor.destroy?.();
  }
});

it("保存していない変更があるときは、リンクを押すと確認を出す", async () => {
  const data = normalizeLegacyCharacterData({}, "test");
  const character = { id: "c1", name: "東雲", template: { type: "general" }, status: "alive", tags: [],
    creatorPlayerId: "me", ownerPlayerId: "me", revision: 1, visibility: "everyone", data };
  const editor = openEditor(document.body, "c1", { api: { character: async () => character, patchCharacter: vi.fn() },
    urls: { get: async () => "blob:test" }, identity: { player: { id: "me" }, role: "player" } });
  const confirm = vi.fn(() => false);
  vi.stubGlobal("confirm", confirm);
  try {
    await vi.waitFor(() => expect(document.querySelector(".ce-portrait-library")).toBeTruthy());
    const link = document.querySelector(".ce-portrait-library");
    const click = () => { const e = new MouseEvent("click", { cancelable: true, bubbles: true }); link.dispatchEvent(e); return e.defaultPrevented; };
    // 変更なし: 確認なしでそのまま移る（jsdom は移動しない）
    expect(click()).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
    // 変更あり: 確認を出し、やめたら移らない
    const name = [...document.querySelectorAll("input")].find((i) => i.value === "東雲");
    name.value = "東雲 晴"; name.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(editor.dirty).toBe(true));
    expect(click()).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(editor.dirty).toBe(true);
    // 破棄して移ると決めたら、ブラウザの離れる前の確認は重ねない
    confirm.mockReturnValue(true);
    expect(click()).toBe(false);
    expect(editor.dirty).toBe(false);
  } finally {
    vi.unstubAllGlobals();
    editor.destroy?.();
  }
});

it("別タブで開くときは確認せず、戻ってきたら未保存の確認がまた効く", async () => {
  const data = normalizeLegacyCharacterData({}, "test");
  const character = { id: "c2", name: "東雲", template: { type: "general" }, status: "alive", tags: [],
    creatorPlayerId: "me", ownerPlayerId: "me", revision: 1, visibility: "everyone", data };
  const editor = openEditor(document.body, "c2", { api: { character: async () => character, patchCharacter: vi.fn() },
    urls: { get: async () => "blob:test" }, identity: { player: { id: "me" }, role: "player" } });
  const confirm = vi.fn(() => true);
  vi.stubGlobal("confirm", confirm);
  try {
    await vi.waitFor(() => expect(document.querySelector(".ce-portrait-library")).toBeTruthy());
    const link = document.querySelector(".ce-portrait-library");
    const name = [...document.querySelectorAll("input")].find((i) => i.value === "東雲");
    name.value = "東雲 晴"; name.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(editor.dirty).toBe(true));
    link.dispatchEvent(new MouseEvent("click", { cancelable: true, bubbles: true, ctrlKey: true }));
    expect(confirm).not.toHaveBeenCalled();
    expect(editor.dirty).toBe(true);
    link.dispatchEvent(new MouseEvent("click", { cancelable: true, bubbles: true }));
    expect(editor.dirty).toBe(false);
    window.dispatchEvent(new Event("pageshow"));
    expect(editor.dirty).toBe(true);
  } finally {
    vi.unstubAllGlobals();
    editor.destroy?.();
  }
});
