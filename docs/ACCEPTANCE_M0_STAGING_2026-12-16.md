# M0 ステージング受け入れ記録

- 実施日: 2026-12-16
- 対象: 検証専用 Cloudflare 環境
- 目的: 招待認証、WebSocket接続、ログ同期、再接続復元、招待失効の実機確認
- 本番環境のD1/R2データはテストに使用していない。

## 検証環境

| リソース | 検証用リソース |
|---|---|
| Pages上のQA画面 | `https://trpgtools-a5j.pages.dev/qa.html` |
| Worker API | `https://trpgtools-api-staging.patapon2nd.workers.dev` |
| D1 | `trpgtools-staging` |
| R2 | `trpgtools-assets-staging` |
| Durable Object | `RoomHub`（検証用Workerのnamespace） |
| D1 migrations | `0001`〜`0007` 適用済み |

検証用Workerの `/api/health` は HTTP 200、応答 `{"ok":true,"data":{"status":"ok"}}` を返した。WorkerのD1/R2バインディングはそれぞれ検証用リソースを指していることをデプロイ出力で確認した。

秘密値、セッショントークン、招待トークン、プレイヤーID、ルームIDはこの記録に含めない。

## 実施したテスト

| ID | 操作 | 観測結果 | 判定 |
|---|---|---|---|
| M0-3-A | 検証用BootstrapでKPとルームを作成 | `role: kp`、room/player identityを取得 | 合格 |
| M0-3-B | KPからPL招待を発行し、別ブラウザーで利用 | PL側で `role: player` の認証成功 | 合格 |
| M0-4-A | KP・PLの2ブラウザーを同一ルームへWebSocket接続 | 両方で接続成功。presenceに2プレイヤーを確認 | 合格 |
| M0-4-B | KPから「KPからのテスト」を送信 | KP・PL両方で受信。revision 1 | 合格 |
| M0-4-C | PLから「PLからのテスト」を送信 | KP・PL両方で受信。revision 2 | 合格 |
| M0-4-D | PLを切断し、同じタブから再接続 | snapshot revision 2、保存ログ2件を受信 | 合格 |
| M0-3-C | KPで直近の招待を無効化 | 既に接続していたPLのWebSocketが切断されたことを確認 | 合格 |
| M0-3-D | 無効化済み招待リンクを再利用 | `This invite link is invalid or expired.` で拒否 | 合格 |

### ログ同期の観測

KP・PLの両ブラウザーで、次の2件が同じ順序で確認された。

1. KPからのテスト — revision 1
2. PLからのテスト — revision 2

再接続後のスナップショットでは revision 2、保存ログ2件が返された。

## 未実施・未判定

以下は今回の実機テストでは確認していない。該当タスクを完了扱いにしない。

- 0-3: 2つの異なるPL identityを2ブラウザーで同時参加させるテスト。今回はKP 1名 + PL 1名。
- 0-4: 同時更新・同一 `expectedRevision` による競合時の応答、重複コマンドなどの競合テスト。
- 0-5: 実画像のアップロード、一覧、別キャラクターでの再利用、削除、所有者境界、容量・寸法上限の実機テスト。
- いあきゃらの閲覧リンク取得・Browser Rendering連携。
- Safari / Firefox / iOS / Androidでの実機確認。

自動テスト・コードレビューで確認済みの項目と、ここに記した実機確認の項目は区別する。

## 後続作業

1. 0-3: 別PL 2名による参加・招待失効テストを追加する。
2. 0-4: 同時更新とrevision競合の受け入れテストを追加する。
3. 0-5: キャラクターCRUD画面が利用可能になった段階で、画像ライブラリの一連の操作を検証用環境で確認する。
4. M1-1 / M1-2のAPI契約とUIを確定し、Draft PR #37を契約に合わせる。

## 運用上の注意

- QA画面のBootstrapは検証用D1で一度だけ実行した。再実行しない。
- 以後の認証・通信テストは検証用Worker/D1を使う。
- 本番の `trpgtools` D1および `trpgtools-assets` R2を検証データで変更しない。
- 検証環境のKP/PL、ルーム、2件のテストログは検証用D1に残してある。追加試験で再利用できる。
