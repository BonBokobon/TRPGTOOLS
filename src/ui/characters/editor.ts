import { isViewOnly } from "../current-room";
import { portraitPanel } from "./iachara-portrait";
import { connectRoom } from "../board/connection";
import { canEditValues } from "../board/values";
import { createSyncDialog, syncBadge } from "../board/sync-dialog";
import type { BoardCharacter } from "../../shared/models";
import { resourceCurrentOptions } from "../../shared/resource-current";
import type {
  AbilityKey, CharacterFieldKey, CharacterStatus, LibraryCharacter, MythosEncounter, MythosItem, OccupationPointsFormula, AccountIdentity, Skill, SkillCategory, Spell,
} from "../../shared/models";
import { ApiFailure, type Api } from "../images/api";
import type { Lock } from "../images/lock";
import { createImagePicker } from "../images/picker";
import type { UrlCache } from "../images/url-cache";
import { askConfirm } from "../confirm";
import { button, h, uid } from "./dom";
import {
  ABILITY_KEYS, ABILITY_LABELS, AGE_MAX, OTHER_POINTS_RANGE, ROLL_FORMULAS, rollAllAbilities, rollFormula, type RollResult, HIDEABLE_FIELDS, STATUS_LABELS, buildPatch, canDelete, characterMessage,
  checkDraft, clone, damageBonusModifierProblem, previewDamageBonus, toOneLine, effectiveAbility, nameProblem, occupationTotal, parseInteger, parseTags,
  previewDerived, previewEffective, resetCurrentValues, statusBadgeClass, stepInteger,
  SKILL_BASE_ADJUST_HINT,
  ABILITY_INFO, DERIVED_INFO,
} from "./logic";
import { ccfoliaText } from "./ccfolia";
import {
  FORMULA_LABELS, SKILL_CATEGORIES, TOSUZU_ABILITY_ROLLS, TOSUZU_FORMULA_LINK, tosuzuFormulaText, TOSUZU_BONUS, TOSUZU_OCCUPATION, TOSUZU_ROLL_FORMULAS, isAcquired, isTosuzu, normalizeSkills,
  pointsLeft, rowBase, rowEffectiveBase, rowLabel, rowTotal, rowsToSkills, skillProblem, skillRows, tosuzuOutOfRange, type SkillRow,
} from "./skills";
import {
  applyIacharaImport, badAdjustment, derivedMismatches, duplicateImportSkills, hasLowerBase, iacharaViewUrl, importBlocker, iacharaImportSession, importSkills, portraitPreview, TOSUZU_TEMPLATE_DIFF_NOTE, tosuzuTemplateDiffers, type IacharaSheet, type ImportSkill,
} from "./iachara";
import { accentFor, normalizeImageColor } from "./image-color";
import { viewerPreview, type ViewerSection, type ViewerTable } from "./viewer";
import { roomHref } from "../current-room";
import { fetchOtherRooms, noOtherRooms, otherRoomsCount, otherRoomsLabel, type OtherRoomsSource } from "../other-rooms";

/** トラックパッドの細かい動きをこれだけためたら1つ動かす（マウスの1ノッチはおよそ100）。 */
const WHEEL_NOTCH = 40;

export interface EditorDeps {
  base: string;
  api: Api; identity: AccountIdentity; urls: UrlCache; lock: Lock;
  /** 一覧へ戻る。message があれば一覧に表示する。 */
  back(message?: string): void;
  /**
   * いあきゃらの閲覧ページを読む。渡さなければサーバーの POST /api/characters/:id/iachara-preview（契約 5.7）を使う。
   * 動作確認ページやテストで差し替えるためのもの。
   */
  readIachara?: (characterId: string, url: string, includePortrait: boolean) => Promise<IacharaSheet>;
  /**
   * 「他の部屋にもいる」数（Issue #55・SPEC 3.11）。渡さなければ、ページを開いたときにサーバーの
   * GET /api/characters/:id/other-rooms（契約 12.2）から取る。テストで差し替えるためのもの。
   */
  otherRooms?: OtherRoomsSource;
}
export interface Editor { readonly dirty: boolean; destroy(): void }

const TABS = [
  { id: "basic", label: "基本" }, { id: "abilities", label: "能力値・派生" }, { id: "skills", label: "技能" },
  { id: "items", label: "所持品・資産" }, { id: "person", label: "人物・経歴" }, { id: "mythos", label: "呪文・狂気" },
] as const;
type TabId = typeof TABS[number]["id"];

