// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createScenePanel } from "../src/ui/board/scene-panel";

const find = selector => document.querySelector(selector);
const editor = () => find(".scene-editor");
const save = () => find(".scene-editor .ce-primary");
const patchName = name => {
  const input = find("#scene-name");
  input.value = name;
  input.dispatchEvent(new Event("input"));
};
let api, send, panel, revoke;
beforeEach(() => {
  document.body.innerHTML = '<header><h1 class="bd-room">盤面</h1></header><div id="world"><div class="bd-stage-empty"></div></div>';
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event("close")); };
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
  revoke = vi.fn();
  vi.stubGlobal("URL", { createObjectURL: blob => "blob:" + blob.id, revokeObjectURL: revoke });
  api = {
    list: vi.fn(async () => [{ id: "mine", filename: "舞台.png", sizeBytes: 100 }]),
    content: vi.fn(async id => ({ id })),
  };
  send = vi.fn(async () => {});
});
afterEach(async () => {
  panel?.destroy();
  await new Promise(resolve => setTimeout(resolve, 0)); // URLの解放が終わってからモックを戻す
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it("観戦者は場面を閲覧でき、共有解除時に古い画像が遅れても表示しない", async () => {
  let release;
  api.content.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  panel = createScenePanel(api, false, send);
  panel.update({ name: "夜", backgroundAssetId: "old", mapAssetId: "map" }, true);
  expect(find("#scene-open")).toBeNull();
  expect(editor()).toBeNull();
  expect(find(".bd-room").textContent).toBe("夜");
  expect(find(".bd-stage-empty").hidden).toBe(true);
  panel.update({}, true);
  release({ id: "old" });
  await vi.waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:old"));
  expect(find(".scene-stage img")).toBeNull();
  expect(find(".bd-stage-empty").hidden).toBe(false);
  expect(api.list).not.toHaveBeenCalled();
});

it("画像選択と場面名をまとめて送信し、他の人の背景は送り直さない", async () => {
  panel = createScenePanel(api, true, send);
  const initial = { name: "朝", backgroundAssetId: "other" };
  panel.update(initial, true);
  find("#scene-open").click();
  expect(save().disabled).toBe(true);
  patchName("夜".repeat(101));
  expect(save().disabled).toBe(true);
  patchName(" 夜 ");
  find(".scene-previews section:last-child button").click();
  await vi.waitFor(() => expect(find(".ip-item")).toBeTruthy());
  find(".ip-item").click();
  const choose = find(".ip-detail [data-needs=select]");
  expect(choose.textContent).toContain("マップ");
  choose.click();
  expect(send).not.toHaveBeenCalled();
  save().click();
  save().click();
  expect(send).toHaveBeenCalledExactlyOnceWith({ name: "夜", mapAssetId: "mine" });
  await vi.waitFor(() => expect(editor().open).toBe(false));
  panel.update({ ...initial, name: "夜", mapAssetId: "mine" }, true);
  find("#scene-open").click();
  find(".scene-previews section:last-child .scene-actions button:last-child").click();
  save().click();
  expect(send).toHaveBeenLastCalledWith({ mapAssetId: null });
});

it("編集中に他の人が変更したら反映を止め、最新の場面を明示的に読み直す", async () => {
  panel = createScenePanel(api, true, send);
  panel.update({ name: "朝" }, true);
  find("#scene-open").click();
  patchName("夕");
  panel.update({ name: "朝" }, false);
  expect(save().disabled).toBe(true);
  panel.update({ name: "昼" }, true);
  expect(find("#scene-name").value).toBe("夕");
  expect(save().disabled).toBe(true);
  expect(find(".scene-error").textContent).toContain("ほかの人が場面を変えました");
  // 選んでいた内容は読み直すまで薄く残し、メッセージはアクセントカラーにする（夏目 12-31、案B）。
  expect(find(".scene-error").classList.contains("scene-error-stale")).toBe(true);
  expect(find(".scene-previews").classList.contains("scene-stale")).toBe(true);
  expect(find(".scene-stale-note").hidden).toBe(false);
  find(".scene-editor .scene-error + button").click();
  expect(find(".scene-stale-note").hidden).toBe(true);
  expect(find(".scene-previews").classList.contains("scene-stale")).toBe(false);
  expect(find("#scene-name").value).toBe("昼");
  expect(send).not.toHaveBeenCalled();
  patchName("夕");
  send.mockRejectedValueOnce({ code: "INVALID_SCENE" });
  save().click();
  await vi.waitFor(() => expect(find(".scene-error").textContent).toContain("確認"));
  expect(find("#scene-name").value).toBe("夕");
  expect(save().disabled).toBe(false);
});
