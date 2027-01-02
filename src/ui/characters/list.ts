import { isViewOnly } from "../current-room";
import type { LibraryCharacter, AccountIdentity } from "../../shared/models";
import { ApiFailure, type Api } from "../images/api";
import type { UrlCache } from "../images/url-cache";
import { button, h, uid } from "./dom";
import { STATUS_LABELS, characterMessage, statusBadgeClass, formatUpdated, nameProblem } from "./logic";
import type { CharacterTemplate } from "../../shared/models";
import { TOSUZU_CLASSES, TOSUZU_GRADES } from "./skills";
import { cardTintFor, normalizeImageColor } from "./image-color";
import { SORT_KEYS, flipSortDirection, parseSortOrder, sortCharacters, sortDirectionArrow, sortDirectionLabel, sortOrderForKey, sortOrderValue, type SortKey } from "./sort";
import noMatchArtUrl from "./images/no-match.webp";
import noMatchMapUrl from "./images/no-match-map.webp";
import { KIND_FILTERS, STATUS_FILTERS, activeConditions, conditionSummary, emptyListMessage, filterCharacters, filterToggleLabel, isPicked, listFilterValue, parseListFilter, toggleKind, toggleStatus, withFilter, type ListFilter } from "./filter";

export interface ListDeps {
  api: Api; identity: AccountIdentity; urls: UrlCache;
  open(id: string): void;
  /** 編集画面から戻ったときの知らせ。 */
  notice?: string;
  /** 編集画面から戻ったときに、一覧を読み込んだあと戻すスクロール位置（夏目さんの指定 2026-12-19）。 */
  restoreScroll?: number;
}

type Kind = "general" | "tosuzu";
/** 検索の文字の保存先（タブを閉じるまで）。退出したときと新しい招待で入るときは clearListSearch で消す。 */
const SEARCH_STORAGE = "trpgtools.characterList.search";
/** 同じタブで別の人が入ったときに、前の人の検索の文字を残さない（ぼんさんのレビュー #67）。 */
export function clearListSearch(): void { writeSession(SEARCH_STORAGE, ""); }
/** 絞り込みで誰もいないときの絵と一言の組（夏目さんの絵、2026-12-19）。 */
const NO_MATCH_ART: readonly { src: string; text: string }[] = [
  { src: noMatchArtUrl, text: "そんな奴はいねーですよ。いまのところは" },
  { src: noMatchMapUrl, text: "ええっと、どなたのことでしょうか……？" },
];
/** フェードインの遅れは、13枚目以降は12枚目と同じにする（キャラが多くても待たせない）。 */
const INTRO_MAX_STEP = 12;

