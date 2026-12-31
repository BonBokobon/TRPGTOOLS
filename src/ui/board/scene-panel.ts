import { button, h } from "../characters/dom";
import type { Api } from "../images/api";
import { createLock } from "../images/lock";
import { createImagePicker } from "../images/picker";
import { createUrlCache } from "../images/url-cache";
import "../images/picker.css";
import "./scene-panel.css";

const layers = ["backgroundAssetId", "mapAssetId"] as const;
type Layer = typeof layers[number];
const labels = { backgroundAssetId: "背景", mapAssetId: "マップ" };
/** ほかの人と変更が重なったときの文。マニュアル（kp/scene.html）も同じ文にする（夏目 12-31）。 */
const STALE_TEXT = "ほかの人が場面を変えました。今の場面を読み直してから、もう一度反映してください。";
type Scene = { name: string } & Record<Layer, string | null>;
type Patch = Partial<Scene>;
const fields = ["name", ...layers] as const;

function sceneOf(raw: Record<string, unknown>): Scene {
  const image = (key: Layer) => typeof raw[key] === "string" && raw[key] ? raw[key] : null;
  return { name: typeof raw.name === "string" ? raw.name : "",
    backgroundAssetId: image("backgroundAssetId"), mapAssetId: image("mapAssetId") };
}

