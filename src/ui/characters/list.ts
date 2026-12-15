import type { LibraryCharacter, SessionIdentity } from "../../shared/models";
import { ApiFailure, type Api } from "../images/api";
import type { UrlCache } from "../images/url-cache";
import { button, h, uid } from "./dom";
import { STATUS_LABELS, characterMessage, statusBadgeClass, formatUpdated, hasNpcTag, matchesQuery, nameProblem } from "./logic";

export interface ListDeps {
  api: Api; identity: SessionIdentity; urls: UrlCache;
  open(id: string): void;
  /** 編集画面から戻ったときの知らせ。 */
  notice?: string;
}

type Filter = "all" | "draft" | "mine" | "npc";

export function openList(root: HTMLElement, deps: ListDeps): { destroy(): void } {
  const { api, identity, urls } = deps;
  const readOnly = identity.role === "spectator";
  let characters: LibraryCharacter[] = [];
  let filter: Filter = "all";
  let destroyed = false;

  const status = h("p", { className: "ce-status", role: "status", textContent: deps.notice ?? "" });
  if (deps.notice) status.dataset.kind = "ok";
  const grid = h("ul", { className: "cl-grid" });
  const searchId = uid("search");
  const search = h("input", { type: "search", id: searchId, placeholder: "名前・職業・タグで探す" });
  search.oninput = render;
  const filters = h("div", { className: "cl-filters", role: "group", ariaLabel: "絞り込み" },
    ...([["all", "すべて"], ["draft", "作成中"], ["mine", "自探索者"], ["npc", "NPC"]] as [Filter, string][]).map(([value, label]) => {
      const b = button(label, () => { filter = value; render(); });
      b.dataset.filter = value;
      return b;
    }));

  // 新しく作る: 名前だけで作れる（契約 5.1）。
  const nameInput = h("input", { type: "text", id: uid("new-name"), placeholder: "名前（あとで変えられます）", autocomplete: "off" });
  const createError = h("small", { className: "ce-field-error", role: "alert" });
  const createButton = h("button", { type: "submit", textContent: "作って編集する", className: "ce-primary" });
  const createForm = h("form", { className: "cl-create", hidden: true },
    h("label", { for: nameInput.id, textContent: "新しいキャラの名前" }), nameInput, createError,
    h("div", { className: "ce-actions" }, createButton, button("やめる", () => { createForm.hidden = true; newButton.hidden = false; })));
  // 日本語入力の確定（iPhone のテンキーなど）で押された Enter をフォームの送信と取り違えない。
  // Safari は確定の Enter で isComposing が false になるので、keyCode 229 と compositionend の直後も見る。
  let composing = false;
  nameInput.addEventListener("compositionstart", () => { composing = true; });
  nameInput.addEventListener("compositionend", () => { setTimeout(() => { composing = false; }, 0); });
  nameInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (composing || event.isComposing || event.keyCode === 229)) event.preventDefault();
  });
  const newButton = button("＋ 新しく作る", () => { createForm.hidden = false; newButton.hidden = true; nameInput.focus(); }, "ce-primary");
  createForm.onsubmit = async (event) => {
    event.preventDefault();
    const problem = nameProblem(nameInput.value);
    createError.textContent = problem ?? "";
    if (problem || createButton.disabled) return;
    createButton.disabled = true;
    try {
      const created = await api.createCharacter(nameInput.value.trim());
      deps.open(created.id);
    } catch (error) {
      const failure = error instanceof ApiFailure ? error : new ApiFailure("UNKNOWN", "作れませんでした。");
      createError.textContent = `作れませんでした。${characterMessage(failure.code, failure.message)}`;
    } finally {
      createButton.disabled = false;
    }
  };

  function thumbnail(character: LibraryCharacter): HTMLElement {
    const frame = h("div", { className: "cl-thumb", ariaLabel: "立ち絵" });
    const id = character.data.portraitAssetId;
    if (!id) { frame.textContent = "立ち絵なし"; return frame; }
    urls.get(id).then((url) => { if (!destroyed) frame.replaceChildren(h("img", { src: url, alt: "", loading: "lazy" })); },
      () => { if (!destroyed) frame.textContent = "表示できません"; });
    return frame;
  }
  function card(character: LibraryCharacter): HTMLElement {
    const sub = [character.data.occupation, character.data.age === null ? "" : `${character.data.age}歳`].filter(Boolean).join("・");
    const open = h("button", { type: "button", className: "cl-card", onclick: () => deps.open(character.id) },
      thumbnail(character),
      h("span", { className: "cl-body" },
        h("strong", { className: character.status === "dead" ? "cl-name ce-dead-name" : "cl-name", textContent: character.name }),
        h("span", { className: "cl-sub", textContent: sub || "職業未入力" }),
        h("span", { className: "ce-badges" },
          character.isDraft ? h("span", { className: "ce-badge ce-badge-draft", textContent: "作成中" }) : null,
          character.visibility === "creator" ? h("span", { className: "ce-badge", textContent: "作成者のみ" }) : null,
          character.status !== "alive" ? h("span", { className: statusBadgeClass(character.status), textContent: STATUS_LABELS[character.status] }) : null,
          ...character.tags.slice(0, 3).map((tag) => h("span", { className: "ce-badge ce-badge-tag", textContent: tag }))),
        h("small", { className: "cl-updated", textContent: `更新 ${formatUpdated(character.updatedAt)}` })));
    return h("li", {}, open);
  }
  function render() {
    for (const b of Array.from(filters.querySelectorAll<HTMLButtonElement>("button"))) b.setAttribute("aria-pressed", String(b.dataset.filter === filter));
    const shown = characters.filter((c) => matchesQuery(c, search.value) &&
      (filter === "all" || (filter === "draft" ? c.isDraft : filter === "npc" ? hasNpcTag(c) : c.creatorPlayerId === identity.player.id)));
    grid.replaceChildren(...(shown.length ? shown.map(card) : [h("li", { className: "ce-empty",
      textContent: characters.length ? "条件に合うキャラはいません。" : "まだキャラがいません。「新しく作る」から名前だけで作れます。" })]));
  }
  async function load() {
    try {
      characters = await api.characters();
      if (destroyed) return;
      render();
    } catch (error) {
      if (destroyed) return;
      const failure = error instanceof ApiFailure ? error : new ApiFailure("UNKNOWN", "読み込めませんでした。");
      status.textContent = `一覧を読み込めませんでした。${characterMessage(failure.code, failure.message)}`;
      status.dataset.kind = "error";
    }
  }

  root.replaceChildren(
    h("div", { className: "ce-head" },
      h("div", { className: "ce-head-title" }, h("h1", { className: "ce-title", textContent: "キャラクター管理画面" })),
      h("div", { className: "ce-head-actions" }, readOnly ? h("span", { className: "ce-badge", textContent: "観戦中のため閲覧のみ" }) : newButton)),
    createForm, status,
    h("div", { className: "cl-tools" }, h("label", { for: searchId, className: "ce-visually-hidden", textContent: "探す" }), search, filters),
    grid);
  grid.replaceChildren(h("li", { className: "ce-empty", textContent: "読み込んでいます…" }));
  void load();
  return { destroy() { destroyed = true; } };
}
