import { describe, expect, it } from "vitest";
import { fetchOtherRooms, noOtherRooms, otherRoomsCount, otherRoomsLabel } from "../src/ui/other-rooms";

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
  it("fetches counts only for everyone characters, and shows nothing for a failed or null answer", async () => {
    const asked: string[] = [];
    const source = await fetchOtherRooms(
      [{ id: "e-1", visibility: "everyone" }, { id: "c-1", visibility: "creator" }, { id: "e-2", visibility: "everyone" }, { id: "e-3", visibility: "everyone" }],
      async (id) => {
        asked.push(id);
        if (id === "e-2") throw new Error("network");
        return { count: id === "e-1" ? 3 : null };
      },
    );
    expect(asked).toEqual(["e-1", "e-2", "e-3"]);
    expect(source("e-1")).toBe(3);
    expect(source("e-2")).toBeNull();
    expect(source("e-3")).toBeNull();
    expect(source("c-1")).toBeNull();
  });
  it("makes no request when there is no everyone character", async () => {
    let calls = 0;
    const source = await fetchOtherRooms([{ id: "c-1", visibility: "creator" }], async () => { calls++; return { count: 1 }; });
    expect(calls).toBe(0);
    expect(source("c-1")).toBeNull();
  });
});
