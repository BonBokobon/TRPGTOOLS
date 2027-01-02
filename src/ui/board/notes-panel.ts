// 盤面の「自分だけのメモ」パネル（notes.ts の保存の決まりを画面につなぐ）。
// 見た目の決まり: ダークモードのみ・Flexoki、入力とボタンは面取り（characters.css）、英字の見出し NOTES だけ Blanka。
import { button, h } from "../characters/dom";
import { createNotesSync, notesErrorText, notesStateText, type NotesSync, type NotesView } from "./notes";
import type { PrivateNotesWrite, PrivateRoomNotes } from "../../shared/models";

const byId = <T = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;

export interface NotesPanelDeps {
  load: () => Promise<PrivateRoomNotes>;
  save: (notes: PrivateNotesWrite, keepalive: boolean) => Promise<PrivateRoomNotes>;
  /** テストで待ち時間を短くする。 */
  delay?: number;
}

/** 部屋に入ったときに作る。退出・部屋の切り替えでは dispose() してから clearNotesPanel()。 */
export function mountNotesPanel(deps: NotesPanelDeps): NotesSync {
  let sync: NotesSync;
  const render = (v: NotesView) => renderPanel(v, sync);
  sync = createNotesSync({
    load: deps.load,
    save: (notes, options) => deps.save(notes, options.keepalive),
    onChange: render,
    delay: deps.delay,
  });
  const text = byId<HTMLTextAreaElement>("memo-text");
  text.oninput = () => sync.setMemo(text.value);
  byId<HTMLFormElement>("memo-add").onsubmit = (event) => {
    event.preventDefault();
    const input = byId<HTMLInputElement>("memo-step");
    if (sync.addStep(input.value)) input.value = "";
    else input.focus();
  };
  render(sync.view());
  void sync.start();
  return sync;
}

/** 前のセッションの内容を画面に残さない（契約 §15）。 */
export function clearNotesPanel() {
  byId("memo-steps").replaceChildren();
  byId("memo-steps-count").textContent = "";
  byId<HTMLTextAreaElement>("memo-text").value = "";
  byId<HTMLInputElement>("memo-step").value = "";
  byId("memo-state").textContent = "";
  byId("memo-problem").hidden = true;
  byId("memo-problem").replaceChildren();
  // 競合の見比べ用に覚えていた内容（全文を含む）も残さない。
  delete byId("memo-problem").dataset.key;
  byId("memo-long").hidden = true;
  document.querySelector(".bd-memo-toasts")?.remove();
}

function renderPanel(v: NotesView, sync: NotesSync) {
  const state = byId("memo-state");
  state.textContent = notesStateText(v);
  state.dataset.phase = v.phase;
  const locked = v.phase === "loading" || v.phase === "load-failed";
  byId("memo-body").toggleAttribute("aria-busy", v.phase === "loading");
  for (const el of [byId<HTMLTextAreaElement>("memo-text"), byId<HTMLInputElement>("memo-step"), byId<HTMLButtonElement>("memo-step-add")]) el.disabled = locked;

  // メモ: 打っている最中は手元の値と同じなので触らない。最新に切り替えたときだけ入れ替わる。
  const text = byId<HTMLTextAreaElement>("memo-text");
  if (text.value !== v.content.memo) text.value = v.content.memo;

  // ページを閉じるときの保存（keepalive）は 64 KiB まで。長いときは閉じる前に保存を待つよう知らせる。
  byId("memo-long").hidden = !v.tooLongForKeepalive || locked;

  // 描き直すとチェックボックスなどが入れ替わるので、押していた行の同じ場所にフォーカスを戻す。
  const list = byId("memo-steps");
  const active = document.activeElement;
  const focusRow = active && list.contains(active) ? Array.from(list.children).findIndex((li) => li.contains(active)) : -1;
  const focusPart = focusRow < 0 || !active ? "" : active.matches("input") ? "input" : active.matches(".bd-memo-remove") ? ".bd-memo-remove" : ".bd-memo-step-text";

  const steps = v.content.steps;
  const done = steps.filter((s) => s.d).length;
  byId("memo-steps-count").textContent = steps.length ? `${done}/${steps.length}` : "";
  byId("memo-steps").replaceChildren(...(steps.length ? steps.map((step, i) => {
    // チェックボックスを押すとチェック、文章を押すとクリップボードへコピー（夏目 12-22）。文章を押してもチェックは変わらない。
    const check = h("input", { type: "checkbox", checked: step.d, disabled: locked, ariaLabel: `「${step.s}」${step.d ? "の完了を外す" : "を完了にする"}` }) as HTMLInputElement;
    check.onchange = () => sync.toggleStep(i, check.checked);
    const copy = h("button", { type: "button", className: "bd-memo-step-text", textContent: step.s, title: "押すとコピーします" });
    copy.setAttribute("aria-label", `「${step.s}」をコピー`);
    copy.onclick = () => void copyStep(step.s);
    const remove = button("消す", () => {
      sync.removeStep(i);
      // 消したあとは次の行（なければ足す欄）にフォーカスを移す。
      requestAnimationFrame(() => {
        const rows = byId("memo-steps").querySelectorAll<HTMLButtonElement>(".bd-memo-remove");
        (rows[i] ?? rows[i - 1] ?? byId("memo-step")).focus();
      });
    }, "ce-small bd-memo-remove");
    remove.disabled = locked;
    remove.setAttribute("aria-label", `「${step.s}」を消す`);
    return h("li", { className: step.d ? "bd-memo-step bd-memo-done" : "bd-memo-step" },
      h("label", { className: "bd-memo-check" }, check), copy, remove);
  }) : [h("li", { className: "bd-memo-empty", textContent: locked ? "" : "まだありません。下の欄から足せます。" })]));
  if (focusPart) list.children[focusRow]?.querySelector<HTMLElement>(focusPart)?.focus({ preventScroll: true });

  renderProblem(v, sync);
}

