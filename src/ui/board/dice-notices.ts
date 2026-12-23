import { isDiceFailure, type DiceErrorCode } from "../../shared/dice-notices";

// 何が使えないか、どう書き直すかまで一言で伝える（Issue #86、閑決定 12-22）。
// 対応範囲は docs/DICE_PROCESSING_SPEC.md §4.2 と src/worker/dice-engine.ts に合わせる:
// 入れ子は二段階まで、判定・先頭の S とは組み合わせない、割り算は割るたびに切り捨て、
// 個数1〜200・面数1〜10000、全角の × ÷ も使える。
const messages: Record<DiceErrorCode, string> = {
  DICE_INVALID_EXPRESSION: "ダイス式の書き方を確認してください。括弧の閉じ忘れや、0で割っているところがないか見てください。",
  DICE_UNSUPPORTED_EXPRESSION: "このダイス式には対応していません。入れ子は二段階までで、判定（CCB<= など）や先頭の S とは組み合わせられません。",
  DICE_VARIABLE_REFERENCE_ERROR: "変数の参照先や参照の深さを確認してください。",
  DICE_COUNT_INVALID: "ダイスの個数は1〜200にしてください。割り算は割るたびに端数を切り捨てます。",
  DICE_SIDES_INVALID: "ダイスの面数は1〜10000にしてください。割り算は割るたびに端数を切り捨てます。",
  DICE_EVALUATION_FAILED: "ダイス式を評価できませんでした。コマンドの名前や記号の並びを確認してください（全角の × ÷ も使えます）。",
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
