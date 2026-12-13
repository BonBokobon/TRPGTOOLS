import type { Portrait, PortraitState } from "./portrait";
import type { UrlCache } from "./url-cache";

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** 対象キャラと現在の立ち絵の表示。 */
export function createPortraitView(urls: UrlCache, portrait: () => Portrait) {
  const input = el<HTMLInputElement>("character-id");
  const load = el<HTMLButtonElement>("character-load");
  const image = el<HTMLImageElement>("portrait-image");
  const label = el("portrait-label");
  const clear = el<HTMLButtonElement>("portrait-clear");
  const message = el("portrait-message");
  let shown: string | null = null;

  el<HTMLFormElement>("character-form").onsubmit = (event) => {
    event.preventDefault();
    void portrait().load(input.value);
  };
  clear.onclick = () => void portrait().save(null);

  return {
    render(state: PortraitState, locked: boolean) {
      load.disabled = input.disabled = state.phase === "saving";
      clear.disabled = !state.characterId || state.phase !== "idle" || locked || (state.known && !state.assetId);
      label.textContent = !state.characterId
        ? (state.phase === "loading" ? "読み込んでいます…" : "キャラを指定すると、画像を立ち絵にできます。")
        : `${state.characterName ?? state.characterId}：${!state.known ? "現在の立ち絵は不明" : state.assetId ? "現在の立ち絵" : "立ち絵なし"}`;
      message.textContent = state.message;
      message.className = state.failed ? "ip-error" : "";
      const next = state.known ? state.assetId : null;
      if (next === shown) return;
      shown = next;
      image.hidden = true;
      image.removeAttribute("src");
      if (next) void urls.get(next).then((url) => {
        if (shown !== next) return;
        image.src = url;
        image.hidden = false;
      }, () => { if (shown === next) message.textContent = "立ち絵の画像を読み込めません。"; });
    },
  };
}
