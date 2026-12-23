import { expect, it } from "vitest";
import { DICE_EXAMPLES } from "../src/ui/board/dice-examples";
import { diceInput } from "../src/ui/board/dice";
import { expand, evaluate } from "../src/worker/dice-engine";

it("ダイスの例はどれも発言欄でダイスとして送られる（ふつうの発言にならない）", () => {
  for (const group of DICE_EXAMPLES) for (const item of group.items) {
    const parsed = diceInput(item.command);
    expect(parsed, item.command).not.toBeNull();
    expect(parsed && "error" in parsed, item.command).toBe(false);
  }
});

it("ダイスの例はどれもサーバーの BCDice で振れる", async () => {
  for (const group of DICE_EXAMPLES) for (const item of group.items) {
    const command = item.command;
    const { detail } = expand(command, [], { snapshot: { derived: { san: { current: 60 } } }, statusSettings: { additionalStatuses: [] } } as never);
    await expect(evaluate(detail, /^s/i.test(command), async () => {}), command).resolves.toBeTruthy();
  }
});
