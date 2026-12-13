/** 立ち絵の保存と画像の削除を同時に走らせないための排他。二重送信もここで止める。 */
export function createLock() {
  let held = false;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  return {
    get busy() { return held; },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    /** すでに実行中なら何もせず false を返す。 */
    async run(task: () => Promise<void>): Promise<boolean> {
      if (held) return false;
      held = true;
      notify();
      try { await task(); } finally { held = false; notify(); }
      return true;
    },
  };
}
export type Lock = ReturnType<typeof createLock>;
