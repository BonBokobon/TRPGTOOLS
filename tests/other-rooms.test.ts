import { describe, expect, it } from "vitest";
import { noOtherRooms, otherRoomsCount, otherRoomsLabel } from "../src/ui/other-rooms";

describe("other rooms (Issue #55)", () => {
  it("counts only everyone characters, and shows nothing until the API exists", () => {
    const source = () => 2;
    expect(otherRoomsCount({ id: "lc-1", visibility: "everyone" }, source)).toBe(2);
    expect(otherRoomsCount({ id: "lc-1", visibility: "creator" }, source)).toBeNull();
    expect(otherRoomsCount({ id: "lc-1", visibility: "everyone" }, noOtherRooms)).toBeNull();
  });
  it("labels only positive counts", () => {
    expect(otherRoomsLabel(2)).toBe("他の部屋にもいます（2部屋）");
    expect(otherRoomsLabel(0)).toBeNull();
    expect(otherRoomsLabel(null)).toBeNull();
  });
});
