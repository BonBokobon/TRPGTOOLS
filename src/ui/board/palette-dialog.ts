import { formatPaletteEntry, parseBoardPalette } from "../../shared/board-palette";
import type { BoardCharacter } from "../../shared/models";
import { button, h } from "../characters/dom";
import { RoomCommandError, type Connection } from "./connection";
import { previewCcfoliaPalette } from "./palette-paste";
import { roomErrorMessage } from "./state";

/** 貼り付けと保存を分離し、編集中の対象・版を固定する。 */
export function openPalettePaste(c: BoardCharacter, connection: Connection) {
  const source = h("textarea", {rows: 4, placeholder: "CCB<=65 【目星】\n1D6 ダメージ"});
  const draft = h("textarea", {rows: 6, value: (c.additionalPalette ?? []).map(formatPaletteEntry).join("\n")});
  const error = h("p", {role: "alert"});
  const message = h("p", {role: "status"});
  const append = button("下書きに追加", () => {
    const result = previewCcfoliaPalette(draft.value, source.value, c.statusSettings?.additionalStatuses);
    if (!result.ok) {
      if (result.commands) source.value = result.commands;
      message.textContent = "";
      error.textContent = result.errors.map(e =>
        (e.source === "current" ? "下書き" : "貼り付け") + e.line + "行目　" + e.reason + "　" + e.input).join("\n");
      return;
    }
    draft.value = result.draft;
    source.value = "";
    error.textContent = "";
    message.textContent = result.added + "件を下書きに追加しました。内容を確認して保存してください。";
  });
  const original = draft.value;
  const close = button("閉じる", () => dialog.close());
  const save = button("保存", async () => {
    error.textContent = message.textContent = "";
    if (source.value.trim()) { error.textContent = "貼り付けた内容を下書きに追加するか、貼り付け欄を空にしてください。"; return; }
    const text = draft.value.trim() ? draft.value : "";
    const { errors, entries } = parseBoardPalette(text);
    if (errors.length) {
      error.textContent = errors.map(e => "下書き" + e.line + "行目　" + e.reason + "　" + e.input).join("\n");
      return;
    }
    if (text === original) { dialog.close(); return; }
    if (!entries.length && !confirm(`この駒の追加パレットを全${c.additionalPalette?.length}件消去します。元に戻せません。消去しますか？`)) return;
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
    h("label", {}, "ココフォリアのパレットまたは駒JSON", source), append, message,
    h("label", {}, "保存する下書き（合計20行まで）", draft),
    h("p", {textContent:"1行に「名前 本文」を入力します。名前なしなら1語はそのまま、空白を含む本文は「| 本文」と書きます。下書きを空にして保存すると、確認後に追加行をすべて消せます。駒JSONのパラメータは移しません。未定義の変数はロール時に0になります。"}),
    error, h("div", {className:"bd-dialog-actions"}, close, save));
  dialog.oncancel = e => { if (save.disabled) e.preventDefault(); };
  dialog.onclose = () => dialog.remove();
  document.body.appendChild(dialog);
  dialog.showModal();
  return dialog;
}
