import { describe, expect, it } from "vitest";
import { diceFailureCodes } from "../src/shared/dice-notices";
import { diceNoticeText } from "../src/ui/board/dice-notices";
import { expand, evaluate } from "../src/worker/dice-engine";

const notice = (code: unknown) => diceNoticeText({ kind: "dice:error", code });
const roll = async (command: string) => {
  const { detail } = expand(command, []);
  return evaluate(detail, /^s/i.test(command), async () => {});
};
const failure = (command: string) => roll(command).then(() => null, (error: { code?: string }) => error.code);

describe("ダイスの案内文（Issue #86）", () => {
  it.each(diceFailureCodes)("%s には決まった日本語の案内を出す", code => {
    expect(notice(code)).toMatch(/[ぁ-ん]/);
    expect(notice(code)).not.toContain(code);
  });

  it("知らないコードや通信の文字列はそのまま出さない", () => {
    expect(notice("DICE_SOMETHING_NEW")).toBe("ダイスロールに失敗しました。");
    expect(notice("<b>x</b>")).toBe("ダイスロールに失敗しました。");
    expect(diceNoticeText({ kind: "dice:result" })).toBeNull();
  });

  it("案内に書いた上限・使い方は、サーバーの判定と食い違わない", async () => {
    expect(await failure("201D6")).toBe("DICE_COUNT_INVALID");
    await expect(roll("200D1")).resolves.toBeTruthy();
    expect(await failure("1D10001")).toBe("DICE_SIDES_INVALID");
    await expect(roll("1D10000")).resolves.toBeTruthy();
    expect(await failure("(((1D6)D6)D6)D6")).toBe("DICE_UNSUPPORTED_EXPRESSION");
    expect(await failure("S(1D6)D6")).toBe("DICE_UNSUPPORTED_EXPRESSION");
    expect(await failure("(1D6/0)D6")).toBe("DICE_INVALID_EXPRESSION");
    // 割り算は割るたびに切り捨て: 1÷2 は 0 なので 0個になる。
    expect(await failure("(1D1/2)D6")).toBe("DICE_COUNT_INVALID");
    // 全角の × ÷ も使える。
    await expect(roll("((1D6)×3)D3")).resolves.toBeTruthy();
    await expect(roll("(6÷2)D6")).resolves.toBeTruthy();
    for (const code of ["DICE_COUNT_INVALID", "DICE_SIDES_INVALID"]) expect(notice(code)).toContain("切り捨て");
    expect(notice("DICE_COUNT_INVALID")).toContain("1〜200");
    expect(notice("DICE_SIDES_INVALID")).toContain("1〜10000");
    expect(notice("DICE_UNSUPPORTED_EXPRESSION")).toContain("二段階");
    expect(notice("DICE_EVALUATION_FAILED")).toContain("× ÷");
  });
});
