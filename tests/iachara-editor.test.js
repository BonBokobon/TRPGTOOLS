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

it.each(["missing", "use", "skip"])("requires an explicit portrait decision, sends one preview and one patch (%s)", async choice => {
  const present = choice !== "missing";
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
    // 6版のシートだけなことは、読み込む前に分かるようにする（夏目 2027-01-01）。
    expect(root.querySelector(".sk-ia-notice p").textContent).toBe("本機能は、ご自身が利用・管理するキャラクター情報をCheese Nanへ移行するためのものです。");
    expect(root.querySelector(".sk-ia-notice li").textContent).toBe("取り込めるのは、6版のシートのみです。");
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
    await vi.waitFor(() => expect(btn("立ち絵なし")).toBeTruthy());
    expect(apply.disabled).toBe(true);
    if (present) {
      expect(root.textContent).toContain("画像の権利と利用条件を確認してください。");
      expect(root.querySelector(".sk-ia-preview .ip").textContent).not.toContain("先頭の1枚");
      // はじめはどちらも選ばれていない。選び直しても画像は出したまま（夏目 2027-01-02）。
      const use = btn("この画像を使う"), none = btn("立ち絵なし");
      const pressed = () => [use, none].map(b => b.getAttribute("aria-pressed"));
      expect(pressed()).toEqual(["false", "false"]);
      none.click();
      expect(pressed()).toEqual(["false", "true"]);
      expect(root.querySelector(".sk-ia-preview canvas")).not.toBeNull();
      use.click();
      expect(pressed()).toEqual(["true", "false"]);
      expect(apply.disabled).toBe(false);
    }
    if (choice !== "use") {
      btn("立ち絵なし").click();
    }
    await vi.waitFor(() => expect(apply.disabled).toBe(false));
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
    expect(!!file).toBe(choice === "use");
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
    // 「その他」は取り込みと同じ -10000〜10000（夏目 2027-01-02）。
    for (const [value, message] of [["-10000", ""], ["10000", ""], ["-10001", "-10000以上を入れてください。"], ["10001", "10000以下を入れてください。"]]) {
      other.value = value;
      other.dispatchEvent(new Event("input"));
      expect(other.title, value).toBe(message);
    }
    for (const label of ["職業","興味","成長"]) expect(enter(label).title).toBe("0以上を入れてください。");
  } finally { editor.destroy(); root.replaceChildren(); }
});
