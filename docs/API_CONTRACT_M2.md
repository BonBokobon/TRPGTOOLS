# M2 Board API Contract（契約予約）

- Status: Draft / review required
- Owner: GPT（共有型・Worker/API・権限・永続化契約）
- UI owner: Claude（実装時）
- Specification basis: `SPEC.md` 3.11 / 3.12、Draft PR #58
- PR scope: M2で必要になる盤面接続契約の先行予約。既存機能の画面実装・DB migration・Worker動作変更は含まない。
- PR #58 の SPEC 3.12 と TASKS.md への反映を仕様の正本とする。本書はその決定をAPI・データ契約へ具体化する。食い違いがあれば閑・ぼんの確認を得て修正する。

## 1. 目的と実装時期

背景・前景・マップ、スクリーンパネル／マーカーパネル相当、BGM、盤面オブジェクトの変更履歴、キャラ駒の位置について、後続実装でデータ構造や権限を作り直さずに済むよう契約を先行予約する。

- M2契約PR: 型、部分更新規則、権限、イベント形、画像参照・配信、履歴・undo規則を確定する。
- M2では背景・マップ画像API等、M2の受け入れに必要な範囲のみ別途実装する。前景・パネル・BGM・履歴UI等の実機能は本書だけを理由に前倒ししない。
- パネル／前景の画面・操作、シーンプリセット、BGM再生、特定PL向け公開はM4以降。特定PLを名指しする公開範囲は含めない。
- 本PRでは実装、migration、デプロイ、Browser Run実環境確認、リモートD1適用を行わない。

## 2. 共通規則

- JSONフィールドはcamelCase。時刻はISO-8601 UTC。
- D1を正本とし、Durable Objectは部屋単位のコマンド直列化・配信を担う。
- クライアントからの書き込みは現在のroom revisionを指定する。revision不一致は `REVISION_CONFLICT` とし、最新snapshotを返す。
- actorPlayerId、roomId、createdAt、revision、createdByPlayerIdはサーバーが確定する。クライアント入力を信用しない。
- spectatorは全ての書き込みを拒否する。KPとPLは本書で定める盤面編集操作を行える。
- 画像アセットは引き続きプレイヤー所有である。部屋やパネルに設定できる画像は、原則として操作プレイヤー自身が所有するものに限る。他プレイヤーの画像を横取り・再割当できない。

## 3. 型付きシーン状態と room:patch

### 3.1 正規形

自由形式JSONを廃止し、シーン状態を次の許可キーだけを持つ型付きオブジェクトとして扱う。

```ts
interface SceneState {
  name: string;
  backgroundAssetId: Id | null;
  foregroundAssetId: Id | null;
  mapAssetId: Id | null;
}
```

- 初期値は `{ name: "", backgroundAssetId: null, foregroundAssetId: null, mapAssetId: null }`。
- `name` はtrim後0〜100文字。空文字は「場面名なし」として許可する。
- patchで新たに指定・差し替える非null asset IDは既存のplayer asset IDであり、書き込み者が所有していることを検証する。patchに含まれない既存参照は保持し、他のPLが設定した既存画像を理由に無関係な部分更新を拒否しない。
- 未知キー、禁止キー、型違い、過大な文字列、存在しないasset ID、他人所有asset IDは拒否する。部分更新であっても、更新後の全体状態が正規形を満たすこと。
- `scene_json` はこの型のJSONのみを保存する。旧 `{}` 等は読み込み時に上記初期値へ正規化する。任意キーを保持・再配信しない。

### 3.2 room:patch

既存の `room:patch` を、型付きシーン状態の部分更新として定義し直す。

```ts
type ScenePatch = Partial<SceneState>;
type ClientRoomPatch = {
  kind: "room:patch";
  patch: ScenePatch;
};
```

- patchは空でないobject。キーは `name | backgroundAssetId | foregroundAssetId | mapAssetId` のみ。
- patchに含まれないフィールドは変更しない。asset IDのnullは参照解除を意味する。
- 検証後に全体状態を組み立て、同一D1トランザクション内でシーン状態・asset_references・room revisionを更新する。
- 背景・前景・マップの変更権限はKP・PL双方にある。spectatorは拒否する。現行のKP限定チェックは撤廃する。
- 部分更新の入力が不正なら全体を拒否し、一部だけ適用しない。

### 3.3 BGM

