// API_CONTRACT_DICE §§1–3. Only the recipient filter may issue DICE_ROLL_FAILED.
export const diceFailureCodes = [
  "DICE_INVALID_EXPRESSION", "DICE_UNSUPPORTED_EXPRESSION", "DICE_VARIABLE_REFERENCE_ERROR",
  "DICE_COUNT_INVALID", "DICE_SIDES_INVALID", "DICE_EVALUATION_FAILED",
] as const;
export type DiceFailure = typeof diceFailureCodes[number];
export type DiceErrorCode = DiceFailure | "DICE_ROLL_FAILED";
export type DiceNoticeEvent =
  | { kind: "dice:error"; code: DiceErrorCode }
  | { kind: "dice:visibility-restricted" };

export function isDiceFailure(code: unknown): code is DiceFailure {
  return diceFailureCodes.some(value => value === code);
}
