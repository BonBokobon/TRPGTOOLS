import { describe, expect, it } from "vitest";
import { createNotesSync, fitsKeepalive, notesErrorText, notesStateText, type NotesView } from "../src/ui/board/notes";
import type { PrivateRoomNotes } from "../src/shared/models";

class Failure extends Error { constructor(readonly code: string) { super(code); } }
const tick = () => new Promise((r) => setTimeout(r, 0));

/** にせサーバー。応答は手で返す（送信の順番と revision を見る）。 */
function harness(initial: PrivateRoomNotes = { revision: 0, memo: "", steps: [] }) {
  let server = structuredClone(initial);
  const sent: PrivateRoomNotes[] = [];
  const keepalives: boolean[] = [];
  const ids: {saveId?: string; previousSaveId?: string}[] = [];
  const pending: { resolve: () => void; reject: (code: string) => void }[] = [];
  const timers: (() => void)[] = [];
  const views: NotesView[] = [];
  let loads = 0;
  const sync = createNotesSync({
    load: async () => { loads++; return structuredClone(server); },
    save: ({saveId, previousSaveId, ...notes}, options) => {
      ids.push({saveId, previousSaveId});
      sent.push(structuredClone(notes));
      keepalives.push(options.keepalive);
      return new Promise((resolve, reject) => pending.push({
        resolve: () => {
          if (notes.revision !== server.revision) { reject(new Failure("NOTES_REVISION_CONFLICT")); return; }
          server = { ...structuredClone(notes), revision: notes.revision + 1 };
          resolve(structuredClone(server));
        },
        reject: (code) => reject(new Failure(code)),
      }));
    },
    onChange: (v) => views.push(v),
    setTimer: (fn) => { timers.push(fn); return timers.length - 1; },
    clearTimer: (id) => { timers[id as number] = () => {}; },
  });
  return {
    sync, sent, views, pending, keepalives, ids,
    get loads() { return loads; },
    get server() { return server; },
    set server(v) { server = v; },
    fireTimers: () => { const list = timers.splice(0); for (const fn of list) fn(); },
    respond: async () => { pending.shift()!.resolve(); await tick(); },
    fail: async (code: string) => { pending.shift()!.reject(code); await tick(); },
    last: () => views[views.length - 1],
  };
}

