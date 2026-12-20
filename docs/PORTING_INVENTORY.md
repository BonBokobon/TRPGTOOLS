# 現行 index.html の移植一覧（タスク 2-4 の準備）

対象: main の `index.html`（単一ファイル版）。新基盤の型・同期・画像は main（2330c3d。PR #18・#19 の基盤・キャラ CRUD、および PR #42 の技能カタログ・技能計算・母国語名対応まで統合済み）で確認。

区分: **流用** = ほぼそのまま / **改修** = 見た目や処理は使い、データのつなぎ直し / **作り直し** = 使わない

## 舞台

| 部品（現行） | 区分 | 移植先と変更点 | 先に必要なもの |
|---|---|---|---|
| `#stage` の 16:9 枠と重ね順の CSS（背景→マップ→立ち絵→駒） | 流用 | そのまま部品化 | |
| 場面名 `#scene` / `#sceneIn` | 改修 | `room.scene` → `rooms.scene_json`、`room:patch`（契約§3に従いKP・PLが更新、観戦者は閲覧のみ） | |
| 背景・マップの表示と消去 | 改修 | `scene` に asset ID を持つ | 既存の認証付き画像取得API。アップロード後、自分の画像IDをroom:patchに指定する |
| 背景・マップのアップロード | 作り直し | 画像ライブラリの選択UIへ | 同上 |
| 立ち絵の横並び表示 `.portraits` | 改修 | 盤面に重ねず、盤面の外の欄へ分ける（3人以上を想定）。`portraitAssetId` を fetch → Blob URL。秘匿 anonymous は作成者本人にだけ表示し、他の人には画像なし（契約 4.4） | 済: 庫で立ち絵を差し替えると、サーバーが同じ処理で盤面キャラの `portrait_asset_id` も更新し `character.updated` を配信する（#19）。残りは画面側で `character.updated` を受けて再取得する処理（2-4） |
| 「立ち絵を舞台に表示」`c.stage` | 改修 | 立ち絵の表示設定はsceneに入れない | 表示側で管理 |
| 駒の表示とドラッグ（% 座標、pointer events） | 改修 | ドラッグ処理は流用。座標は契約§7の駒位置専用操作を使う。room:patchの任意キーは拒否される | revision 競合時の再送（下記） |
| PL が自分の駒を動かす（4-7） | 新規 | 現行にない | KP 限定でない駒用イベント（GPT） |

### 2-4 シーンの接続手順

1. 初期表示はroom:snapshotのsceneから読む。旧形式の場面名は維持し、所有権の検証記録がない旧画像IDは配信しない。再設定時は画像ライブラリから選び直す。
2. `room:command` に現在のexpectedRevisionを指定する。eventの例は `{"kind":"room:patch","patch":{"backgroundAssetId":"画像ID","mapAssetId":null}}`。変更項目だけ送り、解除にはnullを使う。他の人が設定した画像IDは送り直さない。
3. 画像は `GET /api/assets/:id/content` から取得する。共有解除後は他に閲覧可能な参照がなければ取得できない。履歴にだけ残る画像は削除保護の対象であり、履歴によって閲覧権限は増えない。
4. INVALID_SCENEなら入力と画像の所有権を確認する。REVISION_CONFLICTなら最新snapshotから再確認する。変更なしのACKでは再描画不要。

## 発言者・ログ・ダイス

| 部品 | 区分 | 移植先と変更点 | 先に必要なもの |
|---|---|---|---|
| 発言者 `<select id=as>`、「使う」ボタン、選択の localStorage 保存 | 改修 | 値は `boardCharacterId`。選択肢は自分が発言できるキャラのみ（他人の作成者のみ閲覧キャラはサーバーが拒否） | |
| 名前入力欄 `#pl` | 作り直し | `Player.displayName`（`PATCH /api/me`） | |
| 過去ログの発言者名 | 改修 | `Log.speakerDisplayName` をそのまま表示する。投稿時点の名前がサーバーに保存され、後から再計算しない。匿名キャラの発言は作成者の画面でも「？？？」（契約 4.4・4.5） | 済: 発言時の表示名の保存（#19、migration 0007）。参加者一覧APIは未 |
| `post()` のダイス判定と成功/失敗の色分け | 改修 | `log:append` へ。結果は `payload`。ただし匿名キャラの発言は配信時に `payload` が空になるので、色分けは本文から判断するか色を付けない | |
| シークレットダイス | 改修 | `visibility:"players"` + 自分だけ。公開の「シークレットダイス」行も流用 | |
| `drawLog()` の描画・自動スクロール・時刻表示 | 流用 | 秘匿分の合成 `merged()` は不要（サーバーが絞る） | |
| テキスト保存 | 改修 | 整形は流用。`window.claude` の downloads → Blob ダウンロード | |
| BCDice（bcdice-js 4.10.0、インライン埋め込み） | 改修 | 別ファイルへ切り出し、ライセンス表記を残す。読み込み方はビルド方針と合わせて決める | バンドラー |

## 技能クイックボタン

