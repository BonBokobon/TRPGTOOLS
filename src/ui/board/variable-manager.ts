import { orderedVariables } from "../../shared/room-variable";
import type { RoomVariable } from "../../shared/models";
import { button, h } from "../characters/dom";
import { RoomCommandError, type Connection, type OutgoingEvent } from "./connection";
import { addOrderHandles } from "./initiative-dialog";
import { askConfirm } from "../confirm";
import { prepareRemoval, prepareSave, type Prepared } from "./room-variable";
import { roomErrorMessage, type BoardState } from "./state";

/** Keep the draft separate from the live list, including during reconnects. */
export function variableManager(dialog: HTMLDialogElement, connection: Connection, initial: BoardState) {
  let state = initial;
  let editing: RoomVariable | undefined;
  let busy = false;
  // 「選択削除」を押すと、つまみがチェックボックスに変わって選んで消すモードになる（夏目 12-31）。
  let selecting = false;
  const selected = new Set<string>();
  const name = h("input", {id:"variable-name", placeholder:"目標値", autocomplete:"off"});
  const value = h("input", {id:"variable-value", placeholder:"60 または 1D6+2", autocomplete:"off"});
  const error = h("p", {role:"alert"});
  const status = h("p", {role:"status"});
  const list = h("ol", {className:"bd-variable-rows"});
  const reset = button("取り消す", () => clearDraft(), "ce-small");
  const save = h("button", {type:"submit", className:"ce-primary", textContent:"追加"});
  const remove = button("選択した変数を削除", async () => {
    const targets = orderedVariables(state.variables).filter(v => selected.has(v.id));
    if (targets.length && await submit(prepareRemoval(() => state, targets), "削除しました。")) setSelecting(false);
  }, "ce-small ce-danger");
  const startSelect = button("選択削除", () => setSelecting(true), "ce-small");
  const cancelSelect = button("キャンセル", () => setSelecting(false), "ce-small");
  const bottom = h("div", {className:"bd-variable-bottom"}, startSelect, cancelSelect, remove);
  const form = h("fieldset", {className:"bd-variable-form"}, h("form", {onsubmit:(event:Event) => {
    event.preventDefault();
    if (busy) return;
    if (editing && state.variables[editing.id]?.updatedAt !== editing.updatedAt) {
      error.textContent = "編集中の変数が変更または削除されました。一覧から選び直してください。";
      return;
    }
    void submit(prepareSave(() => state, editing, name.value.trim(), value.value.trim()), "保存しました。", true);
  }}, h("label", {}, "名前", name), h("label", {}, "値・式", value),
    h("div", {className:"bd-variable-actions"}, reset, save)));
  const controls = h("fieldset", {}, form, error, status, list, bottom);
  dialog.appendChild(controls);
  function setSelecting(next: boolean) {
    selecting = next;
    selected.clear();
    status.textContent = "";
    draw();
  }
  function clearDraft() {
    editing = undefined;
    name.value = value.value = error.textContent = "";
    save.textContent = "追加";
    reset.hidden = true;
  }
  async function edit(v: RoomVariable) {
    const dirty = name.value !== (editing?.name ?? "") || value.value !== (editing?.expression ?? "");
    if (dirty) {
      if (!await askConfirm({title:"書きかけの内容があります。", cancel:"編集に戻る", ok:"破棄して切り替える"})) return;
      if (!dialog.open) return;
      if (state.variables[v.id]?.updatedAt !== v.updatedAt) { error.textContent = "選んだ変数が変更または削除されました。一覧から選び直してください。"; return; }
    }
    editing = v;
    name.value = v.name;
    value.value = v.expression;
    save.textContent = "変更を保存";
    reset.hidden = false;
    error.textContent = status.textContent = "";
    name.focus();
  }
  async function submit(ready: OutgoingEvent | string | false | Promise<Prepared>, message: string, clear = false) {
    if (busy) return false;
    const event = ready instanceof Promise ? await ready : ready;
    if (busy || !event || !dialog.open) return false;
    status.textContent = error.textContent = "";
    if (typeof event === "string") { error.textContent = event; return false; }
    busy = controls.disabled = true;
    try {
      await connection.send(event);
      const removed = editing && ((event.kind === "room-variable:remove" && event.variableId === editing.id) ||
        (event.kind === "room-variable:remove-many" && event.variableIds.includes(editing.id)));
      if (clear || removed) clearDraft();
      status.textContent = message;
      return true;
    } catch (e) {
      error.textContent = e instanceof RoomCommandError ? roomErrorMessage(e.code) : "保存できませんでした。";
      return false;
    } finally {
      busy = controls.disabled = false;
    }
  }
  function updateSelection() {
    remove.disabled = !selected.size;
    remove.textContent = `選択した${selected.size}件を削除`;
    startSelect.hidden = selecting;
    startSelect.disabled = !list.querySelector("[data-id]");
    cancelSelect.hidden = remove.hidden = !selecting;
    // 選んで消すあいだは入力欄を薄くして使えなくする。
    form.disabled = selecting;
    list.classList.toggle("bd-variable-selecting", selecting);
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
    draw();
  }
  function draw() {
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
      const change = button("編集", () => void edit(v), "ce-small");
      change.setAttribute("aria-label", v.name+"を編集");
      const del = button("削除", () => void submit(prepareRemoval(() => state,[v]),"削除しました。"), "ce-small ce-danger");
      del.setAttribute("aria-label", v.name+"を削除");
      // ↑↓・編集・削除はふだんの行に残す（夏目 12-31「↑↓も残す」「個別削除しやすいように」）。選択削除のあいだは出さない。
      const body = h("div", {}, h("strong",{textContent:v.name}),h("div",{textContent:v.expression}));
      return selecting
        ? h("li", {dataset:{id:v.id}}, mark, body)
        : h("li", {dataset:{id:v.id}}, body, h("div", {className:"bd-variable-actions"},move(-1),move(1),change,del));
    }));
    if (!rows.length) list.appendChild(h("li", {textContent:"まだルーム変数はありません。"}));
    // 盤面のキャラ順と同じ三本線のつまみで、ドラッグして入れ替える（夏目 12-31）。放したときに1回だけ送る。
    if (!selecting && rows.length) addOrderHandles(list, rows.map(row => row.id), ids => {
      if (!busy) void submit({kind:"room-variable:reorder",variableIds:ids},"並び順を変更しました。");
    });
    updateSelection();
  }
  clearDraft();
  render(initial);
  name.focus();
  return render;
}
