import { orderedVariables } from "../../shared/room-variable";
import type { RoomVariable } from "../../shared/models";
import { button, h } from "../characters/dom";
import { RoomCommandError, type Connection, type OutgoingEvent } from "./connection";
import { prepareRemoval, prepareSave } from "./room-variable";
import { roomErrorMessage, type BoardState } from "./state";

/** Keep the draft separate from the live list, including during reconnects. */
export function variableManager(dialog: HTMLDialogElement, connection: Connection, initial: BoardState) {
  let state = initial;
  let editing: RoomVariable | undefined;
  let busy = false;
  const selected = new Set<string>();
  const name = h("input", {id:"variable-name", placeholder:"目標値", autocomplete:"off"});
  const value = h("input", {id:"variable-value", placeholder:"60 または 1D6+2", autocomplete:"off"});
  const error = h("p", {role:"alert"});
  const status = h("p", {role:"status"});
  const list = h("ol", {className:"bd-variable-rows"});
  const reset = button("取り消す", () => clearDraft(), "ce-small");
  const save = h("button", {type:"submit", className:"ce-primary", textContent:"追加"});
  const remove = button("選択した変数を削除", () => {
    const targets = orderedVariables(state.variables).filter(v => selected.has(v.id));
    if (targets.length) void submit(prepareRemoval(state, targets), "削除しました。");
  }, "ce-small ce-danger");
  const controls = h("fieldset", {},
    h("p", {textContent:"空白を含む名前も登録できます。矢印で並べ替えると、全員の一覧に反映されます。"}),
    h("form", {onsubmit:(event:Event) => {
    event.preventDefault();
    if (busy) return;
    if (editing && state.variables[editing.id]?.updatedAt !== editing.updatedAt) {
      error.textContent = "編集中の変数が変更または削除されました。一覧から選び直してください。";
      return;
    }
    void submit(prepareSave(state, editing, name.value.trim(), value.value.trim()), "保存しました。", true);
  }}, h("label", {}, "名前", name), h("label", {}, "値・式", value),
    h("div", {className:"bd-variable-actions"}, reset, save)),
    error, status, list, remove);
  dialog.appendChild(controls);
  function clearDraft() {
    editing = undefined;
    name.value = value.value = error.textContent = "";
    save.textContent = "追加";
    reset.hidden = true;
  }
  function edit(v: RoomVariable) {
    const dirty = name.value !== (editing?.name ?? "") || value.value !== (editing?.expression ?? "");
    if (dirty && !window.confirm("書きかけの内容を破棄しますか？")) return;
    editing = v;
    name.value = v.name;
    value.value = v.expression;
    save.textContent = "変更を保存";
    reset.hidden = false;
    error.textContent = status.textContent = "";
    name.focus();
  }
  async function submit(event: OutgoingEvent | string | false, message: string, clear = false) {
    if (busy || !event) return;
    status.textContent = error.textContent = "";
    if (typeof event === "string") { error.textContent = event; return; }
    busy = controls.disabled = true;
    try {
      await connection.send(event);
      const removed = editing && ((event.kind === "room-variable:remove" && event.variableId === editing.id) ||
        (event.kind === "room-variable:remove-many" && event.variableIds.includes(editing.id)));
      if (clear || removed) clearDraft();
      status.textContent = message;
    } catch (e) {
      error.textContent = e instanceof RoomCommandError ? roomErrorMessage(e.code) : "保存できませんでした。";
    } finally {
      busy = controls.disabled = false;
    }
  }
  function updateSelection() {
    remove.disabled = !selected.size;
    remove.textContent = selected.size ? `選択した${selected.size}件を削除` : "選択した変数を削除";
  }
  function render(next: BoardState) {
    if (state.variables === next.variables && list.childElementCount) {
      state = next;
      return;
    }
    for (const id of selected) {
      if (!next.variables[id] || state.variables[id]?.updatedAt !== next.variables[id].updatedAt) selected.delete(id);
    }
    state = next;
    const rows = orderedVariables(state.variables);
    list.replaceChildren(...rows.map((v,index) => {
      const mark = h("input", {type:"checkbox", ariaLabel:v.name+"を選択", checked:selected.has(v.id)});
      mark.onchange = () => {
        if (mark.checked) selected.add(v.id);
        else selected.delete(v.id);
        updateSelection();
      };
      function move(delta:-1|1) {
        const dest = index+delta;
        const arrow = button(delta < 0 ? "↑" : "↓", async () => {
          const ids = rows.map(row=>row.id);
          [ids[index],ids[dest]] = [ids[dest],ids[index]];
          await submit({kind:"room-variable:reorder",variableIds:ids},"並び順を変更しました。");
          const current = Array.from(list.children).find(row => row.getAttribute("data-id") === v.id);
          const key = delta < 0 ? ".up" : ".down";
          const same = current?.querySelector<HTMLButtonElement>(key);
          (same?.disabled ? current?.querySelector<HTMLButtonElement>("button:enabled") : same)?.focus();
        }, "ce-small "+(delta < 0 ? "up" : "down"));
        arrow.setAttribute("aria-label", v.name+(delta < 0 ? "を上へ" : "を下へ"));
        arrow.disabled = dest < 0 || dest >= rows.length;
        return arrow;
      }
      const change = button("編集", () => edit(v), "ce-small");
      change.setAttribute("aria-label", v.name+"を編集");
      const del = button("削除", () => void submit(prepareRemoval(state,[v]),"削除しました。"), "ce-small ce-danger");
      del.setAttribute("aria-label", v.name+"を削除");
      return h("li", {dataset:{id:v.id}}, mark, h("div", {}, h("strong",{textContent:v.name}),h("div",{textContent:v.expression})),
        h("div", {className:"bd-variable-actions"},move(-1),move(1),change,del));
    }));
    if (!rows.length) list.appendChild(h("li", {textContent:"まだルーム変数はありません。"}));
    updateSelection();
  }
  clearDraft();
  render(initial);
  name.focus();
  return render;
}
