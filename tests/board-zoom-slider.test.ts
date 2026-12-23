import { describe, expect, it } from "vitest";
import { scaleToSlider, sliderToScale, zoomPercent, ZOOM_SLIDER_MAX, ZOOM_SLIDER_MIN } from "../src/ui/board/zoom-slider";

describe("盤面の拡大率のスライダー", () => {
  it("真ん中が 100%、両端が 25% と 400%", () => {
    expect(scaleToSlider(1)).toBe(0);
    expect(sliderToScale(ZOOM_SLIDER_MIN)).toBe(0.25);
    expect(sliderToScale(ZOOM_SLIDER_MAX)).toBe(4);
    expect(zoomPercent(sliderToScale(0))).toBe("100%");
  });
  it("行き来しても同じ拡大率に戻り、範囲の外は端に収める", () => {
    expect(sliderToScale(scaleToSlider(1.25))).toBeCloseTo(1.25, 10);
    expect(scaleToSlider(10)).toBe(ZOOM_SLIDER_MAX);
    expect(sliderToScale(-9)).toBe(0.25);
    expect(sliderToScale(Number.NaN)).toBe(1);
  });
});
