// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { openEditor } from "../src/ui/characters/editor";
import { normalizeLegacyCharacterData } from "../src/worker/characters";

vi.mock("../src/ui/board/connection", () => ({ connectRoom: () => ({ close() {} }) }));
vi.mock("../src/ui/images/crop", () => ({
  createCropper: async (file, aspect) => {
    if (aspect !== 0.5 || file.type !== "image/png") throw new Error("crop");
    return { element: document.createElement("canvas"), toFile: async () => file, destroy() {} };
  },
}));
vi.mock("../src/ui/images/optimize-client", () => ({ optimizeInWorker: async file => file }));

it.each([false, true])("requires consent and explicit fallback, sends one preview and one patch (image %s)", async present => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.onclose?.(); };
  const data = normalizeLegacyCharacterData({}, "test");
  data.portraitAssetId = "existing";
  const character = { id: "one", name: "元", template: { type: "general" }, status: "alive", tags: [],
    creatorPlayerId: "me", ownerPlayerId: "me", revision: 1, visibility: "creator", data };
  const readIachara = vi.fn(async () => ({
    name: "新", info: [], abilities: { str: 10, con: 10, pow: 10, dex: 10, app: 10, siz: 10, int: 10, edu: 10 },
    derived: { san: 50, hp: 10, mp: 10, damageBonus: "0", idea: 50, luck: 50, knowledge: 50 },
    skills: [], portraitUrl: present ? "data:image/png;base64,YQ==" : null,
  }));
  const patchCharacter = vi.fn(async () => ({ data: character }));
  const root = document.body;
  const editor = openEditor(root, "one", { api: { character: async () => character, patchCharacter },
    urls: { get: async () => "blob:test" }, identity: { player: { id: "me" }, role: "player" }, readIachara });
  const btn = text => [...root.querySelectorAll("button")].find(b => b.textContent === text);
  try {
    await vi.waitFor(() => expect(btn("いあきゃらから取り込む"), root.querySelector(".ce-status")?.textContent).toBeTruthy());
    btn("いあきゃらから取り込む").click();
    expect(root.textContent).toContain("第三者のキャラクター情報や画像を、権利者の許可なく取り込まないでください。");
    const [agree, check] = root.querySelectorAll(".sk-ia input[type=checkbox]");
    expect(check.checked).toBe(false);
    expect(btn("読み込む").disabled).toBe(true);
    agree.click();
    check.click();
    const input = root.querySelector(".sk-ia input[type=url]");
    input.value = "https://iachara.com/view/123";
    input.dispatchEvent(new Event("input"));
    btn("読み込む").click();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    const apply = btn("確定して上書き保存");
    if (!present) {
      await vi.waitFor(() => expect(btn("立ち絵なしで続ける")).toBeTruthy());
      expect(apply.disabled).toBe(true);
      btn("立ち絵なしで続ける").click();
    }
    await vi.waitFor(() => expect(apply.disabled).toBe(false));
    if (present) expect(root.textContent).toContain("画像の権利と利用条件を確認してください。");
    expect(patchCharacter).not.toHaveBeenCalled();
    agree.click();
    expect(apply.disabled).toBe(true);
    agree.click();
    apply.click();
    await vi.waitFor(() => expect(patchCharacter).toHaveBeenCalledTimes(1));
    expect(readIachara).toHaveBeenCalledTimes(1);
    const [, , patch, file] = patchCharacter.mock.calls[0];
    expect(patch.name).toBe("新");
    expect(patch.data?.portraitAssetId).toBeUndefined();
    expect(!!file).toBe(present);
  } finally { editor.destroy(); root.replaceChildren(); }
});

it("技能のその他に負の整数を入力でき、職業・興味・成長は0以上に限る", async () => {
  const data = normalizeLegacyCharacterData({}, "test");
  const character = { id:"one", name:"編集用", template:{type:"general"}, status:"alive", tags:[],
    creatorPlayerId:"me", ownerPlayerId:"me", revision:1, visibility:"creator", data };
  const root = document.body;
  const editor = openEditor(root, "one", {api:{character:async () => character},
    urls:{get:async () => "blob:test"}, identity:{player:{id:"me"},role:"player"}});
  try {
    const tab = () => [...root.querySelectorAll("button")].find(b => b.textContent === "技能");
    await vi.waitFor(() => expect(tab()).toBeTruthy());
    tab().click();
    const enter = label => {
      const input = root.querySelector(`input[aria-label="鍵開けの${label}"]`);
      input.value = "-5";
      input.dispatchEvent(new Event("input"));
      return input;
    };
    const other = enter("その他");
    expect(other.inputMode).toBe("text");
    expect(other.hasAttribute("aria-invalid")).toBe(false);
    expect(other.closest(".sk-row").querySelector(".sk-total").textContent).toBe("0");
    for (const label of ["職業","興味","成長"]) expect(enter(label).title).toBe("0以上を入れてください。");
  } finally { editor.destroy(); root.replaceChildren(); }
});
