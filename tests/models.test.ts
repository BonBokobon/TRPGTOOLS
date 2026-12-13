import { describe, expect, it } from "vitest";
import type { LibraryCharacter, Log, Visibility } from "../src/shared/models";

describe("shared domain contracts", () => {
  it("exposes a revision on library characters for board synchronization", () => {
    const revision: LibraryCharacter["revision"] = 3;
    expect(revision).toBe(3);
  });
  it("uses explicit everyone/creator visibility and multi-recipient logs", () => {
    const visibility: Visibility = "everyone";
    const recipients: Log["visibleToPlayerIds"] = ["pl-1", "pl-2"];
    expect(visibility).toBe("everyone");
    expect(recipients).toHaveLength(2);
  });
});
