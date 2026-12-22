// ダイスコマンドの例（夏目 12-22: 発言欄の下の説明の代わりに、例を見せるポップアップ）。
// サーバーは BCDice のクトゥルフ（6版）で振る（src/worker/dice-engine.ts）。入れ子・×÷・{ラベル} は DICE_PROCESSING_SPEC のとおり。
// 押すと発言欄にそのコマンドを入れる（送るのは本人）。
export interface DiceExample { command: string; note?: string }
export interface DiceExampleGroup { title: string; items: DiceExample[] }

export const DICE_EXAMPLES: DiceExampleGroup[] = [
  { title: "技能判定（6版）", items: [
    { command: "CCB<=65 目星", note: "技能判定。1〜5 は決定的成功、96〜100 は致命的失敗。後ろの文字はラベル" },
    { command: "CCB<={SAN} SANチェック", note: "{ } で話す人のステータスや能力値を使う" },
    { command: "RESB(12-10)", note: "対抗ロール（能動側 12、受動側 10）" },
    { command: "CBR(50,70)", note: "組み合わせロール（両方の技能で判定）" },
  ] },
  { title: "ダイス", items: [
    { command: "1D100", note: "100面ダイスを1個" },
    { command: "2D6+6", note: "足し算・引き算もできる" },
    { command: "1D6×2", note: "掛け算。× は * でも書ける" },
    { command: "1D10÷2", note: "割り算は端数を切り捨て。÷ は / でも書ける" },
    { command: "(1D6)D6", note: "出た目の数だけ振る（2段まで）" },
    { command: "x3 3D6", note: "同じロールを3回" },
    { command: "choice[右,左,まっすぐ]", note: "中から1つを選ぶ" },
  ] },
  { title: "秘匿ダイス", items: [
    { command: "S1D100" }, // 説明は省く（夏目 12-22「トル」）
    { command: "SCCB<=50 聞き耳", note: "先頭に S を付けると結果は自分だけに見える。公開するときは自分の秘匿ログを選ぶ" },
  ] },
];
