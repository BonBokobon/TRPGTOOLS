import type { Portrait, PortraitState } from "./portrait";
import type { UrlCache } from "./url-cache";
import { roomHref } from "../current-room";

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** キャラ編集から開いたときの、対象キャラと現在の立ち絵の表示（キャラIDは URL の ?character= で受け取る）。 */
export function createPortraitView(urls: UrlCache, portrait: () => Portrait, characterId: string) {
  const section = el("portrait");
  const heading = el("portrait-heading");
  const image = el<HTMLImageElement>("portrait-image");
  const none = el("portrait-none");
  const clear = el<HTMLButtonElement>("portrait-clear");
  const back = el<HTMLAnchorElement>("nav-characters");
  const message = el("portrait-message");
  let shown: string | null | undefined;

  section.hidden = false;
  el("library-note").hidden = true;
  // 戻るリンクは上の帯の1つだけにする（夏目さんの指定 2026-12-24）。
  back.href = roomHref("characters.html", {}, `#/c/${encodeURIComponent(characterId)}`);
  back.textContent = "キャラ編集に戻る";
  delete back.dataset.menu; // スマホでも、戻るリンクだけは「メニュー」にしまわず帯に出す
  clear.onclick = () => void portrait().save(null);

  return {
    render(state: PortraitState, locked: boolean) {
      clear.disabled = !state.characterId || state.phase !== "idle" || locked || !state.known || !state.assetId;
      heading.textContent = state.characterName ? `${state.characterName} の立ち絵` : "立ち絵を変えるキャラ";
      none.hidden = !!(state.known && state.assetId);
      none.textContent = state.phase === "loading" ? "読み込んでいます…" : !state.characterId ? "キャラを読み込めませんでした。" : "立ち絵はまだありません。";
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
      }, () => { if (shown === next) { none.hidden = false; none.textContent = "立ち絵の画像を読み込めません。"; } });
    },
  };
}
