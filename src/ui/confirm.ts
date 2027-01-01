// アプリの形の確認（夏目 2027-01-01「B でそろえる」）。ブラウザ標準の窓と違い、ボタンに何が起きるかを書ける。
import { button, h, uid } from "./characters/dom";

export interface ConfirmText {
  /** 見出し。何を確かめているかを1文で。 */
  title: string;
  /** 補足。1行だけ。 */
  body?: string;
  /** やめる側のボタン（はじめにフォーカスする）。 */
  cancel: string;
  /** 進む側のボタン。 */
  ok: string;
}

/** 進むボタンを押したときだけ true。やめる・Esc・外から閉じたときは false。 */
export function askConfirm({ title, body, cancel, ok }: ConfirmText): Promise<boolean> {
  return new Promise((resolve) => {
    let result = false;
    const back = document.activeElement as HTMLElement | null;
    const id = uid("confirm");
    const stop = button(cancel, () => dialog.close());
    const go = button(ok, () => { result = true; dialog.close(); }, "ce-danger");
    const dialog = h("dialog", { className: "ce-dialog ce-confirm", role: "alertdialog" },
      h("h2", { id, textContent: title }),
      body ? h("p", { id: id + "-body", textContent: body }) : null,
      h("div", { className: "ce-confirm-actions" }, stop, go));
    dialog.setAttribute("aria-labelledby", id);
    if (body) dialog.setAttribute("aria-describedby", id + "-body");
    dialog.addEventListener("close", () => {
      dialog.remove();
      if (!result && back?.isConnected) back.focus();
      resolve(result);
    }, { once: true });
    document.body.appendChild(dialog);
    dialog.showModal();
    stop.focus();
  });
}
