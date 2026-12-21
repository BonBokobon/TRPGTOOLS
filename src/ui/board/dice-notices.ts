import { isDiceFailure, type DiceErrorCode } from "../../shared/dice-notices";

const messages: Record<DiceErrorCode, string> = {
  DICE_INVALID_EXPRESSION: "ダイス式の書き方を確認してください。",
  DICE_UNSUPPORTED_EXPRESSION: "このダイス式には対応していません。",
  DICE_VARIABLE_REFERENCE_ERROR: "変数の参照先や参照の深さを確認してください。",
  DICE_COUNT_INVALID: "ダイスの個数が範囲外です。",
  DICE_SIDES_INVALID: "ダイスの面数が範囲外です。",
  DICE_EVALUATION_FAILED: "ダイス式を評価できませんでした。",
  DICE_ROLL_FAILED: "ダイスロールに失敗しました。",
};

// Never display arbitrary strings from the wire, even for an unknown error code.
export function diceNoticeText(event: unknown): string | null {
  if (!event || typeof event !== "object" || !("kind" in event)) return null;
  if (event.kind === "dice:visibility-restricted") return "ダイスロールの公開範囲が制限されました。";
  if (event.kind !== "dice:error") return null;
  const code = "code" in event ? event.code : null;
  return isDiceFailure(code) ? messages[code] : messages.DICE_ROLL_FAILED;
}
