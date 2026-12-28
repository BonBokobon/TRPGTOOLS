import { describe, expect, it } from "vitest";
import { optimizeFailureText, precheck, readPngDimensions, serverMessage } from "../src/ui/images/logic";

const png = (size: number) => ({ type: "image/png", size });

describe("image picker prechecks", () => {
  it.each(["image/gif", "image/png", "image/jpeg", "image/webp"])("uses decimal compression and binary input thresholds for %s", type => {
    const kind = type === "image/webp" ? "strip" : "optimize";
    expect(precheck({ type, size: 3_000_000 }, null)).toEqual({ kind: "strip" });
    for (const size of [3_000_001, 10_000_001, 25 * 1024 * 1024]) {
      expect(precheck({ type, size }, null)).toEqual({ kind });
    }
    expect(precheck({ type, size: 25 * 1024 * 1024 + 1 }, null)).toEqual({ kind: "reject", reason: "inputTooLarge" });
  });
  it("rejects before any network request", () => {
    expect(precheck(png(100), { width: 8193, height: 10 })).toEqual({ kind: "reject", reason: "dimensions" });
    expect(precheck(png(100), { width: 7000, height: 7000 })).toEqual({ kind: "reject", reason: "dimensions" });
    expect(precheck({ type: "image/svg+xml", size: 100 }, null)).toEqual({ kind: "reject", reason: "type" });
  });
  it("reads PNG dimensions from the header", () => {
    const bytes = new DataView(new ArrayBuffer(24));
    bytes.setUint32(0, 0x89504e47); bytes.setUint32(16, 640); bytes.setUint32(20, 480);
    expect(readPngDimensions(bytes.buffer)).toEqual({ width: 640, height: 480 });
    expect(readPngDimensions(new ArrayBuffer(8))).toBeNull();
  });
  it("maps every optimizer error code to a message and falls back safely", () => {
    const codes = ["METADATA_UNREADABLE", "UNSUPPORTED_FORMAT", "INPUT_TOO_LARGE", "INVALID_PNG", "DIMENSIONS_EXCEEDED",
      "OPTIMIZATION_TIMEOUT", "OUTPUT_TOO_LARGE", "OPTIMIZATION_FAILED"];
    expect(new Set(codes.map((code) => optimizeFailureText(code).heading)).size).toBe(codes.length);
    expect(optimizeFailureText("SOMETHING_NEW")).toEqual(optimizeFailureText("OPTIMIZATION_FAILED"));
    expect(optimizeFailureText("toString")).toEqual(optimizeFailureText("OPTIMIZATION_FAILED"));
  });
  it("falls back to the server message for unknown codes", () => {
    expect(serverMessage("ASSET_IN_USE", "x")).toContain("削除できません");
    expect(serverMessage("INVALID_INPUT", "x")).toBe("入力の形式が正しくありません。キャラIDを確認してください。");
    expect(serverMessage("SOMETHING_NEW", "server says")).toBe("server says");
  });
});
