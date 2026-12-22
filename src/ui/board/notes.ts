// 自分だけのメモとチェックリスト（TASKS 2-4、契約 API_CONTRACT_M2 §15。サーバーは #78）。
// 部屋ごとに本人だけが読める。KP もほかの人のメモは読めない。観戦者は使えない。
// 保存の決まり（§15）:
// - メモの入力は 800ms 待ってから保存する。チェックの追加・完了・削除は待たずに、同じ送信待ち行列に入れる。
// - 送るのは1件ずつ。前の応答の revision で次を送る。
// - 409 NOTES_REVISION_CONFLICT では自動で上書きしない。手元の編集を残したまま最新を取り直し、どちらにするかを本人に選んでもらう。
// - 部屋やアカウントを切り替えたら（dispose）、古い応答は捨て、保存待ちの内容は新しいセッションで送らない。
import type { PrivateRoomNotes } from "../../shared/models";

export type NoteStep = PrivateRoomNotes["steps"][number];
export interface NotesContent { memo: string; steps: NoteStep[] }
/**
 * loading: 取りに行っている / load-failed: 取れなかった / saved: 手元とサーバーが同じ / waiting: 入力の区切り待ち（800ms）
 * saving: 送っている / conflict: ほかの画面で変わっていた / failed: 送れなかった（通信・大きすぎる など）
 */
export type NotesPhase = "loading" | "load-failed" | "saved" | "waiting" | "saving" | "conflict" | "failed";
export interface NotesView {
  phase: NotesPhase;
  content: NotesContent;
  /** サーバーにまだない手元の変更があるか。 */
  dirty: boolean;
  /** 競合のときに取り直した最新（取れなかったときは null）。 */
  latest: PrivateRoomNotes | null;
  /** 送れなかった・取れなかったときのコード（NETWORK、NOTES_TOO_LARGE など）。 */
  errorCode: string | null;
}
export interface NotesDeps {
  load: () => Promise<PrivateRoomNotes>;
  save: (notes: PrivateRoomNotes, options: { keepalive: boolean }) => Promise<PrivateRoomNotes>;
  onChange: (view: NotesView) => void;
  /** メモの入力を待つ時間（契約 §15 の 800ms）。 */
  delay?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}
export const NOTES_SAVE_DELAY = 800;
export const CONFLICT_CODE = "NOTES_REVISION_CONFLICT";

const codeOf = (error: unknown) =>
  error && typeof error === "object" && "code" in error && typeof (error as { code: unknown }).code === "string" ? (error as { code: string }).code : "UNKNOWN";
const copy = (c: NotesContent): NotesContent => ({ memo: c.memo, steps: c.steps.map((s) => ({ s: s.s, d: s.d })) });
export const sameContent = (a: NotesContent, b: NotesContent) =>
  a.memo === b.memo && a.steps.length === b.steps.length && a.steps.every((s, i) => s.s === b.steps[i].s && s.d === b.steps[i].d);

