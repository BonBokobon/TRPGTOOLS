// @vitest-environment jsdom
// ノートの画面: 退出・切り替えのあとに前のセッションの内容を残さない、チェックを押してもフォーカスが外れない（ぼんレビュー #91）。
import { readFileSync } from "node:fs";
import { beforeEach, expect, it } from "vitest";
import { clearNotesPanel, mountNotesPanel } from "../src/ui/board/notes-panel";
import type { PrivateRoomNotes } from "../src/shared/models";

class Failure extends Error { constructor(readonly code: string) { super(code); } }
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  const html = readFileSync("src/ui/board/board.html", "utf8");
  const page = new DOMParser().parseFromString(html, "text/html");
  document.body.replaceChildren(document.importNode(page.getElementById("memo")!, true));
  globalThis.requestAnimationFrame ??= ((fn: FrameRequestCallback) => setTimeout(() => fn(0), 0)) as unknown as typeof requestAnimationFrame;
});

it("退出・切り替えでは、競合の見比べ用に覚えた全文とコピーの吹き出しも消す", async () => {
  let server: PrivateRoomNotes = { revision: 0, memo: "", steps: [] };
  const sync = mountNotesPanel({
    load: async () => structuredClone(server),
    save: async () => { server = { revision: 1, memo: "ほかの画面のひみつ", steps: [{ s: "地下室", d: false }] }; throw new Failure("NOTES_REVISION_CONFLICT"); },
    delay: 0,
  });
  await tick();
  sync.addStep("扉を調べる");
  await tick(); await tick();
  const problem = document.getElementById("memo-problem")!;
  expect(problem.dataset.key).toContain("ほかの画面のひみつ");
  Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => {} }, configurable: true });
  (document.querySelector(".bd-memo-step-text") as HTMLButtonElement).click();
  await tick();
  expect(document.querySelector(".bd-memo-toasts")).not.toBeNull();

  sync.dispose();
  clearNotesPanel();
  expect(problem.dataset.key).toBeUndefined();
  expect(problem.hidden).toBe(true);
  expect(document.querySelector(".bd-memo-toasts")).toBeNull();
  expect(document.getElementById("memo-steps")!.textContent).toBe("");
  expect(document.body.textContent).not.toContain("ひみつ");
});

it("チェックボックスを押して描き直しても、同じ行のチェックボックスにフォーカスが残る", async () => {
  const sync = mountNotesPanel({
    load: async () => ({ revision: 0, memo: "", steps: [{ s: "一", d: false }, { s: "二", d: false }] }),
    save: async (notes) => ({ ...notes, revision: notes.revision + 1 }),
    delay: 0,
  });
  await tick();
  const second = () => document.querySelectorAll<HTMLInputElement>("#memo-steps input[type=checkbox]")[1];
  second().focus();
  second().checked = true;
  second().dispatchEvent(new Event("change"));
  await tick();
  expect(second().checked).toBe(true);
  expect(document.activeElement).toBe(second());
  sync.dispose();
});