describe("自分だけのメモの保存（契約 §15）", () => {
  it("メモは 800ms 待ってから1回だけ送り、次は前の応答の revision で送る", async () => {
    const t = harness();
    await t.sync.start();
    expect(t.last().phase).toBe("saved");
    t.sync.setMemo("第");
    t.sync.setMemo("第二幕");
    expect(t.sent).toHaveLength(0);
    expect(t.last().phase).toBe("waiting");
    t.fireTimers();
    expect(t.sent).toEqual([{ revision: 0, memo: "第二幕", steps: [] }]);
    expect(t.last().phase).toBe("saving");
    await t.respond();
    expect(t.last()).toMatchObject({ phase: "saved", dirty: false });
    t.sync.setMemo("第三幕");
    t.fireTimers();
    expect(t.sent[1].revision).toBe(1);
  });

  it("チェックの操作は待たずに送り、送っている間の変更は応答のあとに続けて送る", async () => {
    const t = harness();
    await t.sync.start();
    expect(t.sync.addStep("  扉を調べる  ")).toBe(true);
    expect(t.sync.addStep("   ")).toBe(false);
    expect(t.sent).toEqual([{ revision: 0, memo: "", steps: [{ s: "扉を調べる", d: false }] }]);
    t.sync.toggleStep(0, true);
    t.sync.addStep("書斎の鍵");
    expect(t.sent).toHaveLength(1); // 1件ずつ
    await t.respond();
    expect(t.sent[1]).toEqual({ revision: 1, memo: "", steps: [{ s: "扉を調べる", d: true }, { s: "書斎の鍵", d: false }] });
    await t.respond();
    t.sync.removeStep(0);
    expect(t.sent[2].steps).toEqual([{ s: "書斎の鍵", d: false }]);
    await t.respond();
    expect(t.server).toEqual({ revision: 3, memo: "", steps: [{ s: "書斎の鍵", d: false }] });
    expect(t.last().phase).toBe("saved");
  });

  it("メモの入力待ちの間にチェックを押したら、メモも一緒にすぐ送る", async () => {
    const t = harness();
    await t.sync.start();
    t.sync.setMemo("あ");
    t.sync.addStep("x");
    expect(t.sent).toEqual([{ revision: 0, memo: "あ", steps: [{ s: "x", d: false }] }]);
  });

  it("409 では上書きせず、手元を残して取り直す。選ぶまで自動では送らない", async () => {
    const t = harness({ revision: 4, memo: "古い", steps: [] });
    await t.sync.start();
    t.server = { revision: 5, memo: "別の端末", steps: [{ s: "a", d: true }] };
    t.sync.setMemo("手元");
    t.fireTimers();
    await t.respond();
    await tick();
    expect(t.last()).toMatchObject({ phase: "conflict", content: { memo: "手元" }, latest: { revision: 5, memo: "別の端末" } });
    expect(t.loads).toBe(2);
    t.sync.setMemo("手元2");
    t.fireTimers();
    expect(t.sent).toHaveLength(1);
    expect(t.sync.hasUnsaved()).toBe(true);
    t.sync.keepMine();
    expect(t.sent[1]).toEqual({ revision: 5, memo: "手元2", steps: [] });
    await t.respond();
    expect(t.server.memo).toBe("手元2");
    expect(t.last().phase).toBe("saved");
  });

  it("409 のあと「先に保存された内容にする」と手元の編集を捨てる", async () => {
    const t = harness();
    await t.sync.start();
    t.server = { revision: 1, memo: "先", steps: [] };
    t.sync.addStep("x");
    await t.respond();
    await tick();
    t.sync.takeLatest();
    expect(t.last()).toMatchObject({ phase: "saved", dirty: false, content: { memo: "先", steps: [] } });
    expect(t.sent).toHaveLength(1);
  });

  it("送れなかったら手元を残し、次の編集か retry で送り直す", async () => {
    const t = harness();
    await t.sync.start();
    t.sync.addStep("x");
    await t.fail("NETWORK");
    expect(t.last()).toMatchObject({ phase: "failed", errorCode: "NETWORK", dirty: true });
    t.sync.retry();
    expect(t.sent).toHaveLength(2);
    await t.respond();
    expect(t.last().phase).toBe("saved");
  });

  it("flush は入力待ちをすぐ送って保存できたら true、競合なら false", async () => {
    const t = harness();
    await t.sync.start();
    t.sync.setMemo("退出前");
    const done = t.sync.flush();
    expect(t.sent).toHaveLength(1);
    await t.respond();
    expect(await done).toBe(true);
    t.server = { ...t.server, revision: 9 };
    t.sync.setMemo("ぶつかる");
    const failed = t.sync.flush();
    await t.respond();
    expect(await failed).toBe(false);
  });

  it("dispose したら保存待ちは送らず、遅れて来た応答も画面に出さない", async () => {
    const t = harness();
    await t.sync.start();
    t.sync.addStep("x");
    t.sync.setMemo("待ち");
    const before = t.views.length;
    t.sync.dispose();
    t.fireTimers();
    await t.respond();
    expect(t.sent).toHaveLength(1);
    expect(t.views.length).toBe(before);
    expect(t.sync.hasUnsaved()).toBe(false);
  });

  it("読み込めないうちは編集を受け付けない", async () => {
    const t = harness();
    expect(t.sync.addStep("x")).toBe(false);
    t.sync.setMemo("x");
    expect(t.sent).toHaveLength(0);
  });

  it("表示の文言", () => {
    expect(notesStateText({ phase: "saving" } as NotesView)).toBe("保存しています…");
    expect(notesErrorText("NOTES_TOO_LARGE")).toContain("512 KiB");
    expect(notesErrorText("NETWORK", true)).toContain("読み込め");
  });
});