- BGMの変更権限は背景・前景・マップと同じくKP・PL双方にある。spectatorは読み取り専用。
- BGMは各自の音量設定と分離する。曲・トラックの変更は部屋の共有状態と変更履歴の対象、各自の音量は個人設定であり履歴対象外。
- BGMの具体的なデータ型・音声アセットAPI・再生UIはM4で定義・実装する。画像専用の `player_assets` に音声を混在させない。M2の `room:patch` に未定義のBGMキーを許容してはならない。

## 4. パネル契約

### 4.1 型

```ts
type PanelScope = "resident" | "scene";
type PanelVisibility = "self" | "others" | "everyone" | "none";

interface BoardPosition {
  x: number;
  y: number;
}

interface Panel {
  id: Id;
  roomId: Id;
  assetId: Id;
  backAssetId: Id | null;
  showingBack: boolean;
  scope: PanelScope;
  scenePresetId: Id | null;
  position: BoardPosition;
  width: number;
  height: number;
  rotation: number;
  zIndex: number;
  visibility: PanelVisibility;
  locked: boolean;
  memo: string;
  createdByPlayerId: Id;
  revision: number;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}
```

- `assetId` は表面画像で必須。 `backAssetId` は裏面画像で任意。 `showingBack=true` はbackAssetIdが非nullの場合のみ許可する。
- `scope="resident"` の場合 `scenePresetId=null`。 `scope="scene"` の場合は有効なscene preset IDが必須。シーンプリセット機能そのものはM4で実装する。
- `position` はパネル中心の座標。width/heightは回転前の寸法。rotationは時計回りの度数。zIndexは重なり順の整数。
- memoは0〜2,000文字。lockedは操作上の固定状態であり、権限や所有者を意味しない。
- ID・roomId・createdByPlayerId・revision・timestampsはサーバー管理。revisionは新規1、更新ごとに単調増加する。
- パネルの作成・編集・移動・表示面切替・公開範囲変更・削除はKP・PL双方に許可する。作成者本人だけに限定しない。spectatorは拒否する。
- `locked=true` は通常のドラッグ・変形操作を拒否する状態とする。KPを含め、明示的にunlockする操作を経ずに位置や寸法を書き換えてはならない。unlock自体はKP・PL双方が可能。
- 新規作成時、またはassetId/backAssetIdを新たに指定・差し替える時は、その画像を操作プレイヤー自身が所有していなければならない。画像フィールドを変更しない通常編集（メモ・位置・公開範囲等）は、既存画像の所有者が別PLであっても許可する。

### 4.2 盤面座標単位の提案

**Board Unit（BU）** を採用する案とする。

- 仮想盤面の基準幅を1,000 BUとする。1 BUは基準盤面幅の1/1,000。
- 基準盤面の高さは16:9比率で562.5 BU。座標原点は左上、xは右向き、yは下向き。
- `position.x/y` はパネル中心の座標、`width/height` はBU。0.001 BU単位（小数第3位）までを許可する。
- rotationは度数で小数第1位まで。zIndexは整数。
- ブラウザのviewport、CSS pixel、devicePixelRatio、ズーム率を保存値に含めない。画面への変換はクライアントのviewport変換層で行い、縦横比を保って表示する。
- 盤面の表示領域は基準16:9の仮想平面をletterbox等で表示する。画面サイズが変わっても同じBU座標が同じ論理位置を指す。
- 座標・寸法は有限数であり、座標は基準盤面の外側も許可する（ドラッグ中や盤面端配置で切り捨てない）。width/heightは0より大きく、上限1,000 BU。値は0.001 BU刻みに正規化する。

この単位案は画面ピクセルから独立し、ドラッグ・拡大縮小・回転・履歴復元で同じ値を再利用できる。16:9の仮想盤面を採用する点は本PRのレビュー対象とする。

### 4.3 公開範囲と管理権限

公開範囲はパネル作成者（`createdByPlayerId`）を基準に解釈する。

| visibility | 通常の盤面閲覧者 |
| --- | --- |
| `self` | 作成者本人のみ |
| `others` | 作成者本人を除く部屋参加者 |
| `everyone` | 部屋参加者全員 |
| `none` | 誰にも通常配信しない |

