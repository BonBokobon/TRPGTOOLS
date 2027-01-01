import { formatPaletteEntry, parseBoardPalette } from "../../shared/board-palette";
import type { BoardCharacter } from "../../shared/models";
import { button, h } from "../characters/dom";
import { askConfirm } from "../confirm";
import { RoomCommandError, type Connection } from "./connection";
import { previewCcfoliaPalette } from "./palette-paste";
import { roomErrorMessage } from "./state";

/** 貼り付けと保存を分離し、編集中の対象・版を固定する。 */
export function openPalettePaste(c: BoardCharacter, connection: Connection) {
  const source = h("textarea", {rows: 4, placeholder: "CCB<=65 【目星】\n1D6 ダメージ"});
  const draft = h("textarea", {rows: 6, value: (c.additionalPalette ?? []).map(formatPaletteEntry).join("\n")});
  // エラーは、直す欄のすぐ下に出す（貼り付けは貼り付け欄、保存は下書き欄）。下まで送らないと見えないのを防ぐ（2027-01-01 細かな直し）。
  const pasteError = h("p", {role: "alert"});
  const error = h("p", {role: "alert"});
  const message = h("p", {role: "status"});
  const append = button("下書きに追加", () => {
    const result = previewCcfoliaPalette(draft.value, source.value, c.statusSettings?.additionalStatuses);
    if (!result.ok) {
      if (result.commands) source.value = result.commands;
      message.textContent = "";
      const lines = (from: string) => result.errors.filter(e => (e.source === "current") === (from === "下書き"))
        .map(e => from + e.line + "行目　" + e.reason + "　" + e.input).join("\n");
      pasteError.textContent = lines("貼り付け");
      error.textContent = lines("下書き");
      (pasteError.textContent ? pasteError : error).scrollIntoView?.({block: "nearest"});
      return;
    }
    draft.value = result.draft;
    source.value = "";
    pasteError.textContent = error.textContent = "";
    message.textContent = result.added + "件を下書きに追加しました。内容を確認して保存してください。";
  });
  const original = draft.value;
  const close = button("閉じる", () => void requestClose());
  let asking = false;
  /** 保存していない下書き・貼り付けがあるときだけ確かめてから閉じる（夏目 2027-01-01「B でそろえる」）。 */
  async function requestClose() {
    if (save.disabled || asking) return;
    if (draft.value !== original || source.value.trim()) {
      asking = true;
      const leave = await askConfirm({title: "保存していない下書きがあります。", cancel: "編集に戻る", ok: "保存せずに閉じる"});
      asking = false;
      if (!leave) return;
    }
    dialog.close();
  }
  const save = button("保存", async () => {
    pasteError.textContent = error.textContent = message.textContent = "";
    if (source.value.trim()) { error.textContent = "貼り付けた内容を下書きに追加するか、貼り付け欄を空にしてください。"; return; }
    const text = draft.value.trim() ? draft.value : "";
    const { errors, entries } = parseBoardPalette(text);
    if (errors.length) {
      error.textContent = errors.map(e => "下書き" + e.line + "行目　" + e.reason + "　" + e.input).join("\n");
      return;
    }
    if (text === original) { dialog.close(); return; }
    if (!entries.length) {
      if (!await askConfirm({title: `この駒の追加パレットを全${c.additionalPalette?.length}件消去しますか？`, body: "元に戻せません。", cancel: "編集に戻る", ok: "すべて消去"})) return;
      if (!dialog.open) return;
    }
    const event = {kind:"board-character:set-palette" as const, boardCharacterId:c.id,
      expectedBoardRevision:c.boardRevision, text};
    const envelope = {type:"room:command",commandId:crypto.randomUUID(),expectedRevision:Number.MAX_SAFE_INTEGER,event};
    if (new TextEncoder().encode(JSON.stringify(envelope)).length > 65536) {
      error.textContent = "送信できる大きさを超えました。下書きを短くしてください。";
      return;
    }
    const controls = [append, save, close, draft, source];
    for (const el of controls) el.disabled = true;
    try {
      await connection.send(event);
      dialog.close();
    } catch (e) {
      error.textContent = e instanceof RoomCommandError ? roomErrorMessage(e.code) : "保存できませんでした。";
    } finally {
      for (const el of controls) el.disabled = false;
    }
  }, "ce-primary");
  const dialog = h("dialog", {className:"ce-dialog bd-palette-paste", ariaLabel:"パレットの貼り付け"},
    h("h2", {textContent:"パレットの貼り付け　" + (c.displayNameOverride?.trim() || c.name)}),
    h("p", {textContent:"保存した内容は、このキャラのシートを見られる人に公開されます。秘密の情報に注意してください。"}),
    h("label", {}, "ココフォリアのパレットまたは駒JSON", source), pasteError, append, message,
    h("label", {}, "保存する下書き（合計20行まで）", draft), error,
    h("p", {textContent:"1行に「名前 本文」を入力します。名前なしなら1語はそのまま、空白を含む本文は「| 本文」と書きます。下書きを空にして保存すると、確認後に追加行をすべて消せます。駒JSONのパラメータは移しません。未定義の変数はロール時に0になります。"}),
    h("div", {className:"bd-dialog-actions"}, close, save));
  dialog.oncancel = e => { e.preventDefault(); void requestClose(); };
  dialog.onclose = () => dialog.remove();
  document.body.appendChild(dialog);
  dialog.showModal();
  return dialog;
}
