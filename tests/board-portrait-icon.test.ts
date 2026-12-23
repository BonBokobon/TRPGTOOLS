import { expect, it } from "vitest";
import { portraitIconMarkup } from "../src/ui/board/portrait-icon";

it("オフだけ斜線が入り、切り抜きの id は描くたびに変わる", () => {
  const on = portraitIconMarkup(true), off = portraitIconMarkup(false);
  expect(off).toContain("rotate(37.7902");
  expect(on).not.toContain("rotate(37.7902");
  const id = (m: string) => m.match(/clipPath id="([^"]+)"/)![1];
  expect(id(on)).not.toBe(id(off));
  expect(on).toContain(`url(#${id(on)})`);
});
