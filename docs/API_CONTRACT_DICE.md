# Dice API Contract（2-4 / 3-1 通知契約）

- Status: Draft / implementation contract
- Scope: BCDice roll failure notices and restricted-visibility notices only
- Related: `docs/DICE_PROCESSING_SPEC.md` §4.3–4.5, TASKS 2-4 / 3-1, Issue #69
- This document reserves the future realtime API behavior. It does not enable the current temporary dice implementation or change deployment behavior.

## 1. 共通の配送形式

通知は既存のRealtime envelopeを使う。

```ts
interface RoomEventEnvelope<T> {
  type: "room:event";
  revision: number;
  commandId: string;
  event: T;
}
```

ダイス通知の追加eventは次のunionとする。

```ts
type DiceNoticeEvent =
  | {
      kind: "dice:error";
      code: DiceErrorCode;
    }
  | {
      kind: "dice:visibility-restricted";
    };

type DiceErrorCode =
  | "DICE_INVALID_EXPRESSION"
  | "DICE_UNSUPPORTED_EXPRESSION"
  | "DICE_VARIABLE_REFERENCE_ERROR"
  | "DICE_COUNT_INVALID"
  | "DICE_SIDES_INVALID"
  | "DICE_EVALUATION_FAILED"
  | "DICE_ROLL_FAILED";
```

- `commandId` は評価を開始したroom commandのIDをサーバーが引き継ぐ。通知には入力式、展開式、変数名・値、出目、中間結果、秘匿キャラクターIDや操作者情報を重ねて含めない。
- `revision` はイベント生成時点の現在のroom revisionを載せる。ダイス通知はroom共有状態を変更しないためrevisionを増やさず、受信側もrevisionを状態変更・resyncの指示として扱わない。
- 同一commandIdの実行者向け公開範囲制限noticeは、成功結果または失敗通知より先に送る。どちらもroom revisionは変えない。
- `dice:error` は評価結果に対する通知である。command自体の形式・権限・revision拒否は既存の送信socket向け `room:error` を使い、両者を混同しない。
- 通知コードからUI文言への変換はクライアント側で行う。自由記述のサーバーmessageを通知へ付けず、秘匿情報を含むエラー文字列の誤配信を防ぐ。

## 2. 閲覧範囲と失敗通知

そのロールの閲覧範囲は、room member全体を起点に、参照した各値を閲覧できる参加者集合との積集合で求める。コマンドがBCDiceのシークレット接頭辞 `S` を持つ場合は、さらに送信者だけの集合との積集合を取る（DICE_PROCESSING_SPEC §4.4）。

参照値にはルーム変数、送信キャラクターのHP/MP/SAN・追加ステータス、キャラクターパラメータを含む。追加ステータスを含む秘匿キャラクター値の閲覧可能者集合も同じように積集合へ加える。式の評価自体は拒否せず、制限noticeと範囲外向け固定 `DICE_ROLL_FAILED` を既存規則どおり送る。

- 閲覧範囲内の参加者へは、原因に対応する `DiceErrorCode` を送る。UIはコードに対応した失敗文言を表示できる。
- 閲覧範囲外の参加者へ送る失敗通知は、理由にかかわらず常に `{ kind: "dice:error", code: "DICE_ROLL_FAILED" }` とする。対象の参加者には、公開・通常・秘匿由来の区別、詳細コード、message、入力式、参照値、中間式、出目を送らない。
- `DICE_ROLL_FAILED` は閲覧範囲外の参加者専用であり、閲覧範囲内の参加者へは送らない。失敗通知の詳細コードは、必ず計算済み閲覧範囲に対してrecipient filterして送る。
- 上記の閲覧範囲外向けpayloadは、失敗理由が異なっても同じ形とする。イベント種別やコードを秘匿由来の場合だけ変えてはならない。
- 参加者ごとの閲覧範囲はサーバー側で適用する。全員へ詳細通知をbroadcastしてクライアントで隠す方式は禁止する。
- error codeは画面表示用の分類であり、スタックトレース・BCDice内部例外・入力文字列を含めない。

| Code | 用途 |
|---|---|
| `DICE_INVALID_EXPRESSION` | 構文不正 |
| `DICE_UNSUPPORTED_EXPRESSION` | 構文として認識できるが、初期対応範囲外。入れ子深さ上限超過を含む |
| `DICE_VARIABLE_REFERENCE_ERROR` | 循環参照、参照深度超過、不正な変数参照。未定義・削除済み変数は§3.7に従い `0` に置換する |
| `DICE_COUNT_INVALID` | 個数式全体が正の整数でない、または許容上限外 |
| `DICE_SIDES_INVALID` | 面数式全体が正の整数でない、または許容上限外 |
| `DICE_EVALUATION_FAILED` | BCDice評価失敗、または必要な数値合計を取得できない |
| `DICE_ROLL_FAILED` | 閲覧範囲外の参加者向けに使う固定通知。上記詳細コードの代わりに送る |

未定義・削除済み変数の `0` 置換など、エラーにしない条件はDICE_PROCESSING_SPEC §3.7に従う。誤って詳細通知が閲覧範囲外へ渡った場合は配信欠陥として扱う。

## 3. 公開範囲制限通知

閲覧範囲がroom member全体より狭い場合、または `S` ロールの場合、コマンドを送信したsocketだけに次を1回送る。

```ts
{
  type: "room:event",
  revision: number,
  commandId: string,
  event: { kind: "dice:visibility-restricted" }
}
```

- UIはこの通知を「公開範囲が制限された」旨の定型文に変換する。
- 公開範囲の制限通知は閲覧範囲外の他参加者へ送らない。
- 通知へ理由、対象キャラクター、対象ステータス、閲覧可能な参加者、参照値、中間結果、ダイス結果を含めない。
- 共通閲覧範囲が空の場合はダイスを実行せず、commandを送信したsocketだけにこの通知を送る。結果・失敗理由の通知は作らない。
- 通常ロールで閲覧範囲がroom member全体と同一なら、この通知は送らない。
- roll errorが発生し、かつ閲覧範囲が狭い場合は、実行者が閲覧範囲内かに従って失敗通知を配送し、制限通知はcommandを送信したsocketだけに配送する。実行者が閲覧範囲外なら詳細コードは受け取らず、固定の `DICE_ROLL_FAILED` を受け取る。
- 閑決定により `S` ロールの通知を優先する。参加者が実行者1人だけでも、送信した画面にだけ制限通知を送る。同一人物の別の接続には制限通知を送らない。参照値の閲覧権限も含めた積集合が空なら、制限通知だけを送り、ロールは実行しない。

## 4. 既存契約との境界

- `room:error` はmalformed command、権限拒否、revision競合など、commandを処理できない場合の送信者向け応答である。
- `dice:error` は受理されたダイス評価が失敗した場合のrecipient-filtered room eventである。
- `dice:visibility-restricted` は実行者だけが受け取る情報表示上のnoticeである。これは評価失敗コードではない。
- ダイス結果の保存・通常成功event・履歴の完全なwire型、command payload、実装時期は本書の範囲外とし、2-4 / 3-1の契約で別途定義する。
- 履歴を再取得する契約を定義する際も、同じ閲覧範囲filterを適用し、閲覧範囲外の参加者には一般失敗分類だけを返す。履歴から詳細コードが復元される経路を作らない。
- ダイスcommandの冪等性・再送を定義する際は、同じcommandIdの再送で内側ロールを含め再評価・再実行しない規則を設け、乱数の二重消費を防ぐ。
