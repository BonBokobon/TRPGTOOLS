import { describe, expect, it } from "vitest";
import { calculateDerivedEffective, calculateKnowledgeAutomatic } from "../src/shared/derived-values";

describe("shared derived value calculations", () => {
  it("returns null until automatic is available", () => {
    expect(calculateDerivedEffective(null, 4, true)).toBeNull();
  });
  it("clamps effective values at zero and optionally at 99", () => {
    expect(calculateDerivedEffective(10, -15)).toBe(0);
    expect(calculateDerivedEffective(100, 10, true)).toBe(99);
    expect(calculateDerivedEffective(100, 10)).toBe(110);
  });
  it("caps Knowledge automatic before applying a modifier", () => {
    expect(calculateKnowledgeAutomatic(null)).toBeNull();
    expect(calculateKnowledgeAutomatic(20)).toBe(99);
    expect(calculateDerivedEffective(calculateKnowledgeAutomatic(20), -10, true)).toBe(89);
  });
});
