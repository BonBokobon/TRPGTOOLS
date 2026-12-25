import { describe, expect, it } from "vitest";
import { freshDiceLogs } from "../src/ui/board/sound";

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
});
