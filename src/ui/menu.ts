// 上の帯のメニュー（夏目 2027-01-02）。3つの画面で同じ形。
// PC では自分の名前を押すと開き、画像ライブラリ・表示名を変更・ログアウトが並ぶ。
// スマホでは「メニュー」1つにし、帯のほかのリンクとボタン（data-menu を付けたもの）も、この中に同じ順で並べる。
import { h } from "./characters/dom";

/** 帯にあるリンク・ボタンの写しを作る。ボタンは元のボタンを押すだけなので、押せるかどうかも元に合わせる。 */
function copyOf(source: HTMLElement): HTMLElement | null {
  if (source.closest("[hidden]")) return null;
  const text = source.dataset.menu || (source.textContent ?? "").trim();
  if (source.tagName === "A") return h("a", { href: source.getAttribute("href") ?? "", textContent: text });
  const item = h("button", { type: "button", textContent: text, disabled: (source as HTMLButtonElement).disabled });
  item.onclick = () => source.click();
  return item;
}

export function setupMenu() {
  const open = document.getElementById("menu-open") as HTMLButtonElement | null;
  const list = document.getElementById("menu-list");
  const copies = document.getElementById("menu-copies");
  if (!open || !list || !copies) return;
  const close = (focusBack = false) => {
    if (list.hidden) return;
    list.hidden = true;
    open.setAttribute("aria-expanded", "false");
    if (focusBack) open.focus();
  };
  open.onclick = () => {
    if (!list.hidden) { close(); return; }
    // 場面設定の出し入れや「キャラ編集に戻る」など、帯の中身は途中で変わるので、開くたびに写し直す。
    copies.replaceChildren(...Array.from(document.querySelectorAll<HTMLElement>("[data-menu]")).map(copyOf).filter((x): x is HTMLElement => !!x));
    list.hidden = false;
    open.setAttribute("aria-expanded", "true");
  };
  // 中のどれかを押したら閉じる。開いたダイアログを閉じたあとフォーカスが戻る先になるよう、先に「メニュー」へ移しておく。
  list.addEventListener("click", (event) => { if ((event.target as HTMLElement).closest("a,button")) close(true); }, true);
  document.addEventListener("pointerdown", (event) => {
    const target = event.target as Node;
    if (!list.contains(target) && !open.contains(target)) close();
  });
  list.parentElement!.addEventListener("keydown", (event) => { if (event.key === "Escape" && !list.hidden) { event.stopPropagation(); close(true); } });
  list.parentElement!.addEventListener("focusout", (event) => {
    const next = event.relatedTarget as Node | null;
    if (next && !list.contains(next) && next !== open) close();
  });
}
