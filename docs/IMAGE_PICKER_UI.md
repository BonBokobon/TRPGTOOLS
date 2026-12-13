# 画像ライブラリと立ち絵の設定（タスク 0-5 の Claude 分担）

公開先は `/images/images.html`（ソースは `src/ui/images/`）。

## できること

- 招待トークンで入室。複数の部屋に参加している場合は部屋IDを指定する
- 自分の画像の一覧・追加・プレビュー・削除（画像は部屋に依存せず、他の人の画像は出ない）
- 10MB超のPNGはブラウザで軽くしてから追加（`optimize.worker.js`、中止と120秒の時間切れあり）
- キャラを指定して立ち絵を設定・解除（`PATCH /api/characters/:id`）。成功したときだけ表示を変える
- `?character=<キャラID>` `?room=<部屋ID>` で初期値を渡せる。招待は `#invite=` で受け取り、すぐURLから消す

## ログイン情報

`sessionStorage`（そのタブだけ）に APIのURL とセッショントークンを置く。招待トークンは保存しない。
401 `UNAUTHENTICATED` を受けたら破棄してログインに戻る。「退出」でも破棄する。

## ビルドと確認

- `npm run build:pages` が `build:ui` を実行し、`dist-ui/` を `dist/images/` にコピーする。
- APIは `APP_ORIGIN` と同じ配信元からの呼び出しだけを受け付ける。
- テスト: `npm test`（画面の通信・状態は実際の Worker + D1 + R2 を Miniflare で動かして確認）

## 制約

- `GET /api/characters/:id` が未実装の間は、現在の立ち絵は「不明」と表示する。実装されればそのまま表示される（`name`、`data.portraitAssetId` を読む）。
- キャラを作るAPIがまだないので、実環境には指定できるキャラがない。
- 最適化後も10MB超の場合の出力サイズは、helper が返さないので表示しない。
- サムネイルは原寸の画像（最大10MB）を取得する。枚数が増えるならサーバー側の縮小版が要る。
