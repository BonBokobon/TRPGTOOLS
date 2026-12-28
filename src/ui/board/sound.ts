// ダイスの音（夏目 12-18: ダイスロールをした際に鳴らす）。
// 盤面を開いたときに読み込んだログでは鳴らさず、そのあと届いたダイスのログ（自分のも、ほかの人のも）で鳴らす。

/**
 * 前に見たログの id と今のログを比べ、新しく届いたダイスのログの数と id を返す。
 * seen が null（はじめて読み込んだとき）は、全部を見たことにして 0 を返す。
 * 盤面の右上の吹き出し（夏目 12-18）も、この id のログだけを出す。
 */
export function freshDiceLogs(seen: Set<string> | null, logs: readonly { id: string; type: string }[]): { seen: Set<string>; fresh: number; ids: string[] } {
  if (!seen) return { seen: new Set(logs.map((log) => log.id)), fresh: 0, ids: [] };
  const ids = logs.filter((log) => log.type === "dice" && !seen.has(log.id)).map((log) => log.id);
  // 一度見た id は覚えたままにする。限定チャットのタブがある部屋では、新しいスナップショットのたびに
  // ダイスのログをいったん消して読み直すので、忘れると古いダイスの吹き出しと音がまた出てしまう（夏目 12-25）。
  const next = new Set(seen);
  for (const log of logs) next.add(log.id);
  // 長い部屋で覚えた id が増え続けないように、上限を超えたら古いものから忘れる（ぼんさんのレビュー #114）。
  // いま届いているログの id は忘れない（忘れると次のスナップショットで出直すため）。
  if (next.size > SEEN_LOG_LIMIT) {
    const current = new Set(logs.map((log) => log.id));
    for (const id of next) {
      if (next.size <= SEEN_LOG_LIMIT) break;
      if (!current.has(id)) next.delete(id);
    }
  }
  return { seen: next, fresh: ids.length, ids };
}

/** 覚えておくログの id の数の上限。部屋に届くログの数より十分大きくする。 */
export const SEEN_LOG_LIMIT = 5000;
