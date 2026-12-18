import { describe, expect, it } from "vitest";
import { HEIGHT_DEFAULT, HEIGHT_MAX, HEIGHT_MIN, clampHeight, readHeights } from "../src/ui/board/heights";

describe("立ち絵の身長", () => {
  it("75%〜125% の整数にそろえる。既定は 100%", () => {
    expect([HEIGHT_MIN, HEIGHT_DEFAULT, HEIGHT_MAX]).toEqual([75, 100, 125]);
    expect(clampHeight(60)).toBe(75);
    expect(clampHeight(140)).toBe(125);
    expect(clampHeight(101.6)).toBe(102);
    expect(clampHeight(Number.NaN)).toBe(100);
  });
  it("覚えていた値を読む。壊れた値は捨て、範囲の外は端にする", () => {
    expect(readHeights('{"bc-1":110,"bc-2":200,"bc-3":"high","bc-4":null}')).toEqual({ "bc-1": 110, "bc-2": 125 });
    expect(readHeights("not json")).toEqual({});
    expect(readHeights(null)).toEqual({});
    expect(readHeights("[1]")).toEqual({});
  });
});
