// ダイスコマンドの例（夏目 12-22: 発言欄の下の説明の代わりに、例を見せるポップアップ）。
// サーバーは BCDice のクトゥルフ（6版）で振る（src/worker/dice-engine.ts）。入れ子・×÷・{ラベル} は DICE_PROCESSING_SPEC のとおり。
// 押すと発言欄にそのコマンドを入れる（送るのは本人）。
export interface DiceExample { command: string; note?: string }
export interface DiceExampleGroup { title: string; items: DiceExample[]; /** ダイスではなくステータス操作の例 */ status?: true }

export const DICE_EXAMPLES: DiceExampleGroup[] = [
  { title: "技能判定", items: [
    { command: "CCB<=65 目星", note: "1〜5 ：決定的成功　96〜100：致命的失敗" },
    { command: "CCB<={SAN} SANチェック", note: "{変数}を使用可能" },
    { command: "RESB(12-10)", note: "対抗ロール" },
    { command: "CBRB(50,70)", note: "組み合わせロール" },
  ] },
  { title: "ダイス", items: [
    { command: "1D100", note: "100面ダイスを1個" },
    { command: "2D6+6", note: "加算減算　[+ -]" },
    { command: "1D6×2", note: "乗算　[× *]　ダイス結果を乗算" },
    { command: "1D(3×3)", note: "括弧の中を先に計算　1D9と同じ" },
    { command: "1D10÷2", note: "割算　[÷ /]　割るたびに端数切り捨て" },
    { command: "(1D6)D6", note: "入れ子処理　二段階まで" },
    // 内側の乗除算（Issue #86、閑決定 12-22）。1D6は1回だけ振る。
    { command: "((1D6)×3)D3", note: "入れ子の乗除算　1D6を1回振り、出目の3倍の数だけD3" },
    { command: "x3 3D6", note: "繰り返し処理" },
    { command: "choice[右,左,まっすぐ]", note: "中から1つを選ぶ" },
  ] },
  { title: "秘匿ダイス", items: [
    { command: "S1D100" }, // 説明は省く（夏目 12-22「トル」）
    { command: "SCCB<=50 聞き耳" },
  ] },
  // 発言欄のステータス操作（#127）。ダイスではなく、メインで発言者のキャラの値を変える（夏目 12-31）。
  { title: "ステータス", status: true, items: [
    { command: ":HP-3", note: "HPを3減らす" },
    { command: ":SAN-1d6", note: "SANを1D6減らす" },
  ] },
];