export function openEditor(root: HTMLElement, characterId: string, deps: EditorDeps): Editor {
  const { api, identity, urls, lock } = deps;
  const protectedReader = (c: LibraryCharacter) => c.visibility === "spoiler" && c.creatorPlayerId !== identity.player.id;
  let readOnly = isViewOnly(identity);
  let base: LibraryCharacter | null = null;
  let work: LibraryCharacter | null = null;
  let tab: TabId = "basic";
  let saving = false;
  let destroyed = false;
  let conflict = false;
  const invalid = new Set<HTMLElement>();
  let refreshers: (() => void)[] = [];
  let picker: { destroy(): void; sync(): void } | null = null;

  const status = h("p", { className: "ce-status", role: "status" });
  const setStatus = (text: string, kind: "" | "error" | "ok" | "dirty" = "") => { status.textContent = text; status.dataset.kind = kind; };

  const changed = () => { for (const refresh of refreshers) refresh(); applyAccent(); };
  /**
   * イメージカラーを設定したキャラの編集画面では、アクセントカラーをその色にする（夏目さんの指定 2026-12-15・閑さん承認、SPEC 3.6）。
   * 入力中の色をすぐ反映し、画面を離れたら元の色に戻す。暗すぎる色は読めるように明るくして使う（image-color.ts）。
   */
  function applyAccent() {
    const color = work?.data.imageColor ? normalizeImageColor(work.data.imageColor) : null;
    const style = document.documentElement.style;
    if (color) style.setProperty("--ce-accent", accentFor(color).color);
    else style.removeProperty("--ce-accent");
  }
  const W = () => work!;
  const D = () => work!.data;
  /** 母国語の言語名（契約 3.4）。空欄のあいだの表示は既定の「日本語」。 */
  const nativeLanguageName = () => D().nativeLanguageName?.trim() || "日本語";

  // 表示の切替はこの画面だけ。保存データや閲覧プレビューには影響させない。
  let revealHidden = false;
  const toggleHidden = button("非表示項目を表示", () => {
    revealHidden = !revealHidden;
    changed();
  }, "ce-small");
  function hideable(key: CharacterFieldKey, element: HTMLElement) {
    refreshers.push(() => { element.hidden = !revealHidden && D().displaySettings.hiddenFields.includes(key); });
    return element;
  }

  // ---------- 入力部品 ----------
  function field(label: string, control: HTMLElement, hint?: string): HTMLElement {
    const id = control.id || (control.id = uid("f"));
    const error = h("small", { className: "ce-field-error", id: id + "-error" });
    control.setAttribute("aria-describedby", error.id);
    return h("div", { className: "ce-field" }, h("label", { for: id, textContent: label }), control,
      hint ? h("small", { className: "ce-hint", textContent: hint }) : null, error);
  }
  function markInvalid(control: HTMLElement, message: string | null) {
    const error = document.getElementById(control.id + "-error");
    if (error) error.textContent = message ?? "";
    // 表の中の欄は下に文言を出す場所がないので、カーソルを合わせると理由が出るようにする。
    else if (message) control.title = message; else control.removeAttribute("title");
    // toggleAttribute だと aria-invalid="" になり、読み上げでは「正しい」扱いになる。
    if (message) control.setAttribute("aria-invalid", "true"); else control.removeAttribute("aria-invalid");
    if (message) invalid.add(control); else invalid.delete(control);
    if (message && control.isConnected && !syncEntry.hidden) refreshSync();
  }
  function text(get: () => string, set: (v: string) => void, opts: { multiline?: boolean; placeholder?: string } = {}) {
    const control = opts.multiline
      ? h("textarea", { value: get(), rows: 4, placeholder: opts.placeholder ?? "" })
      : h("input", { type: "text", value: get(), placeholder: opts.placeholder ?? "" });
    control.oninput = () => { set(control.value); changed(); };
    return control;
  }
  /** 1行の欄。改行は受け付けない（貼り付けた改行は空白にする）。 */
  function oneLine(get: () => string, set: (v: string) => void) {
    const control = h("input", { type: "text", value: get() });
    control.oninput = () => {
      const value = toOneLine(control.value);
      if (value !== control.value) control.value = value;
      set(value); changed();
    };
    return control;
  }
  function nullableText(get: () => string | null, set: (v: string | null) => void, placeholder = "") {
    return text(() => get() ?? "", (v) => set(v.trim() ? v : null), { placeholder });
  }
  function integer(get: () => number | null, set: (v: number | null) => void, opts: { nullable?: boolean; min?: number; max?: number; label?: string; wheel?: boolean; alignLeft?: boolean; emptyZero?: boolean } = {}) {
    const value = get();
    // emptyZero: 0 は空欄で見せる（技能の内訳。空欄は 0 として読む）。
    const control = h("input", { type: "text", inputMode: "numeric", value: value === null || (opts.emptyZero && value === 0) ? "" : String(value),
      className: opts.alignLeft ? "ce-num ce-num-left" : "ce-num", placeholder: opts.emptyZero ? "0" : "" });
    if (opts.label) control.setAttribute("aria-label", opts.label);
    control.oninput = () => {
      const parsed = parseInteger(control.value, opts);
      if (parsed.ok) { markInvalid(control, null); set(parsed.value); changed(); }
      else markInvalid(control, parsed.message);
    };
    if (opts.wheel) wheelToStep(control, opts);
    return control;
  }
  /**
   * PCで欄をクリックして選んでいるあいだだけ、マウスホイールで数を1ずつ増減する（夏目さんの指定）。
   * 選んでいない欄の上ではいつも通り画面がスクロールする。トラックパッドの細かい動きはためてから1つ動かす。
   */
  function wheelToStep(control: HTMLInputElement, opts: { nullable?: boolean; min?: number; max?: number }) {
    const finePointer = () => typeof matchMedia !== "function" || matchMedia("(pointer: fine)").matches;
    let pending = 0;
    control.addEventListener("blur", () => { pending = 0; });
    control.addEventListener("wheel", (event) => {
      const e = event as WheelEvent;
      if (document.activeElement !== control || control.readOnly || control.disabled || !finePointer()) return;
      if (Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
      e.preventDefault();
      pending += e.deltaMode === 0 ? e.deltaY : e.deltaY * 40;
      if (Math.abs(pending) < WHEEL_NOTCH) return;
      const step = pending < 0 ? 1 : -1;
      pending = 0;
      const next = stepInteger(control.value, step, opts);
      if (next === null) return;
      control.value = next;
      control.dispatchEvent(new Event("input"));
    }, { passive: false });
  }
  function select<T extends string>(options: [T, string][], get: () => T, set: (v: T) => void) {
    const control = h("select", {}, ...options.map(([value, label]) => h("option", { value, textContent: label, selected: value === get() })));
    control.onchange = () => { set(control.value as T); changed(); };
    // workers-types の Element 型と衝突するので HTMLElement として返す。
    return control as unknown as HTMLElement;
  }

  interface Column<T> { label: string; render(item: T): HTMLElement; wide?: boolean }
  /** 行を足したり消したりできる一覧。配列は丸ごと置き換える（契約 5.3）。 */
  type RowsOptions<T> = {
    /** 項目のまとまりごと開け閉めする（所持品・資産、人物・経歴、呪文・狂気のタブ）。 */
    foldable?: boolean;
    /** 行ごとにも開け閉めする（呪文・遭遇した神話生物）。閉じたときに見せる行の名前。 */
    rowName?: (item: T) => string;
    /** 追加ボタンの文言（「＋ 」のうしろ）。省略時は title。読み上げでは「○○を追加」になる（夏目 2027-01-02）。 */
    addLabel?: string;
    /** 行の見出しの呼び名。省略時は title。 */
    rowLabel?: string;
    fieldKey?: CharacterFieldKey;
    freeFields?: boolean;
  };
  function rows<T extends { id: string }>(title: string, get: () => T[], set: (v: T[]) => void, make: () => T, columns: Column<T>[], empty: string, opts: RowsOptions<T> = {}) {
    const list = h("div", { className: "ce-rows" });
    if (opts.freeFields) refreshers.push(() => {
      const hidden = D().displaySettings.hiddenFreeFieldIds;
      const items = get();
      Array.from(list.children).forEach((row, index) => {
        (row as HTMLElement).hidden = !revealHidden && hidden.includes(items[index].id);
      });
    });
    const rowLabel = opts.rowLabel ?? title;
    const render = () => {
      const items = get();
      list.replaceChildren(...(items.length ? items.map((item, index) => {
        const remove = button("この行を消す", () => { set(get().filter((x) => x.id !== item.id)); render(); changed(); }, "ce-remove");
        const fields = columns.map((column) => {
          const wrapper = field(column.label, column.render(item));
          if (column.wide) wrapper.classList.add("ce-wide");
          return wrapper;
        });
        const actions = h("div", { className: "ce-row-actions" }, remove);
        const rowName = opts.rowName;
        if (!rowName) return h("fieldset", { className: "ce-row" }, h("legend", { textContent: `${rowLabel} ${index + 1}` }), ...fields, actions);
        // 行ごとに開け閉めできる形。閉じても何の行か分かるよう、見出しに名前を出す（入力に合わせて変わる）。
        const heading = h("span", { className: "ce-row-title" });
        const showName = () => { const name = rowName(item).trim(); heading.textContent = name ? `${rowLabel} ${index + 1}：${name}` : `${rowLabel} ${index + 1}`; };
        showName();
        const details = h("details", { className: "ce-row ce-row-fold", open: rowFoldState.get(item.id) ?? true },
          h("summary", {}, heading), h("div", { className: "ce-row-body" }, ...fields, actions));
        details.addEventListener("input", showName);
        details.addEventListener("toggle", () => { rowFoldState.set(item.id, details.open); });
        return details;
      }) : empty ? [h("p", { className: "ce-empty", textContent: empty })] : []));
    };
    render();
    const add = button(`＋ ${opts.addLabel ?? title}`, () => { set([...get(), make()]); render(); changed(); (list.lastElementChild?.querySelector("input,textarea,select") as HTMLElement | null)?.focus(); }, "ce-add");
    add.setAttribute("aria-label", `${rowLabel}を追加`);
    const group = opts.foldable ? fold(title, list, add) : h("section", { className: "ce-section" }, h("h3", { textContent: title }), list, add);
    return opts.fieldKey ? hideable(opts.fieldKey, group) : group;
  }
  /**
   * 項目ごとに開け閉めできるまとまり（閑さんの指定: 所持品・資産、人物・経歴、呪文・狂気のタブ）。
   * 最初は開いている。保存や読み込み直しで画面を作り直しても、開け閉めの状態は残す。
   */
  function fold(title: string, ...children: (HTMLElement | null)[]): HTMLElement {
    const details = h("details", { className: "ce-section ce-fold", open: foldState.get(title) ?? true },
      h("summary", {}, h("h3", { textContent: title })), ...children);
    details.addEventListener("toggle", () => { foldState.set(title, details.open); });
    return details;
  }
  const foldState = new Map<string, boolean>();
  const rowFoldState = new Map<string, boolean>();
  /** 見出しの横にインフォアイコンを置き、押すと説明をポップアップで出す。タップでもクリックでも開き、閉じるボタン・Esc・外側を押すと閉じる。 */
  const infoDialog = h("dialog", { className: "ce-dialog ce-info-dialog" });
  infoDialog.setAttribute("aria-labelledby", "ce-info-title");
  infoDialog.addEventListener("click", (event) => { if (event.target === infoDialog) infoDialog.close(); });
  function infoButton(title: string, paragraphs: readonly string[]): HTMLButtonElement {
    const icon = h("button", { type: "button", className: "ce-info-btn", textContent: "i" });
    icon.setAttribute("aria-label", `${title}の説明を見る`);
    icon.setAttribute("aria-haspopup", "dialog");
    icon.onclick = () => openInfo(`${title}について`, paragraphs, icon);
    return icon;
  }
  /** 説明のポップアップを開く。閉じたら開いたボタンへフォーカスを戻す。 */
  function openInfo(heading: string, paragraphs: readonly string[], opener: HTMLElement): void {
    const close = button("閉じる", () => infoDialog.close());
    infoDialog.replaceChildren(
      h("div", { className: "ce-dialog-head" }, h("h2", { id: "ce-info-title", textContent: heading }), close),
      ...paragraphs.map((text) => h("p", { textContent: text })));
    infoDialog.onclose = () => { if (opener.isConnected) opener.focus(); };
    infoDialog.showModal();
    close.focus();
  }
  const sectionWithInfo = (title: string, info: readonly string[], ...children: (HTMLElement | null)[]) =>
    h("section", { className: "ce-section" }, h("div", { className: "ce-section-head" }, h("h3", { textContent: title }), infoButton(title, info)), ...children);
  const grid = (...children: HTMLElement[]) => h("div", { className: "ce-grid" }, ...children);
  const live = (render: () => string, className = "ce-computed") => {
    const element = h("output", { className });
    const refresh = () => { element.textContent = render(); };
    refresh();
    refreshers.push(refresh);
    return element;
  };
  const newId = () => crypto.randomUUID();
  const show = (value: number | string | null | undefined) => value === null || value === undefined || value === "" ? "—" : String(value);

  /** 「画像ライブラリで変える」で破棄して移ると決めたあとは、未保存として扱わない。 */
  let leaving = false;
  // 戻る操作でこの画面がそのまま戻ってきたときは、未保存の確認をまた出す（ぼんさんのレビュー）。
  const onPageShow = () => { leaving = false; };
  window.addEventListener("pageshow", onPageShow);
  const isDirty = () => !!base && !!work && !!buildPatch(base, work);
  // ---------- タブ: 基本 ----------
  function portraitBlock(): HTMLElement {
    const img = h("img", { alt: "立ち絵", hidden: true });
    const none = h("p", { className: "ce-empty", textContent: "立ち絵はまだありません。" });
    const clear = button("立ち絵を外す", () => { D().portraitAssetId = null; changed(); }, "");
    const actions = h("div", { className: "ce-actions" }, clear);
    let shown: string | null | undefined;
    const refresh = () => {
      const id = D().portraitAssetId;
      clear.hidden = !id;
      actions.hidden = !id;
      if (id === shown) return;
      shown = id;
      img.hidden = true;
      none.textContent = "立ち絵はまだありません。";
      none.hidden = !!id;
      if (!id) return;
      none.textContent = "読み込んでいます…";
      none.hidden = false;
      urls.get(id).then((url) => {
        if (shown !== id) return;
        img.src = url; img.hidden = false; none.hidden = true;
      }, () => {
        if (shown !== id) return;
        none.textContent = "立ち絵を表示できません（画像が見つからないか、見る権限がありません）。";
      });
    };
    refreshers.push(refresh);
    refresh();
    // 枠の右下に丸い「＋」。押すと自分の画像から選ぶ（アップロードもここから）。
    const choose = button("＋", openPicker, "ce-portrait-add");
    choose.setAttribute("aria-label", "立ち絵を選ぶ");
    choose.title = "立ち絵を選ぶ";
    // 画像ライブラリをこのキャラの立ち絵を変える画面として開く（夏目さんの案 2026-12-24）。同じタブで開く。
    const library = h("a", { className: "ce-portrait-library", href: roomHref("images.html", { character: characterId }),
      textContent: "画像ライブラリで変える", hidden: readOnly });
    // 保存していない変更があるときは、部屋の中の移動と同じ確認を出す（iPhone の Safari は離れる前の確認を出さないため）。
    library.onclick = (event) => {
      if (!isDirty() || leaving) return;
      // 別のタブで開くとき（修飾キー・中ボタン）は、この画面はそのまま残るので確認しない（ぼんさんのレビュー）。
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      void askConfirm({ title: "保存していない変更があります。", cancel: "編集に戻る", ok: "保存せずに移動" }).then((leave) => {
        if (!leave || destroyed) return;
        leaving = true; // ブラウザの離れる前の確認を重ねて出さない
        library.click();
      });
    };
    return h("div", { className: "ce-portrait" }, h("div", { className: "ce-portrait-frame" }, img, none, choose),
      actions, library);
    // 立ち絵の下の「保存を押すと反映」の説明は出さない（夏目さんの指定 2026-12-15）。
  }
  function visibilityBlock(): HTMLElement {
    const name = uid("vis");
    const warning = h("p", { className: "ce-warn", hidden: true,
      textContent: "保存すると、あなたもこのキャラを見たり編集したりできなくなります（作成者だけになります）。" });
    const option = (value: "everyone" | "spoiler" | "creator", label: string) => {
      const input = h("input", { type: "radio", name, value, disabled: value === "spoiler" && W().creatorPlayerId !== identity.player.id, checked: W().visibility === value });
      input.onchange = () => { if (input.checked) { W().visibility = value; changed(); } };
      return h("label", { className: "ce-radio" }, input, label);
    };
    refreshers.push(() => {
      warning.hidden = !(W().visibility === "creator" && base?.visibility !== "creator" && W().creatorPlayerId !== identity.player.id);
    });
    const help = h("a", { className: "ce-link-btn", textContent: "公開範囲",
      href: "../manual/pl/character-create.html#visibility", target: "_blank", rel: "noopener",
      ariaLabel: "公開範囲（マニュアルを別タブで開く）" });
    return h("fieldset", { className: "ce-section" }, h("legend", {}, help),
      option("everyone", "全体公開"), option("spoiler", "ネタバレ回避"), option("creator", "非公開"), warning);
  }
  function displayBlock(): HTMLElement {
    const hidden = () => D().displaySettings.hiddenFields;
    const boxes = HIDEABLE_FIELDS.map(({ key, label }) => {
      const input = h("input", { type: "checkbox", checked: hidden().includes(key), className: "ce-hide-toggle" });
      input.onchange = () => {
        const next = hidden().filter((k) => k !== key);
        if (input.checked) next.push(key as CharacterFieldKey);
        D().displaySettings.hiddenFields = next;
        changed();
      };
      return h("label", { className: "ce-check" }, input, label);
    });
    return h("details", { className: "ce-section ce-details" },
      h("summary", { textContent: "非表示項目設定" }),
      h("div", { className: "ce-checks" }, ...boxes));
  }
  /**
   * 非表示項目設定の下の「ほかの人からの見え方をプレビュー」（夏目さんの依頼 2026-12-17）。
   * 保存前の変更も含めて、非表示にした項目を除いた閲覧画面を出す。プレビューを終えるボタン・Esc で編集に戻る。
   */
  function viewerPreviewBlock(): HTMLElement {
    const open = button("ほかの人からの見え方をプレビュー", () => showViewerPreview(open), "ce-primary-soft");
    open.setAttribute("aria-haspopup", "dialog");
    return h("div", { className: "ce-viewer-entry" }, open);
  }
  const viewerDialog = h("dialog", { className: "ce-dialog ce-viewer-dialog" });
  viewerDialog.setAttribute("aria-labelledby", "ce-viewer-title");
  function showViewerPreview(opener: HTMLElement): void {
    const preview = viewerPreview(W());
    const end = button("プレビューを終える", () => viewerDialog.close(), "ce-primary");
    const banner = h("div", { className: "ce-viewer-banner" },
      h("div", {},
        h("h2", { id: "ce-viewer-title", textContent: "プレビュー中" }),
        preview.hiddenCount && !preview.hiddenFromOthers ? h("p", { textContent: `非表示 ${preview.hiddenCount}項目` }) : null),
      end);
    const body: HTMLElement[] = [];
    if (preview.hiddenFromOthers) {
      body.push(h("p", { className: "ce-viewer-closed", textContent: "公開範囲が「非公開」なので、ほかのユーザーにはこのキャラ自体が表示されません。" }));
    } else {
      const portrait = h("div", { className: "ce-viewer-portrait" });
      const id = D().portraitAssetId;
      if (id) {
        urls.get(id).then((url) => { portrait.replaceChildren(h("img", { src: url, alt: "立ち絵" })); }, () => { portrait.replaceChildren(h("p", { className: "ce-empty", textContent: "立ち絵を表示できません。" })); });
      } else portrait.replaceChildren(h("p", { className: "ce-empty", textContent: "立ち絵はありません。" }));
      const tableEl = (table: ViewerTable, caption: string) =>
        h("div", { className: "ce-viewer-table-wrap" },
          h("table", { className: "ce-viewer-table" },
            h("caption", { className: "ce-visually-hidden", textContent: caption }),
            h("thead", {}, h("tr", {}, ...table.headers.map((head, i) => h("th", { scope: "col", className: i ? "num" : "", textContent: head })))),
            h("tbody", {}, ...table.rows.map((cells) => h("tr", {}, ...cells.map((cell, i) =>
              i ? h("td", { className: "num", textContent: cell }) : h("th", { scope: "row", textContent: cell })))))));
      const sectionEl = (section: ViewerSection) =>
        h("section", { className: "ce-viewer-section" }, h("h3", { textContent: section.title }),
          section.table ? tableEl(section.table, section.title)
            : h("dl", {}, ...section.rows.flatMap((row) => [h("dt", { textContent: row.label }), h("dd", { textContent: row.value })])));
      // 派生値は能力値の右に並べる（夏目さんの指定 2026-12-17）。どちらかが非表示で出ないときは、残った方だけを1列で出す。
      const items: HTMLElement[] = [];
      for (let i = 0; i < preview.sections.length; i++) {
        const section = preview.sections[i];
        const next = preview.sections[i + 1];
        if (section.title === "能力値" && next?.title === "派生値") {
          items.push(h("div", { className: "ce-viewer-duo" }, sectionEl(section), sectionEl(next)));
          i++;
        } else items.push(sectionEl(section));
      }
      body.push(h("div", { className: "ce-viewer-sheet" }, portrait, h("div", { className: "ce-viewer-sections" }, ...items)));
    }
    viewerDialog.replaceChildren(banner, h("div", { className: "ce-viewer-body" }, ...body));
    viewerDialog.onclose = () => { if (opener.isConnected) opener.focus(); };
    viewerDialog.showModal();
    end.focus();
  }
  function freeFieldsBlock(): HTMLElement {
    const hiddenIds = () => D().displaySettings.hiddenFreeFieldIds;
    return rows("追記事項", () => D().freeFields, (v) => {
      D().freeFields = v;
      D().displaySettings.hiddenFreeFieldIds = hiddenIds().filter((id) => v.some((f) => f.id === id));
    }, () => ({ id: newId(), label: "", value: "" }), [
      { label: "項目名", render: (f) => text(() => f.label, (v) => { f.label = v; }) },
      { label: "内容", wide: true, render: (f) => text(() => f.value, (v) => { f.value = v; }, { multiline: true }) },
      { label: "非表示", render: (f) => { // 非表示項目設定と同じ言葉（夏目 12-28、見直し6-2）
        const input = h("input", { type: "checkbox", checked: hiddenIds().includes(f.id), className: "ce-hide-toggle" });
        input.onchange = () => {
          const next = hiddenIds().filter((id) => id !== f.id);
          if (input.checked) next.push(f.id);
          D().displaySettings.hiddenFreeFieldIds = next;
          changed();
        };
        return input;
      } },
    ], "", { freeFields: true }); // 何もないときの説明は出さない（夏目 2027-01-02）
  }
  function basicTab(): HTMLElement[] {
    const nameInput = text(() => W().name, (v) => {
      W().name = v;
      markInvalid(nameInput, nameProblem(v));
    });
    const tags = text(() => W().tags.join("、"), (v) => { W().tags = parseTags(v); }, { placeholder: "例: 継続、大学生, NPC" });
    return [
      h("div", { className: "ce-basic-top" },
        portraitBlock(),
        h("div", { className: "ce-grid" },
          field("名前（必須）", nameInput),
          hideable("furigana", field("ふりがな", text(() => D().furigana, (v) => { D().furigana = v; }))),
          // 職業〜肌の色は、PC でもスマホでも2列に並べる（夏目さんの指定 2026-12-17）。
          h("div", { className: "ce-basic-pair" },
          field("職業", occupationInput()),
          field("状態", select(Object.entries(STATUS_LABELS) as [CharacterStatus, string][], () => W().status, (v) => { W().status = v; })),
          hideable("gender", field("性別", text(() => D().gender, (v) => { D().gender = v; }))),
          hideable("age", field("年齢", integer(() => D().age, (v) => { D().age = v; }, { nullable: true, max: AGE_MAX, alignLeft: true }))),
          hideable("height", field("身長", text(() => D().height, (v) => { D().height = v; }))),
          hideable("weight", field("体重", text(() => D().weight, (v) => { D().weight = v; }))),
          hideable("origin", field("出身", text(() => D().origin, (v) => { D().origin = v; }))),
          hideable("birthday", field("誕生日", nullableText(() => D().birthday, (v) => { D().birthday = v; }))),
          hideable("hairColor", field("髪の色", text(() => D().hairColor, (v) => { D().hairColor = v; }))),
          hideable("eyeColor", field("瞳の色", text(() => D().eyeColor, (v) => { D().eyeColor = v; }))),
          hideable("skinColor", field("肌の色", text(() => D().skinColor, (v) => { D().skinColor = v; })))),
          imageColorField(),
          // タグの区切り方は欄の中の例で示す（説明文は出さない。夏目さんの指定 2026-12-15）。
          field("タグ", tags))),
      // いあきゃらから取り込むボタンは公開範囲の上（夏目さんの指定）。
      readOnly ? null : h("div", { className: "sk-import" }, button("いあきゃらから取り込む", openIachara)),
      visibilityBlock(),
      protectedReader(W()) ? null : displayBlock(),
      protectedReader(W()) ? null : viewerPreviewBlock(),
    ].filter((x): x is HTMLElement => !!x);
  }
  /** 職業。戸鈴高等学校探索者は「学生」で固定し、欄をグレーアウトする（夏目さんの指定）。 */
  function occupationInput(): HTMLElement {
    const input = text(() => D().occupation, (v) => { D().occupation = v; });
    refreshers.push(() => {
      const locked = isTosuzu(W());
      input.disabled = locked;
      input.title = locked ? `戸鈴高校の探索者は「${TOSUZU_OCCUPATION}」で固定です` : "";
      if (locked && input.value !== TOSUZU_OCCUPATION) input.value = TOSUZU_OCCUPATION;
      if (!locked && input.value !== D().occupation) input.value = D().occupation;
    });
    return input;
  }

  /** イメージカラー: 色を選ぶか #RRGGBB で入力する。「なし」でサイトの色に戻す。 */
  function imageColorField(): HTMLElement {
    const DEFAULT_SWATCH = "#3AA99F";
    const current = () => (D().imageColor ? normalizeImageColor(D().imageColor!) : null);
    const hex = h("input", { type: "text", value: current() ?? "", placeholder: "例: #3AA99F（未設定）", className: "ce-color-hex" });
    hex.setAttribute("autocomplete", "off");
    hex.setAttribute("spellcheck", "false");
    const swatch = h("input", { type: "color", value: current() ?? DEFAULT_SWATCH, className: "ce-color-swatch" });
    swatch.setAttribute("aria-label", "イメージカラーを選ぶ");
    const clear = button("なし", () => { D().imageColor = null; hex.value = ""; swatch.value = DEFAULT_SWATCH; markInvalid(hex, null); changed(); }, "ce-small");
    const refresh = () => {
      const color = current();
      clear.hidden = !color;
      swatch.classList.toggle("ce-color-unset", !color);
    };
    swatch.oninput = () => { const color = normalizeImageColor(swatch.value); if (!color) return; D().imageColor = color; hex.value = color; markInvalid(hex, null); changed(); };
    hex.oninput = () => {
      if (!hex.value.trim()) { D().imageColor = null; swatch.value = DEFAULT_SWATCH; markInvalid(hex, null); changed(); return; }
      const color = normalizeImageColor(hex.value);
      markInvalid(hex, color ? null : "#RRGGBB の形（例: #3AA99F）で入れてください。");
      if (!color) return;
      D().imageColor = color; swatch.value = color; changed();
    };
    hex.onchange = () => { const color = current(); if (color && hex.value !== color) hex.value = color; };
    refresh();
    refreshers.push(refresh);
    hex.id = uid("f");
    const error = h("small", { className: "ce-field-error", id: hex.id + "-error" });
    hex.setAttribute("aria-describedby", error.id);
    return h("div", { className: "ce-field" }, h("label", { for: hex.id, textContent: "イメージカラー" }),
      // 欄の下の説明（アクセントになること・暗い色を明るくして使うこと）は出さない（夏目さんの指定 2026-12-15）。
      h("div", { className: "ce-color-row" }, swatch, hex, clear), error);
  }

  // ---------- タブ: 能力値・派生 ----------
  function abilitiesTab(): HTMLElement[] {
    const baseInputs = new Map<AbilityKey, HTMLInputElement>();
    const currentInputs = new Map<"hp" | "mp" | "san", HTMLInputElement>();
    const setBase = (key: AbilityKey, value: number) => {
      D().abilities[key].base = value;
      const input = baseInputs.get(key);
      if (input) { input.value = String(value); markInvalid(input, null); }
    };
    // まとめて振る: 8つの基本値を標準の式で埋める。値が入っていても確認せずに上書きする（夏目さんの指定）。
    const rollAll = button("能力値をまとめて振る", () => {
      // 戸鈴高等学校探索者は戸鈴の式で振る（EDU・SIZ 2d6+3、INT 2d6+6、ほか 3d6。夏目さんの指定）。
      const results = isTosuzu(W()) ? ABILITY_KEYS.map((key) => [key, rollFormula(TOSUZU_ABILITY_ROLLS[key])] as const) : rollAllAbilities();
      for (const [key, result] of results) setBase(key, result.total);
      // HP・MP・SAN の現在値も新しい能力値に合わせる（夏目さんの指定）。
      resetCurrentValues(D());
      for (const [key, input] of currentInputs) {
        const value = D().derived[key].current;
        input.value = value === null ? "" : String(value);
        markInvalid(input, null);
      }
      changed();
      showToast(h("span", { className: "ce-toast-text", textContent: "一括で能力値をロールしました" }));
    }, "ce-primary-soft");
    // 式のボタン: 振った結果を画面端のフキダシで少しのあいだ見せるだけ（欄には入れない。夏目さんの指定）。
    // 式のボタンは、戸鈴なら 3d6・2d6+6・2d6+3、一般なら 3d6・2d6+6・3d6+3。タグを変えたら入れ替える。
    const single = h("div", { className: "ce-roll-single" });
    let singleFor: boolean | null = null;
    refreshers.push(() => {
      const tosuzu = isTosuzu(W());
      if (singleFor === tosuzu) return;
      singleFor = tosuzu;
      single.replaceChildren(...(tosuzu ? TOSUZU_ROLL_FORMULAS : ROLL_FORMULAS).map((f) => {
        const b = button(f.label, () => showRoll(rollFormula(f)), "ce-roll");
        b.setAttribute("aria-label", `${f.label}を振る`);
        return b;
      }));
    });
    // 戸鈴高等学校探索者は式が特殊なので、まとめて振るの下にリンクの文字を置き、押すと能力値ごとの式をポップアップで出す（夏目さんの依頼 2026-12-17）。
    const formulasLink = h("button", { type: "button", className: "ce-link-btn", textContent: TOSUZU_FORMULA_LINK });
    formulasLink.setAttribute("aria-haspopup", "dialog");
    formulasLink.onclick = () => openInfo(TOSUZU_FORMULA_LINK, [tosuzuFormulaText()], formulasLink);
    const formulas = h("p", { className: "ce-roll-formulas", hidden: true }, formulasLink);
    refreshers.push(() => { formulas.hidden = !isTosuzu(W()); });
    const table = h("div", { className: "ce-abilities" },
      h("div", { className: "ce-ab-head" }, h("span", { textContent: "能力値" }), h("span", { textContent: "基本値" }),
        h("span", { textContent: "補正値" }), h("span", { textContent: "一時変更" }), h("span", { textContent: "合計" })),
      ...ABILITY_KEYS.map((key) => abilityRow(key, baseInputs)));
    return [
      sectionWithInfo("能力値", ABILITY_INFO,
        h("div", { className: "ce-roll-box" }, h("div", { className: "ce-roll-all" }, rollAll, formulas), single),
        table),
      derivedSection(currentInputs),
    ];
  }
  function abilityRow(key: AbilityKey, baseInputs: Map<AbilityKey, HTMLInputElement>): HTMLElement {
    const a = () => D().abilities[key];
    const label = ABILITY_LABELS[key];
    const temporary = h("div", { className: "ce-temp" });
    const renderTemporary = () => {
      const addButton = button("＋ 一時変更", () => { a().temporaryChanges = [...a().temporaryChanges, { id: newId(), label: "", amount: 0 }]; renderTemporary(); changed(); }, "ce-add ce-small");
      addButton.setAttribute("aria-label", `${label}の一時変更を追加`);
      temporary.replaceChildren(
        ...a().temporaryChanges.map((change) => h("div", { className: "ce-temp-row" },
          text(() => change.label, (v) => { change.label = v; }, { placeholder: "理由" }),
          integer(() => change.amount, (v) => { change.amount = v ?? 0; }, { min: -Number.MAX_SAFE_INTEGER, label: `${label}の一時変更の量`, wheel: true }),
          button("消す", () => { a().temporaryChanges = a().temporaryChanges.filter((c) => c.id !== change.id); renderTemporary(); changed(); }, "ce-remove"))),
        addButton);
    };
    renderTemporary();
    const baseCell = () => {
      const input = integer(() => a().base, (v) => { a().base = v; }, { nullable: true, label: `${label}の基本値`, wheel: true });
      baseInputs.set(key, input);
      return input;
    };
    return h("div", { className: "ce-ab-row" },
      h("strong", { textContent: label }),
      baseCell(),
      integer(() => a().increase, (v) => { a().increase = v ?? 0; }, { label: `${label}の補正値`, wheel: true }),
      temporary,
      live(() => show(effectiveAbility(a()))));
  }
  function derivedSection(currentInputs: Map<"hp" | "mp" | "san", HTMLInputElement>): HTMLElement {
    const preview = () => previewDerived(D());
    const effective = () => previewEffective(D());
    // 派生値の修整値（契約 3.2 の modifier）。能力値の「修整値」（increase）とは別の値。既定0で、負数も入れられる。
    const modifier = (get: () => number, set: (v: number) => void, label: string) =>
      integer(get, (v) => set(v ?? 0), { min: -Number.MAX_SAFE_INTEGER, label, wheel: true });
    const current = (key: "hp" | "mp" | "san", label: string) => field("現在値", (() => {
      const input = integer(() => D().derived[key].current, (v) => { D().derived[key].current = v; }, { ...resourceCurrentOptions, label: `${label}の現在値` });
      input.inputMode = "text"; // Allow a minus sign on mobile keyboards.
      currentInputs.set(key, input);
      return input;
    })());
    const shown = (label: string, value: () => number | string | null) =>
      h("div", { className: "ce-field" }, h("span", { className: "ce-label", textContent: label }), live(() => show(value())));
    const resource = (key: "hp" | "mp", label: string) => {
      const max = () => D().derived[key].max;
      return h("div", { className: "ce-derived-row" },
        h("strong", { textContent: label }),
        current(key, label),
        shown("最大値（自動）", () => preview()[`${key}Max`]),
        field("最大値増減", modifier(() => max().modifier, (v) => { max().modifier = v; }, `${label}の最大値増減`)),
        shown("合計", () => effective()[`${key}Max`]));
    };
    const number = (key: "idea" | "luck" | "knowledge", label: string) => {
      const n = () => D().derived[key];
      return h("div", { className: "ce-derived-row" },
        h("strong", { textContent: label }),
        shown("自動", () => preview()[key]),
        field("補正値", modifier(() => n().modifier, (v) => { n().modifier = v; }, `${label}の補正値（派生値）`)),
        shown("合計（99まで）", () => effective()[key]));
    };
    // 説明は常には出さず、見出しの横のインフォアイコンから開く（夏目さんの依頼 2026-12-17）。
    return sectionWithInfo("派生値", DERIVED_INFO,
      resource("hp", "HP"),
      resource("mp", "MP"),
      h("div", { className: "ce-derived-row" },
        h("strong", { textContent: "SAN" }),
        current("san", "SAN"),
        shown("最大値（99−クトゥルフ神話）", () => preview().sanMax)),
      number("idea", "アイデア"),
      number("luck", "幸運"),
      number("knowledge", "知識"),
      damageBonusRow(shown));
  }

  /**
   * ダメージボーナス（契約 3.2）。補正値は BCDice の式で、自動の値に足す。式の組み立ては共有の関数に任せる。
   * 前の版で手入力した値（legacyOverride）は、補正値が空のあいだ置き換えとして使う。
   */
  function damageBonusRow(shown: (label: string, value: () => number | string | null) => HTMLElement): HTMLElement {
    const db = () => D().derived.damageBonus;
    const savedLegacy = () => base?.data.derived.damageBonus.legacyOverride ?? null;
    const savedModifier = () => base?.data.derived.damageBonus.modifier ?? "";
    const input = h("input", { type: "text", value: db().modifier, placeholder: "例: 1D4、+2、({STR}-10)/2", className: "ce-db-modifier" });
    input.setAttribute("aria-label", "ダメージボーナスの補正値");
    input.setAttribute("autocomplete", "off");
    input.setAttribute("spellcheck", "false");
    input.oninput = () => {
      const value = input.value;
      const problem = damageBonusModifierProblem(value);
      markInvalid(input, problem);
      if (problem) return;
      db().modifier = value;
      // 補正値を空に戻したときは、保存前なら前の版の値がまた使われる（サーバーも補正値を受け取らない限り外さない）。
      db().legacyOverride = !value.trim() && savedModifier() === "" ? savedLegacy() : null;
      changed();
    };
    const legacyText = h("span");
    // 「自動の値に戻す」ボタンは置かない（夏目さんの指定 2026-12-15）。補正値を入れれば前の版の値は外れる。
    const legacy = h("p", { className: "ce-hint ce-db-legacy" }, legacyText);
    const refresh = () => {
      const value = db().legacyOverride;
      legacy.hidden = value === null;
      legacyText.textContent = value === null ? "" : `前の版で手入力した値「${value}」を使っています。補正値を入れると、自動の値＋補正値に変わります。`;
    };
    refresh();
    refreshers.push(refresh);
    return h("div", { className: "ce-derived-row" },
      h("strong", { textContent: "ダメージボーナス" }),
      shown("自動", () => previewDamageBonus(D()).automatic),
      field("補正値", input),
      shown("合計", () => previewDamageBonus(D()).used),
      legacy);
  }

  // ---------- タブ: 技能（内訳入力、TASKS 1-2。2026-12-16 夏目さんが確認ページで決定） ----------
  function skillsTab(): HTMLElement[] {
    const tosuzu = isTosuzu(W());
    const rows = skillRows(D(), tosuzu, newId);
    const commit = () => { D().skills = rowsToSkills(rows, D()); changed(); };
    const formula = () => D().occupationPointsFormula;
    const detail = h("div", { className: "ce-grid" });
    const kind = select<OccupationPointsFormula["type"]>([["edu20", "EDU×20"], ["ability10Edu10", "選んだ能力値×10＋EDU×10"], ["manual", "手入力"]],
      () => formula().type, (v) => {
        D().occupationPointsFormula = v === "edu20" ? { type: "edu20" } : v === "manual" ? { type: "manual", value: occupationTotal(D()) ?? 0 } : { type: "ability10Edu10", ability: "dex" };
        renderFormula();
      });
    const renderFormula = () => {
      const f = formula();
      if (f.type === "ability10Edu10") {
        detail.replaceChildren(field("方式", kind), field("選ぶ能力値", select(ABILITY_KEYS.filter((k) => k !== "edu").map((k) => [k, ABILITY_LABELS[k]] as [Exclude<AbilityKey, "edu">, string]),
          () => f.ability, (v) => { D().occupationPointsFormula = { type: "ability10Edu10", ability: v }; })));
      } else if (f.type === "manual") {
        detail.replaceChildren(field("方式", kind), field("職業ポイント", integer(() => f.value, (v) => { D().occupationPointsFormula = { type: "manual", value: v ?? 0 }; })));
      } else detail.replaceChildren(field("方式", kind));
    };
    renderFormula();
    const formulaNow = live(() => {
      const f = formula();
      const total = occupationTotal(D());
      return (f.type === "edu20" ? "EDU×20" : f.type === "manual" ? "手入力" : `${ABILITY_LABELS[f.ability]}×10＋EDU×10`) + (total === null ? "" : ` = ${total}`);
    }, "sk-count");
    const formulaBox = h("details", { className: "ce-section ce-fold", open: foldState.get("職業ポイントの決め方") ?? false },
      h("summary", {}, h("h3", { textContent: "職業ポイントの決め方" }), formulaNow), detail);
    formulaBox.addEventListener("toggle", () => { foldState.set("職業ポイントの決め方", formulaBox.open); });

    // 作成中の案内（未入力と要調整）
    const draft = h("div", { className: "sk-draft" });
    draft.setAttribute("aria-live", "polite");
    refreshers.push(() => {
      const c = checkDraft(D());
      const p = pointsLeft(D());
      draft.hidden = c.complete;
      const items: [string, string][] = [];
      const missing = ABILITY_KEYS.filter((k) => D().abilities[k].base === null).map((k) => ABILITY_LABELS[k]);
      if (missing.length) items.push(["bad", `能力値: ${missing.join("・")} が未入力`]);
      const pt = (name: string, left: number | null): [string, string] | null =>
        left === null ? null : left > 0 ? ["", name] : left < 0 ? ["over", `${name}: ポイント超過`] : null;
      for (const item of [pt("職業ポイント", p.occupationLeft), pt("興味ポイント", p.interestLeft)]) if (item) items.push(item);
      const fix = items.some(([cls]) => cls === "over"), blank = items.some(([cls]) => cls !== "over");
      draft.replaceChildren(h("p", { className: "sk-draft-title", textContent: `作成中: ${[fix ? "要調整" : "", blank ? "未入力" : ""].filter(Boolean).join("・")}の箇所があります` }),
        ...(items.length ? [h("ul", {}, ...items.map(([cls, t]) => h("li", { className: cls, textContent: t })))] : []));
    });

    // 残りポイント（下へスクロールしても上に残す）
    const meter = (name: string, which: "occupation" | "interest") => {
      const left = h("span", { className: "sk-meter-left" });
      const sub = h("span", { className: "sk-meter-sub" });
      const bar = h("i");
      const box = h("div", { className: "sk-meter" }, h("div", { className: "sk-meter-top" }, h("span", { className: "sk-meter-name", textContent: name }), left),
        h("div", { className: "sk-bar" }, bar), sub);
      refreshers.push(() => {
        const p = pointsLeft(D());
        const total = which === "occupation" ? p.occupationTotal : p.interestTotal;
        const rest = which === "occupation" ? p.occupationLeft : p.interestLeft;
        if (total === null || rest === null) { box.dataset.state = "unknown"; left.textContent = "残---"; sub.textContent = "対応する能力値を入力してください"; bar.style.width = "0"; return; }
        const used = total - rest;
        bar.style.width = `${total > 0 ? Math.min(100, used / total * 100) : used > 0 ? 100 : 0}%`;
        sub.textContent = `${used} / ${total}`;
        box.dataset.state = rest > 0 ? "left" : rest === 0 ? "zero" : "over";
        left.textContent = `残${rest}`;
      });
      return box;
    };
    const meters = h("div", { className: "sk-meters" }, meter("職業ポイント", "occupation"), meter("興味ポイント", "interest"));
    if (typeof ResizeObserver === "function") {
      new ResizeObserver(() => { meters.closest<HTMLElement>(".ce-panel")?.style.setProperty("--sk-sticky-top", `${meters.offsetHeight}px`); }).observe(meters);
    }

    // 探す・取得技能だけ表示
    const search = h("input", { type: "search", placeholder: "技能を探す（例: 目星）" });
    search.setAttribute("aria-label", "技能を探す");
    const only = h("input", { type: "checkbox" });
    search.oninput = () => filterRows();
    only.onchange = () => filterRows();
    // 初期値の補正の説明は、「取得技能だけ表示」の下に1つだけ置く（夏目さんの依頼 2026-12-17）。
    const tools = h("div", { className: "sk-tools" }, search, h("label", { className: "sk-only" }, only, " 取得技能だけ表示"),
      h("p", { className: "sk-help" }, h("span", { textContent: "修正値" }), infoButton("修正値", [SKILL_BASE_ADJUST_HINT])));

    const rowEls = new Map<SkillRow, { el: HTMLElement; baseNum: HTMLElement | null; total: HTMLElement }>();
    const nativeLanguageInput = h("input", { type: "text", value: nativeLanguageName(), maxLength: 64, placeholder: "例: 日本語" });
    nativeLanguageInput.setAttribute("aria-label", "母国語の言語名");
    nativeLanguageInput.oninput = () => {
      D().nativeLanguageName = nativeLanguageInput.value;
      // 空欄のままでは保存できない（契約: 前後の空白を除いて1〜64文字）。ぼんさんのレビューの指摘。
      markInvalid(nativeLanguageInput, nativeLanguageInput.value.trim() ? null : "言語名を入れてください（例: 日本語）。");
      changed();
    };
    const groups = h("div");
    const headLefts: [HTMLElement, "occupation" | "interest"][] = [];
    const groupEls: { wrap: HTMLDetailsElement; count: HTMLElement; list: HTMLElement; rows: SkillRow[] }[] = [];
    const head = () => {
      const left = (which: "occupation" | "interest") => {
        const el = h("span", { className: "sk-h-left" });
        headLefts.push([el, which]);
        return el;
      };
      const el = h("div", { className: "sk-head" },
        h("span", { className: "sk-h-n", textContent: "技能" }), h("span", { className: "sk-h-b", textContent: "初期値" }),
        h("span", { className: "sk-h-o" }, "職業", left("occupation")), h("span", { className: "sk-h-i" }, "興味", left("interest")),
        h("span", { className: "sk-h-g", textContent: "成長" }), h("span", { className: "sk-h-x", textContent: "その他" }), h("span", { className: "sk-h-t", textContent: "合計" }));
      el.setAttribute("aria-hidden", "true");
      return el;
    };
    const FIELDS: [keyof Pick<Skill, "occupationPoints" | "interestPoints" | "growthPoints" | "otherPoints">, string, string][] = [
      ["occupationPoints", "職業", "o"], ["interestPoints", "興味", "i"], ["growthPoints", "成長", "g"], ["otherPoints", "その他", "x"]];
    const rowEl = (row: SkillRow): HTMLElement => {
      const k = row.skill;
      // append は Workers の型と名前がぶつかるので、子は配列に集めて replaceChildren で入れる。
      const nameParts: (HTMLElement | string)[] = [];
      const label = () => (row.std ? rowLabel(row, nativeLanguageName()) : k.name || "追加した技能");
      if (!row.std) {
        const name = h("input", { type: "text", className: "sk-custom-name", value: k.name, placeholder: "技能名" });
        name.setAttribute("aria-label", "技能名");
        name.oninput = () => { k.name = name.value; commit(); };
        nameParts.push(name, button("削除", () => removeRow(row), "ce-small sk-del"));
      } else {
        nameParts.push(h("b", { textContent: row.std.name }));
        // 母国語の言語名は、行の中の入力欄で直接入れる（夏目さんの指定 2026-12-17）。探索者ごとの値で、技能の分野ではない（契約 3.4）。
        if (row.std.key === "nativeLanguage") nameParts.push(h("span", { className: "sk-spec sk-lang" }, nativeLanguageInput));
        if (row.std.specialty !== undefined) {
          const spec = h("input", { type: "text", value: k.specialty ?? "", placeholder: "分野" });
          spec.setAttribute("aria-label", `${row.std.name}の分野`);
          spec.oninput = () => { k.specialty = spec.value; commit(); };
          nameParts.push(h("span", { className: "sk-spec" }, spec));
          if (row.extra) nameParts.push(button("削除", () => removeRow(row), "ce-small sk-del"));
          else {
            const more = button("＋ 分野", () => addSpecialty(row), "ce-small");
            more.setAttribute("aria-label", `${row.std.name}の分野を追加`);
            more.title = `${row.std.name}をもう1行増やす`;
            nameParts.push(more);
          }
        }
      }
      const nameCell = h("div", { className: "sk-name" }, ...nameParts);
      const baseCell = h("div", { className: "sk-base" });
      let baseNum: HTMLElement | null = null;
      if (!row.std) baseCell.replaceChildren(h("span", { className: "sk-base-num" }, h("span", { className: "sk-l", textContent: "初期値" }),
        integer(() => k.baseValue, (v) => { k.baseValue = v ?? 0; commit(); }, { label: `${label()}の初期値`, emptyZero: true })));
      else {
        // 標準技能の初期値は共有の一覧の値。初期値の補正（いあきゃら取り込みで初期値が小さかった技能など）がある行だけ、補正の欄を出す（契約 3.3）。
        baseNum = h("span", { className: "sk-base-v" });
        const parts: HTMLElement[] = [h("span", { className: "sk-base-num" }, h("span", { className: "sk-l", textContent: "初期値" }), baseNum)];
        if (row.std.formula) parts.push(h("small", { className: "sk-base-f", textContent: FORMULA_LABELS[row.std.formula] }));
        if (k.baseValueAdjustment !== 0) {
          const std = row.std;
          const adj = integer(() => k.baseValueAdjustment, (v) => {
            k.baseValueAdjustment = v ?? 0;
            const base = rowBase(row, D());
            markInvalid(adj, base !== null && base + k.baseValueAdjustment < 0 ? `修正後の初期値が0より下になります（初期値 ${base}）。` : null);
            commit();
          }, { label: `${label()}の初期値の修正値`, min: -Number.MAX_SAFE_INTEGER, emptyZero: true });
          adj.classList.add("sk-adj-input");
          adj.title = `${std.name}の一覧の初期値に足す数（マイナスで減らす）`;
          parts.push(h("label", { className: "sk-adj" }, h("span", { textContent: "修正値" }), adj));
        }
        baseCell.replaceChildren(...parts);
      }
      const cells = FIELDS.map(([key, name, area]) => {
        const signed = key === "otherPoints" && !row.locked;
        const input = integer(() => k[key], (v) => { k[key] = v ?? 0; commit(); }, {
          label: `${label()}の${name}`, emptyZero: true, wheel: true, ...(signed ? OTHER_POINTS_RANGE : { min: 0 }),
        });
        if (signed) input.inputMode = "text";
        // 戸鈴の回避・隠れる・忍び歩きの「その他」は +15 で固定。欄をグレーアウトして変えられないことを示す（夏目さんの指定）。
        if (key === "otherPoints" && row.locked) { input.disabled = true; input.title = `戸鈴高校の固定の +${TOSUZU_BONUS}`; }
        return h("label", { className: `sk-cell sk-c-${area}` }, h("span", { className: "sk-l", textContent: name }), input);
      });
      const total = h("div", { className: "sk-total" });
      total.setAttribute("aria-label", "合計");
      const el = h("div", { className: "sk-row" }, nameCell, baseCell, ...cells, total);
      rowEls.set(row, { el, baseNum, total });
      return el;
    };
    const renderGroups = () => {
      rowEls.clear();
      groupEls.length = 0;
      headLefts.length = 0;
      groups.replaceChildren(...SKILL_CATEGORIES.map(([cat, name]) => {
        const list = h("div", { className: "sk-group" });
        const inCat = rows.filter((row) => (row.std ? row.std.category : row.skill.category) === cat);
        const ordered = [...inCat.filter((row) => row.std), ...inCat.filter((row) => !row.std)];
        list.replaceChildren(head(), ...ordered.map(rowEl));
        const count = h("span", { className: "sk-count" });
        const add = button("＋ 技能", () => addCustom(cat), "ce-add");
        add.setAttribute("aria-label", `${name}に技能を追加`);
        const wrap = h("details", { className: "ce-section ce-fold", open: foldState.get(`skills:${cat}`) ?? true },
          h("summary", {}, h("h3", { textContent: name }), count), list, add);
        wrap.addEventListener("toggle", () => { foldState.set(`skills:${cat}`, wrap.open); });
        groupEls.push({ wrap, count, list, rows: ordered });
        return wrap;
      }));
      refreshRows();
    };
    const refreshRows = () => {
      const p = pointsLeft(D());
      for (const [el, which] of headLefts) {
        const rest = which === "occupation" ? p.occupationLeft : p.interestLeft;
        el.textContent = rest === null ? "残---" : `残${rest}`;
        el.classList.toggle("over", rest !== null && rest < 0);
        el.classList.toggle("zero", rest === 0);
      }
      for (const [row, { el, baseNum, total }] of rowEls) {
        total.textContent = String(rowTotal(row, D()));
        el.classList.toggle("sk-on", isAcquired(row));
        if (baseNum) {
          const base = rowEffectiveBase(row, D());
          baseNum.textContent = base === null ? "—" : String(base);
        }
      }
      filterRows();
    };
    const filterRows = () => {
      const q = search.value.trim();
      for (const [row, { el }] of rowEls) el.hidden = (only.checked && !isAcquired(row)) || (q !== "" && !rowLabel(row, nativeLanguageName()).includes(q));
      for (const g of groupEls) {
        const on = g.rows.filter(isAcquired).length;
        g.count.textContent = on ? `取得技能数 ${on}` : "";
        g.wrap.hidden = (q !== "" || only.checked) && !g.rows.some((row) => !rowEls.get(row)?.el.hidden);
      }
    };
    refreshers.push(refreshRows);
    const addSpecialty = (src: SkillRow) => {
      // 分野違いの行も同じ標準技能の key のまま（契約 3.3.2）。
      const row: SkillRow = { skill: { ...src.skill, id: newId(), specialty: "", baseValueAdjustment: 0, occupationPoints: 0, interestPoints: 0, growthPoints: 0, otherPoints: 0, growthChecked: false },
        std: src.std, extra: true, locked: false, stored: false };
      rows.splice(rows.indexOf(src) + 1 + rows.filter((r) => r.extra && r.std === src.std).length, 0, row);
      renderGroups(); commit();
      rowEls.get(row)?.el.querySelector<HTMLInputElement>(".sk-spec input")?.focus();
    };
    const removeRow = (row: SkillRow) => { rows.splice(rows.indexOf(row), 1); renderGroups(); commit(); };
    const addCustom = (category: SkillCategory) => {
      const row: SkillRow = { skill: { id: newId(), key: null, name: "", category, specialty: null, baseValue: 0, baseValueAdjustment: 0, occupationPoints: 0, interestPoints: 0,
        growthPoints: 0, otherPoints: 0, growthChecked: false, isCustom: true }, std: null, extra: false, locked: false, stored: false };
      rows.push(row);
      renderGroups(); commit();
      rowEls.get(row)?.el.querySelector<HTMLInputElement>("input")?.focus();
    };
    renderGroups();
    return [draft, formulaBox, meters, tools, groups];
  }

  // ---------- タブ: 所持品・資産 ----------
  function itemsTab(): HTMLElement[] {
    const pair = (get: () => { current: number | null; max: number | null }, label: string) => h("div", { className: "ce-pair" },
      integer(() => get().current, (v) => { get().current = v; }, { nullable: true, label: `${label}の現在` }),
      h("span", { textContent: "／" }),
      integer(() => get().max, (v) => { get().max = v; }, { nullable: true, label: `${label}の最大` }));
    return [
      rows("所持品", () => D().inventory, (v) => { D().inventory = v; }, () => ({ id: newId(), name: "", quantity: 1, memo: "" }), [
        { label: "名前", render: (x) => text(() => x.name, (v) => { x.name = v; }) },
        { label: "数", render: (x) => integer(() => x.quantity, (v) => { x.quantity = v ?? 0; }, { wheel: true, alignLeft: true }) },
        { label: "メモ", wide: true, render: (x) => text(() => x.memo, (v) => { x.memo = v; }) },
      ], "所持品はまだありません。", { fieldKey: "inventory", foldable: true, rowName: (x) => x.name }),
      rows("武器", () => D().weapons, (v) => { D().weapons = v; }, () => ({
        id: newId(), name: "", skill: "", damage: "", range: "", attacksPerRound: "",
        durability: { current: null, max: null }, ammunition: { current: null, max: null }, malfunctionNumber: "", memo: "",
      }), [
        { label: "名前", render: (x) => text(() => x.name, (v) => { x.name = v; }) },
        { label: "使う技能", render: (x) => text(() => x.skill, (v) => { x.skill = v; }) },
        { label: "ダメージ", render: (x) => text(() => x.damage, (v) => { x.damage = v; }, { placeholder: "例: 1D10" }) },
        { label: "射程", render: (x) => text(() => x.range, (v) => { x.range = v; }) },
        { label: "攻撃回数", render: (x) => text(() => x.attacksPerRound, (v) => { x.attacksPerRound = v; }) },
        { label: "耐久力（現在／最大）", render: (x) => pair(() => x.durability, "耐久力") },
        { label: "弾数（現在／最大）", render: (x) => pair(() => x.ammunition, "弾数") },
        { label: "故障ナンバー", render: (x) => text(() => x.malfunctionNumber, (v) => { x.malfunctionNumber = v; }) },
        { label: "メモ", wide: true, render: (x) => text(() => x.memo, (v) => { x.memo = v; }) },
      ], "武器はまだありません。", { fieldKey: "weapons", foldable: true, rowName: (x) => x.name }),
      fold("資産",
        grid(hideable("cash", field("現金", text(() => D().cash, (v) => { D().cash = v; }))),
          hideable("income", field("収入", text(() => D().income, (v) => { D().income = v; })))),
        hideable("assets", field("資産", text(() => D().assets, (v) => { D().assets = v; }, { multiline: true })))),
      rows("不動産", () => D().realEstate, (v) => { D().realEstate = v; }, () => ({ id: newId(), name: "", address: "", memo: "" }), [
        { label: "名称", render: (x) => text(() => x.name, (v) => { x.name = v; }) },
        // 住所は1行（契約 3.6）。貼り付けで改行が入っても空白に置き換える。
        { label: "住所", wide: true, render: (x) => oneLine(() => x.address, (v) => { x.address = v; }) },
        { label: "メモ", wide: true, render: (x) => text(() => x.memo, (v) => { x.memo = v; }) },
      ], "不動産はまだありません。", { fieldKey: "realEstate", foldable: true, rowName: (x) => x.name }),
    ];
  }

  // ---------- タブ: 人物・経歴 ----------
  function personTab(): HTMLElement[] {
    // 項目ごとに開け閉めできるよう、1項目ずつのまとまりにする。見出しが欄の名前を兼ねる。
    const block = (label: string, key: "personality" | "appearance" | "familyAndFriends" | "backstory" | "memo") => {
      const control = text(() => D()[key], (v) => { D()[key] = v; }, { multiline: true });
      control.setAttribute("aria-label", label);
      return hideable(key, fold(label, control));
    };
    return [block("性格", "personality"), block("容姿", "appearance"), block("家族・友人", "familyAndFriends"),
      block("経歴", "backstory"), block("メモ", "memo"),
      // 追記事項（自由な項目）は人物・経歴のタブに置く（夏目さんの指定）。
      freeFieldsBlock()];
  }

  // ---------- タブ: 呪文・狂気 ----------
  function mythosTab(): HTMLElement[] {
    return [
      // 呪文と遭遇した神話生物は1件ずつの行（契約 3.6、閑さんの決定）。値はどれも自由な文字列で、形式は決めない。
      rows("呪文", () => D().spells, (v) => { D().spells = v; }, (): Spell => ({ id: newId(), name: "", rulebookPage: "", cost: "", range: "", rounds: "", effect: "" }), [
        { label: "名称", render: (x) => text(() => x.name, (v) => { x.name = v; }) },
        { label: "参照ルールブックページ", render: (x) => text(() => x.rulebookPage, (v) => { x.rulebookPage = v; }, { placeholder: "例: 基本p.250" }) },
        { label: "コスト", render: (x) => text(() => x.cost, (v) => { x.cost = v; }, { placeholder: "例: MP5・SAN1D6" }) },
        { label: "射程", render: (x) => text(() => x.range, (v) => { x.range = v; }) },
        { label: "必要ラウンド数", render: (x) => text(() => x.rounds, (v) => { x.rounds = v; }, { placeholder: "例: 1ラウンド、5分" }) },
        { label: "効果", wide: true, render: (x) => text(() => x.effect, (v) => { x.effect = v; }, { multiline: true }) },
      ], "呪文はまだありません。", { fieldKey: "spells", foldable: true, rowName: (x) => x.name }),
      rows("遭遇した神話生物", () => D().mythosEncounters, (v) => { D().mythosEncounters = v; }, (): MythosEncounter => ({ id: newId(), scenario: "", creature: "" }), [
        { label: "シナリオ", render: (x) => text(() => x.scenario, (v) => { x.scenario = v; }) },
        { label: "神話生物", render: (x) => text(() => x.creature, (v) => { x.creature = v; }) },
      ], "遭遇した神話生物はまだありません。", { fieldKey: "mythosEncounters", foldable: true, rowName: (x) => x.scenario, addLabel: "遭遇記録", rowLabel: "遭遇記録" }),
      rows("魔導書・アーティファクト", () => D().mythosItems, (v) => { D().mythosItems = v; }, (): MythosItem => ({ id: newId(), name: "", type: "spellbook", memo: "" }), [
        { label: "名前", render: (x) => text(() => x.name, (v) => { x.name = v; }) },
        { label: "種類", render: (x) => select<"spellbook" | "artifact">([["spellbook", "魔導書"], ["artifact", "アーティファクト"]], () => x.type, (v) => { x.type = v; }) },
        { label: "メモ", wide: true, render: (x) => text(() => x.memo, (v) => { x.memo = v; }) },
      ], "魔導書・アーティファクトはまだありません。", { fieldKey: "mythosItems", foldable: true, rowName: (x) => x.name, addLabel: "魔導書・AF" }),
      rows("傷跡", () => D().scars, (v) => { D().scars = v; }, () => ({ id: newId(), description: "", createdAt: null, memo: "" }), [
        { label: "内容", wide: true, render: (x) => text(() => x.description, (v) => { x.description = v; }) },
        { label: "いつ", render: (x) => nullableText(() => x.createdAt, (v) => { x.createdAt = v; }, "例: シナリオ名、日付") },
        { label: "メモ", wide: true, render: (x) => text(() => x.memo, (v) => { x.memo = v; }) },
      ], "傷跡はまだありません。", { fieldKey: "scars", foldable: true, rowName: (x) => x.description }),
      rows("発狂", () => D().insanityRecords, (v) => { D().insanityRecords = v; }, () => ({ id: newId(), type: "", description: "", startedAt: null, endedAt: null, memo: "" }), [
        { label: "種類", render: (x) => text(() => x.type, (v) => { x.type = v; }, { placeholder: "例: 一時的狂気" }) },
        { label: "内容", wide: true, render: (x) => text(() => x.description, (v) => { x.description = v; }) },
        { label: "始まり", render: (x) => nullableText(() => x.startedAt, (v) => { x.startedAt = v; }) },
        { label: "終わり", render: (x) => nullableText(() => x.endedAt, (v) => { x.endedAt = v; }) },
        { label: "メモ", wide: true, render: (x) => text(() => x.memo, (v) => { x.memo = v; }) },
      ], "発狂の記録はまだありません。", { fieldKey: "insanityRecords", foldable: true, rowName: (x) => x.type || x.description }),
    ];
  }

  // ---------- いあきゃらから取り込む（2026-12-16 夏目さんの決定、契約 5.7） ----------
  const iaDialog = h("dialog", { className: "ce-dialog sk-ia" });
  iaDialog.setAttribute("aria-labelledby", "ia-title");
  /** 取り込みの直前に出す注意書き（契約 5.7 の文言そのまま）。 */
  const IACHARA_NOTICE = [
    "取り込めるのは、6版のシートのみです。",
    "取り込み元サービスの利用規約を遵守してください。",
    "第三者のキャラクター情報や画像を、権利者の許可なく取り込まないでください。",
    "取り込んだ情報・画像の無断転載、再配布、公開を行わないでください。",
    "画像等の著作権・利用条件については、利用者ご自身で確認してください。",
  ];
  function openIachara() {
    if (readOnly || !work) return;
    const tosuzu = isTosuzu(W());
    const readSheet = deps.readIachara ?? ((id: string, link: string, includePortrait: boolean) => api.iacharaPreview(id, link, includePortrait));
    let sheet: IacharaSheet | null = null;
    let items: ImportSkill[] = [];
    const categories = new Map<number, SkillCategory>();
    let outOfRange = false, rangeAccepted = false, adjustmentChecked = false;
    let confirmImport = () => { /* 読み込むまで押せない */ };
    // 注意書き。確認のチェックを入れるまで「読み込む」は押せない（契約 5.7「利用者の確認を得る」）。
    const agree = h("input", { type: "checkbox" });
    const notice = h("section", { className: "sk-ia-notice" },
      h("h3", { textContent: "外部サービスのデータ取り込みについて" }),
      h("p", { textContent: "本機能は、ご自身が利用・管理するキャラクター情報をCheese Nanへ移行するためのものです。" }),
      h("ul", {}, ...IACHARA_NOTICE.map((line) => h("li", { textContent: line }))),
      h("label", { className: "ce-check" }, agree, "注意書きを確認しました"));
    const url = h("input", { type: "url", placeholder: "https://iachara.com/view/…", className: "sk-ia-url" });
    url.id = uid("ia-url");
    url.setAttribute("autocomplete", "off");
    // 立ち絵も取り込むかは選べて、最初は外しておく（夏目さんの指定）。
    const portraitBox = h("input", { type: "checkbox", checked: false });
    const preview = h("div", { className: "sk-ia-preview" });
    const apply = button("確定して上書き保存", () => confirmImport(), "ce-primary");
    apply.disabled = true;
    const read = button("読み込む", () => void load());
    // リンク・立ち絵の指定・読み込んだ結果は session が持つ。プレビューは読み込んだときに送った指定で描く（PR #37 のレビュー）。
    const session = iacharaImportSession((link, includePortrait) => readSheet(W().id, link, includePortrait));
    // リンクや立ち絵の指定を変えたら、いまのプレビューと確定を無効にして、読み込み直してもらう。
    // 変えただけでは読み込まない（取得は「読み込む」か Enter のときだけ）。読み込み中の結果も使わない。
    let panel: ReturnType<typeof portraitPanel> | undefined;
    let busy = false;
    const active = () => !destroyed && iaDialog.open && iaDialog.contains(agree) && !!work && !readOnly;
    const refreshApply = () => { apply.disabled = busy || !agree.checked || !sheet || !panel?.ready; };
    const clearPanel = () => { panel?.destroy(); panel = undefined; apply.disabled = true; };
    iaDialog.onclose = () => {
      if (iaDialog.open) return;
      clearPanel();
      iaDialog.replaceChildren();
      iaDialog.onclose = null;
    };
    const invalidatePreview = (what: string) => {
      clearPanel();
      read.disabled = busy || !agree.checked;
      if (!sheet && !preview.childElementCount) return;
      sheet = null; apply.disabled = true;
      preview.replaceChildren(h("p", { className: "sk-ia-note", role: "status", textContent: `${what}を変えました。もう一度「読み込む」を押してください。` }));
    };
    portraitBox.onchange = () => { if (session.setIncludePortrait(portraitBox.checked)) invalidatePreview("立ち絵の指定"); };
    url.oninput = () => { if (session.setUrl(url.value)) invalidatePreview("リンク"); };
    read.disabled = true;
    agree.onchange = () => { refreshApply(); if (!busy) read.disabled = !agree.checked; };
    url.onkeydown = (event) => { if (event.key === "Enter") { event.preventDefault(); if (!read.disabled) void load(); } };
    const close = () => { clearPanel(); if (iaDialog.open) iaDialog.close(); };
    async function load() {
      if (!active() || read.disabled || busy) return;
      clearPanel();
      sheet = null; categories.clear(); rangeAccepted = false; adjustmentChecked = false;
      session.setUrl(url.value); session.setIncludePortrait(portraitBox.checked);
      // サーバーは https で ? や # の付かない閲覧リンクだけ受け付けるので、送る前にその形にそろえる（PR #45）。
      if (!iacharaViewUrl(url.value)) return showError(characterMessage("IACHARA_URL_INVALID", ""));
      preview.replaceChildren(h("p", { className: "sk-ia-note", textContent: "読み込んでいます…" }));
      read.disabled = true;
      busy = true;
      const result = await session.load();
      busy = false;
      if (!active()) return;
      // 読み込み中にリンクやチェックを変えたら、この結果は使わない（変えたときに「読み込む」はもう押せるようにしてある）。
      read.disabled = !agree.checked;
      if (result.status === "stale") return;
      if (result.status === "invalid-link") return showError(characterMessage("IACHARA_URL_INVALID", ""));
      // 失敗の理由ごとに文言を分ける（リンク違い・ページを読めない・表を読めない・権限がない など）。
      if (result.status === "failed") {
        const failure = result.error instanceof ApiFailure ? result.error : null;
        return showError(failure ? characterMessage(failure.code, `読み込めませんでした。${failure.message}`) : "読み込めませんでした。リンクが公開された閲覧ページか確かめてください。");
      }
      sheet = result.sheet;
      items = importSkills(sheet, tosuzu);
      render();
    }
    function showError(message: string) { preview.replaceChildren(h("p", { className: "sk-ia-err", role: "alert", textContent: message })); }
    function render() {
      const s = sheet!;

      const dl = (pairs: [string, string][]) => h("dl", { className: "sk-ia-dl" }, ...pairs.flatMap(([k, v]) => [h("dt", { textContent: k }), h("dd", { textContent: v })]));
      // 戸鈴は職業に何が書かれていても「学生」にする（夏目さんの指定）。
      const info: [string, string][] = [["名前", s.name], ...s.info.map(([k, v]): [string, string] => [k, tosuzu && k === "職業" ? `${TOSUZU_OCCUPATION}（いあきゃら: ${v}）` : v])];
      if (tosuzu && !s.info.some(([k]) => k === "職業")) info.splice(1, 0, ["職業", TOSUZU_OCCUPATION]);
      const parts: HTMLElement[] = [h("h3", { textContent: "基本情報" }), dl(info),
        h("h3", { textContent: "能力値" }), dl(ABILITY_KEYS.map((k): [string, string] => [ABILITY_LABELS[k], String(s.abilities[k])]))];
      const range = tosuzu ? tosuzuOutOfRange(s.abilities) : [];
      outOfRange = range.length > 0;
      const rangeLeft = h("p", { className: "sk-ia-note warn", role: "alert", hidden: true });
      if (outOfRange) {
        // 範囲外は注意を出し、「このまま取り込みを行う」を選んだときだけ取り込む（夏目さんの指定）。
        const box = h("input", { type: "checkbox", id: "ia-range-ok", checked: rangeAccepted });
        box.onchange = () => { rangeAccepted = box.checked; if (box.checked) rangeLeft.hidden = true; };
        parts.push(h("label", { className: "ce-check" }, box, "このまま取り込みを行う"), rangeLeft);
      }
      if (tosuzu) {
        // 戸鈴は差の中身を説明せず、差があるときだけ一番上に一文を出す（夏目さんの指定 2026-12-17）。
        if (tosuzuTemplateDiffers(s)) parts.unshift(h("p", { className: "sk-ia-note warn", textContent: TOSUZU_TEMPLATE_DIFF_NOTE }));
      } else {
        const diff = derivedMismatches(s);
        parts.push(h("h3", { textContent: "検証結果" }), h("p", { className: diff.length ? "sk-ia-note warn" : "sk-ia-note", textContent:
          (diff.length ? `${diff.map((c) => `${c.label}: いあきゃら ${c.theirs}／こちらの計算 ${c.ours}`).join("、")}。DB 以外の差は補正値に入れます。`
            : "HP・MP・DB・アイデア・幸運・知識は、能力値から計算した値といあきゃらの値が一致しました。") + `正気度の現在値は ${s.derived.san} で取り込みます。` }));
      }
      const cell = (v: number) => h("td", { className: "num", textContent: v ? String(v) : "" });
      const adjustLeft = h("p", { className: "sk-ia-note warn", role: "alert", hidden: true });
      // 同じ技能が2行あると取り込めない。いあきゃら側で1行にまとめて読み込み直してもらう（PR #37 のレビュー）。
      const duplicates = new Set(duplicateImportSkills(items));
      const dupLeft = h("p", { className: "sk-ia-note warn", role: "alert", hidden: true });
      const tableRows = items.map((item, index) => {
        const src = item.source;
        const notes: HTMLElement[] = [];
        if (item.alias) notes.push(h("span", { textContent: `読み替え: ${item.alias}` }));
        if (!item.key) {
          if (src.base >= 2) notes.push(h("span", { textContent: `初期値はいあきゃらの ${src.base} にします（取り込んだあとも編集できます）` }));
        } else if (src.base > item.ourBase) {
          notes.push(h("span", { className: "warn", textContent: `初期値がこちらより大きいです。` + (item.locked ? "" : `差 ${src.base - item.ourBase} をその他に入れます`) }));
        } else if (src.base < item.ourBase) {
          // こちらより小さい初期値は、差を「初期値の補正」に入れる。確かめて直せるように欄を出す（閑さんの決定7、契約 5.7）。
          const adj = h("input", { type: "text", inputMode: "numeric", className: "ce-num sk-ia-adj", id: `ia-adj-${index}`, value: String(item.adjustment) });
          adj.setAttribute("aria-label", `${item.label}の初期値の修正値`);
          const result = h("span", {});
          const show = () => { result.textContent = `→ 初期値 ${Math.max(0, item.ourBase + item.adjustment)}`; };
          adj.oninput = () => {
            const parsed = parseInteger(adj.value, { min: -Number.MAX_SAFE_INTEGER });
            if (parsed.ok) item.adjustment = parsed.value ?? 0; else item.adjustment = Number.NaN;
            const wrong = badAdjustment(item);
            if (wrong) adj.setAttribute("aria-invalid", "true"); else adj.removeAttribute("aria-invalid");
            show();
          };
          show();
          notes.push(h("span", { className: "warn", textContent: `初期値がこちらより ${item.ourBase - src.base} 小さいです。差を初期値の修正値に入れます。` }),
            h("label", { className: "sk-ia-adj-row" }, "修正値 ", adj, " ", result));
        }
        // 戸鈴の回避・隠れる・忍び歩きのその他は +15 の固定のまま。いあきゃらの値が違うときだけ知らせる。
        if (item.locked && src.other !== TOSUZU_BONUS) notes.push(h("span", { className: "warn", textContent: `その他は戸鈴の固定の ${TOSUZU_BONUS} にします` }));
        if (duplicates.has(index)) notes.push(h("span", { className: "warn", textContent: "同じ技能がほかの行にもあります" }));
        return h("tr", { id: `ia-row-${index}`, tabIndex: -1 }, h("th", { scope: "row", textContent: item.label }), cell(src.base), cell(src.occupation), cell(src.interest), cell(src.growth), cell(src.other),
          h("td", { className: "num", textContent: String(src.total) }), h("td", { className: "sk-ia-notes" }, h("div", { className: "sk-ia-notes-in" }, ...notes)));
      });
      parts.push(h("h3", { textContent: `技能（${items.length}）` }),
        h("div", { className: "sk-ia-scroll" }, h("table", { className: "sk-ia-table" },
          h("thead", {}, h("tr", {}, // 見出しは技能タブの表と同じ。右の列は「注意」（夏目 12-28、見直し8。「こちら」はそのまま、かっこの中の「こちら」だけ外す）。
          ...["技能", "初期値", "職業", "興味", "成長", "その他", "合計", "注意"].map((t) => h("th", { scope: "col", textContent: t })))),
          h("tbody", {}, ...tableRows))));
      if (duplicates.size) {
        const names = [...new Set([...duplicates].map((i) => `「${items[i]!.label}」`))].join("");
        parts.push(h("p", { className: "sk-ia-note warn", textContent: `${names}が2行以上あります。同じ技能は1行しか持てないので、いあきゃらで1行にまとめてから読み込み直してください。` }), dupLeft);
      }
      if (hasLowerBase(items)) {
        // 初期値の補正を確かめるまで確定しない（閑さんの決定7「利用者の手動調整が終わるまで確定できない」）。
        const box = h("input", { type: "checkbox", id: "ia-adjust-ok", checked: adjustmentChecked });
        box.onchange = () => { adjustmentChecked = box.checked; if (box.checked) adjustLeft.hidden = true; };
        parts.push(h("p", { className: "sk-ia-note warn", textContent: "初期値がこちらより小さい技能があります。表の「修正値」を確かめ、必要なら直してください。" }),
          h("p", { className: "sk-help" }, h("span", { textContent: "修正値" }), infoButton("修正値", [SKILL_BASE_ADJUST_HINT])),
          h("label", { className: "ce-check" }, box, "初期値の修正値を確認しました"), adjustLeft);
      }
      const unknown = items.map((item, index) => [item, index] as const).filter(([item]) => !item.key);
      const catLeft = h("p", { className: "sk-ia-note warn", role: "alert", hidden: true });
      if (unknown.length) {
        parts.push(h("h3", { textContent: `一覧にない技能（${unknown.length}）` }), ...unknown.map(([item, index]) => {
          const choose = h("select", { id: `ia-cat-${index}` }, h("option", { value: "", textContent: "選択してください" }),
            ...SKILL_CATEGORIES.map(([value, label]) => h("option", { value, textContent: label, selected: categories.get(index) === value })));
          choose.onchange = () => {
            if (choose.value) categories.set(index, choose.value as SkillCategory); else categories.delete(index);
            if (unknown.every(([, i]) => categories.has(i))) catLeft.hidden = true;
          };
          return h("div", { className: "sk-ia-cat" }, h("label", { for: choose.id, textContent: `${item.label}（初期値 ${item.source.base}）` }), choose);
        }), catLeft);
      }
      const portrait = portraitPreview(s, session.loaded?.includePortrait ?? false);
      panel = portraitPanel(portrait, refreshApply);
      if (portrait.kind !== "none") parts.push(h("h3", { textContent: "立ち絵" }), panel.element);
      refreshApply();
      preview.replaceChildren(...parts);
      const focusOn = (el: HTMLElement | null) => { el?.scrollIntoView?.({ block: "center" }); el?.focus(); };
      confirmImport = async () => {
        // リンクや立ち絵の指定を変えたあとは、読み込み直すまで確定しない。
        if (!active() || apply.disabled || !panel?.ready || !session.canConfirm || session.loaded?.sheet !== s) return;
        const blocker = importBlocker(items, categories, outOfRange, rangeAccepted, adjustmentChecked);
        if (blocker?.kind === "range") {
          rangeLeft.textContent = "範囲外の能力値があります";
          rangeLeft.hidden = false;
          focusOn(preview.querySelector("#ia-range-ok") as HTMLElement | null);
          return;
        }
        if (blocker?.kind === "duplicate") {
          dupLeft.textContent = "同じ技能が2行ある間は取り込めません";
          dupLeft.hidden = false;
          focusOn(preview.querySelector(`#ia-row-${blocker.index}`) as HTMLElement | null);
          return;
        }
        if (blocker?.kind === "category") {
          catLeft.textContent = "未分類の技能があります";
          catLeft.hidden = false;
          focusOn(preview.querySelector(`#ia-cat-${blocker.index}`) as HTMLElement | null);
          return;
        }
        if (blocker?.kind === "adjustment") {
          const wrong = items[blocker.index] && badAdjustment(items[blocker.index]!);
          adjustLeft.textContent = wrong ? "修正後の初期値が0より下になる技能があります" : "初期値の修正値を確認してください";
          adjustLeft.hidden = false;
          focusOn(preview.querySelector(wrong ? `#ia-adj-${blocker.index}` : "#ia-adjust-ok") as HTMLElement | null);
          return;
        }
        const current = panel;
        const original = W();
        busy = true;
        const body = iaDialog.querySelector<HTMLElement>(".sk-dialog-body")!;
        body.inert = true;
        apply.textContent = "保存の準備中…";
        refreshApply();
        const file = await current.exportFile();
        busy = false;
        if (!iaDialog.contains(agree)) return;
        body.inert = false;
        apply.textContent = "確定して上書き保存";
        refreshApply();
        if (!active() || file === null || panel !== current || apply.disabled || W() !== original) return;
        const target = clone(original);
        applyIacharaImport(target, s, categories, tosuzu, newId, items);
        work = target;
        close();
        renderAll();
        const saved = await save(file, true);
        if (!saved) {
          if (!destroyed && work === target) {
            const message = status.textContent;
            work = original;
            renderAll();
            if (message) setStatus(message, "error");
          }
          return;
        }
        showToast(h("span", { className: "ce-toast-text", textContent: `いあきゃらから${items.length}技能を取り込みました` }));
      };
    }
    iaDialog.replaceChildren(
      h("div", { className: "ce-dialog-head" }, h("h2", { id: "ia-title", textContent: "いあきゃらから取り込む" }), button("閉じる", close)),
      h("div", { className: "sk-dialog-body" },
        notice,
        h("div", { className: "sk-ia-row" }, h("div", { className: "ce-field sk-ia-url" }, h("label", { for: url.id, textContent: "いあきゃらの閲覧リンク" }), url), read),
        h("label", { className: "ce-check" }, portraitBox, "立ち絵も取り込む"),
        preview),
      h("div", { className: "sk-dialog-foot" }, button("やめる", close), apply));
    iaDialog.showModal();
    agree.focus();
  }

  // ---------- 立ち絵の選択 ----------
  const dialog = h("dialog", { className: "ce-dialog" });
  function openPicker() {
    if (readOnly) return;
    const pickerRoot = h("div");
    dialog.replaceChildren(
      h("div", { className: "ce-dialog-head" }, h("h2", { textContent: "立ち絵を選ぶ" }), button("閉じる", () => dialog.close())),
      pickerRoot);
    picker?.destroy();
    picker = createImagePicker(pickerRoot, {
      api, urls, lock,
      canSelect: () => !saving && !readOnly,
      onSelect: (asset) => { D().portraitAssetId = asset.id; changed(); dialog.close(); },
      // 立ち絵の枠（縦横 1:2）に合わせて、追加する前に切り抜く（夏目さんの指定）
      cropAspect: 1 / 2,
      allowRemove: false, // 選ぶ画面に削除は置かない。削除は画像ライブラリのページで（夏目 12-31）
    });
    dialog.showModal();
  }
  dialog.addEventListener("close", () => { picker?.destroy(); picker = null; });

  // ---------- 画面全体 ----------
  const saveButton = button("保存", () => void save(), "ce-primary");
  const fieldset = h("fieldset", { className: "ce-form", disabled: readOnly });
  const tabList = h("div", { className: "ce-tabs", role: "tablist", ariaLabel: "編集する内容" });
  const panels = h("div", { className: "ce-panels" });
  const titleText = h("h1", { className: "ce-title" });
  const badges = h("div", { className: "ce-badges" });
  // 開いたときに一度だけ取る。全体公開のキャラだけ（作成者のみのキャラは呼ばない）。取れなければ何も出さない。
  let fetchedRooms: OtherRoomsSource | null = null;
  let roomsRequested = false;
  function loadOtherRooms(character: LibraryCharacter) {
    // 「他の部屋」は今いる部屋から見た数なので、部屋を開いていないときは出さない。
    const roomId = identity.roomId;
    if (!roomId || deps.otherRooms || roomsRequested || character.visibility !== "everyone") return;
    roomsRequested = true;
    void fetchOtherRooms([character], (id) => api.otherRooms(id, roomId)).then((source) => {
      if (destroyed) return;
      fetchedRooms = source;
      changed();
    });
  }
  const otherRoomsBadge = () => {
    const label = otherRoomsLabel(otherRoomsCount(W(), deps.otherRooms ?? fetchedRooms ?? noOtherRooms));
    return label ? h("span", { className: "ce-badge ce-badge-rooms", textContent: label }) : null;
  };
  const conflictBox = h("div", { className: "ce-conflict", hidden: true, role: "alert" },
    h("p", { textContent: "他の人が先に保存しました。入力中の内容はそのまま残してあります。" }),
    h("p", { className: "ce-hint", textContent: "「最新を読み込む」を押すと、入力中の内容は消えて最新の内容になります。残したい内容は先に控えてください。" }),
    button("最新を読み込む", () => void reload(true), "ce-primary"));
  const syncDialog = createSyncDialog();
  const syncEntry = h("div", {className:"sync-entry", hidden:true});
  let onBoard: BoardCharacter | undefined;
  let refreshing = false;
  const player = {playerId:identity.player.id, role:identity.role ?? "player"};
  function staleLibrary(c: BoardCharacter) {
    return !base || conflict || (c.syncSummary?.libraryRevision ?? 0) > base.revision;
  }
  function refreshSync(hasChanges?: boolean) {
    syncEntry.replaceChildren();
    syncEntry.hidden = true;
    if (!base || !work || destroyed || !onBoard) return;
    const c = onBoard;
    syncEntry.hidden = false;
    const badInput = [...invalid].some(element => element.isConnected);
    const dirty = (hasChanges ?? !!buildPatch(base,work)) || badInput;
    const stale = staleLibrary(c);
    const sync = button("盤面へ反映…", () => {
      if (!room || destroyed || !sync.isConnected || onBoard !== c || !base || !work || staleLibrary(c) || saving || refreshing || buildPatch(base,work) ||
          [...invalid].some(element => element.isConnected)) return;
      syncDialog.open({
        character:c, connection:room, direction:"to-board",
        current: () => onBoard,
        notify: message => {
          if (!destroyed) showToast(h("span",{className:"ce-toast-text",textContent:message}));
        },
        forbidden: () => {
          if (destroyed) return;
          setStatus("このキャラは反映できません。","error");
          room?.refreshSnapshot();
          void checkAccess();
        },
        saved: direction => {
          if (destroyed) return;
          if (direction === "to-library") void refreshLibrary();
          else setStatus("盤面へ反映しました。","ok");
        },
      });
    }, "ce-small sync-open");
    sync.disabled = dirty || saving || refreshing || !!stale;
    syncEntry.appendChild(sync);
    const badge = syncBadge(c);
    if (badge) syncEntry.appendChild(badge);
    if (badInput) syncEntry.appendChild(h("span",{className:"ce-hint"}, "入力に誤りがあります。赤い欄を直してください。"));
    else if (dirty) syncEntry.appendChild(h("span",{className:"ce-hint"}, "反映する前に編集内容を保存してください。"));
    else if (stale && !refreshing && !saving) syncEntry.appendChild(button("最新のキャラを読み込む",()=>void refreshLibrary(),"ce-small"));
  }
  async function refreshLibrary() {
    if (destroyed || saving || refreshing || !base || !work || buildPatch(base,work) ||
        [...invalid].some(element => element.isConnected)) return;
    refreshing = true;
    fieldset.disabled = true;
    refreshSync();
    try { await reload(false); }
    finally {
      refreshing = false;
      if (!destroyed) { fieldset.disabled = readOnly; refreshSync(); }
    }
  }
  // 匿名化だけでは庫の閲覧権は失われない。庫の正本で確認し、下書きは読み直さない。
  function lostAccess(error: unknown) {
    if (!(error instanceof ApiFailure) || !["CHARACTER_NOT_FOUND","FORBIDDEN"].includes(error.code)) return false;
    if (!destroyed) conceal("キャラが削除されたか、閲覧できなくなりました。");
    return true;
  }
  async function checkAccess() {
    if (destroyed) return;
    try {
      const fresh = await api.character(characterId);
      if (!destroyed && base && protectedReader(fresh) && !protectedReader(base)) conceal("公開範囲が変わりました。開き直してください。");
    }
    catch (error) {
      if (!destroyed && !lostAccess(error)) setStatus("閲覧権限を確認できませんでした。再接続してください。","error");
    }
  }
  function conceal(message: string) {
    destroy();
    urls.clear();
    base = work = null;
    root.replaceChildren(h("div",{className:"ce-missing",role:"alert"},
      h("p",{},message),button("キャラクター管理画面へ戻る",()=>deps.back())));
  }
  window.addEventListener("focus",checkAccess);
  let snapshot = false;
  // キャラのページを開いている間だけ、現在の部屋の編集可能な駒を参照する。
  // 部屋を開いていないとき・途中で部屋から外れたときは、盤面との反映だけが出なくなり、キャラの編集は続けられる。
  const roomId = identity.roomId;
  const room = roomId === null ? null : connectRoom(deps.base,roomId,async()=> (await api.socketTicket(roomId)).ticket,{
    onState(state) {
      if (destroyed) return;
      const previous = onBoard;
      onBoard = state.characters.find((c): c is BoardCharacter =>
        canEditValues(c,player) && (c.libraryVisibility !== "spoiler" || c.creatorPlayerId === identity.player.id) && c.libraryCharacterId === characterId);
      if (snapshot && !onBoard) void checkAccess();
      snapshot = false;
      if (previous === onBoard) return;
      syncDialog.refresh();
      refreshSync();
      if (base && onBoard?.syncSummary && onBoard.syncSummary.libraryRevision > base.revision && !conflict) {
        void refreshLibrary();
      }
    },
    onStatus(next) {
      snapshot = next === "open";
      if (next !== "open") {
        onBoard = undefined;
        syncDialog.close();
        syncEntry.hidden = true;
        syncEntry.replaceChildren();
      }
    },
    onPresence() {},
    onRevoked(message) { if (!destroyed) conceal(message); },
  });

  const deleteButton = button("このキャラを削除", () => void remove(), "ce-danger");

  function renderAll() {
    const limited = protectedReader(W());
    readOnly = isViewOnly(identity) || limited;
    fieldset.disabled = readOnly;
    saveButton.hidden = limited;
    ccfoliaButton.hidden = limited;
    const tabs = limited ? TABS.slice(0, 3) : TABS;
    if (!tabs.some(t => t.id === tab)) tab = "basic";
    refreshers = [];
    invalid.clear();
    const builders: Record<TabId, () => HTMLElement[]> = {
      basic: basicTab, abilities: abilitiesTab, skills: skillsTab, items: itemsTab, person: personTab, mythos: mythosTab,
    };
    tabList.replaceChildren(...tabs.map(({ id, label }) => {
      const b = h("button", { type: "button", textContent: label, id: `tab-${id}` });
      b.setAttribute("role", "tab");
      b.setAttribute("aria-controls", `panel-${id}`);
      b.onclick = () => selectTab(id, true);
      b.onkeydown = (event) => {
        const index = tabs.findIndex((t) => t.id === id);
        const next = event.key === "ArrowRight" ? index + 1 : event.key === "ArrowLeft" ? index - 1 : null;
        if (next === null) return;
        event.preventDefault();
        selectTab(tabs[(next + tabs.length) % tabs.length].id, true);
      };
      return b;
    }));
    panels.replaceChildren(...tabs.map(({ id }) => {
      const panel = h("div", { id: `panel-${id}`, className: "ce-panel", role: "tabpanel" }, ...builders[id]());
      panel.setAttribute("aria-labelledby", `tab-${id}`);
      return panel;
    }));
    refreshers.push(() => {
      const settings = D().displaySettings;
      toggleHidden.hidden = !settings.hiddenFields.length && !settings.hiddenFreeFieldIds.length;
      toggleHidden.textContent = revealHidden ? "非表示項目を隠す" : "非表示項目を表示";
      titleText.textContent = W().name.trim() || "（名前なし）";
      titleText.classList.toggle("ce-dead-name", W().status === "dead");
      const draft = !checkDraft(D()).complete;
      badges.replaceChildren(...[
        draft ? h("span", { className: "ce-badge ce-badge-draft", textContent: "作成中" }) : null,
        W().visibility === "spoiler" ? h("span", { className: "ce-badge", textContent: "ネタバレ回避" }) : W().visibility === "creator" ? h("span", { className: "ce-badge", textContent: "作成者のみ" }) : null,
        // 「生存」と「死亡」の札は出さない（一覧のカードと同じ。死亡は名前の赤で示す。夏目さんの指定 2026-12-19）。
        W().status === "retired" || W().status === "missing" ? h("span", { className: statusBadgeClass(W().status), textContent: STATUS_LABELS[W().status] }) : null,
        W().status === "dead" ? h("span", { className: "ce-visually-hidden", textContent: STATUS_LABELS.dead }) : null,
        otherRoomsBadge(),
      ].filter((x): x is HTMLSpanElement => !!x));
      const dirty = !!base && !!buildPatch(base, W());
      saveButton.disabled = readOnly || saving || !dirty;
      refreshSync(dirty);
      // 保存していない変更があるあいだ、保存ボタンを画面の下に浮かせて追従させる（夏目さんの指定）。
      // 一番下の「このキャラを削除」に重ならないよう、下に余白を足す。
      headActions.toggleAttribute("data-dirty", !readOnly && dirty);
      foot.toggleAttribute("data-dirty", !readOnly && dirty);
      if (!saving && !conflict && dirty) setStatus("保存していない変更があります。", "dirty");
      else if (!saving && !conflict && status.dataset.kind !== "ok" && status.dataset.kind !== "error") setStatus("");
    });
    deleteButton.hidden = readOnly || !canDelete(W(), identity.player.id);
    selectTab(tab, false);
    changed();
  }
  function selectTab(id: TabId, focus: boolean) {
    tab = id;
    for (const b of Array.from(tabList.querySelectorAll<HTMLButtonElement>("[role=tab]"))) {
      const selected = b.id === `tab-${id}`;
      b.setAttribute("aria-selected", String(selected));
      b.tabIndex = selected ? 0 : -1;
      if (selected && focus) b.focus();
    }
    for (const panel of Array.from(panels.children)) (panel as HTMLElement).hidden = panel.id !== `panel-${id}`;
  }

  async function save(portrait?: File, importing = false): Promise<boolean> {
    if (!base || !work || saving || readOnly) return false;
    // 能力値で決まる技能の初期値（回避・母国語）と、戸鈴の職業・固定の +15 をそろえてから送る。
    const tosuzu = isTosuzu(W());
    if (tosuzu) D().occupation = TOSUZU_OCCUPATION;
    normalizeSkills(D(), tosuzu, newId);
    const bad = [...invalid].filter((element) => element.isConnected);
    const skillIssue = skillProblem(D().skills, nativeLanguageName());
    const problem = nameProblem(W().name) ?? skillIssue;
    if (problem || bad.length) {
      setStatus(problem ?? "正しくない値があります。赤く表示した欄を直してください。", "error");
      const target = bad[0];
      if (!target && skillIssue) selectTab("skills", false);
      if (target) {
        const panel = target.closest<HTMLElement>(".ce-panel");
        if (panel) selectTab(panel.id.replace("panel-", "") as TabId, false);
        target.focus();
      }
      return false;
    }
    const patch = buildPatch(base, W()) ?? (portrait ? {} : null);
    if (!patch) {
      if (importing) setStatus("取り込みによる変更はありません。");
      return false;
    }
    if (patch.visibility === "creator" && W().creatorPlayerId !== identity.player.id) {
      if (!await askConfirm({ title: "作成者だけが見られる設定で保存しますか？",
        body: "保存すると、あなたはこのキャラを見たり編集したりできなくなります。", cancel: "編集に戻る", ok: "保存する" })) return false;
      if (destroyed || saving || readOnly) return false;
    }
    saving = true;
    fieldset.disabled = true;
    setStatus("保存しています…");
    changed();
    try {
      const { data, meta } = await api.patchCharacter(base.id, base.revision, patch, portrait);
      if (destroyed) return false;
      const warning = meta?.visibilityUpdate?.warning === "FOREIGN_ASSET_WILL_BE_HIDDEN"
        ? "立ち絵に他の人の画像を使っています。画像の持ち主はこのキャラを見られなくなるため、あとで立ち絵を外すことがあります。" : "";
      if (!("data" in data)) {
        conceal(`作成者だけが見られる設定にしました。${warning}`);
        return true;
      }
      base = data;
      work = clone(data);
      conflict = false;
      conflictBox.hidden = true;
      renderAll();
      // 作成者のみ → 全体公開に変えて保存したときも、その場で件数を取りに行く（一度だけ。ぼんさんのレビュー #67）。
      loadOtherRooms(data);
      setStatus(`保存しました。${data.isDraft ? "" : "「作成中」は外れています。"}${warning}`, "ok");
      showToast(h("span", { className: "ce-toast-text", textContent: "保存しました" })); // 保存成功の吹き出し（夏目さんの指定）
      return true;
    } catch (error) {
      if (destroyed || lostAccess(error)) return false;
      const failure = error instanceof ApiFailure ? error : new ApiFailure("UNKNOWN", "保存できませんでした。");
      if (failure.code === "CHARACTER_REVISION_CONFLICT") {
        conflict = true;
        conflictBox.hidden = false;
        setStatus("保存できませんでした。他の人が先に保存しています。", "error");
      } else if (importing && (failure.code === "NETWORK" || failure.code === "IMPORT_SAVE_FAILED")) {
        setStatus("取り込みの保存を確認できませんでした。再読み込みして保存内容を確認してください。", "error");
      } else if (failure.code === "NETWORK") {
        setStatus("通信に失敗し、保存できたか確認できません。もう一度「保存」を押してください（保存済みなら、他の人が先に保存したと表示されます）。", "error");
      } else {
        const fields = failure.fields.map((f) => f.path).filter(Boolean);
        setStatus(`保存できませんでした。${characterMessage(failure.code, failure.message)}${fields.length ? `（${fields.join("、")}）` : ""}`, "error");
      }
      return false;
    } finally {
      saving = false;
      if (!destroyed) { fieldset.disabled = readOnly; changed(); }
    }
  }

  async function reload(confirmDiscard: boolean) {
    if (confirmDiscard && base && work && buildPatch(base, W())) {
      if (!await askConfirm({ title: "最新の内容を読み込みますか？", body: "入力中の内容は消えます。", cancel: "編集に戻る", ok: "破棄して読み込む" })) return;
      if (destroyed) return;
    }
    setStatus("読み込んでいます…");
    try {
      const fresh = await api.character(characterId);
      if (destroyed) return;
      base = fresh;
      work = clone(fresh);
      conflict = false;
      conflictBox.hidden = true;
      renderAll();
      loadOtherRooms(fresh);
      setStatus(confirmDiscard ? "最新の内容を読み込みました。" : "", confirmDiscard ? "ok" : "");
    } catch (error) {
      if (destroyed || lostAccess(error)) return;
      const failure = error instanceof ApiFailure ? error : new ApiFailure("UNKNOWN", "読み込めませんでした。");
      if (!base) {
        root.replaceChildren(h("div", { className: "ce-missing" },
          h("p", { textContent: characterMessage(failure.code, failure.message) }),
          button("キャラクター管理画面へ戻る", () => deps.back())));
      } else setStatus(`読み込めませんでした。${characterMessage(failure.code, failure.message)}`, "error");
    }
  }

  async function remove() {
    if (!base || readOnly) return;
    if (!await askConfirm({ title: `「${base.name}」を削除しますか？`,
      body: "盤面に出ているこのキャラも消えます（ログは残ります）。元に戻せません。", cancel: "やめる", ok: "削除する" })) return;
    if (destroyed) return;
    setStatus("削除しています…");
    try {
      await api.deleteCharacter(base.id);
      if (destroyed) return;
      deps.back(`「${base.name}」を削除しました。`);
    } catch (error) {
      if (destroyed || lostAccess(error)) return;
      const failure = error instanceof ApiFailure ? error : new ApiFailure("UNKNOWN", "削除できませんでした。");
      setStatus(`削除できませんでした。${characterMessage(failure.code, failure.message)}`, "error");
    }
  }

  // ---------- 振った結果のフキダシ ----------
  const TOAST_MS = 4000;
  const toasts = h("div", { className: "ce-toasts" });
  toasts.setAttribute("aria-live", "polite");
  const toastTimers = new Set<ReturnType<typeof setTimeout>>();
  function showToast(...content: HTMLElement[]) {
    const bubble = h("div", { className: "ce-toast", role: "status" }, ...content);
    toasts.insertBefore(bubble, toasts.firstChild);
    const timer = setTimeout(() => { toastTimers.delete(timer); bubble.remove(); }, TOAST_MS);
    toastTimers.add(timer);
  }
  function showRoll(result: RollResult) {
    const bonus = result.formula.bonus ? `+${result.formula.bonus}` : "";
    showToast(
      h("span", { className: "ce-toast-formula", textContent: result.formula.label }),
      h("strong", { className: "ce-toast-total", textContent: String(result.total) }),
      h("span", { className: "ce-toast-dice", textContent: `${result.dice.join("+")}${bonus}` }));
  }

  // ---------- ココフォリアのコマ形式で書き出す ----------
  async function copyText(text: string): Promise<boolean> {
    try {
      if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
    } catch { /* 下の方法を試す */ }
    const area = h("textarea", { value: text, readOnly: true, className: "ce-copy-buffer" });
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    area.remove();
    return ok;
  }
  const ccfoliaButton = button("ココフォリア形式でコピー", () => void (async () => {
    if (!work) return;
    const ok = await copyText(ccfoliaText(W()));
    showToast(h("span", { className: "ce-toast-text",
      textContent: ok ? "ココフォリア形式でコピーしました" : "コピーできませんでした。もう一度押してください。" }));
  })(), "ce-copy-ccfolia");

  const backButton = button("← キャラクター管理画面", () => deps.back(), "ce-back");
  const headActions = h("div", { className: "ce-head-actions" }, readOnly ? h("span", { className: "ce-badge", textContent: "観戦中のため閲覧のみ" }) : saveButton);
  const foot = h("div", { className: "ce-foot" }, ccfoliaButton, deleteButton);
  fieldset.appendChild(panels);
  root.replaceChildren(
    h("div", { className: "ce-head" },
      backButton,
      h("div", { className: "ce-head-title" }, h("p", { className: "ce-kicker", textContent: "CHARACTER" }), titleText, badges),
      headActions),
    status, conflictBox, syncEntry, toggleHidden, tabList, fieldset,
    foot,
    toasts, dialog, iaDialog, infoDialog, viewerDialog);
  setStatus("読み込んでいます…");
  void reload(false);

  function destroy() {
    window.removeEventListener("pageshow", onPageShow);
    if (destroyed) return;
    destroyed = true;
    window.removeEventListener("focus",checkAccess);
    syncDialog.close();
    room?.close();
    picker?.destroy();
    for (const modal of [dialog,iaDialog,infoDialog,viewerDialog]) if (modal.open) modal.close();
    document.documentElement.style.removeProperty("--ce-accent");
    for (const timer of toastTimers) clearTimeout(timer);
    toastTimers.clear();
    toasts.replaceChildren();
  }
  return {
    get dirty() { return !leaving && isDirty(); },
    destroy,
  };
}