- `self` / `others` / `everyone` / `none` のいずれも、見えない人へパネルデータ自体をsnapshot/eventで配信しない。クライアントで隠すだけの実装は禁止。
- 管理画面では作成者本人とKPが、`none` / `others` を含むパネルの存在・設定を確認し、編集・削除できる。これは管理用の別フィルタであり、通常の盤面公開範囲を変更しない。
- `self` と `none` の通常配信差はないが、`self` は作成者本人の通常表示対象、`none` は管理画面以外の通常表示対象なし。
- KPは他人のパネルも管理できるが、KPだからといって通常閲覧者として公開範囲を無視してはならない。管理画面用データと通常盤面データを混ぜない。
- PLが作成したパネルの公開設定を別のPL/KPが変更できる。変更後の配信先は新しいvisibilityでサーバー側が再計算する。
- 特定PLへの名指し公開、visibleToPlayerIds等の指定公開は含めない。

### 4.4 表裏画像の配信

- `showingBack=false` の通常表示では表面assetIdのみを画像取得対象とする。`showingBack=true` では裏面backAssetIdのみを通常表示対象とする。
- 現在見せていない側の画像ID・配信URL・署名URL・画像バイト列を、通常閲覧者へ送ってはならない。
- 非表示面の画像は画像アセット所有者（パネル作成者は自身所有画像のみ配置できるため通常は作成者）だけが取得できる。KPはパネルの管理メタデータを確認・変更できるが、画像アセット所有者でない場合、非表示面の画像本体を取得できる特権は持たない。
- 表示面の画像は、パネルデータを通常閲覧できる者、または管理画面で確認できる作成者/KPが取得できる。ただし画像所有者チェック・asset ID実在チェックは常に行う。
- 面の切替は一つの原子的な更新とし、受信者ごとの配信判定と画像取得判定を同じvisibility/showingBack状態から行う。

## 5. 画像参照・配信・削除防止

### 5.1 参照インデックス

既存 `asset_references.target_type` に `room` と `panel` を追加する。

- `room`: `target_id=roomId`。シーン状態から参照されるbackground/foreground/map assetを登録する。
- `panel`: `target_id=panelId`。表面assetと裏面asset（設定されていれば）の両方を登録する。
- 既存の `library_character` / `board_character` は維持する。
- 参照インデックスはサーバー管理の派生データ。クライアントから直接登録・削除できない。
- シーン/パネル本体と参照インデックスの追加・更新・削除は同一D1トランザクションで行う。画像所有者・asset実在を検証し、部分成功を残さない。
- 参照中の画像削除は拒否する。参照解除と削除の競合は既存画像契約と同様に409で扱う。
- `asset_references` のCHECK制約は既存値を保持したまま `room` / `panel` を許容するmigrationで置き換える。既存データの欠落・参照消失を起こさない。

### 5.2 画像取得権限

- 部屋のシーン状態から参照される背景・前景・マップ画像は、その部屋の参加者全員（spectatorを含む）が取得できる。
- パネルの画像はvisibilityで見える人が、現在表示中の面だけ取得できる。作成者/KPの管理画面例外は4.3・4.4に従う。
- 画像取得APIは単にasset IDが実在するかだけでなく、参照元（room/panel）、対象roomのmembership、panel visibility、showingBack、asset ownerをサーバー側で検証する。
- room/panelから参照が外れた画像は、他の参照がなければ通常の所有者専用画像ライブラリ権限に戻る。
- 背景・マップ画像APIは初回実装時から本節の参照・配信規則を適用する。後付けの公開URL方式にしない。

## 6. 将来のリアルタイムイベント

以下は将来イベントとして型・意味を予約する。本PRではparseCommandへの受け入れ、永続化、broadcast、UI接続は実装しない。

```ts
type ClientPanelEvent =
  | { kind: "panel:upsert"; panel: Omit<Panel,
      "roomId" | "createdByPlayerId" | "revision" | "createdAt" | "updatedAt">;
      expectedPanelRevision: number | null }
  | { kind: "panel:remove"; panelId: Id; expectedPanelRevision: number };
```

- actor identity、createdByPlayerId、revision、createdAt、updatedAtはサーバーが確定する。クライアントがcreatedByPlayerIdを偽装できない。
- upsertは新規作成・更新の両方を表す。更新はexpected revisionを検証し、競合時は `PANEL_REVISION_CONFLICT`。
- removeは対象room内のpanel IDとexpectedPanelRevisionを検証する。削除は履歴復元可能な形（tombstoneまたは同等の保存）とする。
- panel:upsert / panel:removeはaccepted commandのroom revisionを1増加させる。
- ドラッグ移動はドラッグ中に逐次送信しない。ドラッグ終了時に確定した最終座標を一回だけ送る。キャンセル時は送信しない。
- 配信は受信者ごとにvisibilityでフィルタする。visibility変更・削除で見えなくなった受信者には、対象データを含めず、必要なら汎用resync/removal signalのみを送る。
- spectatorからの両イベントは拒否する。
- createではexpectedPanelRevision=null、updateでは現在revisionを必須とする。idは作成時に一意性を検証し、roomId/createdByPlayerIdは接続済みidentityから確定する。

