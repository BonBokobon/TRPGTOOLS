# M0 検証環境受け入れテスト記録（2026-12-16）

## 対象

- 対象コミット: `3801a3d23648adc5baf6239a5942590db6846173`
- 検証用Worker: `https://trpgtools-api-staging.patapon2nd.workers.dev`
- 検証用D1: `trpgtools-staging`
- 検証用R2: `trpgtools-assets-staging`
- テスト画面: `https://trpgtools-a5j.pages.dev/qa.html`（Worker API URLを検証用Workerへ変更）
- 実施日時: 2026-12-16（JST）

本番のD1・R2とは別の検証用D1・R2を使用した。Bootstrap、招待、ログの作成は検証用DBに対してのみ実行した。本番DBのデータはテストに使用していない。

## 結果

| 項目 | 結果 | 確認内容 |
|---|---|---|
| Worker health | PASS | `GET /api/health` がHTTP 200、`{ "ok": true, "data": { "status": "ok" } }` |
| KP初回作成 | PASS | 検証用DBにKPとルームを作成し、role=`kp` を確認 |
| PL招待利用 | PASS | 招待リンクを別ブラウザーで利用し、role=`player` を確認 |
| WebSocket接続 | PASS | KP・PL双方が接続。ルームsnapshotと2人の在席通知を確認 |
| 双方向ログ同期 | PASS | KPからPL、PLからKPへそれぞれログが届きrevisionが1、2へ進むことを確認 |
| 再接続・永続化 | PASS | PL再接続時にrevision 2、保存ログ2件のsnapshotを受信 |
| 招待取消し時の切断 | PASS | KP側で直近の招待を無効化し、既に接続していたPLのWebSocket切断を確認 |
| 招待再利用拒否 | PASS | 取消し済みリンクの再利用が `This invite link is invalid or expired.` で拒否されることを確認 |

## 未確認・残作業

- 異なる2人のPLを同一ルームへ同時参加させるテストは未実施（今回の2ブラウザーはKP 1人 + PL 1人）。
- 同一revisionを起点とする同時更新競合、409応答、競合後の再同期は未実施。
- 画像アップロード、一覧、配信、参照中画像の削除拒否、参照解除・削除の実機操作は未実施。0-5は既存の自動テスト／レビュー完了判定を維持し、本番での確認はTASKS 1-1後とする。
- スマートフォン表示、実セッション長時間接続、複数ルームは今回の範囲外。

## 判定

- TASKS 0-3: KP・PL間の招待、取消し、既存PL切断、取消し済みリンクの拒否まで確認済み。ただし「異なる2人のPL」の確認は残す。
- TASKS 0-4: KP・PL間の接続、双方向ログ同期、再接続時のD1ログ復元まで確認済み。同時更新競合の試験は残す。
- よって0-3・0-4の上位タスクは、残項目を完了するまで未完了のままとする。

## デプロイ記録（参考）

- 本番Worker: Version ID `85b768e1-13a3-49be-bd08-3af705b9dc73`。D1 `trpgtools`、Durable Object `ROOM_HUB`、R2 `ASSETS` のバインディングを確認。
- 本番Pages: Deployment URL `https://654a8b80.trpgtools-a5j.pages.dev`。production alias、`/qa.html`、`/images/images.html` が読み込めることを確認。
- 本番D1 migrations `0001`〜`0007` は適用済み。
- 検証用Workerの初回デプロイと秘密設定は別リソースで実施。秘密値、セッショントークン、招待トークンはこの記録・リポジトリに含めない。
