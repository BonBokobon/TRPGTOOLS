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
  let use = false;

  /** 「この画像を使う」「立ち絵なし」のどちらかを選ぶ。はじめはどちらも選ばず、選び直しもできる。画像は出したまま（夏目 2027-01-02）。 */
  function choices(...options: [string, boolean][]) {
    const buttons = options.map(([label, value]) => {
      const choice = button(label, () => {
        use = value;
        ready = true;
        for (const b of buttons) b.setAttribute("aria-pressed", String(b === choice));
        refresh();
      });
      choice.setAttribute("aria-pressed", "false");
      return choice;
    });
    const group = h("div", { className: "ip-actions ip-choice", role: "group", ariaLabel: "立ち絵の選択" }, ...buttons);
    return group;
  }

  function unavailable() {
    if (signal.aborted) return;
    ready = use = false;
    crop?.destroy();
    crop = undefined;
    element.replaceChildren(
      h("p", { role: "alert", className: "sk-ia-note warn", textContent: "立ち絵がないか、安全に処理できませんでした。「立ち絵なし」を選ぶと、今の立ち絵は変わりません。" }),
      choices(["立ち絵なし", false]));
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
      // 先頭の1枚を出すことと、画像ライブラリに追加することは、マニュアル（pl/iachara.html）に書く（夏目 2027-01-02）。
      element.replaceChildren(result.element,
        h("p", { textContent: "画像の権利と利用条件を確認してください。" }),
        choices(["この画像を使う", true], ["立ち絵なし", false]));
      refresh();
    } catch { unavailable(); }
  }

  if (source.kind === "show") void prepare(source.url);
  if (source.kind === "unavailable") unavailable();
  return {
    element,
    get ready() { return ready; },
    async exportFile() {
      if (!crop || !use) return undefined;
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