## 7. キャラ駒の位置契約予約

現行BoardCharacterのsnapshotとは分離して、盤面上の位置を持つ。

```ts
interface BoardCharacterPosition {
  x: number;
  y: number;
}

interface BoardCharacterPlacement {
  position: BoardCharacterPosition;
  positionRevision: number;
}

type ClientBoardCharacterMove = {
  kind: "board-character:move";
  boardCharacterId: Id;
  position: BoardCharacterPosition;
  expectedPositionRevision: number;
};
```

- 単位はパネルと同じBU。座標原点・精度・変換規則も4.2に従う。
- `position` は駒の中心座標。viewport pixelを保存しない。盤面外座標を許可する。
- 駒の位置はLibraryCharacterやBoardCharacter.snapshotへ混ぜず、盤面配置状態として保存する。キャラクターシートの同期で位置を上書きしない。
- 移動権限は現行のキャラ編集権限に従う。everyoneキャラは編集可能なroom member、creator-onlyキャラはcreator本人のみ。spectatorは読み取り専用。KPに他PLの駒を無条件で動かす特権は付けない。
- 駒移動は確定時に一回だけ送信し、履歴対象とする。移動中の逐次送信はしない。
- 位置更新はpositionRevisionで競合を検出する。位置以外のBoardCharacter.boardRevisionと混同しない。
- 将来の `board-character:move` はドラッグ終了時に一回だけ送る。roomId/playerIdはサーバーidentityから解決し、同一room内の対象とキャラ編集権限を検証する。

## 8. 盤面変更履歴とundo

### 8.1 保存単位と対象

履歴は部屋ごと・操作ユーザーごとに直近5アクションまで保存する。1アクションは確定した1操作であり、ドラッグ移動は終了時に1件と数える。

対象:
- 盤面オブジェクトの移動: キャラ駒、resident/sceneパネル
- BGMの曲変更（各自の音量設定を除く）
- 盤面オブジェクトの編集: 背景・前景・マップ変更、パネルの画像面/大きさ/回転/メモ/固定/スコープ等。キャラ駒のステータス変更は除外
- パネル・キャラクターの公開設定変更
- 作成・削除。削除は削除前の完全な状態を保持し復元可能にする

履歴エントリの論理型:

```ts
type BoardHistoryTargetType =
  | "scene" | "bgm" | "panel" | "boardCharacterPosition"
  | "boardCharacterVisibility";

type BoardHistoryAction =
  | "create" | "update" | "move" | "visibility" | "delete";

interface BoardActionHistory {
  id: Id;
  roomId: Id;
  actorPlayerId: Id;
  targetType: BoardHistoryTargetType;
  targetId: Id;
  action: BoardHistoryAction;
  before: unknown | null;
  after: unknown | null;
  createdAt: ISODateTime;
  previousMutationId: Id | null; // undo chain用の内部情報
}
```

- before/afterは復元可能な正規化状態。削除ではafter=null、作成ではbefore=null。削除されたpanel等の画像参照は履歴が保持している間、復元可能なデータと画像が失われないよう参照として保護する。
- 履歴はroomId + actorPlayerIdごとに新しい順で最大5件。6件目の確定時に最古を破棄する。履歴保持のために無期限の全操作ログへ拡張しない。
- 操作者・対象・変更前後の状態・時刻を必ず保持する。サーバーがactor/timeを付与し、クライアントが偽装できない。
- 非公開パネル、creator-only/anonymousキャラ等に関する履歴は、対象を見てよい者以外へ配信しない。履歴一覧API/WebSocketとも同じフィルタを適用する。履歴の存在や件数から非公開対象を推測できるメタデータも漏らさない。
- キャラ駒のステータス変更は既存のプレイ操作であり、本履歴対象外。キャラクター公開設定は対象とする。

### 8.2 undoの条件と探索順

