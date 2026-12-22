import { expect, it } from "vitest";
import { soundIconMarkup } from "../src/ui/board/sound-icon";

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
