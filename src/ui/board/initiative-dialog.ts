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
    const dex = initiativeDex(c);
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
