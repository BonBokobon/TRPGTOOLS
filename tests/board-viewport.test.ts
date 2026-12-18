import { describe, expect, it } from "vitest";
import { MAX_SCALE, MIN_SCALE, centerView, clampView, panBy, pinch, zoomAt } from "../src/ui/board/viewport";

describe("board viewport", () => {
  it("zooms around the given point and keeps that point still", () => {
    const v = zoomAt({ x: 0, y: 0, scale: 1 }, 2, { x: 100, y: 50 });
    expect(v).toEqual({ scale: 2, x: -100, y: -50 });
    // 拡大の前後で、点 (100,50) の下にある盤面の位置が同じ
    expect((100 - v.x) / v.scale).toBe(100);
  });
  it("limits the zoom", () => {
    expect(zoomAt({ x: 0, y: 0, scale: 1 }, 100, { x: 0, y: 0 }).scale).toBe(MAX_SCALE);
    expect(zoomAt({ x: 0, y: 0, scale: 1 }, 0.001, { x: 0, y: 0 }).scale).toBe(MIN_SCALE);
  });
  it("moves and zooms with two fingers", () => {
    const v = pinch({ x: 0, y: 0, scale: 1 }, [{ x: 0, y: 0 }, { x: 100, y: 0 }], [{ x: 10, y: 0 }, { x: 210, y: 0 }]);
    expect(v.scale).toBe(2);
    expect(panBy({ x: 1, y: 2, scale: 1 }, 3, 4)).toEqual({ x: 4, y: 6, scale: 1 });
  });
  it("keeps part of the board inside the frame", () => {
    const frame = { width: 400, height: 300 };
    const world = { width: 2000, height: 1200 };
    expect(clampView({ x: 5000, y: 5000, scale: 1 }, frame, world)).toEqual({ x: 320, y: 220, scale: 1 });
    expect(clampView({ x: -9000, y: -9000, scale: 1 }, frame, world)).toEqual({ x: -1920, y: -1120, scale: 1 });
  });
  it("centers the board", () => {
    expect(centerView({ width: 400, height: 300 }, { width: 200, height: 100 })).toEqual({ x: 100, y: 100, scale: 1 });
  });
});
