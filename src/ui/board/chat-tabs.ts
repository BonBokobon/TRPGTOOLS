// チャットのタブ（夏目 12-22: 「チャットも複数タブ作成できるようにして。閲覧可能なユーザーも作成時に選択できるようにしたい。」）。
// 「メイン」は全員のタブ。ほかのタブは作るときに見られる人を選ぶ。作った人はいつも入る。
// KP も、選ばれたタブだけを見られる（夏目 12-23「選ばれたタブだけ」）。
// サーバー側はまだない（提案の形）: snapshot の chatTabs / participants、log の chatTabId、操作 chat-tab:create。
// 本番ではサーバーができるまで出さない（boot の chatTabs）。確認ページはにせサーバーで動かす。
import type { Log } from "../../shared/models";

export interface ChatTab { id: string; name: string; viewerPlayerIds: string[]; createdByPlayerId: string }
export interface Participant { id: string; displayName: string; role: "kp" | "player" | "spectator" }
/** 「メイン」タブの id。サーバーのログでは chatTabId が null（または無い）。 */
export const MAIN_TAB = "main";
export const TAB_NAME_MAX = 20;
export const MAX_CHAT_TABS = 10;

export const logTabId = (log: Log): string => (log as Log & { chatTabId?: string | null }).chatTabId ?? MAIN_TAB;
export const logsInTab = (logs: Log[], tabId: string) => logs.filter((log) => logTabId(log) === tabId);

/** タブ名の問題（なければ null）。文字数は見た目の1文字で数える。 */
export function tabNameProblem(name: string, tabs: ChatTab[]): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "タブの名前を入れてください。";
  if (Array.from(trimmed).length > TAB_NAME_MAX) return `タブの名前は${TAB_NAME_MAX}文字までです。`;
  if (trimmed === "メイン" || tabs.some((t) => t.name === trimmed)) return "同じ名前のタブがあります。";
  return null;
}

/** 作る画面で最初に選んでおく人。KP は最初から入れておく（外せる）。作った人は別に必ず入る。 */
export function defaultViewers(participants: Participant[], me: string): Set<string> {
  return new Set(participants.filter((p) => p.id !== me && p.role === "kp").map((p) => p.id));
}

/** 選べる人（観戦者と自分は除く。観戦者は書けないので、まずは選べないようにする）。 */
export const selectableViewers = (participants: Participant[], me: string) =>
  participants.filter((p) => p.id !== me && p.role !== "spectator");

/** 送る見られる人の一覧。作った人を必ず先頭に入れる。 */
export const tabViewerIds = (me: string, picked: Iterable<string>) => [me, ...Array.from(picked).filter((id) => id !== me)];

/** タブを見られる人の名前（表示用）。分からない人は「参加者」。 */
export function viewerNames(tab: ChatTab, participants: Participant[], me: string): string[] {
  return tab.viewerPlayerIds.map((id) => id === me ? "あなた" : participants.find((p) => p.id === id)?.displayName ?? "参加者");
}

/** タブごとのまだ読んでいない数。seen は前に見たときの件数。 */
export function unreadByTab(logs: Log[], seen: Record<string, number>, tabIds: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const id of tabIds) out[id] = Math.max(0, logsInTab(logs, id).length - (seen[id] ?? 0));
  return out;
}
