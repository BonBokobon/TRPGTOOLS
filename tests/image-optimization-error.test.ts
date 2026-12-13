import { describe, expect, it } from "vitest";
import { ImageOptimizationError, imageOptimizationErrorCode } from "../src/shared/image-optimization-error";

describe("image optimization error codes", () => {
  it("preserves stable codes independently of localized messages", () => {
    const error = new ImageOptimizationError("OPTIMIZATION_TIMEOUT", "Japanese timeout message");
    expect(imageOptimizationErrorCode(error)).toBe("OPTIMIZATION_TIMEOUT");
    expect(error.message).toBe("Japanese timeout message");
  });

  it("maps unknown failures to OPTIMIZATION_FAILED", () => {
    expect(imageOptimizationErrorCode(new Error("anything"))).toBe("OPTIMIZATION_FAILED");
    expect(imageOptimizationErrorCode("unexpected")).toBe("OPTIMIZATION_FAILED");
  });
});