function renderProblem(v: NotesView, sync: NotesSync) {
  const box = byId("memo-problem");
  const parts: Node[] = [];
  if (v.phase === "load-failed") {
    parts.push(h("p", { textContent: notesErrorText(v.errorCode, true) }), button("読み込み直す", () => sync.retry(), "ce-small"));
  } else if (v.phase === "failed") {
    parts.push(h("p", { textContent: notesErrorText(v.errorCode) }));
    if (v.errorCode !== "NOTES_TOO_LARGE" && v.errorCode !== "INVALID_INPUT" && v.errorCode !== "FORBIDDEN") parts.push(button("もう一度保存する", () => sync.retry(), "ce-small"));
  } else if (v.phase === "conflict") {
    parts.push(h("p", { textContent: "別の画面（ほかのタブや端末）で、このノートが先に保存されました。" }),
      h("div", { className: "bd-muted", textContent: "手元の編集は消さずに残しています。まだ保存していません。どちらにするか選んでください。" }));
    if (v.latest) {
      const latest = v.latest;
      parts.push(
        h("details", { className: "bd-memo-latest" },
          h("summary", { textContent: "先に保存された内容を見る" }),
          latest.steps.length
            ? h("ul", {}, ...latest.steps.map((s) => h("li", { textContent: `${s.d ? "☑" : "☐"} ${s.s}` })))
            : h("p", { className: "bd-muted", textContent: "チェックリストは空です。" }),
          h("p", { className: "bd-memo-latest-text", textContent: latest.memo || "（メモは空です）" })),
        h("div", { className: "bd-memo-choices" },
          button("手元の内容で上書きする", () => sync.keepMine(), "ce-small ce-primary-soft"),
          button("先に保存された内容にする（手元の編集は消えます）", () => sync.takeLatest(), "ce-small")));
    } else if (v.errorCode) {
      parts.push(h("div", { className: "bd-muted", textContent: notesErrorText(v.errorCode, true) }), button("もう一度読み込む", () => sync.retry(), "ce-small"));
    } else {
      parts.push(h("div", { className: "bd-muted", textContent: "先に保存された内容を読み込んでいます…" }));
    }
  }
  box.hidden = parts.length === 0;
  // 開いている「見る」を保ったまま描き直すと閉じてしまうので、中身が同じなら入れ替えない。
  const key = JSON.stringify([v.phase, v.errorCode, v.latest]);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.replaceChildren(...parts);
}

/** チェックリストの文章をクリップボードへ。できたら吹き出しで知らせる（キャラクター管理画面と同じ吹き出し）。 */
async function copyStep(text: string) {
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    // クリップボードの API が使えないとき（古いブラウザなど）は、選んだ文字をコピーする昔の方法で試す。
    const area = h("textarea", { value: text, readOnly: true, className: "ce-visually-hidden" });
    document.body.appendChild(area);
    area.select();
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    area.remove();
  }
  showCopyToast(ok ? `「${text.length > 20 ? text.slice(0, 20) + "…" : text}」をコピーしました` : "コピーできませんでした");
}
const TOAST_MS = 2000;
function showCopyToast(text: string) {
  let toasts = document.querySelector<HTMLElement>(".bd-memo-toasts");
  if (!toasts) {
    toasts = h("div", { className: "ce-toasts bd-memo-toasts" });
    document.body.appendChild(toasts);
  }
  toasts.replaceChildren(h("div", { className: "ce-toast", role: "status" }, h("span", { className: "ce-toast-text", textContent: text })));
  const bubble = toasts.firstElementChild;
  setTimeout(() => { if (bubble?.isConnected) bubble.remove(); }, TOAST_MS);
}

/** ログアウト・部屋を抜ける・部屋の削除の前に出す説明。 */
export function leaveText(v: NotesView, act = "ログアウトする"): string {
  if (v.phase === "conflict") return `別の画面で先に保存された内容とぶつかっていて、手元の編集を保存できていません。${act}と手元の編集は消えます。`;
  if (v.phase === "failed") return `${notesErrorText(v.errorCode)}${act}と、保存できていない編集は消えます。`;
  return `まだ保存できていない編集があります。${act}と消えます。`;
}
