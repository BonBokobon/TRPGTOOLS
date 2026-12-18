import { describe, expect, it } from "vitest";
import { DEFAULT_PORTRAIT_HEIGHT, heightLabel, heightScale, readHeights } from "../src/ui/board/heights";

describe("立ち絵の身長", () => {
  it("高・中・低の順に低くなり、既定は中", () => {
    expect(heightScale("high")).toBe(1);
    expect(heightScale("mid")).toBeLessThan(1);
    expect(heightScale("low")).toBeLessThan(heightScale("mid"));
    expect(heightLabel(DEFAULT_PORTRAIT_HEIGHT)).toBe("中");
  });
  it("覚えていた値を読む。壊れた値や知らない値は捨てる", () => {
    expect(readHeights('{"bc-1":"high","bc-2":"low","bc-3":"giant","bc-4":3}')).toEqual({ "bc-1": "high", "bc-2": "low" });
    expect(readHeights("not json")).toEqual({});
    expect(readHeights(null)).toEqual({});
    expect(readHeights("[1]")).toEqual({});
  });
});
