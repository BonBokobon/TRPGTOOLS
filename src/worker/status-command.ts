import type { BoardCharacterSnapshot, BoardCharacterStatusSettings } from "../shared/models";
import { validResourceCurrent } from "../shared/resource-current";
import { parseStatusCommand } from "../shared/status-command";
import { loadGame } from "./dice-engine";

export async function statusCommand(text: unknown, snapshot: BoardCharacterSnapshot, settings: BoardCharacterStatusSettings) {
  const parsed = typeof text === "string" && parseStatusCommand(text, settings.additionalStatuses);
  if (!parsed) return { error: "INVALID_STATUS_COMMAND" } as const;
  const { label, operator, terms } = parsed;
  const key = label === "HP" ? "hp" : label === "MP" ? "mp" : label === "SAN" ? "san" : null;
  const extra = settings.additionalStatuses.find(s => s.label === label);
  const old = key ? snapshot.derived[key]?.current : extra?.currentValue;
  if (!validResourceCurrent(old)) return { error: "INVALID_STATUS_COMMAND" } as const;
  if (old === null && operator !== "=") return { error: "STATUS_UNSET" } as const;

  // Only bounded NdM tokens reach BCDice. Never recover numbers from localized output.
  const draws: string[] = [];
  let total = 0;
  for (const term of terms) {
    if ("value" in term) {
      total += term.sign * term.value;
    } else {
      const expression = term.count + "D" + term.sides;
      try {
        const result = (await loadGame()).eval(expression);
        const dice = result?.rands.map(([value]) => value);
        if (!dice || dice.length !== term.count || dice.some(v => !Number.isInteger(v) || v < 1 || v > term.sides))
          return { error: "STATUS_ROLL_FAILED" } as const;
        total += term.sign * dice.reduce((sum, v) => sum + v, 0);
        draws.push(expression + "[" + dice.join(",") + "]");
      } catch {
        return { error: "STATUS_ROLL_FAILED" } as const;
      }
    }
    if (!Number.isSafeInteger(total)) return { error: "STATUS_OUT_OF_RANGE" } as const;
  }
  const value = operator === "=" ? total : (old ?? 0) + (operator === "-" ? -total : total);
  if (!validResourceCurrent(value)) return { error: "STATUS_OUT_OF_RANGE" } as const;
  const patch = key ? { currentValues: { [key]: value } }
    : { additionalStatuses: [{ op: "update", id: extra!.id, currentValue: value }] };
  return { patch, draws, memo: parsed.memo };
}