export function createNotesSync(deps: NotesDeps) {
  const delay = deps.delay ?? NOTES_SAVE_DELAY;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  /** 最後にサーバーで確かめた内容と revision。 */
  let base: PrivateRoomNotes = { revision: 0, memo: "", steps: [] };
  let local: NotesContent = { memo: "", steps: [] };
  let phase: NotesPhase = "loading";
  let latest: PrivateRoomNotes | null = null;
  let errorCode: string | null = null;
  let timer: unknown = null;
  let inFlight: Promise<void> | null = null;
  let disposed = false;
  let loadToken = 0;
  /** flush を待っている人。送り終わるたびに起こす。 */
  let waiters: (() => void)[] = [];

  const dirty = () => !sameContent(local, base);
  const view = (): NotesView => ({ phase, content: copy(local), dirty: phase !== "loading" && phase !== "load-failed" && dirty(), latest, errorCode });
  const emit = () => { if (!disposed) deps.onChange(view()); };
  const wake = () => { const list = waiters; waiters = []; for (const w of list) w(); };
  const cancelTimer = () => { if (timer !== null) { clearTimer(timer); timer = null; } };
  const editable = () => !disposed && phase !== "loading" && phase !== "load-failed";

  function pump(keepalive = false) {
    if (disposed || inFlight || phase === "conflict" || phase === "loading" || phase === "load-failed") return;
    if (!dirty()) { phase = "saved"; errorCode = null; emit(); return; }
    const sending: PrivateRoomNotes = { revision: base.revision, ...copy(local) };
    phase = "saving";
    emit();
    inFlight = deps.save(sending, { keepalive }).then((saved) => {
      if (disposed) return;
      base = { revision: saved.revision, ...copy(saved) };
      errorCode = null;
      phase = dirty() ? (timer !== null ? "waiting" : "saving") : "saved";
    }, (error) => {
      if (disposed) return;
      const code = codeOf(error);
      if (code === CONFLICT_CODE) {
        phase = "conflict";
        errorCode = null;
        void refetchLatest();
      } else {
        phase = "failed";
        errorCode = code;
      }
    }).finally(() => {
      inFlight = null;
      if (disposed) { wake(); return; }
      // 送っている間に増えた変更は、メモの入力待ちでなければすぐ続けて送る（前の応答の revision で）。
      if (phase === "saving") pump();
      else emit();
      wake();
    });
  }

  async function refetchLatest() {
    const token = ++loadToken;
    latest = null;
    emit();
    try {
      const fresh = await deps.load();
      if (disposed || token !== loadToken || phase !== "conflict") return;
      latest = fresh;
    } catch (error) {
      if (disposed || token !== loadToken) return;
      errorCode = codeOf(error);
    }
    emit();
  }

  /** メモ・チェックが変わった。immediate はチェックの操作（待たずに送る）。 */
  function changed(immediate: boolean) {
    if (phase === "conflict") { emit(); return; } // 競合中は自動で送らない。手元にだけ残す。
    if (immediate) { cancelTimer(); pump(); return; }
    cancelTimer();
    if (!inFlight) { phase = dirty() ? "waiting" : "saved"; if (phase === "saved") errorCode = null; }
    emit();
    timer = setTimer(() => { timer = null; pump(); }, delay);
  }

  return {
    view,
    /** 部屋に入ったときに取りに行く。取れなかったときは retry() でもう一度。 */
    async start() {
      const token = ++loadToken;
      phase = "loading";
      errorCode = null;
      emit();
      try {
        const loaded = await deps.load();
        if (disposed || token !== loadToken) return;
        base = { revision: loaded.revision, ...copy(loaded) };
        local = copy(loaded);
        phase = "saved";
      } catch (error) {
        if (disposed || token !== loadToken) return;
        phase = "load-failed";
        errorCode = codeOf(error);
      }
      emit();
    },
    setMemo(memo: string) {
      if (!editable() || memo === local.memo) return;
      local = { ...local, memo };
      changed(false);
    },
    /** 空白だけの行は足さない（サーバーも受け付けない）。足したら true。 */
    addStep(text: string): boolean {
      const s = text.trim();
      if (!editable() || !s) return false;
      local = { ...local, steps: [...local.steps, { s, d: false }] };
      changed(true);
      return true;
    },
    toggleStep(index: number, done: boolean) {
      if (!editable() || !local.steps[index] || local.steps[index].d === done) return;
      local = { ...local, steps: local.steps.map((step, i) => i === index ? { ...step, d: done } : step) };
      changed(true);
    },
    removeStep(index: number) {
      if (!editable() || !local.steps[index]) return;
      local = { ...local, steps: local.steps.filter((_, i) => i !== index) };
      changed(true);
    },
    /** 競合: 手元の内容で上書きする（取り直した最新の revision で送る）。 */
    keepMine() {
      if (disposed || phase !== "conflict" || !latest) return;
      base = latest;
      latest = null;
      phase = "saved";
      pump();
    },
    /** 競合: 最新の内容に切り替える（手元の編集は捨てる）。 */
    takeLatest() {
      if (disposed || phase !== "conflict" || !latest) return;
      cancelTimer();
      base = latest;
      local = copy(latest);
      latest = null;
      phase = "saved";
      errorCode = null;
      emit();
    },
    /** 取れなかった・送れなかった・競合で最新が取れなかったとき、もう一度。 */
    retry() {
      if (disposed) return;
      if (phase === "load-failed") { void this.start(); return; }
      if (phase === "conflict") { errorCode = null; void refetchLatest(); return; }
      if (phase === "failed") { phase = "saved"; pump(); }
    },
    /**
     * いま手元にある変更をすぐ送り、送り終わるまで待つ。退出・ページを離れる前に使う。
     * 保存できたら（もう送るものがなければ）true。競合・失敗のままなら false。
     */
    async flush(options: { keepalive?: boolean } = {}): Promise<boolean> {
      if (disposed) return false;
      cancelTimer();
      if (phase === "failed") phase = "saved";
      // pump と応答が phase を変えるので、読むたびに今の値を取る。
      const now = (): NotesPhase => phase;
      const stopped = () => ["conflict", "failed", "loading", "load-failed"].includes(now());
      for (;;) {
        if (disposed) return false;
        if (inFlight) { await new Promise<void>((resolve) => waiters.push(resolve)); continue; }
        if (stopped() || !dirty()) break;
        pump(options.keepalive ?? false);
        if (!inFlight) break;
      }
      return !dirty() && now() !== "conflict" && now() !== "failed";
    },
    /** 送っていない変更が残っているか（退出・ページを離れる前の確認に使う）。 */
    hasUnsaved: () => !disposed && editable() && (dirty() || phase === "conflict"),
    /** 部屋・アカウントを切り替えた。以後の応答は捨て、何も送らない。 */
    dispose() {
      disposed = true;
      cancelTimer();
      wake();
    },
  };
}
export type NotesSync = ReturnType<typeof createNotesSync>;

/** 状態の短い表示（パネルの見出しの横）。 */
export function notesStateText(v: NotesView): string {
  switch (v.phase) {
    case "loading": return "読み込んでいます…";
    case "load-failed": return "読み込めません";
    case "waiting": return "入力中…";
    case "saving": return "保存しています…";
    case "conflict": return "別の画面で変わりました";
    case "failed": return "保存できていません";
    default: return "保存済み";
  }
}

/** 送れなかった・読み込めなかったときの説明。 */
export function notesErrorText(code: string | null, loading = false): string {
  switch (code) {
    case "NETWORK": return loading ? "通信できず、ノートを読み込めませんでした。" : "通信できず、保存できていません。手元の内容は残っています。";
    case "NOTES_TOO_LARGE": return "ノートが大きすぎて保存できません（チェックリストとメモを合わせて 512 KiB まで）。少し減らしてください。";
    case "FORBIDDEN": return "この部屋ではノートを使えません。";
    case "INVALID_INPUT": return "送れない内容が含まれていて、保存できませんでした。";
    default: return loading ? "ノートを読み込めませんでした。" : `保存できませんでした（${code ?? "不明"}）。手元の内容は残っています。`;
  }
}