| 部品 | 区分 | 移植先と変更点 |
|---|---|---|
| ボタン列の描画 | 流用 | |
| 技能テキストの正規表現 `^(.+?)[\s::]+(\d+)$` | 流用 | ボタン生成には不要になる。1-2 の貼り付け変換に使う |
| ボタンの生成元 | 改修 | `BoardCharacter.snapshot.skills`（庫ではなく盤面の値）。現在値は共有ロジックの `skillCurrentValue()` で計算する。`max(0, baseValue + baseValueAdjustment) + occupationPoints + interestPoints + growthPoints + otherPoints`（補正後の基礎値は0未満にしない）。技能カタログと計算は `src/shared/skills.ts` を正本として共用する |
| 母国語の表示 | 改修 | `snapshot.nativeLanguageName` は技能の専門分野とは別の探索者フィールド。技能行は「母国語（言語名）」と表示し、母国語技能に `specialty` を設定しない |
| SANチェック `1d100<=SAN` | 改修 | `snapshot.derived.san.current` |
| キャラ未選択時の 1d100 / 1d6 / 1d3 | 流用 | |
| 技能が多いときの絞り込み | 新規 | 「よく使う」と「他の技能…」に分ける |

## KPメモ・進行管理

| 部品 | 区分 | 移植先と変更点 | 先に必要なもの |
|---|---|---|---|
| チェックリストの追加・完了・削除のUI | 流用 | | |
| シナリオメモ欄、入力後 800ms の遅延保存、離脱時の保存 | 流用 | | |
| 保存先 `data/users/<uid>/kp/main` | 作り直し | `GET/PATCH /api/rooms/:roomId/private-notes`。KP・PLとも本人専用。旧形式のmemo、stepsを維持 | 契約§15に従い競合時は入力を保持し、別端末の編集を上書きしない |

## 探索者カードと編集

| 部品 | 区分 | 移植先と変更点 | 先に必要なもの |
|---|---|---|---|
| カードの見た目、顔アイコン | 流用 | | |
| HP/MP/SAN の ± とログ記録 | 改修 | `derived.*.current`。最大値は `manualOverride ?? automatic` | **盤面の値だけを更新するイベント（2-5）。** 今の `board-character:upsert` は、作成者が送ると庫の内容から snapshot を作り直すので盤面の現在値が消える。作成者以外は snapshot を変えられない（契約 4.1） |
| 追加・編集ダイアログ | 作り直し | キャラ編集画面（0-7 の図 2・3）。1-1 の UI（Claude） | 済: `POST /api/characters`、`GET`、`PATCH /api/characters/:id`（revision 必須、409 競合）、`DELETE /api/characters/:id`（#19） |
| 削除（2回押し） | 改修 | 「盤面から外す」に変える（`board-character:remove`）。庫からの削除（`DELETE /api/characters/:id`）とは別の操作にする | |

## 全体

| 部品 | 区分 | 備考 |
|---|---|---|
| 色の CSS 変数（明暗）、フォント指定、3列グリッド | 流用 | スマホは縦積み → 下タブ（0-7） |
| `h()`、`ls`、状態表示 `#status` | 流用 | |
| `window.claude.use(...)`、`memDB()`、お試しモード | 作り直し | 招待認証 + WebSocket |
| `gm = canEdit()` | 改修 | `role === "kp"` |

## 接続側の注意

ログ1件でもルーム revision が増え、全コマンドが `expectedRevision` を要求する。
発言が続くと駒移動などが `REVISION_CONFLICT` になるので、最新を適用して再送する処理が必要。

## GPT への依頼（優先順）

1. 盤面の現在値だけを更新するイベント（2-5）
2. `sync-preview` / `sync`（2-2。`docs/API_CONTRACT.md` にあるが main に実装がない）。盤面への投入は WebSocket の `board-character:upsert` で実装済みなので、REST の `POST /api/rooms/:roomId/board-characters` を作るかは要確認
3. 参加者一覧、ルーム一覧（契約の `GET /api/rooms` も未実装）
4. 個人メモの保存先は契約§15。画面接続と離脱時の保存確認が残る
5. 背景・マップ用の画像

### 2026-12-13 の決定のその後

- 庫の立ち絵を差し替えたら盤面キャラも更新して配信する: **済**（#19）。この経路のテストは見当たらないので追加を依頼
- 盤面スナップショットに武器（装弾数）、狂気の記録、傷跡を追加: **済**（`BoardCharacterSnapshot`、#19）。部分反映の分類は契約 4.2 で固定、反映処理は未（2-2）
- 探索者ごとの母国語名: **済**（`LibraryCharacterData.nativeLanguageName` / `BoardCharacterSnapshot.nativeLanguageName`、#42）。初期値は「日本語」。母国語技能の専門分野にはせず、UIの表示名に使う
- 「両方で変更」の印のため、連れてきた時点（または前回反映時点）の値を保存し、差分 API で返す: **未**（2-2）。今の snapshot は投入時の値だが、2-5 で盤面の値を直接変えると基準値が残らないので、基準値を別に持つ必要がある
- キャラ CRUD、発言時の表示名の保存: **済**（#19）。依頼一覧から外した
