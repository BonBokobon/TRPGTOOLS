import { describe, expect, it } from "vitest";
import type { Log } from "../src/shared/models";
import { collectGrowth, DEFAULT_GROWTH_EXCLUDED, normalizeSkill, parseExcluded, skillLabel } from "../src/ui/board/growth";

let seq = 0;
const dice = (content: string, extra: Partial<Log> = {}): Log => ({
  id: `l${++seq}`, roomId: "r", sequence: seq, type: "dice", playerId: "p", boardCharacterId: "bc1", content,
  visibility: "everyone", visibleToPlayerIds: [], payload: {}, createdAt: "2026-12-18T12:00:00Z", speakerDisplayName: "浮々木 餅子", isAnonymous: false, ...extra,
});
const excluded = parseExcluded(DEFAULT_GROWTH_EXCLUDED);

describe("成長チェック", () => {
  it("技能名をそろえる", () => {
    expect(normalizeSkill("【目星】")).toBe("目星");
    expect(normalizeSkill("STR×5")).toBe("STR");
    expect(normalizeSkill("POW × 5")).toBe("POW");
    expect(normalizeSkill("SANチェック")).toBe("SAN");
    expect(normalizeSkill("正気度ロール")).toBe("正気度");
    // 盤面の即振り・パレットの名前（Issue #107）も成長の対象外になる。
    expect(normalizeSkill("正気度判定")).toBe("正気度");
    expect(excluded.has(normalizeSkill("正気度判定"))).toBe(true);
    expect(skillLabel("CCB<=60 【正気度判定】")).toBe("正気度");
    expect(skillLabel("CCB<=70 【目星】")).toBe("目星");
    expect(skillLabel("CCB<=65 聞き耳 物音")).toBe("聞き耳");
    expect(skillLabel("CCB<=65")).toBeNull();
  });

  it("成功（決定的成功も）した技能判定だけを、発言者ごとに数える", () => {
    const logs = [
      dice("CCB<=70 【目星】\n(1D100<=70) ＞ 12 ＞ 成功"),
      dice("CCB<=70 目星\n(1D100<=70) ＞ 3 ＞ 決定的成功"),
      dice("CCB<=55 【聞き耳】\n(1D100<=55) ＞ 80 ＞ 失敗"),
      dice("CCB<=60 【アイデア】\n(1D100<=60) ＞ 10 ＞ 成功"),
      dice("CCB<=50 ＳＡＮチェック\n(1D100<=50) ＞ 10 ＞ 成功"),
      dice("1D100 目星\n(1D100) ＞ 5"),
      dice("CCB<=40 図書館\n(1D100<=40) ＞ 20 ＞ 成功", { boardCharacterId: "bc2", speakerDisplayName: "東雲 晴" }),
      dice("CCB<=40 図書館\n(1D100<=40) ＞ 20 ＞ 成功", { isAnonymous: true, boardCharacterId: null }),
      { ...dice("CCB<=40 図書館\n(1D100<=40) ＞ 20 ＞ 成功"), type: "chat" as const },
    ];
    expect(collectGrowth(logs, excluded)).toEqual([
      { key: "bc1", name: "浮々木 餅子", boardCharacterId: "bc1", skills: [{ name: "目星", count: 2 }] },
      { key: "bc2", name: "東雲 晴", boardCharacterId: "bc2", skills: [{ name: "図書館", count: 1 }] },
      { key: "anonymous", name: "？？？", boardCharacterId: null, skills: [{ name: "図書館", count: 1 }] },
    ]);
  });

  it("対象外の技能は読点・カンマで区切れる", () => {
    const set = parseExcluded("目星、聞き耳,STR×5");
    expect([...set]).toEqual(["目星", "聞き耳", "STR"]);
    expect(collectGrowth([dice("CCB<=70 目星\n(1D100<=70) ＞ 12 ＞ 成功")], set)).toEqual([]);
  });
});