export function createScenePanel(api: Api, writable: boolean, send: (patch: Patch) => Promise<void>) {
  const world = document.getElementById("world")!;
  const empty = world.querySelector<HTMLElement>(".bd-stage-empty")!;
  const stage = h("div", { className: "scene-stage" });
  world.appendChild(stage);
  const title = document.querySelector<HTMLElement>(".bd-room")!;
  const open = button("場面設定", edit, "ce-small");
  open.id = "scene-open";
  open.hidden = true;
  if (writable) title.parentElement!.insertBefore(open, title.nextSibling);
  const urls = createUrlCache(api.content);
  let current: Scene | undefined, base: Scene | undefined;
  let connected = false, sending = false, disposed = false;
  let failure = "";
  let invalidated = false;
  let picker: ReturnType<typeof createImagePicker> | undefined;
  const editor = h("dialog", { className: "ce-dialog scene-editor", ariaLabel: "場面設定" });
  const library = h("dialog", { className: "ce-dialog scene-library", ariaLabel: "画像を選ぶ" });
  const pickerRoot = h("div");
  const pickerTitle = h("h2");
  const input = h("input", { type: "text", id: "scene-name", placeholder: "場面名なし" });
  const error = h("p", { role: "alert", className: "scene-error" });
  // ほかの人と変更が重なったとき、選んでいた見本は「最新の場面を読み直す」まで薄く残す（夏目 12-31、案B）。
  const staleNote = h("p", { className: "scene-stale-note", hidden: true }, "あなたが選んでいた内容（読み直すと消えます）");
  const reload = button("最新の場面を読み直す", edit, "ce-small");
  const save = button("盤面に反映", () => void apply(), "ce-primary");
  const cancel = button("やめる", () => editor.close());
  // 見出しの右上の「閉じる」と、ボタンの言葉はほかの画面とそろえる（2026-12-24 盤面の見直し）。
  const close = button("閉じる", () => editor.close(), "ce-small");
  const controls = h("fieldset");
  const draft: Record<Layer, string | null> = { backgroundAssetId: null, mapAssetId: null };
  const previews = h("div", { className: "scene-previews" });
  const previewsCache = createUrlCache(api.content);

  function image(layer: Layer, id: string, preview: boolean) {
    const el = h("img", { alt: labels[layer], draggable: false, className: "scene-" + layer });
    const failed = () => {
      if (!el.isConnected) return;
      (preview ? previewsCache : urls).release(id);
      const retry = button(labels[layer] + "を再読込", () => retry.replaceWith(image(layer, id, preview)), "ce-small scene-retry");
      el.replaceWith(retry);
    };
    el.onerror = failed;
    (preview ? previewsCache : urls).get(id).then(url => {
      if (el.isConnected) el.src = url;
    }, failed);
    return el;
  }

  function drawStage(scene: Scene) {
    urls.clear();
    stage.replaceChildren();
    for (const key of layers) {
      const id = scene[key];
      if (id) stage.appendChild(image(key, id, false));
    }
    empty.hidden = stage.childElementCount > 0;
  }

  function closePicker() {
    picker?.destroy();
    picker = undefined;
    if (library.open) library.close();
  }

  function choose(key: Layer) {
    pickerTitle.textContent = labels[key] + "を選ぶ";
    library.showModal();
    picker = createImagePicker(pickerRoot, {
      api, lock: createLock(), urls: createUrlCache(api.content),
      canSelect: () => !disposed && !sending && editor.open && library.open,
      selectLabel: "この画像を" + labels[key] + "にする",
      allowRemove: false, // 選ぶ画面に削除は置かない（夏目 12-31）
      onSelect(asset) {
        draft[key] = asset.id;
        closePicker();
        drawPreviews();
      },
    });
  }

  function drawPreviews() {
    previewsCache.clear();
    previews.replaceChildren(...layers.map(key => {
      const id = draft[key];
      const remove = button("外す", () => { draft[key] = null; drawPreviews(); }, "ce-small");
      remove.disabled = !id;
      return h("section", {}, h("h3", {}, labels[key]),
        h("div", { className: "scene-preview" }, id ? image(key, id, true) : "なし"),
        h("div", { className: "scene-actions" }, button("画像を選ぶ", () => choose(key), "ce-small"), remove));
    }));
    sync();
  }

  function diff() {
    const patch: Patch = {};
    if (!base) return patch;
    if (input.value.trim() !== base.name) patch.name = input.value.trim();
    for (const key of layers) if (draft[key] !== base[key]) patch[key] = draft[key];
    return patch;
  }

  function stale() {
    return fields.some(key => current?.[key] !== base?.[key]);
  }

  function sync() {
    open.hidden = !current || !writable;
    open.disabled = !connected || sending;
    if (!editor.open) return;
    controls.disabled = sending;
    cancel.disabled = sending && connected;
    cancel.textContent = sending ? "閉じる" : "やめる";
    close.disabled = sending && connected;
    const invalid = Array.from(input.value.trim()).length > 100;
    if (!sending && stale()) invalidated = true;
    const changed = invalidated;
    reload.hidden = !changed;
    reload.disabled = !connected;
    staleNote.hidden = !changed;
    previews.classList.toggle("scene-stale", changed);
    if (changed) {
      controls.disabled = true;
      closePicker();
    }
    error.classList.toggle("scene-error-stale", changed || failure === STALE_TEXT);
    error.textContent = changed ? STALE_TEXT
      : !connected ? (sending ? "送信結果を確認中です。閉じても送信は取り消せません。" : "再接続を待っています。") : invalid ? "場面名は100文字以内です。" : failure;
    save.disabled = sending || !connected || changed || invalid || !Object.keys(diff()).length;
    save.textContent = sending ? "反映中…" : "盤面に反映";
  }

  function edit() {
    if (disposed || !current || !writable || sending) return;
    invalidated = false;
    failure = "";
    base = current;
    input.value = base.name;
    for (const key of layers) draft[key] = base[key];
    if (!editor.open) editor.showModal();
    drawPreviews();
  }

  async function apply() {
    if (disposed || save.disabled || !connected || sending || stale()) return;
    const patch = diff();
    failure = "";
    sending = true;
    sync();
    try {
      await send(patch);
      if (!disposed) editor.close();
    } catch (e) {
      if (disposed) return;
      sending = false;
      const code = (e as {code?: string}).code;
      failure = code === "REVISION_CONFLICT" ? STALE_TEXT
        : code === "INVALID_SCENE" ? "場面名と選んだ画像を確認してください。" : "反映できませんでした。接続を確認してください。";
      sync();
    } finally {
      sending = false;
      if (!disposed) open.disabled = !connected;
    }
  }

  if (writable) {
    input.oninput = () => { failure = ""; sync(); };
    editor.oncancel = e => { if (sending && connected) e.preventDefault(); };
    editor.onclose = () => {
      if (editor.open) return;
      closePicker();
      previewsCache.clear();
      previews.replaceChildren();
      base = undefined;
    };
    library.onclose = () => { if (!library.open) closePicker(); };
    controls.appendChild(h("label", { htmlFor: input.id }, "場面名", input));
    controls.appendChild(staleNote);
    controls.appendChild(previews);
    editor.appendChild(h("div", {}, h("div", { className: "ce-dialog-head" }, h("h2", {}, "場面設定"), close),
      controls, error, reload, h("div", { className: "bd-dialog-actions" }, cancel, save)));
    library.appendChild(h("div", { className: "ce-dialog-head" }, pickerTitle, button("閉じる", closePicker, "ce-small")));
    library.appendChild(pickerRoot);
    document.body.appendChild(editor);
    document.body.appendChild(library);
  }
  return {
    update(raw: Record<string, unknown> | undefined, online: boolean) {
      connected = online;
      if (raw) {
        const next = sceneOf(raw);
        if (!current || layers.some(key => current![key] !== next[key])) drawStage(next);
        current = next;
        title.textContent = next.name || "盤面";
        title.title = next.name;
      }
      sync();
    },
    destroy() {
      disposed = true;
      closePicker();
      editor.remove();
      library.remove();
      open.remove();
      stage.remove();
      urls.clear();
      previewsCache.clear();
      empty.hidden = false;
      title.textContent = "盤面";
      title.title = "";
    },
  };
}
