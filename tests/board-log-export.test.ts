import { expect, it } from "vitest";
import type { Log } from "../src/shared/models";
import { exportRows, exportText, logFileName } from "../src/ui/board/log-export";

const log: Log = {
  id: "line", roomId: "room", sequence: 1, createdAt: "2026-12-24T00:00:00Z",
  type: "chat", playerId: "player", boardCharacterId: null, speakerDisplayName: "当時の名前",
  isAnonymous: false, content: "朝\n次の行", payload: {}, visibility: "everyone", visibleToPlayerIds: [],
};
const tabs = [{ id: "t", name: "相談", viewerPlayerIds: ["me"], createdByPlayerId: "me" }];
const save = (logs: Log[], personal = false) => exportText(exportRows(logs, tabs, "me", null, personal));

it("未参加・削除済みのタブを自分用にも含めず、投稿時の名前と改行を保つ", () => {
  const lines = [log, { ...log, chatTabId: "t", isAnonymous: true, content: "匿名発言" },
    { ...log, chatTabId: "gone", content: "削除済み" }];
  for (const personal of [false, true]) {
    expect(save(lines, personal)).toMatch(/\[メイン\] 当時の名前: 朝\n次の行\n.*\[相談\] ？？？: 匿名発言$/);
    expect(exportRows(lines, tabs, "other", "t", personal)).toEqual([]);
  }
});

it("個別の発言と未公開ダイスは共有用から行ごと除く", () => {
  const lines: Log[] = [{ ...log, visibility: "kp" }, { ...log, visibility: "players", type: "dice", content: "S1D6\n4" }];
  expect(save(lines)).toBe("");
  expect(save(lines, true)).toContain("【限定】S1D6\n4");
});

it("公開済みでも元式を漏らさず、共有範囲が不明な旧ログも伏せる", () => {
  const dice: Log = { ...log, type: "dice", content: "Schoice[秘密,別名]\n秘密", payload: { sharedDiceResult: "1" } };
  expect(save([dice])).toMatch(/ダイス 1$/);
  expect(save([dice])).not.toContain("秘密");
  expect(save([dice], true)).toContain("秘密");
  expect(save([{ ...dice, payload: {} }])).toContain("詳細非表示");
  expect(save([{ ...dice, content: "1D6\n3", payload: { shareFullDice: true } }])).toContain("1D6\n3");
});

it("保存するファイルの名前に、保存した日時を入れる", () => {
  expect(logFileName(new Date(2026, 11, 24, 9, 5))).toBe("session-log_2026-12-24_0905.txt");
});