- undoできるのは操作した本人だけ。KPであっても他人の履歴はundoできない。
- 本人の履歴を新しい順に走査し、対象の現在状態がその履歴のafter状態と一致し、かつその操作が対象の現在の変更系列の末尾である場合だけundo可能とする。
- 別ユーザーがその対象をさらに変更している場合はその履歴をスキップし、さらに前の履歴を順に探す。スキップした履歴は削除・書換えしない。
- 1回の「戻す」でundoするのは最初に見つかった直近1件だけ。候補を見つけたらそれより古い履歴を同じ操作内で続けて戻さない。
- undo成功時はbefore状態を復元する。リソースrevisionは単調増加させる。undoした履歴エントリだけを履歴から外し、undo自体を新しい履歴アクションとして記録しない。
- 複数の同一ユーザー操作を順にundoできるよう、各対象リソースは内部的な `lastMutationId` を持ち、履歴は `previousMutationId` を保持する。通常更新時にlastMutationIdを当該履歴IDへ進め、undo時はpreviousMutationIdへ戻す。これにより他ユーザーの後続変更は検出され、同一ユーザーの直前操作はundo後に再び候補になれる。
- 対象状態の比較は正規化済みの意味的状態を用い、revisionやupdatedAt等のサーバー管理メタデータは状態比較から除く。変更系列の検証はlastMutationIdで行う。
- 削除操作はafter=nullの状態とtombstoneを比較し、undo時はbefore状態を同一IDで復元する。作成操作のundoは作成物を削除する。
- 候補がなく、履歴が空または保存済み5件すべてスキップされた場合は「戻せる操作がありません」と表示する。
- undoはroom revisionと対象revisionを検証し、競合時は何も変更せず最新状態を返す。

### 8.3 保存・配信の実装上の予約

- 保存先は `room_action_history` 等の部屋・操作者単位で効率よく直近5件を取得できる形とする。既存の汎用 `history` はLibrary等の履歴と混同せず、別テーブルを推奨する。
- 履歴行と対象リソースの更新、lastMutationId、room revisionは同一トランザクションで更新する。
- 削除対象の復元用状態・参照画像は、履歴が残っている間に削除・GCされないようにする。履歴が期限切れ/上限超過で破棄された後は、その履歴だけを根拠とする復元を保証しない。
- undoの結果は通常のrecipient filterを通じてroom eventとして配信するが、undo自体の新規履歴行は作らない。

## 9. パネル・シーン・画像・履歴の保存案

- パネルはJSON配列をroomsに埋め込まず、`room_panels` のパネル単位の行で保存することを推奨する。room_id、id、scope、scene_preset_id、created_by_player_id、visibility、showing_back、asset_id、back_asset_id、position、geometry、revision、locked、memo、timestamps、tombstoneを列または検証可能なJSON列で持つ。
- room_id + panel idで一意。room_id + scope + scene_preset_id + z_index等に検索用indexを設ける。
- パネル単位の行なら、snapshot/event時にSQLでvisibility・scope・scenePresetIdを絞り、見えないデータをWorker側で落としてから配信できる。
- scene stateはrooms.scene_jsonを型付きJSONとして維持できる。BGMの状態は音声契約が決まるM4で分離して定義する。
- `asset_references` は既存の派生インデックスを拡張する。room/panel参照の登録・削除を本体と同一トランザクションにする。
- この保存案は将来migrationの設計前提であり、本PRでmigrationを追加しない。

## 10. 本契約に含めないもの

- パネルと前景の画面・操作実装
- シーンプリセットの作成・切替UIおよび一括切替処理
- BGMの音声アセットAPI、再生、クロスフェード、各自音量UI
- 特定PL向け公開（名指し公開、visibleToPlayerIds）
- パネルのドラッグ・拡縮・回転UI
- 盤面変更履歴の画面UI（ただし履歴のデータ・undo API/event契約は予約する）
- デプロイ、Browser Run実環境確認、リモートD1適用

## 11. レビュー確認事項

1. 盤面座標の提案（基準幅1,000 BU、16:9、0.001 BU刻み）を採用してよいか。
2. KPの管理画面例外と、非表示面画像の取得権限（asset ownerのみ）をこの分離でよいか。
3. `lastMutationId / previousMutationId` によるundo系列管理を採用してよいか。
4. パネルを独立した `room_panels` 行で保存し、削除は復元可能なtombstoneにする方針でよいか。
5. BGM状態を画像アセットとは分離し、M4で音声型を定義する方針でよいか。

未承認の点は本PRで実装に進まず、ぼんレビュー／閑確認で確定する。
