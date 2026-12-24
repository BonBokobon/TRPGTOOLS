import type { Log } from "../../shared/models";
import { MAIN_TAB, logTabId, type ChatTab } from "./chat-tabs";
import { ANONYMOUS_NAME } from "./state";

/** 旧盤面と同じく日時・発言時の名前・本文を保存する。現在のキャラ情報は参照しない。 */
function logLine(log: Log, tab: string, text: string): string {
  const date = new Date(log.createdAt);
  const timestamp = Number.isNaN(date.getTime()) ? "" : date.toLocaleString("ja-JP");
  const speaker = log.isAnonymous ? ANONYMOUS_NAME : log.speakerDisplayName;
  return `[${timestamp}] [${tab}] ${speaker}: ${text}`;
}

/** サーバーが共有用と明示していないダイスの本文は使わない。 */
function exportBody(log: Log, personal: boolean): string | null {
  if (log.visibility !== "everyone") return personal ? "【限定】" + log.content : null;
  if (personal || log.type !== "dice" || log.payload.shareFullDice === true) return log.content;
  const result = log.payload.sharedDiceResult;
  return typeof result === "string" && result ? "ダイス " + result : "ダイス（詳細非表示）";
}

export function exportRows(logs: Log[], tabs: ChatTab[], me: string, selected: string | null, personal: boolean) {
  const names = new Map([[MAIN_TAB, "メイン"]]);
  for (const tab of tabs) if (tab.viewerPlayerIds.includes(me)) names.set(tab.id, tab.name);
  const rows: { log: Log; tab: string; text: string }[] = [];
  for (const log of logs) {
    const id = logTabId(log);
    const tab = names.get(id);
    if (!tab || (selected !== null && id !== selected)) continue;
    const text = exportBody(log, personal);
    if (text !== null) rows.push({ log, tab, text });
  }
  return rows;
}

export function exportText(rows: ReturnType<typeof exportRows>): string {
  return rows.map(({ log, tab, text }) => logLine(log, tab, text)).join("\n");
}

export function downloadLog(text: string): void {
  const link = document.createElement("a");
  const file = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(file);
  try {
    link.href = url;
    link.download = "session-log.txt";
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    // ブラウザがダウンロードを始めるまでURLを残す。
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}