export function openList(root: HTMLElement, deps: ListDeps): { destroy(): void } {
  const { api, identity, urls } = deps;
  const readOnly = isViewOnly(identity);
  let characters: LibraryCharacter[] = [];
  let destroyed = false;
  let loaded = false;
  /** 一覧に入って最初に並べるときだけ true（カードのフェードイン）。 */
  let intro = true;
  /** 誰もいないときに出す絵と一言の組（NO_MATCH_ART の番号）。当てはまる人が出たら選び直す。 */
  let noMatchPick: number | null = null;

  const status = h("p", { className: "ce-status", role: "status", textContent: deps.notice ?? "" });
  if (deps.notice) status.dataset.kind = "ok";
  const grid = h("ul", { className: "cl-grid" });
  const searchId = uid("search");
  // 検索の文字は一覧に戻っても残す（タブを閉じるまで。夏目さんの指定 2026-12-19）。絞り込みと並び順は次に開いたときも残る。
  const search = h("input", { type: "search", id: searchId, placeholder: "名前・職業・タグで探す", value: readSession(SEARCH_STORAGE) ?? "" });
  search.oninput = () => { writeSession(SEARCH_STORAGE, search.value); render(); };
  // 絞り込みは「分類」と「状態」の2列。両方に合うキャラだけを出し、片方を変えてももう片方は残す（Issue #48）。
  // 選んだ絞り込みは並び順と同じく、次に開いたときも使う。
  const FILTER_STORAGE = "trpgtools.characterList.filter";
  let filter: ListFilter = parseListFilter(readStored(FILTER_STORAGE));
  const setFilter = (next: Partial<ListFilter>) => { filter = withFilter(filter, next); writeStored(FILTER_STORAGE, listFilterValue(filter)); render(); };
  /** 絞り込みの1列。press は押したボタンの値を受け取り、新しい絞り込みを決める。 */
  const filterRow = <V extends string>(key: string, title: string, options: [V, string][], press: (value: V) => void) => {
    const label = h("span", { className: "cl-filter-label", textContent: title });
    label.setAttribute("aria-hidden", "true"); // 読み上げはまとまり（group）の名前で行う
    return h("div", { className: "cl-filter-row" }, label,
      h("div", { className: "cl-filters", role: "group", ariaLabel: `${title}で絞り込み` },
        ...options.map(([value, label]) => {
          const b = button(label, () => press(value));
          b.dataset.filter = `${key}:${value}`;
          return b;
        })));
  };
  // どちらの列も複数選べる（押すたびに付け外し。「すべて」でその列を全部外す。夏目さんの指定 2026-12-17）。
  const filters = h("div", { className: "cl-filter-block", id: uid("filters"), hidden: true },
    filterRow("kind", "分類", KIND_FILTERS, (kind) => setFilter({ kinds: toggleKind(filter.kinds, kind) })),
    filterRow("status", "状態", STATUS_FILTERS, (status) => setFilter({ statuses: toggleStatus(filter.statuses, status) })));
  // 「分類」と「状態」はひとつのボタンでまとめて開け閉めする（夏目さんの指定 2026-12-17）。最初は閉じておき、
  // 選んでいる数をボタンに出すので、閉じていても絞り込み中だとわかる。
  const filterToggle = button(filterToggleLabel(filter), () => {
    filters.hidden = !filters.hidden;
    filterToggle.setAttribute("aria-expanded", String(!filters.hidden));
  });
  filterToggle.className = "cl-filter-toggle";
  filterToggle.setAttribute("aria-expanded", "false");
  filterToggle.setAttribute("aria-controls", filters.id);
  // いま効いている条件と件数。条件があるときだけ出し、まとめて外せるボタンを添える。
  const conditionText = h("span", { className: "cl-result-text", role: "status" });
  const clearConditions = () => { search.value = ""; writeSession(SEARCH_STORAGE, ""); setFilter({ kinds: [], statuses: [] }); search.focus(); };
  // 読み上げるのは条件の文だけ（ボタンは status の外に置く）。0件のときもこの行の「条件を解除」で外せる。
  const conditionLine = h("p", { className: "cl-result", hidden: true }, conditionText, button("条件を解除", clearConditions));
  // 並べ替え（夏目さんの指定）。選んだ順は次に開いたときも使う。
  // 項目を選ぶ欄（6つ）と、向きを切り替える「↑↓」ボタン1つに分ける（夏目さんの指定 2026-12-23）。
  // 未入力はどちらの向きでも一番後ろ（sortCharacters の決まり）。
  const SORT_STORAGE = "trpgtools.characterList.sort";
  let order = parseSortOrder(readStored(SORT_STORAGE));
  const sortId = uid("sort");
  const sortSelect = h("select", { id: sortId, className: "cl-sort-select" },
    ...SORT_KEYS.map((k) => h("option", { value: k.key, textContent: k.label })));
  const sortDirection = button("", () => setOrder(flipSortDirection(order)), "cl-sort-dir");
  const showOrder = () => {
    sortSelect.value = order.key;
    sortDirection.textContent = sortDirectionArrow(order.direction);
    const label = sortDirectionLabel(order);
    sortDirection.setAttribute("aria-label", label);
    sortDirection.title = label;
  };
  const setOrder = (next: typeof order) => { order = next; writeStored(SORT_STORAGE, sortOrderValue(order)); showOrder(); render(); };
  sortSelect.onchange = () => setOrder(sortOrderForKey(sortSelect.value as SortKey));
  showOrder();
  const sortBox = h("div", { className: "cl-sort" }, h("label", { for: sortId, textContent: "並び順" }), sortSelect, sortDirection);

  // 新しく作る: 作成メニューで一般探索者か戸鈴高等学校探索者かを選ぶ（夏目さんの指定 2026-12-16）。名前だけで作れる（契約 5.1）。
  let kind: Kind = "general";
  const menu = h("div", { className: "cl-create cl-menu", hidden: true });
  const nameInput = h("input", { type: "text", id: uid("new-name"), placeholder: "名前（あとで変えられます）", autocomplete: "off" });
  const choice = (options: [string | number, string][], label: string) => {
    const select = h("select", { id: uid("new"), className: "cl-choice" },
      h("option", { value: "", textContent: "選択してください" }), ...options.map(([value, text]) => h("option", { value: String(value), textContent: text })));
    return { select, field: h("div", { className: "cl-field" }, h("label", { for: select.id, textContent: label }), select) };
  };
  const grade = choice(TOSUZU_GRADES, "学年");
  const klass = choice(TOSUZU_CLASSES, "クラス");
  // 学年とクラスは戸鈴高等学校探索者のときだけ選ぶ。作成時に探索者の種類（template）として送る（契約 3.6）。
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
      // 戸鈴: 職業は学生、タグは「戸鈴高校」と「1年A組」の形の2つ、回避・隠れる・忍び歩きのその他に +15（夏目さんの決定）。
      // これらはサーバーが作成と同時にまとめて入れる（契約 5.1）。画面は学年とクラスを送るだけ。
      const template: CharacterTemplate | undefined = kind === "tosuzu"
        ? { type: "tosuzu", grade: Number(grade.select.value) as 1 | 2 | 3, class: klass.select.value as "A" | "B" | "C" | "D" | "E" } : undefined;
      const created = await api.createCharacter(nameInput.value.trim(), template);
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
    const id = character.data.portraitAssetId;
    // 立ち絵がないときは、マーブルと立ち絵の代わりに Figma の「Character Card」（CHEESE NAN CHARACTERS CARD）の絵を敷く
    // （夏目さんの指定 2026-12-19。images/no-portrait-card.webp）。イメージカラーは重ねない。
    if (!id) return h("span", { className: "cl-art cl-art-card" }, h("span", { className: "ce-visually-hidden", textContent: "立ち絵なし" }));
    const frame = h("span", { className: "cl-art" }, orb, slot);
    urls.get(id).then((url) => { if (!destroyed) slot.replaceChildren(h("img", { src: url, alt: "", loading: "lazy" })); },
      () => { if (!destroyed) slot.replaceChildren(h("span", { className: "cl-art-empty", textContent: "表示できません" })); });
    return frame;
  }
  /**
   * 絞り込み・検索で誰も当てはまらないときは、カードの代わりに絵と一言を出す（夏目さんの指定 2026-12-19）。
   * 絵は内容の幅の80%（最大480px）、文は白の半透明で絵の幅より少し狭く。条件の行の「条件を解除」で戻せる。
   */
  function noMatch(): HTMLElement {
    // 絵と一言は2組からランダムに選ぶ（夏目さんの指定 2026-12-19）。誰もいない間は同じ組のまま（打つたびに変えない）。
    noMatchPick ??= Math.floor(Math.random() * NO_MATCH_ART.length);
    const { src, text } = NO_MATCH_ART[noMatchPick];
    return h("li", { className: "cl-none" },
      h("img", { className: "cl-none-art", src, alt: "", draggable: false }),
      h("p", { className: "cl-none-text", textContent: text }));
  }
  /** 見た目だけの飾り（読み上げは別に置いた「34歳」で行う）。 */
  function hidden<T extends HTMLElement>(element: T): T { element.setAttribute("aria-hidden", "true"); return element; }
  function tagRow(tags: readonly string[]): HTMLElement {
    const row = h("span", { className: "ce-badges cl-tags" },
      ...tags.map((tag) => h("span", { className: "ce-badge ce-badge-tag", textContent: tag })));
    if (!tags.length) row.setAttribute("aria-hidden", "true");
    // 数で打ち切らず、1行に入るだけ並べる（夏目さんの指定 2026-12-19）。入らない分は隠れる（1つ目だけなら「…」に切れる）ので、
    // 指を置いたときに全部読めるようにする。
    else row.title = tags.join("・");
    return row;
  }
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
            character.visibility === "spoiler" ? h("span", { className: "ce-badge", textContent: "ネタバレ回避" }) : character.visibility === "creator" ? h("span", { className: "ce-badge", textContent: "作成者のみ" }) : null,
            character.status === "dead" ? h("span", { className: "ce-visually-hidden", textContent: STATUS_LABELS.dead }) : null,
            character.status !== "alive" && character.status !== "dead" ? h("span", { className: statusBadgeClass(character.status), textContent: STATUS_LABELS[character.status] }) : null),
          h("span", { className: "cl-age" },
            hidden(h("span", { className: "cl-age-num", textContent: ageText })),
            hidden(h("span", { className: "cl-kicker", textContent: "AGE" })),
            h("span", { className: "ce-visually-hidden", textContent: age === null ? "年齢未入力" : `${age}歳` }))),
        h("span", { className: "cl-body" },
          h("span", { className: "cl-sub", textContent: character.data.occupation || "職業未入力" }),
          h("strong", { className: character.status === "dead" ? "cl-name ce-dead-name" : "cl-name", textContent: character.name }),
          // タグがなくてもタグの行の高さを取り、名前の位置をそろえる（夏目さんの指定）。
          tagRow(character.tags),
          h("small", { className: "cl-updated", textContent: `更新 ${formatUpdated(character.updatedAt)}` }))));
    return h("li", {}, open);
  }
  function render() {
    for (const b of Array.from(filters.querySelectorAll<HTMLButtonElement>("button"))) {
      const [key, value] = (b.dataset.filter ?? "").split(":");
      b.setAttribute("aria-pressed", String(key === "kind" ? isPicked<string>(filter.kinds, value) : isPicked<string>(filter.statuses, value)));
    }
    filterToggle.textContent = filterToggleLabel(filter);
    const shown = filterCharacters(sortCharacters(characters, order), filter, search.value, identity.player.id);
    const conditions = activeConditions(filter, search.value);
    conditionLine.hidden = !conditions.length || !loaded;
    conditionText.textContent = conditionSummary(conditions, characters.length, shown.length);
    if (!loaded) return;
    if (shown.length) noMatchPick = null;
    const empty = shown.length ? null : emptyListMessage(characters.length);
    grid.replaceChildren(...(shown.length ? shown.map(card) : [empty ? h("li", { className: "ce-empty", textContent: empty }) : noMatch()]));
    // 一覧に入ったときだけ、カードを左上から順にフェードインさせる（夏目さんの指定 2026-12-19、見本の GIF に合わせる）。
    // 検索や絞り込みで並べ直すときは動かさない。
    if (intro) {
      grid.querySelectorAll<HTMLElement>(":scope > li:not(.ce-empty)").forEach((li, i) => li.style.setProperty("--cl-i", String(Math.min(i, INTRO_MAX_STEP))));
      grid.dataset.intro = "";
      intro = false;
    } else delete grid.dataset.intro;
  }
  async function load() {
    try {
      characters = await api.characters();
      if (destroyed) return;
      loaded = true;
      render();
      if (deps.restoreScroll) window.scrollTo(0, deps.restoreScroll);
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
    h("div", { className: "cl-tools" }, h("label", { for: searchId, className: "ce-visually-hidden", textContent: "探す" }), search, sortBox, filterToggle, filters),
    conditionLine, grid);
  grid.replaceChildren(h("li", { className: "ce-empty", textContent: "読み込んでいます…" }));
  render();
  void load();
  return { destroy() { destroyed = true; } };
}

function readStored(key: string): string | null {
  try { return globalThis.localStorage?.getItem(key) ?? null; } catch { return null; }
}
function writeStored(key: string, value: string): void {
  try { globalThis.localStorage?.setItem(key, value); } catch { /* 保存できなくても並べ替えはできる */ }
}
function readSession(key: string): string | null {
  try { return globalThis.sessionStorage?.getItem(key) ?? null; } catch { return null; }
}
function writeSession(key: string, value: string): void {
  try {
    if (value) globalThis.sessionStorage?.setItem(key, value); else globalThis.sessionStorage?.removeItem(key);
  } catch { /* 残せなくても探せる */ }
}
