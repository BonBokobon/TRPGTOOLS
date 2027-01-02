import { createCropper, type Cropper } from "../images/crop";
import { optimizeWithinLimit } from "../images/flow";
import { optimizeInWorker } from "../images/optimize-client";
import { button, h } from "./dom";
import type { PortraitPreview } from "./iachara";

// One instance per preview. Never fetch a source URL from the editor.
export function portraitPanel(source: PortraitPreview, refresh: () => void) {
  const element = h("div", { className: "ip" });
  const controller = new AbortController();
  const { signal } = controller;
  let crop: Cropper | undefined;
  let ready = source.kind === "none";

  function skipButton() {
    return button("立ち絵なしで続ける", () => {
      crop?.destroy();
      crop = undefined;
      ready = true;
      element.replaceChildren(h("p", { role: "status", textContent: "今の立ち絵を保って、キャラクター情報だけを取り込みます。" }));
      refresh();
    });
  }

  function unavailable() {
    if (signal.aborted) return;
    ready = false;
    crop?.destroy();
    crop = undefined;
    element.replaceChildren(
      h("p", { role: "alert", className: "sk-ia-note warn", textContent: "立ち絵がないか、安全に処理できませんでした。立ち絵なしで続けると、今の立ち絵は変わりません。" }),
      skipButton());
    refresh();
  }

  async function prepare(url: string) {
    element.textContent = "立ち絵を準備しています…";
    try {
      const [header, data] = url.split(",");
      const type = header.slice(5, -7);
      const binary = atob(data);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
      const file = new File([bytes], "portrait." + type.split("/")[1], { type });
      const result = await createCropper(file, 1 / 2);
      if (signal.aborted) return result.destroy();
      crop = result;
      const use = h("input", { type: "checkbox" });
      use.onchange = () => { ready = use.checked; refresh(); };
      element.replaceChildren(
        h("p", { textContent: "画像が複数ある場合は先頭の1枚を表示します。違う画像なら「立ち絵なしで続ける」を選んでください。" }),
        result.element, h("p", { textContent:
          "画像の権利と利用条件を確認してください。確定すると、この範囲を静止画で画像ライブラリに追加し、立ち絵に設定します。" }),
        h("label", { className: "ce-check" }, use, "この画像を立ち絵に使う"),
        skipButton());
      refresh();
    } catch { unavailable(); }
  }

  if (source.kind === "show") void prepare(source.url);
  if (source.kind === "unavailable") unavailable();
  return {
    element,
    get ready() { return ready; },
    async exportFile() {
      if (!crop) return undefined;
      try {
        return await optimizeWithinLimit(await crop.toFile(), file => optimizeInWorker(file, signal));
      } catch {
        unavailable();
        return null;
      }
    },
    destroy() { controller.abort(); crop?.destroy(); },
  };
}
