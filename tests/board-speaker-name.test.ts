import { describe, expect, it } from "vitest";
import { speakerNameField } from "../src/ui/board/state";

describe("キャラなしで打った名前（#123）", () => {
  it("キャラなしのときだけ、打った名前を前後の空白を除いて送る", () => {
    expect(speakerNameField(null, "  通りすがりの店主 ")).toEqual({ speakerName: "通りすがりの店主" });
    expect(speakerNameField(null, "  ")).toEqual({});
    expect(speakerNameField("bc-1", "探索者")).toEqual({});
  });
  it("サーバーが断る名前は送らずに知らせる", () => {
    expect(speakerNameField(null, "あ".repeat(40))).toEqual({ speakerName: "あ".repeat(40) });
    expect(speakerNameField(null, "あ".repeat(41))).toEqual({ error: "発言者の名前は40文字までです。" });
    expect(speakerNameField(null, "a\u0007b")).toEqual({ error: "発言者の名前に使えない文字が入っています。" });
  });
});

