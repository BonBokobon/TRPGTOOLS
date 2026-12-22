import { expect, it } from "vitest";
import { soundIconMarkup, SOUND_VIEWBOX, SPEAKER_SCALE } from "../src/ui/board/sound-icon";

it("オンは音の波、オフはバツ。マスクの id は描くたびに変わる", () => {
  const on = soundIconMarkup(true), off = soundIconMarkup(false);
  expect(on).toContain("bd-sound-wave");
  expect(on).not.toContain("bd-sound-x");
  expect(off).toContain("bd-sound-x");
  expect(off).not.toContain("bd-sound-wave");
  const id = (m: string) => m.match(/mask id="([^"]+)"/)![1];
  expect(id(on)).not.toBe(id(off));
  expect(on).toContain(`url(#${id(on)})`);
});
it("スピーカーは 1.5 倍で、枠からはみ出さない", () => {
  expect(SPEAKER_SCALE).toBe(1.5);
  expect(SOUND_VIEWBOX.width).toBeGreaterThanOrEqual(43.5 + 13 * 1.5);
  expect(SOUND_VIEWBOX.height).toBeGreaterThanOrEqual(42 + 13 * 1.5);
  expect(soundIconMarkup(true)).toContain("scale(1.5)");
});
