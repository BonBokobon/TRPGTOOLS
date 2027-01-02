// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { openEditor } from "../src/ui/characters/editor";
import { normalizeLegacyCharacterData } from "../src/worker/characters";

vi.mock("../src/ui/board/connection", () => ({ connectRoom: () => ({ close() {} }) }));

it("公開範囲の見出しと目次から同じ説明を開ける", async () => {
  const character = { id: "c", name: "テスト", template: { type: "general" }, status: "alive", tags: [],
    creatorPlayerId: "me", ownerPlayerId: "me", revision: 1, visibility: "creator",
    data: normalizeLegacyCharacterData({}, "test") };
  const editor = openEditor(document.body, "c", { api: { character: async () => character, patchCharacter: vi.fn() },
    urls: { get: async () => "blob:test" }, identity: { player: { id: "me" }, role: "player" } });
  try {
    const find = () => document.querySelector("legend a.ce-link-btn");
    await vi.waitFor(() => expect(find()?.textContent).toBe("公開範囲"));
    const link = find();
    expect(link.target).toBe("_blank");
    expect(link.relList.contains("noopener")).toBe(true);
    expect(link.closest("fieldset").querySelector("input:checked").value).toBe("creator");
    const url = new URL(link.getAttribute("href"), "https://example.org/images/characters");
    const page = new DOMParser().parseFromString(readFileSync("." + url.pathname, "utf8"), "text/html");
    expect(page.querySelector(url.hash)?.textContent).toBe("公開範囲");
    expect(readFileSync("manual/assets/nav.js", "utf8")).toContain(url.pathname.slice(1) + url.hash);
  } finally {
    editor.destroy?.();
    document.body.replaceChildren();
  }
});

it.each(["me","other"])("ネタバレ回避の編集権限と一時表示を分ける (%s)", async (id) => {
  const character = { id: "c", name: "テスト", template: { type: "general" }, status: "alive", tags: [],
    creatorPlayerId: "me", ownerPlayerId: "me", revision: 1, visibility: "spoiler",
    data: normalizeLegacyCharacterData({ age: 22, memo:"private-canary",
      freeFields:[{id:"11111111-1111-4111-8111-111111111111",label:"備考",value:"private-canary"}],
      displaySettings:{hiddenFields:["age","inventory","memo"],hiddenFreeFieldIds:["11111111-1111-4111-8111-111111111111"]}}, "test") };
  const editor = openEditor(document.body, "c", { api: { character: async () => character, patchCharacter: vi.fn() },
    urls: { get: async () => "blob:test" }, identity: { player: { id }, role: "player" } });
  try {
    await vi.waitFor(() => expect(document.querySelectorAll('[role="tab"]')).toHaveLength(id==="me"?6:3));
    expect(document.querySelector(".ce-form").disabled).toBe(id!=="me");
    const age = [...document.querySelectorAll("label")].find(el=>el.textContent==="年齢").parentElement;
    const toggle = [...document.querySelectorAll("button")].find(el=>el.textContent==="非表示項目を表示");
    expect(age.hidden).toBe(true);
    expect(!!document.querySelector("#panel-items")).toBe(id==="me");
    const row=document.querySelector("#panel-person .ce-row");
    if(id==="me") expect(row.hidden).toBe(true);
    toggle.click();
    expect(age.hidden).toBe(false);
    if(id==="me") expect(row.hidden).toBe(false);
    expect(toggle.textContent).toBe("非表示項目を隠す");
    toggle.click();
    expect(age.hidden).toBe(true);
    expect(document.querySelector(".ce-head-actions").hasAttribute("data-dirty")).toBe(false);
  } finally {
    editor.destroy();
    document.body.replaceChildren();
  }
});
