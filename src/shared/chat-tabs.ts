import type { RoomRole } from "./models";

export interface ChatTab { id: string; name: string; viewerPlayerIds: string[]; createdByPlayerId: string }
export interface Participant { id: string; displayName: string; role: RoomRole }
export const MAX_CHAT_TABS = 10;
export const TAB_NAME_MAX = 20;

export function tabNameProblem(name: string, tabs: ChatTab[], selfId?: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "タブの名前を入れてください。";
  let count = 0;
  for (const _ of new Intl.Segmenter("ja", { granularity: "grapheme" }).segment(trimmed)) {
    if (++count > TAB_NAME_MAX) return `タブの名前は${TAB_NAME_MAX}文字までです。`;
  }
  if (trimmed === "メイン" || tabs.some(t => t.id !== selfId && t.name === trimmed)) return "同じ名前のタブがあります。";
  return null;
}
