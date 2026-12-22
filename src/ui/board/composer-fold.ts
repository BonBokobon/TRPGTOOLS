// スマホの発言欄を、上のつまみで開け閉めする（夏目 12-22: 全てのタブで発言欄をプルアップ式で閉じたり開いたり）。
// 引き上げると開き、引き下げると閉じる。小さく動かしただけ・キーボードでは押すたびに切り替える。
/** 開け閉めとみなす縦の移動量（px）。これより小さい動きは「押した」として扱う。 */
export const FOLD_DRAG_PX = 24;

/** つまみを動かし終えたときの次の状態。dy は下向きが正。null は「ドラッグではない（押しただけ）」。 */
export function foldAfterDrag(open: boolean, dy: number): boolean | null {
  if (Math.abs(dy) < FOLD_DRAG_PX) return null;
  return dy < 0 ? true : false;
}

/** 閉じているときのつまみの文字。書きかけがあるときはそれも出す。 */
export function foldLabel(open: boolean, draft: string): string {
  if (open) return "発言欄をしまう";
  return draft.trim() ? "発言欄を出す（書きかけがあります）" : "発言欄を出す";
}

/**
 * つまみを動かしている間の発言欄の高さ（指に合わせて伸び縮みする。夏目 12-22）。
 * 開いているときは全部の高さから、閉じているときはつまみだけの高さから、指の動いた分だけ変える。
 */
export function foldDragHeight(open: boolean, dy: number, closedHeight: number, openHeight: number): number {
  const from = open ? openHeight : closedHeight;
  return Math.min(openHeight, Math.max(closedHeight, Math.round(from - dy)));
}
