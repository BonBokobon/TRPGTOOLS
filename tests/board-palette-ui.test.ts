import { describe, expect, it } from "vitest";
import { additionalCommand, additionalLines, insertPaletteLine, onlyPaletteLine, paletteText } from "../src/ui/board/palette";
import { parseBoardPalette } from "../src/shared/board-palette";
import { speakerNameField } from "../src/ui/board/state";

describe("追加チャットパレットの画面側（#123）", () => {
  it("保存した行を1行に「名前 式」で編集欄に戻し、同じ検証でそのまま読み直せる", () => {
    const entries = [{ name: "回避", expression: "CCB<={回避}" }, { name: "行き先", expression: "choice 東  西" }];
    const text = paletteText(entries);
    expect(text).toBe("回避 CCB<={回避}\n行き先 choice 東  西");
    expect(parseBoardPalette(text)).toEqual({ entries, errors: [] });
    expect(paletteText(undefined)).toBe("");
  });
  it("ダイスの行は後ろに【名前】を付け、秘匿で振るキャラなら S を足す", () => {
    expect(additionalCommand({ name: "回避", expression: "CCB<={回避}" }, false)).toEqual({ command: "CCB<={回避} 【回避】", alone: false });
    expect(additionalCommand({ name: "回避", expression: "CCB<=50" }, true)).toEqual({ command: "SCCB<=50 【回避】", alone: false });
    expect(additionalCommand({ name: "秘密", expression: "S1D6" }, true).command).toBe("S1D6 【秘密】");
    expect(additionalCommand({ name: "3回", expression: "x3 1D6" }, false).command).toBe("x3 1D6 【3回】");
  });
  it("空白区切りの choice は名前を付けず単独で入れ、ダイスでない行は式の部分をそのまま発言にする", () => {
    expect(additionalCommand({ name: "行き先", expression: "choice 東 西" }, false)).toEqual({ command: "choice 東 西", alone: true });
    expect(additionalCommand({ name: "行き先", expression: "choice 東 西" }, true)).toEqual({ command: "Schoice 東 西", alone: true });
    expect(additionalCommand({ name: "行き先", expression: "choice[東,西]" }, false)).toEqual({ command: "choice[東,西] 【行き先】", alone: false });
    expect(additionalCommand({ name: "挨拶", expression: "こんにちは" }, true)).toEqual({ command: "こんにちは", alone: false });
  });
  it("一覧の行は保存した順で、式をそのまま右に出す", () => {
    const lines = additionalLines([{ name: "b", expression: "1D6" }, { name: "a", expression: "2D6" }], false);
    expect(lines.map(l => [l.label, l.target, l.command])).toEqual([["b", "1D6", "1D6 【b】"], ["a", "2D6", "2D6 【a】"]]);
    expect(additionalLines(undefined, false)).toEqual([]);
  });
  it("前に入れたパレットの行だけのときは差しかえてよく、書きかけがあればそう答えない", () => {
    expect(onlyPaletteLine("")).toBe(true);
    expect(onlyPaletteLine("CCB<=35 【見張り】")).toBe(true);
    expect(onlyPaletteLine("CCB<=35 【見張り】 窓の外")).toBe(false);
    expect(onlyPaletteLine("窓の外")).toBe(false);
    expect(insertPaletteLine("CCB<=35 【見張り】", "1D6 【b】")).toBe("1D6 【b】");
  });
});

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

describe("追加の行の★（夏目 12-29）", () => {
  it("★は名前と式で覚え、行の順番が変わってもずれない", async () => {
    const { favoritesFirst } = await import("../src/ui/board/palette");
    const a = { name: "回避", expression: "CCB<=48" }, b = { name: "幸運", expression: "CCB<=70" };
    const first = additionalLines([a, b], false), moved = additionalLines([b, a], false);
    expect(first[0]!.id).toBe(moved[1]!.id);
    const stars = new Set([first[1]!.id]);
    expect(favoritesFirst(moved, stars).map(l => l.label)).toEqual(["幸運", "回避"]);
  });
});
