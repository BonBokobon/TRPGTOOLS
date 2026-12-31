import { expect, it } from "vitest";
import { DICE_EXAMPLES } from "../src/ui/board/dice-examples";
import { diceInput } from "../src/ui/board/dice";
import { expand, evaluate } from "../src/worker/dice-engine";
import { isStatusCommand, parseStatusCommand } from "../src/shared/status-command";

const diceGroups = DICE_EXAMPLES.filter((group) => !group.status);

it("ダイスの例はどれも発言欄でダイスとして送られる（ふつうの発言にならない）", () => {
  for (const group of diceGroups) for (const item of group.items) {
    const parsed = diceInput(item.command);
    expect(parsed, item.command).not.toBeNull();
    expect(parsed && "error" in parsed, item.command).toBe(false);
  }
});

it("ダイスの例はどれもサーバーの BCDice で振れる", async () => {
  for (const group of diceGroups) for (const item of group.items) {
    const command = item.command;
    const { detail } = expand(command, [], { snapshot: { derived: { san: { current: 60 } } }, statusSettings: { additionalStatuses: [] } } as never);
    await expect(evaluate(detail, /^s/i.test(command), async () => {}), command).resolves.toBeTruthy();
  }
});

it("ステータスの例はどれもステータス操作として読める（夏目 12-31）", () => {
  const status = DICE_EXAMPLES.filter((group) => group.status).flatMap((group) => group.items);
  expect(status.map((item) => item.command)).toEqual([":HP-3", ":SAN-1d6"]);
  for (const item of status) {
    expect(isStatusCommand(item.command), item.command).toBe(true);
    expect(parseStatusCommand(item.command, []), item.command).toBeTruthy();
  }
});

it("ダイスコマンドのポップアップの下に、マニュアルを別タブで開くリンクがある（夏目 12-31）", async () => {
  const { readFileSync } = await import("node:fs");
  const html = readFileSync(new URL("../src/ui/board/board.html", import.meta.url), "utf8");
  const dialog = html.match(/<dialog id="dice-examples"[\s\S]*?<\/dialog>/)![0];
  const link = dialog.match(/<a [^>]*>さらに詳しくはこちら<\/a>/)![0];
  expect(link).toContain('href="../manual/pl/dice-commands.html"');
  expect(link).toContain('target="_blank"');
  expect(link).toContain('rel="noopener"');
  expect(dialog.indexOf("さらに詳しくはこちら")).toBeLessThan(dialog.indexOf("dice-license"));
});

it("入れ子の乗除算の例は、1D6を1回だけ振って3倍した数だけD3を振る（#86）", async () => {
  const command = "((1D6)×3)D3";
  expect(DICE_EXAMPLES.flatMap((group) => group.items).some((item) => item.command === command)).toBe(true);
  const { detail } = expand(command, []);
  await evaluate(detail, false, async () => {});
  expect(detail.steps).toHaveLength(2);
  expect(detail.steps[0]!.expression).toBe("1D6");
  expect(detail.steps[1]!.dice).toHaveLength(detail.steps[0]!.total! * 3);
});

it("括弧の中を先に計算する例は、BCDiceを1回だけ呼んで1D9を振る（#86）", async () => {
  const { detail } = expand("1D(3×3)", []);
  await evaluate(detail, false, async () => {});
  expect(detail.steps).toHaveLength(1);
  expect(detail.steps[0]!.dice).toHaveLength(1);
  expect(detail.steps[0]!.dice[0]).toBeLessThanOrEqual(9);
});

it("ダイスコマンドのポップアップに BCDice のライセンス表記がある（夏目 12-28）", async () => {
  const { readFileSync } = await import("node:fs");
  const html = readFileSync(new URL("../src/ui/board/board.html", import.meta.url), "utf8");
  const dialog = html.match(/<dialog id="dice-examples"[\s\S]*?<\/dialog>/)![0];
  const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).dependencies.bcdice;
  expect(dialog).toContain("BCDice");
  expect(dialog).toContain(`bcdice-js ${version}`);
  expect(dialog).toContain("BSD 3-Clause License");
});
