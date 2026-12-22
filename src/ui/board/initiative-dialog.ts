import { h } from "../characters/dom";
import { initiativeDex } from "./initiative";
import { displayNameOf, type PresentedCharacter, type Viewer } from "./state";

export function renderOrderList(
  list: HTMLElement, rows: PresentedCharacter[], viewer: Viewer,
  move: (id: string, delta: -1 | 1) => void,
) {
  const active = list.ownerDocument.activeElement;
  const focused = active instanceof HTMLButtonElement && list.contains(active) ? active.dataset : null;
  let restore: HTMLButtonElement | undefined;
  list.replaceChildren(...rows.map((c, index) => {
    const name = displayNameOf(c, viewer);
    const dex = initiativeDex(c, viewer);
    const step = (delta: -1 | 1) => {
      const up = delta === -1;
      const control = h("button", {
        type: "button", className: "ce-small", disabled: up ? index === 0 : index === rows.length - 1,
        ariaLabel: `${index + 1}番の${name}を${up ? "上" : "下"}へ`,
        dataset: { id: c.id, delta: String(delta) },
        onclick: () => move(c.id, delta),
      }, up ? "↑" : "↓");
      if (focused?.id === c.id && !control.disabled && (!restore || focused.delta === String(delta))) restore = control;
      return control;
    };
    return h("li", {}, h("span", {}, String(index + 1)),
      h("div", {}, name, h("small", {}, `DEX ${dex ?? "—"}`)), step(-1), step(1));
  }));
  restore?.focus();
}

/** つまみだけでポインターを捕捉し、離した時に一度だけ確定する。 */
export function addOrderHandles(list: HTMLElement, ids: string[], commit: (ids: string[]) => void) {
  if (ids.length < 2) return;
  const rows = Array.from(list.children) as HTMLElement[];
  rows.forEach((row, from) => {
    const grip = h("span", { className: "bd-order-grip", title: "ドラッグで並べ替え" });
    grip.setAttribute("aria-hidden", "true");
    row.insertBefore(grip, row.firstChild);
    grip.onpointerdown = event => {
      if (event.button !== 0 || !event.isPrimary || list.querySelector(".bd-dragging")) return;
      const pointer = event.pointerId;
      grip.setPointerCapture(pointer);
      row.classList.add("bd-dragging");
      let target = from;
      const clear = () => rows[target].classList.remove("bd-drop-before", "bd-drop-after");
      const update = (y: number) => {
        clear();
        const bounds = list.getBoundingClientRect();
        if (y < bounds.top + 18) list.scrollTop -= 12;
        if (y > bounds.bottom - 18) list.scrollTop += 12;
        target = 0;
        rows.forEach((item, i) => {
          if (i === from) return;
          const rect = item.getBoundingClientRect();
          if (y > rect.top + rect.height / 2) target++;
        });
        if (target !== from) rows[target].classList.add(target < from ? "bd-drop-before" : "bd-drop-after");
      };
      grip.onpointermove = e => {
        if (e.pointerId === pointer) update(e.clientY);
      };
      const finish = (e: PointerEvent) => {
        if (e.pointerId !== pointer) return;
        grip.onpointermove = grip.onpointerup = grip.onpointercancel = grip.onlostpointercapture = null;
        row.classList.remove("bd-dragging");
        clear();
        if (e.type !== "pointerup" || target === from || !grip.isConnected) return;
        const next = [...ids];
        next.splice(from, 1);
        next.splice(target, 0, ids[from]);
        commit(next);
      };
      grip.onpointerup = grip.onpointercancel = grip.onlostpointercapture = finish;
    };
  });
}
