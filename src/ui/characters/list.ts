import type { LibraryCharacter, SessionIdentity } from "../../shared/models";
import { ApiFailure, type Api } from "../images/api";
import type { UrlCache } from "../images/url-cache";
import { button, h, uid } from "./dom";
import { STATUS_LABELS, buildPatch, characterMessage, clone, statusBadgeClass, formatUpdated, hasNpcTag, matchesQuery, nameProblem } from "./logic";
import { TOSUZU_CLASSES, TOSUZU_GRADES, isTosuzu, startTosuzu } from "./skills";
import { cardTintFor, normalizeImageColor } from "./image-color";
import { SORT_OPTIONS, parseSortOrder, sortCharacters, sortOrderValue } from "./sort";

export interface ListDeps {
  api: Api; identity: SessionIdentity; urls: UrlCache;
  open(id: string): void;
  /** 編集画面から戻ったときの知らせ。 */
  notice?: string;
}

type Filter = "all" | "draft" | "mine" | "tosuzu" | "npc";
type Kind = "general" | "tosuzu";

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
    // 「戸鈴高校」は NPC の左（夏目さんの指定 2026-12-16）。
    ...([["all", "すべて"], ["draft", "作成中"], ["mine", "自探索者"], ["tosuzu", "戸鈴高校"], ["npc", "NPC"]] as [Filter, string][]).map(([value, label]) => {
      const b = button(label, () => { filter = value; render(); });
      b.dataset.filter = value;
      return b;
    }));
  // 並べ替え（夏目さんの指定）。選んだ順は次に開いたときも使う。
  const SORT_STORAGE = "trpgtools.characterList.sort";
  let order = parseSortOrder(readStored(SORT_STORAGE));
  const sortId = uid("sort");
  const sortSelect = h("select", { id: sortId, className: "cl-sort-select" },
    ...SORT_OPTIONS.map((o) => h("option", { value: o.value, textContent: o.label })));
  sortSelect.value = sortOrderValue(order);
  sortSelect.onchange = () => { order = parseSortOrder(sortSelect.value); writeStored(SORT_STORAGE, sortOrderValue(order)); render(); };
  const sortBox = h("div", { className: "cl-sort" }, h("label", { for: sortId, textContent: "並び順" }), sortSelect);

  // 新しく作る: 作成メニューで一般探索者か戸鈴高等学校探索者かを選ぶ（夏目さんの指定 2026-12-16）。名前だけで作れる（契約 5.1）。
  let kind: Kind = "general";
  const menu = h("div", { className: "cl-create cl-menu", hidden: true });
  const nameInput = h("input", { type: "text", id: uid("new-name"), placeholder: "名前（あとで変えられます）", autocomplete: "off" });
  const choice = (options: string[], label: string) => {
    const select = h("select", { id: uid("new"), className: "cl-choice" },
      h("option", { value: "", textContent: "選択してください" }), ...options.map((value) => h("option", { value, textContent: value })));
    return { select, field: h("div", { className: "cl-field" }, h("label", { for: select.id, textContent: label }), select) };
  };
  const grade = choice(TOSUZU_GRADES, "学年");
  const klass = choice(TOSUZU_CLASSES, "クラス");
  // 学年とクラスは戸鈴高等学校探索者のときだけ選ぶ。選んだ値は「1年A組」の形のタグになる。
  const gradeClass = h("div", { className: "cl-pair" }, grade.field, klass.field);
  const createError = h("small", { className: "ce-field-error", role: "alert" });
  const createButton = h("button", { type: "submit", textContent: "作って編集する", className: "ce-primary" });
  const formTitle = h("h2", { className: "cl-menu-title" });
  const createForm = h("form", { className: "cl-create-form" },
    h("div", { className: "cl-field" }, h("label", { for: nameInput.id, textContent: "新しいキャラの名前" }), nameInput),
    gradeClass, createError,
    h("div", { className: "ce-actions" }, createButton, button("戻る", () => showMenu())));
  // 日本語入力の確定（iPhone のテンキーなど）で押された Enter をフォームの送信と取り違えない。
  // Safari は確定の Enter で isComposing が false になるので、keyCode 229 と compositionend の直後も見る。
  let composing = false;
  nameInput.addEventListener("compositionstart", () => { composing = true; });
  nameInput.addEventListener("compositionend", () => { setTimeout(() => { composing = false; }, 0); });
  nameInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (composing || event.isComposing || event.keyCode === 229)) event.preventDefault();
  });
  // 全角の「＋」は字の左右に空きがあるので、その分だけ左へ寄せて中央にそろえる（夏目さんの指定）。スマホでは右下に浮かぶ。
  const newButton = h("button", { type: "button", className: "ce-primary cl-new", onclick: () => showMenu() },
    h("span", { className: "cl-plus", textContent: "＋" }), " 新しく作る");
  newButton.querySelector(".cl-plus")?.setAttribute("aria-hidden", "true");
  const menuChoices = h("div", { className: "cl-menu-choices" },
    button("一般探索者を作成", () => showForm("general")),
    button("戸鈴高等学校探索者を作成", () => showForm("tosuzu")));
  const menuHome = h("div", { className: "cl-menu-home" }, h("h2", { className: "cl-menu-title", textContent: "作成メニュー" }), menuChoices,
    h("div", { className: "ce-actions" }, button("やめる", () => closeMenu())));
  function showMenu() {
    newButton.hidden = true;
    menu.hidden = false;
    menu.replaceChildren(menuHome);
    menu.scrollIntoView?.({ block: "nearest" });
    menuChoices.querySelector("button")?.focus();
  }
  function closeMenu() { menu.hidden = true; newButton.hidden = false; newButton.focus(); }
  function showForm(next: Kind) {
    kind = next;
    formTitle.textContent = kind === "tosuzu" ? "戸鈴高等学校探索者を作成" : "一般探索者を作成";
    gradeClass.hidden = kind !== "tosuzu";
    createError.textContent = "";
    menu.replaceChildren(formTitle, createForm);
    nameInput.focus();
  }
  createForm.onsubmit = async (event) => {
    event.preventDefault();
    const problem = nameProblem(nameInput.value);
    if (problem) { createError.textContent = problem; nameInput.focus(); return; }
    if (kind === "tosuzu" && (!grade.select.value || !klass.select.value)) {
      createError.textContent = "学年とクラスを選択してください";
      (grade.select.value ? klass.select : grade.select).focus();
      return;
    }
    createError.textContent = "";
    if (createButton.disabled) return;
    createButton.disabled = true;
    try {
      const created = await api.createCharacter(nameInput.value.trim());
      if (kind === "tosuzu") {
        // 戸鈴: 職業は学生、タグは「戸鈴高校」と「1年A組」の形の2つ、回避・隠れる・忍び歩きのその他に +15（夏目さんの決定）。
        // 作成の API は名前だけなので、作ったあとに続けて保存する（まとめて渡せる形は Issue #36 の10で相談中）。
        const work = clone(created);
        work.tags = startTosuzu(work.data, grade.select.value, klass.select.value, () => crypto.randomUUID());
        const patch = buildPatch(created, work);
        if (patch) {
          try { await api.patchCharacter(created.id, created.revision, patch); } catch { /* 作れてはいるので編集画面へ進む。保存すると固定の値がそろう */ }
        }
      }
      deps.open(created.id);
    } catch (error) {
      const failure = error instanceof ApiFailure ? error : new ApiFailure("UNKNOWN", "作れませんでした。");
      createError.textContent = `作れませんでした。${characterMessage(failure.code, failure.message)}`;
    } finally {
      createButton.disabled = false;
    }
  };

  // カードの立ち絵。カード全面に敷き、下を黒へ溶かす（Figma のキャラカードを参考に）。
  // 立ち絵の後ろにマーブル模様の丸いシェイプを敷き、イメージカラーを半透明で重ねる（夏目さんの指定・Figma のカード背景を参考に）。
  function portrait(character: LibraryCharacter): HTMLElement {
    const slot = h("span", { className: "cl-art-slot" });
    const tint = normalizeImageColor(character.data.imageColor ?? "");
    const orb = h("span", { className: tint ? "cl-orb cl-orb-tinted" : "cl-orb" });
    orb.setAttribute("aria-hidden", "true");
    // 明るさ+20（上限100）の色を乗算・不透明度80%で重ねる（夏目さんの指定）。
    if (tint) orb.style.setProperty("--cl-tint", cardTintFor(tint));
    const frame = h("span", { className: "cl-art" }, orb, slot);
    const id = character.data.portraitAssetId;
    if (!id) { slot.replaceChildren(h("span", { className: "cl-art-empty", textContent: "立ち絵なし" })); return frame; }
    urls.get(id).then((url) => { if (!destroyed) slot.replaceChildren(h("img", { src: url, alt: "", loading: "lazy" })); },
      () => { if (!destroyed) slot.replaceChildren(h("span", { className: "cl-art-empty", textContent: "表示できません" })); });
    return frame;
  }
  /** 見た目だけの飾り（読み上げは別に置いた「34歳」で行う）。 */
  function hidden<T extends HTMLElement>(element: T): T { element.setAttribute("aria-hidden", "true"); return element; }
  function card(character: LibraryCharacter): HTMLElement {
    const age = character.data.age;
    const ageText = age === null ? "---" : String(age).padStart(3, "0");
    const open = h("button", { type: "button", className: character.status === "dead" ? "cl-card cl-card-dead" : "cl-card", onclick: () => deps.open(character.id) },
      h("span", { className: "cl-plate" },
        portrait(character),
        h("span", { className: "cl-top" },
          // 作成中と死亡の札はカードに出さない（夏目さんの指定）。死亡は赤い縁と赤い名前で示し、読み上げ用の文字だけ残す。
          h("span", { className: "ce-badges cl-flags" },
            character.isDraft ? h("span", { className: "ce-visually-hidden", textContent: "作成中" }) : null,
            character.visibility === "creator" ? h("span", { className: "ce-badge", textContent: "作成者のみ" }) : null,
            character.status === "dead" ? h("span", { className: "ce-visually-hidden", textContent: STATUS_LABELS.dead }) : null,
            character.status !== "alive" && character.status !== "dead" ? h("span", { className: statusBadgeClass(character.status), textContent: STATUS_LABELS[character.status] }) : null),
          h("span", { className: "cl-age" },
            hidden(h("span", { className: "cl-age-num", textContent: ageText })),
            hidden(h("span", { className: "cl-kicker", textContent: "AGE" })),
            h("span", { className: "ce-visually-hidden", textContent: age === null ? "年齢未入力" : `${age}歳` }))),
        h("span", { className: "cl-body" },
          h("span", { className: "cl-sub", textContent: character.data.occupation || "職業未入力" }),
          h("strong", { className: character.status === "dead" ? "cl-name ce-dead-name" : "cl-name", textContent: character.name }),
          character.tags.length ? h("span", { className: "ce-badges cl-tags" },
            ...character.tags.slice(0, 3).map((tag) => h("span", { className: "ce-badge ce-badge-tag", textContent: tag }))) : null,
          h("small", { className: "cl-updated", textContent: `更新 ${formatUpdated(character.updatedAt)}` }))));
    return h("li", {}, open);
  }
  function render() {
    for (const b of Array.from(filters.querySelectorAll<HTMLButtonElement>("button"))) b.setAttribute("aria-pressed", String(b.dataset.filter === filter));
    const shown = sortCharacters(characters, order).filter((c) => matchesQuery(c, search.value) &&
      (filter === "all" || (filter === "draft" ? c.isDraft : filter === "npc" ? hasNpcTag(c) : filter === "tosuzu" ? isTosuzu(c) : c.creatorPlayerId === identity.player.id)));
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
      // 大きな見出しは英字、日本語の「キャラクター管理画面」は上の小さな添え字（夏目さんの指定）。
      h("div", { className: "ce-head-title" }, h("p", { className: "ce-kicker", textContent: "キャラクター管理画面" }), h("h1", { className: "ce-title ce-title-en", textContent: "CHARACTER LIBRARY" })),
      h("div", { className: "ce-head-actions" }, readOnly ? h("span", { className: "ce-badge", textContent: "観戦中のため閲覧のみ" }) : newButton)),
    menu, status,
    h("div", { className: "cl-tools" }, h("label", { for: searchId, className: "ce-visually-hidden", textContent: "探す" }), search, filters, sortBox),
    grid);
  grid.replaceChildren(h("li", { className: "ce-empty", textContent: "読み込んでいます…" }));
  void load();
  return { destroy() { destroyed = true; } };
}

function readStored(key: string): string | null {
  try { return globalThis.localStorage?.getItem(key) ?? null; } catch { return null; }
}
function writeStored(key: string, value: string): void {
  try { globalThis.localStorage?.setItem(key, value); } catch { /* 保存できなくても並べ替えはできる */ }
}
