// チャットのタブ（夏目 12-22: 「チャットも複数タブ作成できるようにして。閲覧可能なユーザーも作成時に選択できるようにしたい。」）。
// 「メイン」は全員のタブ。ほかのタブは作るときに見られる人を選ぶ。作った人はいつも入る。
// KP も、選ばれたタブだけを見られる（夏目 12-23「選ばれたタブだけ」）。
import type { Log } from "../../shared/models";
import type { BoardState } from "./state";
import { MAX_CHAT_TABS, tabNameProblem, type ChatTab, type Participant } from "../../shared/chat-tabs";
export { MAX_CHAT_TABS, TAB_NAME_MAX, tabNameProblem, type ChatTab, type Participant } from "../../shared/chat-tabs";

export const MAIN_TAB = "main";
export const logTabId = (log: Log): string => log.chatTabId ?? MAIN_TAB;
export const logsInTab = (logs: Log[], tabId: string) => logs.filter(log => logTabId(log) === tabId);

/** 作る画面で最初に選んでおく人。KP は最初から入れておく（外せる）。作った人は別に必ず入る。 */
export function defaultViewers(participants: Participant[], me: string): Set<string> {
  return new Set(participants.filter((p) => p.id !== me && p.role === "kp").map((p) => p.id));
}

/**
 * タブを変えたり消したりできるか。閑 12-23 で「変更・削除はあり」と決まり、
 * 夏目 12-23「タブ削除は作成者のみのままでいいよ」で作った人だけに決まった（KP でも、ほかの人が作ったタブは変えられない）。
 */
export const canManageTab = (tab: ChatTab, me: string) => tab.createdByPlayerId === me;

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

/**
 * 自分が見られるタブだけ（KP も同じ）。「メイン」と同じ id のタブは受け付けない。
 * 本来はサーバーが見られない人に送らない（非配信）。画面側でも、見られないタブとその発言は持たない。
 */
export const visibleTabs = (tabs: ChatTab[], me: string) =>
  tabs.filter((t) => t.id !== MAIN_TAB && t.viewerPlayerIds.includes(me));

/**
 * 画面が使う盤面の状態を、自分が見られる範囲に絞る。見られないタブの発言・ダイスは、ログだけでなく
 * ダイスの吹き出しと音・成長チェック・未読・発言者の強調にも使われないよう、ここで落とす。
 */
export function scopeToViewer(state: BoardState, me: string): BoardState {
  const tabs = visibleTabs(state.chatTabs, me);
  const ids = new Set([MAIN_TAB, ...tabs.map((t) => t.id)]);
  const logs = state.logs.filter((log) => ids.has(logTabId(log)));
  if (logs.length === state.logs.length && tabs.length === state.chatTabs.length) return state;
  return { ...state, chatTabs: tabs, logs };
}

/** 画面で先に断る名前（サーバーと同じ判定に、サーバーが断る制御文字を足す）。見えないタブとの重複はサーバーだけが分かる。 */
export function tabNameInputProblem(name: string, tabs: ChatTab[], selfId?: string): string | null {
  if (/[\u0000-\u001f\u007f]/.test(name.trim())) return "タブの名前に使えない文字（タブ文字や改行）が入っています。";
  return tabNameProblem(name, tabs, selfId);
}

/**
 * タブを作る・変える・消すときのサーバーの断り（#100 の changeTab）を、その場で分かる文にする。
 * - CHAT_TAB_LIMIT: 部屋全体で10個（メインは数えない）。自分に見えないタブも数に入る。
 * - INVALID_CHAT_TAB: 名前は画面で先に確かめているので、残るのは見えないタブとの重複か、選んだ人が選べなくなったとき。
 * - FORBIDDEN: 変える・消すは作った人だけ。作った人に出るのは、ほかの画面で先に消したときなど。
 */
export function tabErrorMessage(code: string, action: "create" | "update" | "delete"): string | null {
  if (code === "CHAT_TAB_LIMIT") return `この部屋のタブは、メインのほかに${MAX_CHAT_TABS}個までです。あなたに見えないタブも数に入ります。`;
  if (code === "INVALID_CHAT_TAB") return action === "delete"
    ? "このタブは消せませんでした。画面を読み込み直してください。"
    : "保存できませんでした。あなたに見えないタブに同じ名前があるか、選んだ人がもう選べない可能性があります。名前か参加者を変えてください。";
  if (code === "FORBIDDEN") return action === "create"
    ? "今はタブを作れません。画面を読み込み直してください。"
    : "このタブはもう変えられません。ほかの画面で先に消した可能性があります。";
  return null;
}

/** タブに送った発言・ダイスが断られたときの文。送る前にタブが消えた・参加者から外れたときに出る。 */
export const tabSendForbidden = (name: string) =>
  `タブ${name ? `「${name}」` : ""}には送れませんでした。タブが消されたか、参加者から外れました。書いた文は残してあります。`;