describe("ノートの保存: 送信中・退出・ページを離れるとき（ぼんレビュー #91）", () => {
  it("送信中に保存済みの内容へ戻しても未保存として扱い、着地後に戻した内容を送り直す", async () => {
    const t = harness({ revision: 3, memo: "元", steps: [] });
    await t.sync.start();
    t.sync.setMemo("途中");
    t.fireTimers();
    expect(t.sent).toEqual([{ revision: 3, memo: "途中", steps: [] }]);
    t.sync.setMemo("元");
    expect(t.sync.hasUnsaved()).toBe(true);
    expect(t.last().dirty).toBe(true);
    const flushed = t.sync.flush();
    await t.respond();
    expect(t.sent[1]).toEqual({ revision: 4, memo: "元", steps: [] });
    await t.respond();
    expect(await flushed).toBe(true);
    expect(t.server).toMatchObject({ revision: 5, memo: "元" });
    expect(t.sync.hasUnsaved()).toBe(false);
  });

  it("ページを離れるとき送信中なら待たず、送信中より新しい内容を次の revision で keepalive で送る", async () => {
    const t = harness();
    await t.sync.start();
    t.sync.addStep("扉を調べる");
    expect(t.sent).toHaveLength(1);
    t.sync.setMemo("第二幕");
    expect(await t.sync.flush({ keepalive: true })).toBe(false);
    expect(t.sent[1]).toEqual({ revision: 1, memo: "第二幕", steps: [{ s: "扉を調べる", d: false }] });
    expect(t.keepalives).toEqual([false, true]);
    expect(t.ids[0].saveId).toBeTruthy();
    expect(t.ids[1].previousSaveId).toBe(t.ids[0].saveId);
    await t.respond();
    await t.respond();
    expect(t.server).toMatchObject({ revision: 2, memo: "第二幕" });
    // ページが閉じずに戻ってきたときは、ふつうの送信も続く。先に keepalive で同じ内容が保存されていれば、ぶつかっても選ばせずに保存済みになる。
    while (t.pending.length) await t.respond();
    await tick();
    expect(t.last()).toMatchObject({ phase: "saved", dirty: false, latest: null });
  });

  it("保存IDを含めた送信サイズで離脱時の警告を出す", async () => {
    const t = harness();
    await t.sync.start();
    const memo = "x".repeat(63 * 1024 - 50);
    expect(fitsKeepalive({ revision: 0, memo, steps: [] })).toBe(true);
    t.sync.setMemo(memo);
    expect(t.last().tooLongForKeepalive).toBe(true);
    void t.sync.flush({ keepalive: true });
    expect(t.keepalives).toEqual([false]);
  });

  it("64 KiB を超えるノートは keepalive を使わずに送り、長いことを知らせる", async () => {
    const t = harness();
    await t.sync.start();
    const long = "あ".repeat(30000);
    expect(fitsKeepalive({ revision: 0, memo: long, steps: [] })).toBe(false);
    t.sync.setMemo(long);
    expect(t.last().tooLongForKeepalive).toBe(true);
    void t.sync.flush({ keepalive: true });
    expect(t.keepalives).toEqual([false]);
    t.sync.setMemo("短い");
    expect(t.last().tooLongForKeepalive).toBe(false);
  });

  it("大きすぎるなど送り直しても通らない失敗は、退出・ページを離れるときにも送り直さない", async () => {
    const t = harness();
    await t.sync.start();
    t.sync.addStep("一");
    await t.fail("NOTES_TOO_LARGE");
    expect(t.last()).toMatchObject({ phase: "failed", errorCode: "NOTES_TOO_LARGE" });
    expect(await t.sync.flush({ keepalive: true })).toBe(false);
    expect(await t.sync.flush()).toBe(false);
    expect(t.sent).toHaveLength(1);
    expect(t.sync.hasUnsaved()).toBe(true);
  });

  it("応答だけ失われて送り直し、先に保存された内容が手元と同じなら、選ばせずに保存済みにする", async () => {
    const t = harness();
    await t.sync.start();
    t.sync.addStep("一");
    t.server = { revision: 1, memo: "", steps: [{ s: "一", d: false }] };
    await t.fail("NETWORK");
    t.sync.retry();
    await t.respond();
    await tick();
    expect(t.last()).toMatchObject({ phase: "saved", dirty: false, latest: null });
  });
});

it("512 KiBぎりぎりの保存にIDが入らないときは版番号を推測して送らない", async () => {
  const t = harness();
  await t.sync.start();
  const size = 512 * 1024 - JSON.stringify({ revision: 0, memo: "", steps: [] }).length;
  t.sync.setMemo("a".repeat(size));
  t.fireTimers();
  expect(t.ids[0].saveId).toBeUndefined();
  t.sync.setMemo("追記");
  expect(await t.sync.flush({ keepalive: true })).toBe(false);
  expect(t.sent).toHaveLength(1);
  await t.respond();
  expect(t.sent[1]).toEqual({ revision: 1, memo: "追記", steps: [] });
  await t.respond();
  expect(t.sync.hasUnsaved()).toBe(false);
});
