import { describe, expect, it } from "vitest";
import { freshDiceLogs, SEEN_LOG_LIMIT } from "../src/ui/board/sound";

describe("ダイスの音", () => {
  it("はじめて読み込んだログでは鳴らさない", () => {
    const first = freshDiceLogs(null, [{ id: "a", type: "dice" }, { id: "b", type: "chat" }]);
    expect(first.fresh).toBe(0);
    expect([...first.seen]).toEqual(["a", "b"]);
  });
  it("あとから届いたダイスのログだけ数える", () => {
    const seen = new Set(["a", "b"]);
    const next = freshDiceLogs(seen, [{ id: "a", type: "dice" }, { id: "b", type: "chat" }, { id: "c", type: "chat" }, { id: "d", type: "dice" }, { id: "e", type: "status" }]);
    expect(next.fresh).toBe(1);
    expect(next.ids).toEqual(["d"]);
    expect(freshDiceLogs(next.seen, [{ id: "a", type: "dice" }, { id: "d", type: "dice" }]).fresh).toBe(0);
  });
  it("ダイスのログをいったん消して読み直しても、見たダイスはもう数えない", () => {
    const seen = new Set(["a", "b", "d"]);
    const cleared = freshDiceLogs(seen, [{ id: "b", type: "chat" }]);
    expect(cleared.fresh).toBe(0);
    const reloaded = freshDiceLogs(cleared.seen, [{ id: "a", type: "dice" }, { id: "b", type: "chat" }, { id: "d", type: "dice" }, { id: "f", type: "dice" }]);
    expect(reloaded.ids).toEqual(["f"]);
  });
  it("覚えた id は上限を超えたら古いものから忘れ、いま届いているログの id は残す", () => {
    const old = Array.from({ length: SEEN_LOG_LIMIT }, (_, i) => `old-${i}`);
    const logs = [{ id: "old-0", type: "dice" }, { id: "new-1", type: "dice" }, { id: "new-2", type: "chat" }];
    const next = freshDiceLogs(new Set(old), logs);
    expect(next.ids).toEqual(["new-1"]);
    expect(next.seen.size).toBe(SEEN_LOG_LIMIT);
    expect(next.seen.has("old-0")).toBe(true);
    expect(next.seen.has("old-1")).toBe(false);
    expect(next.seen.has("new-1")).toBe(true);
    expect(freshDiceLogs(next.seen, logs).fresh).toBe(0);
  });
});
