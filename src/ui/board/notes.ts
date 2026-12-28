// 自分だけのメモとチェックリスト（TASKS 2-4、契約 API_CONTRACT_M2 §15。サーバーは #78）。
// 部屋ごとに本人だけが読める。KP もほかの人のメモは読めない。観戦者は使えない。
// 保存の決まり（§15）:
// - メモの入力は 800ms 待ってから保存する。チェックの追加・完了・削除は待たずに、同じ送信待ち行列に入れる。
// - 送るのは1件ずつ。前の応答の revision で次を送る。
// - 409 NOTES_REVISION_CONFLICT では自動で上書きしない。手元の編集を残したまま最新を取り直し、どちらにするかを本人に選んでもらう。
// - 部屋やアカウントを切り替えたら（dispose）、古い応答は捨て、保存待ちの内容は新しいセッションで送らない。
import type { PrivateNotesWrite, PrivateRoomNotes } from "../../shared/models";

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
  /** ページを閉じるときの送り方（keepalive、本文 64 KiB まで）に収まらない長さか。 */
  tooLongForKeepalive: boolean;
}
export interface NotesDeps {
  load: () => Promise<PrivateRoomNotes>;
  save: (notes: PrivateNotesWrite, options: { keepalive: boolean }) => Promise<PrivateRoomNotes>;
  onChange: (view: NotesView) => void;
  /** メモの入力を待つ時間（契約 §15 の 800ms）。 */
  delay?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}
export const NOTES_SAVE_DELAY = 800;
export const CONFLICT_CODE = "NOTES_REVISION_CONFLICT";
/** fetch の keepalive は本文 64 KiB まで。余裕を見て少し小さく取る。 */
export const KEEPALIVE_BODY_LIMIT = 63 * 1024;
/** 送り直しても通らない失敗。退出・ページを離れるときにも送り直さない。 */
const PERMANENT_CODES = new Set(["NOTES_TOO_LARGE", "INVALID_INPUT", "FORBIDDEN"]);
export const isPermanentFailure = (code: string | null) => code !== null && PERMANENT_CODES.has(code);
function fitsBody(notes: PrivateNotesWrite, limit: number): boolean {
  const body = JSON.stringify(notes);
  // 1文字は UTF-8 で 1〜3 バイト（サロゲートの組は 2文字で 4 バイト）。打つたびに呼ばれるので、明らかなときは数えない。
  if (body.length * 3 <= limit) return true;
  if (body.length > limit) return false;
  return new TextEncoder().encode(body).length <= limit;
}

export function fitsKeepalive(notes: PrivateNotesWrite): boolean {
  return fitsBody(notes, KEEPALIVE_BODY_LIMIT);
}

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
  /** 送っている最中の内容。応答が来るまでは保存できたとは言えない。 */
  let sendingContent: PrivateNotesWrite | null = null;
  let disposed = false;
  let loadToken = 0;
  /** flush を待っている人。送り終わるたびに起こす。 */
  let waiters: (() => void)[] = [];

  const dirty = () => !sameContent(local, base);
  /** まだ保存を確かめられていない変更があるか。送信中は、手元が保存済みと同じに戻っていても未保存として扱う（送信中の内容が後から着地するため）。 */
  const unsaved = () => dirty() || inFlight !== null;
  const view = (): NotesView => ({
    phase, content: copy(local), dirty: phase !== "loading" && phase !== "load-failed" && unsaved(), latest, errorCode,
    // 通常保存のUUIDは送信時に発行する。ここでは同じバイト数で見積もる。
    tooLongForKeepalive: !fitsKeepalive(sendingContent?.saveId && !sameContent(local, sendingContent)
      ? { revision: sendingContent.revision + 1, previousSaveId: sendingContent.saveId, ...local }
      : { revision: base.revision, saveId: "0".repeat(36), ...local }),
  });
  /** 届いた保存結果を受け入れる。追い越して先に届いた新しい revision を古い応答で戻さない。 */
  const accept = (saved: PrivateRoomNotes) => {
    if (saved.revision < base.revision) return false;
    base = { revision: saved.revision, ...copy(saved) };
    return true;
  };
  const emit = () => { if (!disposed) deps.onChange(view()); };
  const wake = () => { const list = waiters; waiters = []; for (const w of list) w(); };
  const cancelTimer = () => { if (timer !== null) { clearTimer(timer); timer = null; } };
  const editable = () => !disposed && phase !== "loading" && phase !== "load-failed";

  function pump(keepalive = false) {
    if (disposed || inFlight || phase === "conflict" || phase === "loading" || phase === "load-failed") return;
    if (!dirty()) { phase = "saved"; errorCode = null; emit(); return; }
    const sending: PrivateNotesWrite = { revision: base.revision, ...copy(local), saveId: crypto.randomUUID() };
    // 保存IDを付けると上限を超える場合も、従来の512 KiBまでは保存できるようにする。
    if (!fitsBody(sending, 512 * 1024)) delete sending.saveId;
    phase = "saving";
    sendingContent = sending;
    emit();
    // 64 KiB を超えると keepalive では送れないので、ふつうに送る（ページが閉じきる前に届けば保存される）。
    inFlight = deps.save(sending, { keepalive: keepalive && fitsKeepalive(sending) }).then((saved) => {
      if (disposed) return;
      accept(saved);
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
      sendingContent = null;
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
      // 応答だけ失われて送り直した、など、先に保存された内容が手元と同じなら選ばせずにそのまま保存済みにする。
      if (sameContent(fresh, local)) {
        base = { revision: fresh.revision, ...copy(fresh) };
        phase = "saved";
        errorCode = null;
        emit();
        return;
      }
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
      // 大きすぎるなど、送り直しても通らない失敗はそのまま（送り直さない）。
      if (phase === "failed" && !isPermanentFailure(errorCode)) phase = "saved";
      if (options.keepalive && inFlight) {
        // 次の版を別端末が取った場合に上書きしないよう、直前の保存IDも照合する。
        // IDを付けられなかった場合は通常の応答を待つ。未確認の版では送らない。
        if (sendingContent?.saveId && !sameContent(local, sendingContent) && phase !== "conflict") {
          const next: PrivateNotesWrite = {
            revision: sendingContent.revision + 1, previousSaveId: sendingContent.saveId, ...copy(local),
          };
          if (!fitsBody(next, 512 * 1024)) return false;
          deps.save(next, { keepalive: fitsKeepalive(next) }).then((saved) => {
            if (disposed || !accept(saved)) return;
            if (!inFlight) { phase = dirty() ? "waiting" : "saved"; emit(); }
          }, () => { /* 届かなかった・ぶつかったときは、ふつうの送信の流れに任せる */ });
        }
        return false;
      }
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
    hasUnsaved: () => !disposed && editable() && (unsaved() || phase === "conflict"),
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
