import { expect, it } from "vitest";
import { foldAfterDrag, foldLabel, FOLD_DRAG_PX } from "../src/ui/board/composer-fold";

it("引き上げると開き、引き下げると閉じる。小さな動きは押しただけ", () => {
  expect(foldAfterDrag(false, -FOLD_DRAG_PX)).toBe(true);
  expect(foldAfterDrag(true, FOLD_DRAG_PX + 10)).toBe(false);
  expect(foldAfterDrag(true, -40)).toBe(true);
  expect(foldAfterDrag(true, 5)).toBeNull();
  expect(foldAfterDrag(false, -3)).toBeNull();
});
it("閉じているときは書きかけがあるかを出す", () => {
  expect(foldLabel(true, "x")).toBe("発言欄をしまう");
  expect(foldLabel(false, "  ")).toBe("発言欄を出す");
  expect(foldLabel(false, "1d6")).toBe("発言欄を出す（書きかけがあります）");
});
