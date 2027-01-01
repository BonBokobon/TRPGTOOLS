// アプリの形の確認（夏目 2027-01-01「B でそろえる」）。ブラウザ標準の窓と違い、ボタンに何が起きるかを書ける。
import { button, h, uid } from "./characters/dom";

export interface ConfirmText {
  /** 見出し。何を確かめているかを1文で。 */
  title: string;
  /** 補足。短く。改行はそのまま出る。 */
  body?: string;
  /** やめる側のボタン（はじめにフォーカスする）。 */
  cancel: string;
  /** 進む側のボタン。 */
  ok: string;
  /** 消える・戻せないことでなければ false にして、進むボタンを赤くしない。 */
  danger?: boolean;
}

/** 退出や期限切れのとき、開いたままの確認を「やめる」で閉じる。 */
export function closeConfirms() {
  for (const dialog of Array.from(document.querySelectorAll<HTMLDialogElement>("dialog.ce-confirm"))) dialog.close();
}

/** 進むボタンを押したときだけ true。やめる・Esc・外から閉じたときは false。 */
export function askConfirm({ title, body, cancel, ok, danger = true }: ConfirmText): Promise<boolean> {
  return new Promise((resolve) => {
    let result = false;
    const back = document.activeElement as HTMLElement | null;
    const id = uid("confirm");
    const stop = button(cancel, () => dialog.close());
    const go = button(ok, () => { result = true; dialog.close(); }, danger ? "ce-danger" : "ce-primary");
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
