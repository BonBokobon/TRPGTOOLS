import type { BoardCharacter, SyncCategory } from "../../shared/models";
import { button, h } from "../characters/dom";
import { RoomCommandError, type Connection, type SyncDirection } from "./connection";
import { applyReview, categories, categoryLabels, changeRows, pendingCategories, reviewMatches } from "./manual-sync";

/** 未反映の分類を1つずつ札で見せる。両側で変更の分類だけ札を塗る（夏目 12-31、案B・アクセントカラー）。
 *  マウスを重ねなくても、スマホでもどの分類かわかるようにする。 */
export function syncBadge(c: BoardCharacter) {
  const pending = pendingCategories(c);
  if (!pending.length) return null;
  return h("span", { className: "sync-badge" }, h("span", { className: "sync-badge-label" }, "未反映"),
    ...pending.map(key => {
      const both = !!c.syncSummary?.categories[key].bothChanged;
      return h("span", { className: "sync-tag" + (both ? " sync-tag-both" : "") }, categoryLabels[key] + (both ? "・両側で変更" : ""));
    }));
}

interface Options {
  connection: Connection;
  character: BoardCharacter;
  direction: SyncDirection;
  current(): BoardCharacter | undefined;
  saved(direction: SyncDirection): void;
  notify(message: string): void;
  forbidden(): void;
}

/** 盤面・庫で共通。切断、再同期、権限喪失時は確認した値をDOMからも破棄する。 */
export function createSyncDialog() {
  let active: { dialog: HTMLDialogElement; refresh(): void } | undefined;
  function close() {
    const dialog = active?.dialog;
    active = undefined;
    if (dialog) {
      dialog.close();
      dialog.replaceChildren();
      dialog.remove();
    }
  }
  function open({connection, character, direction, current, saved, notify, forbidden}: Options) {
    close();
    const dialog = h("dialog", {className:"ce-dialog sync-dialog", ariaLabel:"手動反映"});
    const cancel = button("閉じる", close, "ce-small");
    const title = h("h2", {textContent:character.name + " の反映"});
    const content = h("div", {className:"sync-content"});
    const message = h("p", {role:"status"});
    const apply = button("", () => {}, "ce-primary");
    const directions = h("div", {className:"sync-directions"});
    const toLibrary = button("盤面 → キャラクター管理画面", () => void preview("to-library"));
    const toBoard = button("キャラクター管理画面 → 盤面", () => void preview("to-board"));
    directions.replaceChildren(toLibrary, toBoard);
    dialog.replaceChildren(h("div",{className:"ce-dialog-head"}, title, cancel), directions, message, content,
      h("div",{className:"sync-actions"}, apply));
    const selection = new Set(categories);
    let request = 0;
    let saving = false;
    // Each open creates a distinct dialog. Closing it invalidates every outstanding
    // callback, including an ACK replayed after the user starts another edit.
    const live = () => active?.dialog === dialog && dialog.open;
    function refresh() {
      const c = current();
      if (!c || c.id !== character.id || c.boardRevision !== character.boardRevision ||
          c.syncSummary?.libraryRevision !== character.syncSummary?.libraryRevision) close();
    }
    function fail(error: unknown) {
      content.replaceChildren();
      apply.disabled = true;
      apply.onclick = null;
      const code = error instanceof RoomCommandError ? error.code : "";
      if (code === "FORBIDDEN") {
        close();
        forbidden();
        return;
      }
      message.textContent = code === "SYNC_REVISION_CONFLICT" ? "値が変わりました。最新の差分を確認し直してください。" :
        "反映できませんでした。最新の値を確認してください。";
    }
    async function preview(next: SyncDirection) {
      if (saving) return;
      const id = ++request;
      const target = next === "to-board" ? "盤面" : "キャラクター管理画面";
      toBoard.setAttribute("aria-pressed",String(next === "to-board"));
      toLibrary.setAttribute("aria-pressed",String(next === "to-library"));
      content.replaceChildren();
      apply.disabled = true;
      apply.onclick = null;
      apply.textContent = target + "へ反映";
      message.textContent = "差分を取得しています…";
      try {
        const review = await connection.previewSync(character.id,next);
        if (!live() || id !== request) return;
        const latest = current();
        if (!latest || !reviewMatches(latest,review)) {
          // 庫の反映対象外の編集では、通知なしに庫の版だけ進むことがある。
          fail(new RoomCommandError("SYNC_REVISION_CONFLICT",""));
          content.appendChild(button("最新の値を読み込んで閉じる", () => {
            close();
            connection.refreshSnapshot();
          }));
          return;
        }
        const boxes: HTMLInputElement[] = [];
        const changed = (key: SyncCategory) => review.preview.categories[key].changed;
        // 変更のない分類はチェックを出さず、薄く表示するだけ（夏目 12-28、見直し5-2）。
        const selected = () => categories.filter(key => selection.has(key) && changed(key));
        const update = () => { apply.disabled = saving || !selected().some(changed); };
        message.textContent = categories.some(changed)
          ? target + "の選んだ分類を上書きします。消える値を確認してください。"
          : "盤面とキャラクター管理画面に反映対象の差分はありません。";
        for (const key of categories) {
          const diff = review.preview.categories[key];
          if (!diff.changed) {
            content.appendChild(h("section",{className:"sync-unchanged"},h("p",{},categoryLabels[key]+"（変更なし）")));
            continue;
          }
          const check = h("input",{type:"checkbox",checked:selection.has(key),value:key});
          boxes.push(check);
          check.onchange = () => {
            if (check.checked) selection.add(key);
            else selection.delete(key);
            update();
          };
          const label = h("label",{},check,categoryLabels[key],
            diff.bothChanged ? h("strong",{textContent:"両側で変更"}) : null);
          const section = h("section",{},label);
          {
            const rows = changeRows(review,key);
            if (!rows.length) throw new Error("Missing difference");
            const table = h("table",{},h("thead",{},h("tr",{},h("th",{},"項目"),h("th",{},target+"の現在"),h("th",{},"反映後"))),
              h("tbody",{},...rows.map(row=>h("tr",{},h("th",{scope:"row"},row.label),h("td",{},row.before),h("td",{},row.after)))));
            section.appendChild(table);
          }
          content.appendChild(section);
        }
        update();
        apply.onclick = async () => {
          const c = current();
          if (!live() || saving || apply.disabled || id !== request) return;
          if (!c || !reviewMatches(c,review)) { close(); return; }
          saving = true;
          for (const item of [apply,cancel,toLibrary,toBoard,...boxes]) item.disabled = true;
          message.textContent = "反映しています…";
          try {
            await applyReview(connection,review,selected());
            if (!live()) {
              notify("先ほどの反映が完了しました。");
              return;
            }
            close();
            saved(next);
          } catch (error) {
            if (!live()) {
              notify("先ほどの反映を確認できませんでした。最新の値を確認してください。");
              return;
            }
            saving = false;
            cancel.disabled = toBoard.disabled = toLibrary.disabled = false;
            fail(error);
          }
        };
      } catch (error) {
        if (live() && id === request) fail(error);
      }
    }
    dialog.oncancel = event => { event.preventDefault(); if (!saving) close(); };
    active = {dialog, refresh};
    document.body.appendChild(dialog);
    dialog.showModal();
    void preview(direction);
  }
  return {open, close, refresh: () => active?.refresh()};
}
