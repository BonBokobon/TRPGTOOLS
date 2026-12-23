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
