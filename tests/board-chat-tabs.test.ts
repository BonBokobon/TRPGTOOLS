import { expect, it } from "vitest";
import { canManageTab, defaultViewers, logsInTab, MAIN_TAB, scopeToViewer, selectableViewers, visibleTabs, tabNameProblem, tabViewerIds, unreadByTab, viewerNames, type ChatTab, type Participant } from "../src/ui/board/chat-tabs";
import type { Log } from "../src/shared/models";
import type { BoardState } from "../src/ui/board/state";

const log = (id: string, chatTabId?: string | null) => ({ id, chatTabId } as unknown as Log);
const people: Participant[] = [
  { id: "me", displayName: "夏目", role: "player" },
  { id: "kp", displayName: "KP", role: "kp" },
  { id: "pl", displayName: "プレイヤーA", role: "player" },
  { id: "sp", displayName: "観戦", role: "spectator" },
];
const tab: ChatTab = { id: "t1", name: "相談", viewerPlayerIds: ["me", "kp"], createdByPlayerId: "me" };

it("chatTabId が無い・null のログはメイン", () => {
  const logs = [log("a"), log("b", null), log("c", "t1")];
  expect(logsInTab(logs, MAIN_TAB).map((l) => l.id)).toEqual(["a", "b"]);
  expect(logsInTab(logs, "t1").map((l) => l.id)).toEqual(["c"]);
});
it("タブ名は空・20文字超・重複・「メイン」を断る", () => {
  expect(tabNameProblem("  ", [])).toContain("名前");
  expect(tabNameProblem("あ".repeat(21), [])).toContain("20");
  expect(tabNameProblem("😀".repeat(20), [])).toBeNull();
  expect(tabNameProblem("👩‍🚀".repeat(20), [])).toBeNull();
  expect(tabNameProblem("か\u3099".repeat(21), [])).toContain("20");
  expect(tabNameProblem("相談", [tab])).toContain("同じ");
  expect(tabNameProblem("メイン", [])).toContain("同じ");
});
it("選べるのは自分と観戦者以外。KP は最初から選んである。作った人は先頭に必ず入る", () => {
  expect(selectableViewers(people, "me").map((p) => p.id)).toEqual(["kp", "pl"]);
  expect([...defaultViewers(people, "me")]).toEqual(["kp"]);
  expect(tabViewerIds("me", ["pl", "me"])).toEqual(["me", "pl"]);
  expect(viewerNames(tab, people, "me")).toEqual(["あなた", "KP"]);
});
it("まだ読んでいない数をタブごとに出す", () => {
  const logs = [log("a"), log("b", "t1"), log("c", "t1")];
  expect(unreadByTab(logs, { [MAIN_TAB]: 1, t1: 0 }, [MAIN_TAB, "t1"])).toEqual({ [MAIN_TAB]: 0, t1: 2 });
});

it("見られないタブとその発言・ダイスは画面の状態から落とす（KP も選ばれたタブだけ）", () => {
  const secret: ChatTab = { id: "t2", name: "PLだけ", viewerPlayerIds: ["me", "pl"], createdByPlayerId: "me" };
  const fake: ChatTab = { id: MAIN_TAB, name: "偽のメイン", viewerPlayerIds: ["kp"], createdByPlayerId: "pl" };
  const state = { logs: [log("a"), log("b", "t1"), log("c", "t2"), log("d", "unknown")], chatTabs: [tab, secret, fake] } as unknown as BoardState;
  expect(visibleTabs([tab, secret, fake], "kp").map((t) => t.id)).toEqual(["t1"]);
  const kp = scopeToViewer(state, "kp");
  expect(kp.chatTabs.map((t) => t.id)).toEqual(["t1"]);
  expect(kp.logs.map((l) => l.id)).toEqual(["a", "b"]);
  const pl = scopeToViewer(state, "pl");
  expect(pl.chatTabs.map((t) => t.id)).toEqual(["t2"]);
  expect(pl.logs.map((l) => l.id)).toEqual(["a", "c"]);
  // タブを使わない今のサーバー（chatTabId なし）では何も変わらない。
  const plain = { logs: [log("a"), log("b")], chatTabs: [] } as unknown as BoardState;
  expect(scopeToViewer(plain, "me")).toBe(plain);
});

it("タブを変えるときは自分の名前と比べない。変える・消すのは作った人だけ", () => {
  expect(tabNameProblem("相談", [tab], "t1")).toBeNull();
  expect(tabNameProblem("相談", [tab], "t2")).toContain("同じ");
  expect(canManageTab(tab, "me")).toBe(true);
  expect(canManageTab(tab, "kp")).toBe(false);
});
