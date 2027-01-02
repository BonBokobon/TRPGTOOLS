# M2 Board API Contract（契約予約）

- Status: Draft / review required
- Owner: GPT（共有型・Worker/API・権限・永続化契約）
- UI owner: Claude（実装時）
- Specification basis: `SPEC.md` 3.11 / 3.12、Draft PR #58
- PR scope: M2で必要になる盤面接続契約の先行予約。既存機能の画面実装・DB migration・Worker動作変更は含まない。
- PR #58 の SPEC 3.12 と TASKS.md への反映を仕様の正本とする。本書はその決定をAPI・データ契約へ具体化する。食い違いがあれば閑・ぼんの確認を得て修正する。

## 1. 目的と実装時期

背景・前景・マップ、スクリーンパネル／マーカーパネル相当、BGM、盤面オブジェクトの変更履歴、キャラ駒の位置、およびIssue #65で決まった盤面表示ステータス設定について、後続実装でデータ構造や権限を作り直さずに済むよう契約を先行予約する。

- M2契約PR: 型、部分更新規則、権限、イベント形、画像参照・配信、履歴・undo規則を確定する。
- M2では背景・マップ画像API等、M2の受け入れに必要な範囲のみ別途実装する。前景・パネル・BGM・履歴UI等の実機能は本書だけを理由に前倒ししない。
- パネル／前景の画面・操作、シーンプリセット、BGM再生、特定PL向け公開はM4以降。特定PLを名指しする公開範囲は含めない。
- 本PRでは実装、migration、デプロイ、Browser Run実環境確認、リモートD1適用を行わない。

## 2. 共通規則

- JSONフィールドはcamelCase。時刻はISO-8601 UTC。
- D1を正本とし、Durable Objectは部屋単位のコマンド直列化・配信を担う。
- room:command envelopeの `expectedRevision` は盤面共有状態を変更するコマンドで必須とし、room revisionを比較する。room revisionは盤面共有状態の変更が確定した場合に限り1増加させる。対象はシーン（場面名・背景・前景・マップ）、BGM共有状態、パネル、キャラ駒の位置、シーンプリセット切替、セーブ/ロードによる盤面復元等である。チャット、ダイス、個人音量、値変更など共有状態を変えない操作では増加させない。§13の盤面キャラ値・見せ方・表示ステータス設定は例外規則に従う。panel/駒位置など個別revisionを持つ対象は個別revisionも併用し、room revisionと個別revisionの両方が一致した場合だけ適用する。どちらか不一致なら何も変更せず、該当する競合コードと最新snapshotを返す。room revisionは盤面共有状態全体の競合検出、個別revisionは対象エンティティの競合検出に用いる。
- **例外（M2 2-5/2-3の盤面キャラ値・見せ方・表示ステータス設定）:** §13のこれらのcommandは対象BoardCharacterの `expectedBoardRevision` のみを競合判定に用い、envelopeの `expectedRevision` は競合判定に使わない。ただし実変更は盤面snapshotに反映される共有状態変更であるため、成功時はroom revisionも1増加させる。値・見せ方・表示ステータス設定が先に確定すると、古いroom revisionを持つ他のroom command（scene/panel等）は通常どおり `REVISION_CONFLICT` となり、最新snapshot取得後の再送が必要になる。対象キャラ単位の競合検出を優先し、無関係なroom変更だけでは拒否しない。no-opではいずれのrevisionも増加させない。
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
  expectedRoomRevision: number;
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
- `position` はパネル中心の座標。width/heightは回転前の寸法。rotationは時計回りの度数で、保存時に `[0, 360)` へ正規化する。zIndexは重なり順の整数。
- memoは0〜2,000文字。lockedは操作上の固定状態であり、権限や所有者を意味しない。
- ID・roomId・createdByPlayerId・revision・timestampsはサーバー管理。revisionは新規1、更新ごとに単調増加する。
- パネルの作成・編集・移動・表示面切替・公開範囲変更・削除はKP・PL双方に許可する。作成者本人だけに限定しない。spectatorは拒否する。
- `locked=true` はパネルの盤面上の位置を固定する状態とする。ロック中に `position.x/y` を変更する要求は `PANEL_LOCKED`（共通の論理エラーコード）で拒否し、状態を変更しない。固定対象はX/Y座標のみであり、width/height・rotation・zIndex・画像面・公開範囲・メモ等の更新、および `panel:remove` による削除はロック中も許可する。unlock自体はKP・PL双方が可能。ロック中の `panel:upsert` で `locked=false` と位置変更を同時に要求しても、同一要求内での暗黙unlockとは扱わず `PANEL_LOCKED` とする。先に位置を変更しないunlockを確定し、その後の別要求でX/Yを変更する。
- 新規作成時、またはassetId/backAssetIdを新たに指定・差し替える時は、その画像を操作プレイヤー自身が所有していなければならない。画像フィールドを変更しない通常編集（メモ・位置・公開範囲等）は、既存画像の所有者が別PLであっても許可する。

### 4.2 盤面座標単位の提案

**Board Unit（BU）** を採用する案とする。

- 仮想盤面の基準幅を1,000 BUとする。1 BUは基準盤面幅の1/1,000。
- 基準盤面の高さは16:9比率で562.5 BU。座標原点は左上、xは右向き、yは下向き。
- `position.x/y` はパネル中心の座標、`width/height` はBU。0.001 BU単位（小数第3位）までを許可する。
- rotationは度数で小数第1位まで。zIndexは整数。
- ブラウザのviewport、CSS pixel、devicePixelRatio、ズーム率を保存値に含めない。画面への変換はクライアントのviewport変換層で行い、縦横比を保って表示する。
- 16:9の舞台を基準にし、表示はビュー変換に任せる。ビューは舞台の拡大縮小（25〜400%）と平行移動に対応し、画面サイズ・ズーム率・移動量が変わっても同じBU座標は同じ論理位置を指す。舞台自体の座標・寸法は変更しない。
- 座標・寸法は有限数であり、座標は基準盤面の外側も許可する（ドラッグ中や盤面端配置で切り捨てない）。座標は各軸±1,000,000 BU以内、width/heightは0より大きく上限1,000 BU。値は0.001 BU刻みに正規化する。

この単位案は画面ピクセルから独立し、ドラッグ・拡大縮小・回転・履歴復元で同じ値を再利用できる。16:9の仮想盤面を採用する点は本PRのレビュー対象とする。

### 4.3 公開範囲と管理権限

公開範囲はパネル作成者（`createdByPlayerId`）を基準に解釈する。

| visibility | 通常の盤面閲覧者 |
| --- | --- |
| `self` | 作成者本人のみ |
| `others` | 作成者本人を除く部屋参加者 |
| `everyone` | 部屋参加者全員 |
| `none` | 誰にも通常配信しない |

- `self` / `others` / `everyone` / `none` のいずれも、見えない人へパネルデータ自体をsnapshot/eventで配信しない。クライアントで隠すだけの実装は禁止。`everyone` と `others` の「部屋参加者」にはspectatorを含める。spectatorは読み取り専用である。
- 管理画面では作成者本人とKPが、`none` / `others` のパネルの存在・設定を確認し、編集・削除できる。これは管理用の別フィルタであり、通常の盤面公開範囲を変更しない。`self` は管理画面でも作成者本人だけが閲覧・管理でき、KPにも例外を認めない。
- `self` は作成者本人だけが通常閲覧できる。`none` は通常閲覧者には誰にも配信せず、管理画面では作成者本人とKPが管理できる。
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
- `asset_references` のCHECK制約は既存値を保持したまま `room` / `panel` / `history` を許容するmigrationで置き換える。既存データの欠落・参照消失を起こさない。`history` は8.3の履歴専用参照である。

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
  | { kind: "panel:upsert"; expectedRoomRevision: number;
      panel: Omit<Panel,
        "id" | "roomId" | "createdByPlayerId" | "revision" | "createdAt" | "updatedAt" | "zIndex">
        & { zIndex?: number };
      panelId?: Id; expectedPanelRevision: number | null }
  | { kind: "panel:remove"; expectedRoomRevision: number;
      panelId: Id; expectedPanelRevision: number };
```

- actor identity、createdByPlayerId、revision、createdAt、updatedAtはサーバーが確定する。クライアントがcreatedByPlayerIdを偽装できない。
- upsertは新規作成・更新の両方を表す。更新はexpected revisionを検証し、競合時は `PANEL_REVISION_CONFLICT`。
- removeは対象room内のpanel IDとexpectedPanelRevisionを検証する。削除は履歴復元可能な形（tombstoneまたは同等の保存）とする。
- panel:upsert / panel:removeはaccepted commandのroom revisionを1増加させる。
- ドラッグ移動はドラッグ中に逐次送信しない。ドラッグ終了時に確定した最終座標を一回だけ送る。キャンセル時は送信しない。
- 配信は受信者ごとにvisibilityでフィルタする。visibility変更・削除で見えなくなった受信者には、対象データを含めず、必要なら汎用resync/removal signalのみを送る。
- spectatorからの両イベントは拒否する。
- createでは`panelId`を指定せず、サーバーがIDを生成する。updateでは既存`panelId`と現在の`expectedPanelRevision`を必須とする。ID衝突はサーバー側の一意制約で拒否し、クライアントに再利用可能なIDを選ばせない。roomId/createdByPlayerIdは接続済みidentityから確定する。すべての作成・更新・削除で`expectedRoomRevision`と個別panel revisionの両方を検証する。
- `panel:upsert` の入力では作成・更新とも `zIndex` を省略可能とする。新規作成時に省略された場合、サーバーが `scope="resident"` なら5、`scope="scene"` なら50を設定する。更新時に省略された場合は既存値を保持する。明示された値は整数として検証し、編集権限を持つactorの指定値として保存する。背景・前景・マップ自体のzIndexはそれぞれ0/1/2に固定し、クライアントから変更できない。パネルのzIndexは0/1/2を含む整数を指定できる。

## 7. キャラ駒の位置

M2 では 0017_board_placements.sql で位置を独立保存する。初回配置と再投入時は左上から空きを探す。マップがなくても表示し、場面変更では位置を保つ。匿名駒は作成者ごとに別の行を使い、公開駒の配置に影響させない。

room:snapshot の state.placements は盤面キャラ ID から配置への対応表。投入・移動イベントでは placement に確定した配置を返す。既存の「？？？」の札と発言の仕様は維持し、作成者以外には匿名駒の配置と移動イベントを送らない。移動の外側の expectedRevision と内側の expectedRoomRevision はどちらも操作開始時の部屋の版を渡す。

現行BoardCharacterのsnapshotとは分離して、盤面上の位置を持つ。

```ts
interface BoardCharacterPosition {
  x: number;
  y: number;
}

interface BoardCharacterPlacement {
  position: BoardCharacterPosition;
  zIndex: number; // default 100
  positionRevision: number;
}

type ClientBoardCharacterMove = {
  kind: "board-character:move";
  boardCharacterId: Id;
  position?: BoardCharacterPosition;
  zIndex?: number;
  expectedRoomRevision: number;
  expectedPositionRevision: number;
};
```

- 単位はパネルと同じBU。座標原点・精度・変換規則も4.2に従う。
- `position` は駒の中心座標。viewport pixelを保存しない。APIは従来どおり4.2の範囲で盤面外座標を許可する。
- 盤面UIではマップ枠の外側も使い、2400×1600 BU の盤面全体に駒が収まるようにする（#109）。直径40 BU の駒の中心は x が −680〜1680、y が −498.75〜1061.25。既に範囲外の駒は閲覧時に最寄りの端に表示する。表示だけでは保存せず、次に表示位置から動かしたときに保存する。
- `zIndex` は盤面全体共通の重なり順で、大きい値ほど上に表示する。新規配置時の既定値は100。背景・前景・マップ自体のzIndexはそれぞれ0/1/2に固定し、クライアントから変更できない。駒のzIndexは0/1/2を含む整数を編集権限を持つ利用者が指定できる。
- `board-character:move` は位置またはzIndexの少なくとも一方を含める。省略したフィールドは現在値を保持する。zIndexだけを変更する場合もpositionを暗黙に変更しない。
- 位置またはzIndexのいずれかが変わった場合、`positionRevision` を1増加させる。競合検出には従来どおり `expectedPositionRevision` を用いる。
- 駒の位置・zIndexはLibraryCharacterやBoardCharacter.snapshotへ混ぜず、盤面配置状態として保存する。キャラクターシートの同期で位置・zIndexを上書きしない。
- 移動権限は現行のキャラ編集権限に従う。everyoneキャラは編集可能なroom member、creator-onlyキャラはcreator本人のみ。spectatorは読み取り専用。KPに他PLの駒を無条件で動かす特権は付けない。
- 駒位置のsnapshot・event配信先はBoardCharacter本体と同じ閲覧predicateでサーバー側フィルタする。位置だけを閲覧権限のない相手へ送ってはならない。`secretPresentation="anonymous"` は作成者以外にキャラの存在自体を出さず、位置・ID・件数も配信しない。creator-onlyキャラは既存の公開presentationで存在・立ち絵を見せることが許可された受信者に限って位置を配信する。位置配信の範囲をキャラ本体より広げない。
- 駒の位置・zIndex変更は確定時に一回だけ送信し、履歴対象とする。移動中の逐次送信はしない。位置が変わった場合のactionは `move`、zIndexだけが変わった場合は `update` とする。
- 位置・zIndex更新はpositionRevisionで競合を検出する。位置以外のBoardCharacter.boardRevisionと混同しない。`expectedRoomRevision`と`expectedPositionRevision`の両方を検証し、両方一致した場合のみ更新する。
- 将来の `board-character:move` は位置またはzIndexの確定時に一回だけ送る。roomId/playerIdはサーバーidentityから解決し、同一room内の対象とキャラ編集権限を検証する。

## 8. 盤面変更履歴とundo

### 8.1 保存単位と対象

履歴は部屋ごと・操作ユーザーごとに直近5アクションまで保存する。1アクションは確定した1操作であり、ドラッグ移動は終了時に1件と数える。

対象:
- 盤面オブジェクトの移動: キャラ駒、resident/sceneパネル
- BGMの曲変更（各自の音量設定を除く）
- 盤面オブジェクトの編集: 背景・前景・マップ変更、パネルの画像面/大きさ/回転/メモ/固定/スコープ等。キャラ駒の値・見せ方・表示ステータス設定変更は除外
- パネル・キャラクターの公開設定変更
- 作成・削除。削除は削除前の完全な状態を保持し復元可能にする

履歴エントリの論理型:

```ts
type BoardHistoryTargetType =
  | "scene" | "bgm" | "panel" | "panelPosition" | "panelVisibility"
  | "boardCharacterPosition" | "boardCharacterVisibility" | "boardCharacter";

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

- before/afterは復元可能な正規化状態。削除ではafter=null、作成ではbefore=null。作成・編集・削除を問わず、before/afterのどちらかが参照する画像（差し替え前の表面・裏面、旧背景・前景・マップを含む）は履歴が保持される間、復元可能な状態で保護する。
- 履歴はroomId + actorPlayerIdごとに新しい順で最大5件。6件目の確定時に最古を破棄する。履歴保持のために無期限の全操作ログへ拡張しない。
- 操作者・対象・変更前後の状態・時刻を必ず保持する。サーバーがactor/timeを付与し、クライアントが偽装できない。
- 履歴一覧は本人の履歴だけを返す。非公開パネル、creator-only/anonymousキャラ等に関する履歴は、本人であっても対象を閲覧できる権限がない場合は対象データを返さない。履歴一覧API/WebSocketとも同じフィルタを適用し、履歴の存在や件数から非公開対象を推測できるメタデータも漏らさない。
- キャラ駒の値・見せ方・表示ステータス設定変更は本履歴対象外。盤面キャラクターの作成・削除は `boardCharacter` 系列の対象とし、削除履歴のbeforeには盤面キャラクター全体とboard-onlyの表示ステータス設定を保持する。削除をundoした場合は同じIDでその設定も復元する。通常のLibraryからの再投入は新規状態として初期化し、削除前の設定を引き継がない。表示ステータス設定command自体は履歴・lastMutationIdを更新しない。

### 8.2 undoの条件と探索順

- undoできるのは操作した本人だけ。KPであっても他人の履歴はundoできない。
- 本人の履歴を新しい順に走査し、対象の現在状態がその履歴のafter状態と一致し、かつその操作が対象の現在の変更系列の末尾である場合だけundo可能とする。
- 別ユーザーがその対象をさらに変更している場合はその履歴をスキップし、さらに前の履歴を順に探す。スキップした履歴は削除・書換えしない。
- 1回の「戻す」でundoするのは最初に見つかった直近1件だけ。候補を見つけたらそれより古い履歴を同じ操作内で続けて戻さない。
- undo成功時はbefore状態を復元する。リソースrevisionは単調増加させる。undoした履歴エントリだけを履歴から外し、undo自体を新しい履歴アクションとして記録しない。復元対象は当該履歴targetType系列が担当するフィールドに限定し、同じエンティティの別系列で後から変更されたフィールドには触れない。
- 複数の同一ユーザー操作を順にundoできるよう、変更系列は `(roomId, targetType, targetId)` 単位で管理する。つまり同じpanelでも通常編集（`panel`）・位置（`panelPosition`）・公開設定（`panelVisibility`）は別系列とし、駒位置（`boardCharacterPosition`）とキャラ公開設定（`boardCharacterVisibility`）も別系列とする。`panel`系列は位置・公開設定以外の編集フィールド（画像面、寸法、回転、zIndex、固定、スコープ、メモ等）を担当する。
- `boardCharacterPosition`系列は駒の `position` と `zIndex` を一体のplacement状態として担当する。before/afterには両フィールドを保持し、位置変更とzIndex変更のどちらから発生したundoでも両者の整合したplacement状態を復元する。この系列の `positionRevision` は位置・zIndexのいずれの変更でも進める。`panelPosition`系列は位置フィールドのみ、`panelVisibility`系列は公開範囲フィールドのみを担当する。各履歴のbefore/afterには、そのtargetType系列が担当するフィールドだけを保持し、undoもそのフィールドだけを復元する。各系列は内部的な `lastMutationId` を持ち、履歴は `previousMutationId` を保持する。通常の履歴対象更新時に当該系列のlastMutationIdを履歴IDへ進め、undo時はpreviousMutationIdへ戻す。これにより他ユーザーの後続変更は検出され、同一ユーザーの直前操作はundo後に再び候補になれる。
- 一つの `panel:upsert` が `panel` / `panelPosition` / `panelVisibility` の複数系列に属するフィールドを同時変更した場合、変更された系列ごとに履歴エントリを分割して記録し、それぞれの担当フィールドだけをbefore/afterに保持する。通常画面操作は1操作1系列に寄せる。分割された系列イベントはそれぞれ1アクションとして数え、部屋・操作者ごとの直近5件上限を個別に消費する。上限超過時の最古履歴破棄も系列イベント単位で行う。対象状態の比較は正規化済みの意味的状態を用い、revisionやupdatedAt等のサーバー管理メタデータは状態比較から除く。変更系列の検証はlastMutationIdで行う。キャラステータス変更など履歴対象外の操作はlastMutationIdを進めず、履歴系列を切らない。一方、シーンプリセット一括切替やセーブ/ロード復元など履歴対象外の一括変更は、影響を受ける各targetType系列にopaque mutation IDを設定して系列を進める。opaque mutation自体はundo履歴に追加せず、これより前の候補は系列不一致でスキップする。
- 削除操作はafter=nullの状態とtombstoneを比較し、undo時はbefore状態を同一IDで復元する。作成操作のundoは作成物を削除する。
- `boardCharacter` 系列の削除undoは、対象IDのtombstoneと当該系列のlastMutationIdが削除履歴の末尾のままで、同じIDのlive BoardCharacterが存在しない場合に限り復元する。再投入等で同じIDがliveになっている、または系列が後続変更されている場合はその候補をスキップし、より古いundo候補を探索する。削除時に系列lastMutationIdを進め、undo成功時はpreviousMutationIdへ戻す。復元は削除前のBoardCharacter全体（statusSettingsを含む）を同一IDで戻す。
- 候補がなく、履歴が空または保存済み5件すべてスキップされた場合は「戻せる操作がありません」と表示する。
- undoはroom revisionと対象revisionを検証し、競合時は何も変更せず最新状態を返す。undo要求のroom revisionは、既存 `room:command` envelopeの `expectedRevision` で指定する。独立した `expectedRoomRevision` フィールドは設けない。履歴一覧取得は読み取り専用のため、revision競合検証の対象外とする。

### 8.3 保存・配信の実装上の予約

- 保存先は `room_action_history` 等の部屋・操作者単位で効率よく直近5件を取得できる形とする。既存の汎用 `history` はLibrary等の履歴と混同せず、別テーブルを推奨する。
- 履歴行と対象リソースの更新、lastMutationId、room revisionは同一トランザクションで更新する。
- 履歴が参照するbefore/after画像は `asset_references` の `target_type="history"`（`target_id=historyId`）等の履歴専用参照として登録し、現行の `room` / `panel` 参照とは分離する。履歴行の作成・更新と参照登録は同一トランザクションで行う。
- 履歴が上限超過で破棄・undo成功で消費された時は、その履歴の画像参照を同一トランザクションで解除する。参照解除後、他のlive room/panel参照または他履歴参照がなければ通常の所有者専用画像へ戻し、画像削除を解禁する。
- panel削除tombstoneは、復元可能な履歴が1件でも参照している間だけ保持する。該当履歴がすべて破棄・消費され、他のlive参照もなくなった時点でtombstoneとpanel由来のasset_referencesを同一トランザクションで掃除する。roomの旧scene画像も同様に、live参照を外した後は履歴参照が残る間だけ保護し、最後の履歴参照解除時にGC可能とする。GCはD1上の参照確認を条件付きで行い、R2削除との競合で参照中画像を消さない。
- 削除対象の復元用状態・参照画像は、履歴が残っている間に削除・GCされないようにする。履歴が期限切れ/上限超過で破棄された後は、その履歴だけを根拠とする復元を保証しない。
- undoの結果は通常のrecipient filterを通じてroom eventとして配信するが、undo自体の新規履歴行は作らない。

### 8.4 履歴一覧・undoイベント・エラー

履歴一覧は接続中の本人（playerId）の履歴だけを返す。取得は読み取り操作であり、room revision・対象revision・履歴系列を変更しない。

クライアント要求は既存の room:command エンベロープを使う。

```ts
type ClientBoardHistoryEvent =
  | { kind: "board-history:list" }
  | { kind: "board-history:undo" };
```

- board-history:list は既存 `room:command` envelopeで送るが、読み取り専用操作として通常の書き込みcommandとは別に扱う。envelopeの `expectedRevision` は形式上含めてもrevision競合検証には使用せず、サーバーは要求時点の最新room revisionで応答する。spectatorを含むroom memberに許可し、要求したsocketだけに応答して他のroom memberへbroadcastしない。listはroom revisionを変更せず、書き込みcommand用の `commandId` 重複排除キャッシュにも登録しない。同じcommandIdで再要求された場合も、その時点の最新履歴一覧を返す。
- 履歴一覧応答は type="board-history:snapshot"、commandId、現在のroom revision、本人の履歴 entries を持つ。entriesは新しい順で最大5件。保存用 `BoardActionHistory` をそのまま返してはならず、公開用の次の型へ変換する。

```ts
interface BoardHistoryListEntry {
  id: Id;
  targetType: BoardHistoryTargetType;
  action: BoardHistoryAction;
  createdAt: ISODateTime;
  summary: string | null; // 閲覧可能な情報だけからサーバーが生成する表示用要約
}
```

`targetId`、`before`、`after`、`previousMutationId`その他の内部系列情報・復元用生データは公開型に含めない。閲覧権限を失った対象のentryは一覧から除外し、その対象の存在・件数・内容を推測できる情報も返さない。
- 一覧は接続時に自動配信しない。クライアントが必要時に board-history:list を要求する。履歴が追加・消費された場合も、他人の履歴を含む一覧をroom全体へbroadcastしない。画面側は成功応答後に必要に応じて再取得する。
- board-history:undo は本人の履歴を新しい順に走査し、契約8.2の条件を満たす直近1件だけを戻す。クライアントは対象IDやbefore/afterを指定しない。サーバーは現在のroom revisionをcommand envelopeの expectedRevision で検証し、undoの確定時にroom revisionを1増加させる。
- undo成功時は、復元対象に対応する通常操作と同じevent kind・payload形式でroom eventを生成し、§6のrecipient filterを通して配信する。作成物・削除物の復元は通常の作成/upsert event、更新・移動・公開設定の復元は対応する通常の更新eventを用いる。公開範囲の復元により閲覧権限を失う受信者には、§6の規則に従って対象データを含まないremoval signalを送る。各配信eventにはcommandIdと新しいroom revisionを含める。操作者への成功通知はこのroom eventのみとし、別途 `room:ack` を重ねて送らない。履歴一覧自体はbroadcastせず、本人が再取得する。
- undo成功時に対象のrevisionは単調増加させる。undoした履歴行・履歴画像参照の消費と対象状態の復元、変更系列のlastMutationId復元、room revision更新は同一D1 transactionで行う。

エラーコード:

| code | 発生条件 | 動作 |
| --- | --- | --- |
| NOTHING_TO_UNDO | 本人の保存済み履歴が空、または保存済み履歴を走査しても戻せる候補がない | 変更せず拒否する。画面表示は「戻せる操作がありません」 |
| PANEL_LOCKED | locked=true のパネルに対して `position.x/y` を変更しようとした | 変更せず拒否する。先に別要求で明示的なunlockを完了する |
| REVISION_CONFLICT | command envelopeのexpectedRevisionと現在のroom revisionが不一致 | 変更せず拒否し、最新snapshotを返す |
| FORBIDDEN | spectator、または対象履歴・対象リソースへの操作権限がない | 対象情報を漏らさず拒否する |

- NOTHING_TO_UNDO は履歴一覧取得の成功（空配列）とは区別する。履歴一覧は空でも正常応答である。
- PANEL_LOCKED はKP/PLを問わず同じ条件で返す。KP特権による暗黙unlockは設けない。ロック中のwidth/height・rotation・zIndex変更と削除は許可する。
- 履歴一覧取得は読み取り専用とし、spectatorにも本人の履歴一覧の取得だけは許可する（通常、spectator自身の操作履歴は存在しない）。spectatorによるundoは FORBIDDEN。
- これらのエラーは既存のroom error envelopeに載せ、commandIdを対応付ける。

## 9. パネル・シーン・画像・履歴の保存案

### 9.1 画像fitと盤面全体の重なり順（2026-12-18 閑決定）

画像fitとzIndexはSPEC 3.12の決定を本契約で具体化する。

- 背景・前景画像は舞台（16:9）を埋める `cover` とする。はみ出す端は中央固定で切り取り、crop位置は保存・個別変更しない。
- マップ画像は `contain` とし、画像全体を表示して余白を許す。
- 重なり順は盤面全体で共通の数値 `zIndex` とし、大きい値ほど上に表示する。パネル同士だけでなく、背景・前景・マップ・パネル・キャラ駒の前後関係も同じ数値軸で決める。
- 既定値と編集可否は次のとおり。

| オブジェクト | 既定zIndex | 変更 |
| --- | ---: | --- |
| 背景 | 0 | 固定・変更不可 |
| 前景 | 1 | 固定・変更不可 |
| マップ | 2 | 固定・変更不可 |
| 常駐パネル | 5 | 編集可 |
| シーン限りパネル | 50 | 編集可 |
| キャラ駒 | 100 | 編集可 |

- 前景は背景の直上に置き、マップ・パネル・キャラ駒より下に置く。背景・前景・マップのzIndexはサーバー側で既定値に固定し、クライアントから変更できない。
- パネルは101以上を指定でき、キャラ駒より上に重ねられる。パネルとキャラ駒のみzIndexを編集できる。
- 同じzIndexのオブジェクト同士は、後から更新されたものを上に表示する。サーバー側の更新順を用いて決定し、クライアント時刻には依存しない。

- パネルはJSON配列をroomsに埋め込まず、`room_panels` のパネル単位の行で保存することを推奨する。IDはサーバー生成とし、room_id + idの一意制約を設ける。room_id、id、scope、scene_preset_id、created_by_player_id、visibility、showing_back、asset_id、back_asset_id、position、geometry、revision、locked、memo、timestamps、tombstoneを列または検証可能なJSON列で持つ。
- room_id + panel idで一意。room_id + scope + scene_preset_id + z_index等に検索用indexを設ける。
- パネル単位の行なら、snapshot/event時にSQLでvisibility・scope・scenePresetIdを絞り、見えないデータをWorker側で落としてから配信できる。
- scene stateはrooms.scene_jsonを型付きJSONとして維持できる。`name`変更も`targetType="scene"`の履歴対象とする。BGMの状態は音声契約が決まるM4で分離して定義する。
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

1. 盤面座標（基準幅1,000 BU、16:9、0.001 BU刻み）と座標上限を採用してよいか。
2. KPの管理画面例外と、非表示面画像の取得権限（asset ownerのみ）をこの分離でよいか。
3. targetType単位の `lastMutationId / previousMutationId` とopaque mutationによるundo系列管理を採用してよいか。
4. パネルを独立した `room_panels` 行で保存し、削除は履歴参照が残る間だけ保持するtombstoneにする方針でよいか。
5. BGM状態を画像アセットとは分離し、M4で音声型を定義する方針でよいか。
6. 画像fitと盤面全体のzIndex規則はSPEC 3.12および9.1の決定に従う。

未承認の点は本PRで実装に進まず、ぼんレビュー／閑確認で確定する。


## 12. M2 盤面キャラのイメージカラー・他部屋表示・名前と職業（2-1）

### 12.1 BoardCharacter.imageColor

- `BoardCharacter` は `imageColor: string | null` を正式フィールドとして持つ。
- 値はLibraryCharacter.data.imageColorの現在値を参照する。形式は既存キャラ契約に従い `#RRGGBB`（大文字）または `null`。
- 盤面値・キャラシートsnapshotとは独立した表示属性であり、キャラ庫の色変更を盤面へ自動反映する。
- Workerはキャラ庫の色変更時に、当該キャラが盤面に現存する（`is_removed=0`）各roomのroom revisionとboard revisionを進め、各RoomHubへ汎用resync通知を送る。盤面から外したtombstone行とその部屋のrevisionは色変更だけでは進めない（tombstoneはsnapshotに含まれず、復帰時は庫の現行値から写し直すため）。色変更だけでキャラシートsnapshot・盤面値を更新しない。
- RoomHubは盤面snapshot生成時にLibraryの現在色を読み込み、BoardCharacter.imageColorへ設定する。recipient向け秘匿処理の後にのみ配信する。配信の可否は名前・立ち絵と揃える（SPEC 3.11）。

| キャラの公開設定・見せ方 | 作成者 | 他の参加者 |
|---|---|---|
| everyone・名前と立ち絵 | 名前・立ち絵・色を配信 | 名前・立ち絵・色を配信 |
| creator-only・名前と立ち絵 | 名前・立ち絵・色を配信 | 秘匿形 `{id, secret:true, displayName, portraitAssetId, imageColor}` で名前・立ち絵・色だけを配信（キャラシート・ライブラリID等は送らない） |
| anonymous | 名前・立ち絵・色を配信 | 秘匿形 `{id, secret:true, displayName:"？？？"}`。名前・立ち絵・色を配信しない |

- anonymousキャラのログ発言者名は、作成者本人を含め全員に「？？？」とする既存仕様を変えない。creator-onlyキャラの操作権限（作成者以外は触れない）も変えない。
- 色の参照元をLibraryに一本化するため、board_charactersへimage_color列を追加しない。色変更時に各部屋の複製値を更新する方式も採らない。

### 12.2 他の部屋にいる数

- 認証済みの `GET /api/characters/:id/other-rooms` を提供し、応答は `{ count: number | null }` とする。room ID・room name・参加者情報は返さない。
- 対象キャラの閲覧権限がない場合は通常のキャラ取得と同じく `404 CHARACTER_NOT_FOUND` とする。
- `visibility="creator"` と `visibility="spoiler"` のキャラは作成者本人にも他の部屋の存在・件数を返さず、 `count: null` とする。
- `visibility="everyone"` のキャラについて、現在のセッションのroomを除外し、他roomの `board_characters` のうち `is_removed=0`、 `library_visibility="everyone"`、 `secret_presentation="name-and-portrait"` を満たすroomのdistinct件数だけを返す。
- anonymous presentation、creator-only presentation、removed/tombstoneは件数に含めない。room名・room IDを返さず、個々の部屋の存在を特定できない形にする。
- UIは `count=null` または取得失敗時には表示しない。creator-onlyキャラについてはAPIを呼ばず、画面にも表示しない。
- UIは通常のキャラ庫一覧の読み込みでは件数を一括取得しない。件数取得は、(1)「連れてくる」画面を開いたときに対象となるeveryoneキャラごと、(2)キャラクター管理画面で特定キャラのページを開いたときにそのキャラ1件だけ、行う。キャラクター管理画面では一覧表示だけを理由に取得せず、個別ページを開くたびに他キャラ分を先読みしない。画面表示や通常の一覧再読み込みでN+1呼び出しを広げない。一括取得APIは必要になってから検討する。
- 「連れてくる」画面とキャラクター管理画面の個別キャラページを表示場所とし、どちらもeveryoneキャラのみ対象とする。`count=null` または取得失敗時は表示しない。


### 12.3 名前と職業の自動反映

- 通常の `BoardCharacter` は `name: string` と `occupation: string` を持つ。投入イベントと部屋の再取得ではキャラ庫の `name` と `data.occupation` を読む。職業の未設定は空文字とし、盤面には描画しない。職業用のDB列は追加しない。
- キャラ庫のPATCHで名前または職業が変われば、現存する駒とその部屋の版を進め、各RoomHubから識別子や値を含まない `room.sync-required`（`character.updated`）を送る。名前変更時は同じD1バッチで `board_characters.name` も更新する。色・立ち絵などとの同時変更でも版の加算と通知は部屋ごとに1回とし、公開設定も変わる場合は既存の `character.visibility-changed` を優先する。
- 盤面カード・通常発言・ダイス・ステータス変更ログでは空白を除いた `displayNameOverride` があれば優先する。旧データの盤面名が古くても、別名がなければ庫の現行名を使う。過去のログ・ダイス履歴の発言者名は書き換えない。
- 公開かつ名前と立ち絵を表示する駒では、全参加者に名前と職業を配信する。§12.1の秘匿形には職業を含めない。作成者以外には、作成者のみ公開の駒で名前と立ち絵を表示する場合は新しい表示名を、匿名なら「？？？」を返す。匿名の発言者名は本人にも「？？？」。
- 名前と職業は盤面値のsnapshot、反映基準値、手動反映の対象に含めない。名前・職業だけの変更で撤去済みの駒やその部屋の版は進めない。通常再投入・Undo復帰とも現行の庫の値を読む。Undo操作の実装と復元試験はM4で行う。

## 13. M2 盤面キャラの値編集・見せ方切り替え（2-5）

本節は SPEC 3.11 / 3.12、TASKS 2-5、PR #60、および閑決定コメント（2026-12-19）を具体化する。値編集・見せ方切り替えは、通常の BoardCharacter upsert から分離した専用commandとする。

### 13.1 共通原則・revision

- 値編集は BoardCharacter.snapshot の許可された値だけを更新する。LibraryCharacter、libraryRevision、2-2で使う同期baseline、LibraryCharacter.lastUsedAt は変更しない。キャラ庫へ値を戻すのは2-2の手動反映だけである。
- 値編集・見せ方切り替え・表示ステータス設定は、対象BoardCharacterの boardRevision を競合検出に用いる。各commandに expectedBoardRevision を必須とする。room:command envelopeの expectedRevision は形式上必須だが、これらのcommandでは通常のroom revision競合検査を適用せず、対象の権限確認後に expectedBoardRevision で競合検査する。これにより無関係なroom更新では編集を止めない。§2に定めるとおり、実変更でroom revisionも進むため、他のroom commandには通常のREVISION_CONFLICTが発生し得る。
- 成功した実変更ではBoardCharacterのboardRevisionを1増加させ、room revisionも1増加させる。updatedAtはサーバー時刻に更新する。値・見せ方変更はroom snapshotに含まれる共有状態の変更であるため、room revisionも進める。no-opではどちらのrevisionも進めない。
- patchが実際には同値である場合、または見せ方が既に指定値と同じ場合はno-opとして成功扱いにしてよいが、boardRevision / updatedAt / 履歴 / event / log のいずれも変更しない。空patchは不正commandとして拒否する。
- すべての書き込みcommandは既存 room:command envelope / commandId を使う。commandIdは `(roomId, actorPlayerId)` の範囲で一意とする。payload fingerprintはevent kindと業務payload（boardCharacterId、expectedBoardRevision、patch、logValuesまたはsecretPresentation）を正規化して計算し、envelopeのexpectedRevisionは含めない。IDを持つpatch entry配列（skills/inventory/weapons）はID順に正規化し、配列順だけが異なる再送を同一payloadとして扱う。意味上順序を持つ配列は順序を維持する。同じ範囲で同じcommandId・同じ正規化業務payloadの再送は保存済みの最初の結果（ACKとrevision）を返し、値・revision・履歴・ログを二重適用しない。同じcommandIdでpayload fingerprintが異なる場合は `COMMAND_ID_REUSE` として拒否する。成功・no-opの結果はD1のcommand receiptに保存し、少なくとも30日間保持する。期限内の再送はreceiptにより冪等性を保証する。エラー結果はreceiptに保存せず、再試行時に認可・状態を再評価する。クライアントは30日を超えて古いcommandIdを再送してはならない。receiptの保存・cleanupは値更新等の業務transactionと整合させる。
- spectator拒否を最優先とし、その後にcommandId receipt照合を行う。receiptが無い新規commandではLibrary正本による認可、command固有payload検証、expectedBoardRevision比較の順に処理する。receiptが無い新規commandでは、対象IDと同室参加状態を用いてBoardCharacter行およびLibrary正本を取得し、権限を検証する。認可に使うLibrary正本フィールドは `library_characters.visibility`（libraryVisibility）と `library_characters.creator_player_id`（creatorPlayerId）であり、board_charactersの複製値だけで判断せず常に正本の現在値を参照する。Library正本が存在しない、対象IDの対応が異なる、roomとの関連が成立しない場合はFORBIDDENとする。認可後の書き込みSQLは、同じLibrary正本のvisibility・creatorPlayerId・revisionが読み取り時と一致することを `EXISTS` guardで確認し、更新とguardが同一D1 batch/transaction内で成立しなければ全体をrollbackする。no-op receiptの保存時もBoardCharacter boardRevisionとLibrary正本のvisibility・creatorPlayerId・revisionを同一batch内で再確認する。Libraryのvisibility/所有者変更が競合した場合、古いboard row情報で許可・ログ作成してはならず、LIBRARY_VISIBILITY_CONFLICTとして拒否する。このエラーはreceiptに保存しないため、最新snapshot取得後に同じcommandId・同じ業務payloadで再送可能とする。
- 権限のないactorには、patchの内容・型・対象ID・revisionを検証した結果を返さず、常に同一のFORBIDDENとする。認可後にcommand固有payload（`logValues`、`secretPresentation`、patch全体）を検証し、その後にexpectedBoardRevisionを比較する。認可済みcommandのpatch不正はINVALID_BOARD_VALUES_PATCH、見せ方値不正はINVALID_PRESENTATION、revision不一致はBOARD_REVISION_CONFLICTとする。command直下・event直下・patch内の未知フィールドも拒否する。RoomHubのparse段階ではcommand envelopeとevent kindの最小構造のみを読み、対象権限の確認前にpayloadの詳細な型・値検証でエラーを返してはならない。
- 操作権限を対象の存在・room所属・removed状態・revisionの検査より先に判定する。権限のないactorには、対象が存在しない・他room所属・removed/tombstone・revision不一致のいずれかを区別できる応答を返さず、同一の FORBIDDEN codeと固定文面「You are not allowed to modify this character.」を返す。エラーに対象名、現在値、boardRevision、creatorPlayerId等を含めない。

### 13.2 値更新イベント

クライアントcommand:

```ts
interface BoardValuesPatch {
  currentValues?: Partial<Record<"hp" | "mp" | "san", number | null>>;
  status?: CharacterStatus;
  skills?: { id: Id; growthChecked: boolean }[];
  inventory?: { id: Id; quantity: number }[];
  weapons?: {
    id: Id;
    ammunitionCurrent?: number | null;
    durabilityCurrent?: number | null;
  }[];
}

interface ClientBoardCharacterUpdateValues {
  kind: "board-character:update-values";
  boardCharacterId: Id;
  expectedBoardRevision: number;
  patch: BoardValuesPatch;
  logValues: boolean;
}
```

- patchは変更後の値のみを含む。省略フィールドは変更しない。currentValuesの各値と武器のammunitionCurrent / durabilityCurrentはnullを許可し、nullは未設定を意味する。inventory.quantityはnumberでありnull不可とする。HP/MP/SAN現在値は最大値超過・0未満を許容する。現在値は-1,000,000,000以上1,000,000,000以下の整数に限り、範囲外・小数・NaN・Infinityは拒否する。これは型・桁の安全上限であり、ゲーム上の上下限ではない。inventory.quantityは0以上1,000,000,000以下の整数、武器のammunitionCurrent / durabilityCurrentはnullまたは0以上1,000,000,000以下の整数とし、いずれも負数は拒否する。技能成長フラグはbooleanに限る。
- statusは自由文ではなく既存 CharacterStatus（alive / dead / retired / missing）のみ。
- skillsはsnapshot.skills内のSkill IDとgrowthCheckedのみを受け付ける。inventoryはsnapshot.inventory内のItem IDとquantityのみ。weaponsはsnapshot.weapons内のWeapon IDとammunitionCurrent / durabilityCurrentのみを受け付ける。
- 各配列内のID重複、対象snapshotに存在しないID、他キャラ由来のID、空の各entry、未知フィールド、型違い、不正な数値、許可されていないフィールド（secretPresentation、libraryVisibility、name、portraitAssetId、imageColor、abilities、最大値等）はpatch全体を拒否する。部分適用は禁止する。
- currentValues内でhp/mp/san以外のキー、status以外のstatus値、技能・所持品・武器の許可外フィールドは拒否する。weapons entryはid以外にammunitionCurrent / durabilityCurrentの少なくとも一方を含める。配列フィールドの空配列、`currentValues: {}`、実変更のない同値entryだけのpatchはno-opとして扱い、成功ACKのみ返す。トップレベルの `patch: {}`、空entry、未知フィールド、値の無いentryはINVALID_BOARD_VALUES_PATCHとする。異なるentryに実変更と同値entryが混在する場合は、実変更分だけを一括適用し、同値entryは無視する。
- 数値の型・桁の制約は本節冒頭の個別フィールド規則を適用する。HP/MP/SAN現在値には負数・最大値超過を許容し、inventory数量と武器の装弾数・耐久値には0以上の範囲を適用する。丸め・切り捨て・自動補正は行わない。
- 最大値・能力値・技能値そのもの・技能ポイント・所持品名やメモ・武器の最大装弾数/最大耐久・その他snapshot項目は変更対象外。
- 権限はlibraryVisibilityとsecretPresentationの二軸で判定する。

| libraryVisibility | secretPresentation | 値編集できるactor |
|---|---|---|
| everyone | name-and-portrait | 同室のKP/PL（spectatorを除く） |
| everyone | anonymous | creator本人のみ |
| spoiler | name-and-portrait | 同室のKP/PL。所持品・武器は作成者のみ |
| spoiler | anonymous | creator本人のみ |
| creator | name-and-portrait | creator本人のみ |
| creator | anonymous | creator本人のみ |
| いずれも | いずれも | spectatorは不可 |

- spoilerの通常表示では、投入、取り外し、移動、公開値の変更、発言、ダイス参照はeveryoneと同じ。作成者以外にはsnapshotと追加イベントの両方でinventory・weapons・scars・insanityRecordsを空配列で渡し、syncSummaryを除く。手動反映とそのプレビューは両方向とも作成者限定。追加パレットは観戦者にも配信し、編集だけ作成者に限る（本人の観戦時も可）。anonymousの秘匿はこれらに優先する。
- KPに他PLのキャラクターを編集する追加特権はない。creator本人であってもroom roleがspectatorなら書き込み不可。
- 値更新・見せ方変更・表示ステータス設定commandの処理順序は§13.1に定める。spectator拒否→receipt照合→Library正本による認可→command固有payload検証→expectedBoardRevision比較とする。room envelopeのexpectedRevisionはこれらcommandでは競合判定に使わない。
- command receiptは `room_command_receipts` 等のD1永続テーブルで管理し、少なくとも `roomId`、`actorPlayerId`、`commandId`、正規化payload fingerprint、結果種別、確定revision、作成時刻を保持する。UNIQUE(roomId, actorPlayerId, commandId)を設ける。期限切れreceiptのcleanupは30日より古い行に限定する。
- 値更新、BoardCharacter.snapshot、boardRevision、room revision、updatedAt、条件を満たす値変更ログ、および成功command receiptは同一D1 transactionで確定する。どれか一つでも失敗した場合はすべてrollbackする。見せ方変更では、secretPresentation、boardRevision、room revision、updatedAt、§8形式の履歴行、boardCharacterVisibility系列のlastMutationId、および成功command receiptを同一D1 transactionで確定する。
- 値編集はSPEC 3.12の盤面変更履歴（undo）対象外とする。値編集でboard-character visibility系列のlastMutationIdを進めない。

### 13.3 値変更ログ

- UIの「値変更をチャットに残す」チェック状態はlogValuesで送る。UIは既定ONとし、利用者がOFFにできる。
- ログ作成可否はサーバーが更新前のLibraryVisibility / secretPresentationを使って判定する。logValues=true、libraryVisibilityがeveryoneまたはspoiler、secretPresentation="name-and-portrait" のすべてを満たす場合だけ、値更新と同一transaction内でログを作成する。
- creator-onlyまたはanonymousでは、logValuesの値にかかわらず値変更ログ自体を作成しない。作成者だけに見える値ログも作らない。ログの存在・件数から秘匿キャラの値編集を推測できないようにする。
- ログ対象はHP/MP/SAN現在値とCharacterStatusのみ。技能成長チェック、所持品数量、武器装弾数・耐久度の変更はログ対象外。これらだけの変更ではstatus logを作らない。
- ログ本文はサーバーが更新前後の値から生成する。1回の値更新につき最大1件のstatus logとし、複数項目の変更を1件にまとめる。表示順はHP、MP、SAN、状態の固定順とする。各行は「項目名: 変更前 → 変更後」とし、数値の増減差分は付記しない。nullは「未設定」と表示する。状態は既存CharacterStatusの日本語表示ラベルを使う。値が変わった項目だけを含め、対象項目が1つもなければログを作らない。speaker / player / boardCharacter / visibility / anonymous等のserver-owned fieldsもサーバーが確定する。クライアントにログID、本文、発言者名、公開範囲、playerId等を指定させない。
- 値変更ログは既存のstatus log形式を使い、通常のeveryone公開とする。UI側のログ本文生成関数 `valuesLogText` とそのdelta付き文面テストは廃止し、サーバー生成本文を正とする。ただし生成条件を満たすキャラに限る。UIから別commandのlog:appendを送る方式は禁止する。
- 値更新後にpresentationがanonymousへ切り替わる競合はboardRevisionで直列化する。先に値更新が確定した場合、その時点でname-and-portraitかつeveryoneならログも同一transactionで確定し、後続の匿名化はそれ以後のログにだけ影響する。先に匿名化が確定した場合、古いexpectedBoardRevisionの値更新は競合拒否され、ログを作らない。

### 13.4 見せ方切り替えイベント

クライアントcommand:

```ts
interface ClientBoardCharacterSetPresentation {
  kind: "board-character:set-presentation";
  boardCharacterId: Id;
  expectedBoardRevision: number;
  secretPresentation: "name-and-portrait" | "anonymous";
}
```

- secretPresentationはbooleanではなく既存BoardCharacter型の文字列unionとする。
- 実行できるのはBoardCharacter.creatorPlayerIdと一致する同室actorのみ。actorのroom roleがspectatorなら不可。KPであってもcreator以外は不可。
- upsertや値更新patchからsecretPresentationを変更することは禁止する。専用command以外から変更できない。
- 認可後にexpectedBoardRevisionを比較する。不一致はBOARD_REVISION_CONFLICT。値更新と同じboardRevisionを使うため、同時に開いている値編集は先に確定した変更に対する古いrevisionなら競合停止する。room:command envelopeのexpectedRevisionは形式上必須だが、このcommandではroom revision競合検査に使用しない。
- 同値切り替えはno-opとし、revision・updatedAt・履歴・配信を発生させない。
- 実変更ではsecretPresentation、boardRevision、room revision、updatedAt、§8形式のboardCharacterVisibility履歴行、同系列のlastMutationId、成功command receiptを同一transactionで更新する。履歴before/afterにはsecretPresentationだけを含める。BoardCharacter.snapshotやLibraryCharacterは変更しない。
- 見せ方変更はSPEC 3.12のboardCharacterVisibility履歴対象とする。履歴before/afterにはsecretPresentationのみを保持し、他の値・snapshotを含めない。履歴行は§8.3のtransaction・保持件数・画像参照規則に従い、lastMutationIdを同一transactionで更新する。履歴一覧は§8.1/§8.4どおり操作した本人にだけ返し、creator本人以外は当該キャラの見せ方変更履歴を閲覧・undoできない。undoは§8.2/§8.4に従い、creator本人の権限を再確認したうえでboardRevisionとroom revisionを進め、recipient別resyncを行う。

### 13.5 匿名化・recipient別配信・resync

- 「A案」はステータス一覧の札（roster card）の同一性に関する決定である。匿名化時も札のID・一覧内の位置・並び順を維持し、他参加者には同じ札が「？？？」へ切り替わったことが分かる。これは盤面上のキャラ駒（token）のmap座標・位置・ID・件数を匿名時に配信しない既存の駒位置契約を緩和しない。
- 作成者本人には、anonymousでも従来どおり名前・立ち絵・imageColor・値を含む本人向けBoardCharacterを配信する。
- anonymousの他参加者には、rosterの同一性維持に必要な最小秘匿形（既存契約12.1の `{ id, secret: true, displayName: "？？？" }` 相当）のみを配信する。名前、立ち絵asset ID/URL、imageColor、snapshot、値、libraryCharacterId、creatorPlayerId、操作者ID、token位置は含めない。
- creator-onlyかつname-and-portraitの他参加者向け配信は契約12.1の秘匿形を維持し、名前・立ち絵・imageColorだけを配信する。キャラシートsnapshot、値、libraryCharacterId等は含めない。creator-onlyからanonymousへ切り替えた場合は上記anonymous最小秘匿形へ置換する。
- 切り替え確定時、既存接続にはrecipientごとに再計算したsnapshotを取得させるresyncを送る。古い名前・立ち絵・色・値がクライアントに残らないこと。anonymous化で受信者の閲覧可能情報が減る場合、古いBoardCharacter全体を含むupsertを送ってはならない。
- ACKのwire型は `{ type: "room:ack"; commandId: string; revision: number; result: "changed" | "noop" }` とする。既存の `revision` フィールド名を維持し、`result` を追加する。receipt hitで返すACKも同じ型とし、receiptに保存された確定revision/resultを返す。
- resyncのwire型は既存protocolに合わせ、`{ type: "room:event"; revision: number; commandId: string; event: { kind: "room.sync-required"; eventId: string; type: "room.sync-required"; roomId: string; roomRevision: number } }` とする。操作者を含む全接続recipientへ送る。受信側は既存connection.tsどおりWebSocketを再接続し、recipient向けroom:snapshotを再取得する。新規top-level message typeは追加しない。no-opではresyncを送らない。
- 実変更時は操作者ACKをresync broadcastより先に送信する。これによりUIのinFlight commandがACKで完了してから再接続に入る。ACK後にsocketが切れ、同じcommandIdが再送された場合、receipt hitでは保存済みACKを返し、元の結果がchangedの場合に限って要求socket向けresyncも返す。元の結果がnoopの場合はACKのみを返す。いずれも値・revision・履歴・ログを再適用しない。
- 値変更ログが生成された場合は、初回実変更時に全recipientへ `{ type: "room:event"; revision: number; commandId: string; event: { kind: "log:append"; log: Log } }` を1件配信する。event内に `actorPlayerId` を含めない。Logの全フィールドは次のとおり：`id`はサーバー生成一意ID、`roomId`は対象room ID、`sequence`はtransaction内で採番したroom内連番、`type="status"`、`playerId=null`、`boardCharacterId`は対象BoardCharacter ID、`content`は§13.3のサーバー生成本文、`visibility="everyone"`、`visibleToPlayerIds=[]`、`payload={}`、`createdAt`はサーバー時刻、`speakerDisplayName`は更新時点のLibrary正本に基づく対象キャラ表示名とし、BoardCharacter.displayNameOverrideが空でない場合はその値を優先し、未設定・空の場合はLibrary正本のnameを使う、`isAnonymous=false`。receipt hit時はlog eventを再送しない。ログはroom snapshotに含まれるため、再接続したclientはsnapshotから取得でき、eventとsnapshotの重複はlog.idで排除する。
- presentation変更時も同じACK/resync規則を使う。anonymous化で古い全体upsertを送らない規則を維持する。
- presentation変更event / resync / errorに操作者ID・actorPlayerIdを含めない。匿名化された対象のログ発言者名は作成者本人を含む全員に「？？？」とする。過去ログは変更せず、切り替え前のログ表示名はその時点の記録を維持する。
- presentation変更時もroom revisionを1増加させる。操作者にはroom:ack、他参加者には対象情報を含まないroom.sync-requiredを送る。値変更ログは発生しない。resync signalを受けたclientはrecipient向けsnapshotを再取得する。boardRevisionは対象キャラ単位の競合検出に用いる。

### 13.6 エラー・テスト

| code | 条件 | 動作 |
|---|---|---|
| FORBIDDEN | spectator、権限なし、他room/不存在/removed/tombstone対象 | 対象の存在・値・revisionを漏らさず拒否 |
| BOARD_REVISION_CONFLICT | 認可済みactorのexpectedBoardRevisionが現在値と不一致 | 変更・ログ・履歴を一切行わず、最新snapshotへのresyncを促す |
| INVALID_BOARD_VALUES_PATCH | patchの未知キー、型違い、安全範囲外の値、重複ID、対象外ID、空patch等 | patch全体を拒否し部分適用しない |
| INVALID_PRESENTATION | 認可済みactorが許可されないsecretPresentation値を指定 | 変更せず拒否 |
| COMMAND_ID_REUSE | 同一(roomId, actorPlayerId, commandId)で業務payload fingerprintが異なる | 変更せず拒否。receipt内容を漏らさない |
| LIBRARY_VISIBILITY_CONFLICT | Library正本のvisibility/creatorPlayerId/revisionが認可時点から更新時までに変化 | 変更せず拒否しreceiptに保存しない。最新snapshot取得後、同じcommandId・同じ業務payloadで再送可能 |

必須テスト:
- everyone/creator × name-and-portrait/anonymous × creator/他PL/KP/spectatorの値編集権限表。creator-onlyではcreatorだけ、anonymousではcreatorだけ、everyone＋name-and-portraitではKP/PLが編集可。KPに他PLキャラの例外権限がないこと。
- 見せ方変更はcreator本人だけで、creatorがspectatorの場合も拒否されること。
- 値更新patchの全フィールド、null、HP/MP/SANの負数・最大値超過・±1,000,000,000境界値・範囲外、小数、safe integer超過、inventory/weaponの負数拒否、status enum、未知フィールド、重複ID、他キャラID、存在しないID、空patchを検証し、失敗時に一部も適用されないこと。既存snapshotのHP/MP/SANが最大値超過または負数であっても、別項目だけのpatchは拒否されないこと。
- 値編集でLibraryCharacter、libraryRevision、2-2 baseline、lastUsedAtが変わらないこと。
- board rowのlibraryVisibilityがLibrary正本と異なる場合、またはLibraryのvisibility/creator/revisionが更新と競合した場合に、古い複製値で認可・ログ作成されないこと。
- spectator拒否、commandId receiptの(roomId, actorPlayerId)分離、同一ID同一payloadの再送、同一ID異payloadの拒否、成功/no-op receiptの保存、receipt期限内の再送で値・revision・履歴・ログが二重化しないこと。
- 権限のないactorが不正patch・不正secretPresentation・logValues欠落/型違いを送っても、INVALID_*ではなく同一FORBIDDENとなり対象の存在や値を推測できないこと。
- 値更新成功/no-opの操作者ACK、他recipientへのresync、status log eventとsnapshot内ログの重複排除を検証すること。
- 見せ方変更時の履歴行・lastMutationId・boardRevision・room revisionが同一transactionで更新され、transaction失敗時にすべてrollbackされること。undoは本人だけが可能で、undo時もboardRevision/room revisionが単調増加しrecipient別resyncされること。
- 値編集と見せ方変更のboardRevision競合、同値更新のno-op、commandId再送でrevision/logが二重にならないこと。
- everyone＋name-and-portraitでlogValues=trueの場合だけ、HP/MP/SAN/状態のstatus logが同一transactionで1件作られること。logValues=false、技能/所持品/武器だけ、creator-only、anonymousでは値変更ログが作成されないこと。
- 値更新と匿名化が競合した場合、古いrevisionのcommandが拒否され、匿名化後に値入りログが漏れないこと。
- anonymous切り替え時に他参加者の既存snapshotから名前・立ち絵・imageColor・値が消え、札ID・一覧位置・並び順は維持されること。token位置・map座標・件数は別契約どおり配信されないこと。
- creator-onlyのname-and-portraitからanonymousへ切り替えた場合も、他参加者に値やsnapshotが露出しないこと。anonymousから戻す場合も、creator-onlyなら値は他参加者へ配信されないこと。
- FORBIDDEN応答が対象の有無・room所属・removed状態・revisionを区別できないこと。

### 13.7 盤面表示ステータス設定（2-3 / Issue #65）

盤面表示ステータスはBoardCharacterに属する盤面専用設定であり、LibraryCharacter、snapshot、2-2の反映baselineには含めない。LibraryのHP/MP/SAN最大値は変更しない。

- 新規投入と削除後の通常再投入では、サーバーが `board-character:upsert` の保存と同時に最大値を初期化する。正規化したLibraryのHP・MP・SANごとに、現在値が1〜1,000,000,000の整数で、修整込みのLibrary最大値と異なる場合だけ、その現在値を `maxOverrides` に保存する。Library最大値が未設定でも有効な現在値を使う。現在値が空・0以下・範囲外またはLibrary最大値と同じなら該当キーを持たせない。
- 追加ステータスなし、HP・MP・SANの既定表示で開始する。初期化は投入のrevision更新に含め、値変更ログを作らない。UIから初期化用の `update-statuses` は送らない。
- 既存の盤面キャラに対するupsertでは再計算しない。削除のundoは削除前の設定を復元する。

```ts
type BuiltinStatusId = "hp" | "mp" | "san";

interface BoardAdditionalStatus {
  id: Id;
  label: string;             // trim後、Unicodeコードポイントで1〜20文字
  currentValue: number;      // 整数、-1_000_000_000〜1_000_000_000
  maxValue: number | null;   // nullは最大値なし。数値は正整数、最大1_000_000_000
}

interface BoardCharacterStatusSettings {
  maxOverrides: Partial<Record<BuiltinStatusId, number>>;
  additionalStatuses: BoardAdditionalStatus[]; // 最大5件
  displayedStatusIds: Array<BuiltinStatusId | Id>; // 最大8件、未設定時はhp, mp, san
}
```

この設定はBoardCharacterのboard-only領域（`statusSettings`）に保存する。表示対象はHP/MP/SANを含め合計最大8件、追加ステータスの登録上限は5件。最大値overrideは正整数のみ、最大1,000,000,000とし、null指定でLibrary由来の最大値へ戻す。追加ステータスの最大値は正整数またはnull（最大値なし）。現在値は最大値未満に制限せず、負数・最大値超過も許可する。

追加ステータス名は前後空白を除いた後にUnicodeコードポイントで1〜20文字でなければならず、同一キャラクター内で重複できず、HP/MP/SANとも一致できない。大文字小文字・全角半角は区別し、追加の正規化はしない。ルーム変数と同名の登録は許可し、UIは競合警告を表示する。ダイス参照の優先順位はルーム変数、HP/MP/SAN・追加ステータス、キャラクターパラメータの順とする。

設定変更は次の専用commandで行う。

```ts
interface BoardCharacterUpdateStatusSettingsCommand {
  type: "room:command";
  commandId: Id;
  expectedRevision: number; // envelope必須だが、本commandでは競合判定に使わない
  event: {
    kind: "board-character:update-statuses";
    boardCharacterId: Id;
    expectedBoardRevision: number;
    logValues: boolean;
    patch: {
      currentValues?: Partial<Record<BuiltinStatusId, number | null>>;
      maxOverrides?: Partial<Record<BuiltinStatusId, number | null>>;
      additionalStatuses?: Array<
        | { op: "add"; label: string; currentValue: number; maxValue: number | null }
        | { op: "update"; id: Id; label?: string; currentValue?: number; maxValue?: number | null }
        | { op: "remove"; id: Id }
      >;
      displayedStatusIds?: Array<BuiltinStatusId | Id>;
    };
  };
}
```

STATES WINDOWの「変える」1回分は既存のroom:commandのeventにまとめる。currentValuesはupdate-valuesと同じ検証・ログ生成・秘匿規則に従い、指定したHP・MP・SANの現在値だけをsnapshotに書く。nullまたは±1,000,000,000以内の整数を許容し、最大値変更で現在値を補正しない。庫と手動反映の基準値は変更しない。

サーバーは認可後にexpectedBoardRevisionを検証する。KP/PLのうち対象キャラクターの現在値編集が許可される参加者は設定を変更でき、creator-only/anonymousはcreatorのみ、spectatorは不可とする。`expectedBoardRevision`競合なら全patchを適用せず、最新snapshotを返す。patchは空でない既知キーのみを許可し、複数変更は全て検証してから原子的に適用する。追加時のIDはサーバー生成。表示IDは存在し、重複がなく、合計8件以内でなければならない。設定の非公開配信範囲は対象キャラクターの現在値と同じとし、閲覧権限のないrecipient向けのredacted BoardCharacterには設定・追加ステータス値を含めない。

追加操作後、追加ステータスは現在表示中の並びの末尾へ自動追加する。ただし表示数が既に8件なら登録だけ行い非表示とする。`displayedStatusIds`を同じpatchに含む場合、そのIDはpatch開始時点で存在する項目だけを指定できるため、新規生成IDは指定できない。削除された追加ステータスIDは表示設定から自動除去する。残る表示対象の順序は維持する。1patch内で同一の既存追加ステータスIDを複数回操作すること（updateの重複、removeとupdateの併記を含む）は拒否する。追加・更新・削除を先に適用し、その後 `displayedStatusIds` を適用する。最終状態で存在しないIDや重複IDを含む表示指定はpatch全体を拒否する。

最大値があるステータスはバーを表示し、塗り割合のみ `clamp(currentValue / maxValue, 0, 1)` とする。数値表示はclamp前の実値を使う。バーは通常白、実値が最大値の80%以下なら赤とする。文字色はUIに従い、白いバー上は黒、赤いバー上は白、赤表示時にバーからはみ出た数字は赤とする。最大値overrideを優先した結果、最大値なし・0・未設定のいずれかになる場合、または現在値未設定の場合はバーと赤表示を出さず、数値（未設定は既存表示の「—」）だけを表示する。最大値overrideがあればLibrary最大値に優先する。

このcommandの書き込み権限と閲覧者判定は§13.2/§13.4と同一とする。設定変更でroom revisionと対象boardRevisionを各1増加し、操作者へACK、recipientには秘匿条件を適用したresyncを送る。no-opではrevision、event、receipt上の変更結果を増やさない。room revisionとboardRevisionの各1回の更新、snapshotと設定の保存、条件を満たすstatus log、command receiptは一つのtransactionで確定する。no-op receiptもLibrary正本のvisibility/creator/revisionとBoardCharacterのboardRevisionが読み取り時から変わっていないことを同一batch内で確認してから保存する。失敗時は部分適用しない。

履歴・ログ規則:
- 最大値override、表示選択・順序、追加ステータスの作成・削除・名前・最大値変更はログに記録せず、変更履歴undoの対象にも含めない。
- `logValues=true` の場合、HP・MP・SANに続けて既存の追加ステータスの現在値変更も同じログにまとめる。ログ対象キャラクターは既存条件どおりeveryoneかつname-and-portrait表示の場合に限り、creator-only/anonymousでは作らない。`logValues=false`では作らない。本文・speaker等はサーバーが更新前後から生成する。形式は「ラベル: 変更前 → 変更後」とし、変更した値だけを1件のstatus logにまとめる。追加ステータスの行順はBoardCharacter上の登録順とする。
- `logValues`は必須booleanで、UI既定値は§13.3と同じくONとする。利用者はOFFにできる。
- 追加ステータス現在値変更は履歴対象外であり、lastMutationIdを進めない。
- キャラクター削除の履歴beforeにはstatusSettingsを含め、undoによる削除復元では正確に戻す。通常の再投入はLibrary初期値から作り直し、削除前の設定を復元しない。

追加ステータスの値をダイス式から参照し、その値が閲覧者全員に見えない場合、ダイス結果の閲覧範囲は参照値の閲覧可能者集合との積集合とする。公開範囲制限notice、範囲外recipient向け固定 `DICE_ROLL_FAILED`、実行者を含むrecipient選別は `docs/API_CONTRACT_DICE.md` の規則に従う。参照を拒否せず、秘密情報を結果・失敗詳細へ漏らさない。

必須テスト: 現在値と設定の同時変更での単一ログ・単一revision更新、不正項目がある場合の全体不適用、8件/追加5件上限、最大値・現在値の境界、最大値なし・0最大値の表示、80%ちょうどの赤表示、過不足値のバーclamp、label trim/重複/予約名/全角半角差、room変数競合警告、参照優先順位、同じ追加ステータスを複数参照した場合の独立ロール、expectedBoardRevision競合時の全体不適用、no-op、権限・recipient redaction、追加値変更ログの条件、設定変更のundo除外、削除undoでの復元、通常再投入時の初期化、秘匿ステータス参照時のダイス閲覧範囲を検証する。

本章は契約であり、Worker実装・migration・デプロイ・Browser Run実環境確認・リモートD1適用は別作業とする。TASKS 2-5はUIとサーバー実装・統合テストが完了するまで未完了のままとする。

## 14. 手動反映（M2 2-2）

盤面キャラの `sync_baseline_json` に反映対象の基準値を保持する。新規投入と、盤面から外した後の再投入では庫から写した値を初期基準値とする。盤面に残っているキャラへの再upsertでは、作成者の操作でもsnapshot・立ち絵・libraryRevision・基準値を保持する。既存行の移行時は現在の盤面snapshotを基準値にする。過去の基準値は復元できないため、移行直後の差分はこの基準で判定する。

### 14.1 プレビュー

`room:command` の event に `{ kind: "board-character:sync-preview", boardCharacterId, direction }` を指定する。direction は `to-board` または `to-library` とする。応答は `room:sync-preview` で、commandId、boardCharacterId、direction、boardRevision、libraryRevision、preview を返す。

preview.categories は currentValues、skills、inventory、status の4分類を持つ。各分類には baseline、board、library、changed、boardChanged、libraryChanged、bothChanged、before、after を含める。before は反映先の値、after は反映元の値であり、両側変更時の上書き内容を表示できる。changed は両側の現在値が異なることを示す。bothChanged は双方が基準値から変化し、かつ両側が異なる場合のみ true とする。

currentValues は HP/MP/SAN 現在値と派生値の修整値、skills は技能と母国語名、inventory は所持品と武器の装弾数・耐久値、status は状態・傷跡・狂気を扱う。同じIDの武器は装弾数と耐久値の現在値だけを写し、最大値と説明項目は反映先のまま保持する。inventory.weaponChanges の added と removed には追加・削除される武器の行全体を入れる。UIは名前・メモ・最大値を含む変更内容を確認できるようにする。

派生値の automatic と能力値は反映対象外で、単独の変更ではバッジを出さない。HP・MP・SAN現在値は両側とも null または ±1,000,000,000 以内の整数を受け付ける。最大値の規則は変えない。庫への反映時に旧形式の修整値などを正規化した場合、選択分類の盤面値と基準値にも庫の確定値を使う。

### 14.2 反映

event に `{ kind: "board-character:sync", boardCharacterId, direction, categories?, expectedBoardRevision, expectedLibraryRevision }` を指定する。categories 省略時は全分類を反映する。指定時は重複のない空でない分類配列とする。個別項目の選択は受け付けない。

両revisionを検査し、不一致では `SYNC_REVISION_CONFLICT` と最新snapshotを返す。認可は庫の現行visibilityとcreator、盤面の見せ方、部屋の参加権限を用いる。観戦者は書き込めず、秘匿対象はcreatorのみ操作できる。選択した分類だけ反映後の値へ基準値を進める。反映しない分類は保持する。表示ステータス設定は対象外である。

盤面、必要な庫の更新、基準値、room revision、command receipt は同じD1 batchで確定する。変更がない場合はno-opとする。成功時はACKを先に送り、変更がある場合のみ受信者別snapshot再取得を通知する。同じcommandIdの再送はreceiptにより再適用を防ぐ。

room:snapshot の閲覧可能な BoardCharacter には `syncSummary` を含める。各分類の changed / bothChanged を未反映バッジに使う。秘匿対象を閲覧できない受信者にはこの情報を配信しない。庫の変更時は関係する部屋へ汎用resyncを通知する。

### 14.3 盤面・キャラクター管理画面から手動反映を呼ぶ手順

1. 現在の部屋の接続と、編集権限がある盤面キャラを使う。庫側では現在の部屋の snapshot から libraryCharacterId が一致するキャラを探す。編集中の値は反映対象に含まれないため先に保存を促す。
2. `src/ui/board/manual-sync.ts` の pendingCategories で未反映分類を取得する。盤面から外すときも同じ情報を使う。手元に残る古い庫の値から未反映を推測しない。
3. `connection.previewSync(boardCharacterId, direction)` で取得した結果を使う。向きを変えたら取り直す。各分類の bothChanged を明示し、changeRows の before と after を文字列として表示する。既定は4分類とも選択する。
4. 反映先、変更前後、選択分類を確認後に applyReview を呼ぶ。切断や再同期、キャラの取り外し、権限変更で開いている差分は破棄する。reviewMatches はキャラIDと版を照合する補助であり、権限判定は別途行う。競合時は版を置き換えて自動送信せず、最新の差分で再確認する。
5. 変更後は再同期で届く snapshot からバッジを更新し、庫への反映時はキャラ本体も再取得する。未保存の編集は破棄しない。

確認画面を閉じても、送信済みの反映は取り消されない。切断後は同じcommandIdと確認時の両revisionで再送する。確認画面を破棄したあとに結果が届いた場合は、同じセッションに成否だけを通知し、別の編集画面を閉じたり下書きを置き換えたりしない。

反映の拒否（`FORBIDDEN`）では名前と方向ボタンも含めて確認画面を破棄する。盤面での匿名化だけでは庫の閲覧権は変わらない。庫の正本で閲覧不能・削除が確認できた場合や招待失効時は、未保存の内容を含め庫の編集画面本体も閉じる（閑決定）。

## 15. 個人メモと進行管理（M2 2-4）

KPとPLは部屋ごとに自分専用のメモとチェックリストを持つ。KPにも他人のメモを閲覧・変更する権限はない。観戦者は利用できない。対象の部屋と本人は認証済みセッションで決める。プレイヤーIDの指定は受け付けない。

- `GET /api/rooms/:roomId/private-notes` で取得する。未保存時は `{ "revision": 0, "memo": "", "steps": [] }` を返す。
- `PATCH /api/rooms/:roomId/private-notes` で最新のrevisionとメモ・チェックリスト全体を送る。旧画面と同じく、stepsの各行は空白だけではない文字列sと完了フラグdを持つ。表示順は配列順とする。本文例を以下に示す。

```json
{"revision":0,"memo":"第二幕","steps":[{"s":"扉を調べる","d":false}]}
```

成功時は両方とも `{ok:true,data:PrivateRoomNotes}` で返す。保存ごとに個人メモのrevisionが1進む。全消去も空のmemoとstepsを保存し、revisionを戻さない。未認証は401、別室・観戦者は403、未知キーや型違いは400、UTF-8のJSON本文が512 KiBを超えれば413とする。

編集時は800msの遅延保存とチェック変更を同じ送信待ち行列に入れ、前回応答のrevisionで次の保存を行う。409 `NOTES_REVISION_CONFLICT` では自動上書きを止め、手元の編集を残して再取得する。部屋のrevisionは変えない。scene、共有ログ、履歴、WebSocket配信には含めない。応答は `private, no-store` とし、部屋やアカウント切替前に未保存の編集を確認する。切替後は旧セッションの内容を表示せず、保存待ちの内容を新しいセッションで送信しない。

### 保存応答を待たずにページを離れる場合

通常のPATCHには毎回新しい `saveId`（UUID v4）を付ける。サーバーはその部屋・本人の直近の保存IDだけを保持する（移行0018）。既存行とIDを省いた保存では保存IDを空にする。GET・PATCHの応答にはIDを含めない。

送信中にさらに編集してページを離れるときは、送信中の版番号に1を足し、その送信の `saveId` を `previousSaveId` として追記のPATCHに付ける。サーバーは版番号と直近の保存IDの両方を同じUPDATEで照合する。先の保存が未到着の場合や別端末が先に保存した場合は409 `NOTES_REVISION_CONFLICT` とし、書き込まない。いずれのIDも形式違いは400、revisionが0のときの `previousSaveId` も400とする。

512 KiBの上限にはIDも含む。通常保存は上限を超える場合に限り `saveId` を省ける。先の保存にIDがない場合と追記が上限を超える場合は応答を待つ。照合条件を外して先送りしない。画面が残っていれば通常の保存・競合処理を続ける。送信完了前にページを閉じた場合は追記が残らないことがある。

## 16. 参加者を限定するチャットタブ（M2 2-4・#96）

### 16.1 部屋と参加者

`room:snapshot.state` に以下を追加する。メインは全員が見られる固定の送り先で、配列には含めない。観戦者はメインの閲覧のみ。KPも選ばれたタブだけを見る。

```ts
interface ChatTab {
  id: string;
  name: string;
  viewerPlayerIds: string[];
  createdByPlayerId: string;
}
interface Participant { id: string; displayName: string; role: "kp" | "player" | "spectator" }
interface ChatState { chatTabs: ChatTab[]; participants: Participant[] }
```

参加者一覧は部屋の所属者を表す。新規接続時の `room:presence.participants` でも更新する。各タブの名前・ID・参加者一覧はそのタブの現在の参加者に限って返す。履歴を読み直す場合も同じ条件で絞る。

### 16.2 操作

通常の `room:command` に `commandId` と `expectedRevision` を添える。

```ts
type TabCommand =
  | { kind: "chat-tab:create" | "chat-tab:update"; tab: { id: string; name: string; viewerPlayerIds: string[] } }
  | { kind: "chat-tab:delete"; tabId: string };
```

- タブIDは画面が作るUUID。部屋内で削除済みIDも再利用できない。タブはメインを除き部屋全体で10個まで。名前は前後の空白を除いた書記素クラスタで1〜20文字。制御文字、「メイン」、同じ部屋の有効なタブ名との重複を拒否する。
- 作成者は認証情報から決め、参加者に必ず含める。指定できるのは同じ部屋のKPとPL。作成画面ではKPを初期選択し、外すこともできる。変更・削除は作成者だけが行える。
- 権限不足・不明な送り先は `FORBIDDEN`、不正な名前・ID・参加者は `INVALID_CHAT_TAB`、個数超過は `CHAT_TAB_LIMIT`。非公開のタブ情報をエラーに含めない。
- 成功時は部屋のrevisionを1進める。変更前後の参加者それぞれに現在の権限で作り直したsnapshotを送信し、操作元にACKを返す。外された人にはそのタブもログも返さない。

### 16.3 ログとダイス

- 発言は `log:append.log.chatTabId`、ダイスは `dice:roll.chatTabId` で指定する。省略またはnullはメイン。指定したタブが存在しない場合や権限がない場合は拒否し、メインに送り直さない。限定タブのログには `chatTabId` を保存・配信する。
- 参加者は追加前の分も閲覧できる。除外中は過去分も含めて非表示、再追加で再表示する。snapshotの直近5,000件は見られないタブを除いてから選ぶ。検索・全件閲覧は4-2に残す。
- ライブ配信・中断通知・履歴・公開確認・公開結果に同じタブ制限を適用する。既存のログ個別指定とダイスの秘匿・匿名規則も適用する。タブ外へは一般的な失敗通知も送らない。秘匿結果の公開先は元のタブの参加者に限り、後から参加した人も公開済みの範囲だけ見られる。タブ更新・削除で既発行の公開確認を無効にする。
- 削除はタブ名・作成者・参加者の消去、発言・ダイス履歴・公開確認の削除、再送判定用の受付記録への移行を同じD1バッチで行う。削除済みタブIDは再利用防止用。部屋削除まで保持するダイスの受付記録は部屋・実行者・コマンドID・指紋・ACK用revisionと応答区分だけで、式・途中経過・出目・判定・タブIDを含めない。

### 16.4 盤面ログのテキスト保存

- 接続中に読み込み済みのログを今のタブ（既定）または現在閲覧できる全タブから選ぶ。配信順を保ち、端末の日時・タブ名・投稿時の発言者名・本文を UTF-8 の `session-log.txt` に保存する。匿名は常に「？？？」。全件取得・検索・HTML保存は4-2の範囲。
- 既定の共有用では、各タブ内で `visibility="everyone"` の行だけを使う。限定タブを含む場合は共有先への注意を表示する。各タブの会話を部屋全員に公開する操作は行わない。
- ダイスのライブ配信・snapshotとも、通常公開で匿名でも参照式でもない場合だけ `log.payload.shareFullDice=true` を付け、共有用に本文を使える。公開済みの秘匿ダイス、匿名・参照式の公開ダイスには `log.payload.sharedDiceResult` として公開範囲の出目・判定（秘匿choiceは番号のみ）を渡す。共有用ではこの文字列だけを使い、情報がない場合は詳細を伏せる。未公開の秘匿ダイスにはどちらも付けない。
- 自分用を明示したときだけ、その人に配信されたログ本文を限定発言・秘匿結果も含めて保存する。ダイス詳細履歴の取得やpayload全体の出力はしない。保存のたびに共有用へ戻す。切断・権限変更時は確認画面を閉じる。

## 17. 追加チャットパレット（#114）

### 17.1 取得と保存

`room:snapshot` の各 `BoardCharacter.additionalPalette` は入力順の `{name:string, expression:string}[]`。新規と通常再投入は空配列。公開かつ名前・立ち絵を表示する駒は観戦者を含む全員が閲覧でき、KP・PLが編集できる。作成者のみ公開または匿名の駒では、作成者以外にこのフィールドを配信しない。編集も作成者だけに限る。観戦者は公開設定・見せ方を問わず、キャラ庫で自分が作成したキャラの駒に限り、追加パレットを編集できる。この例外は `board-character:set-palette` だけに適用し、盤面値の編集・発言・ダイス実行などは許可しない。

盤面の接続で `connection.send(event)` に次のイベントを渡す。編集中の駒の `boardRevision` を指定し、全行を一括で置換する。空文字・空行だけなら全消去。

```json
{
  "kind": "board-character:set-palette",
  "boardCharacterId": "board-id",
  "expectedBoardRevision": 3,
  "text": "回避 1D100<={回避}\n行き先 choice 東 西"
}
```

- 保存形式と入力規則は `DICE_PROCESSING_SPEC.md` §5。空白のない1語（単独の `|` を除く）は名前なしの本文として扱う。本文は1件あたりUTF-8で4096バイト以内。通常のWebSocketコマンドと同じく、JSON全体の上限は64 KiB。上限を超えるメッセージは行の検証前に `INVALID_MESSAGE` となる。
- 行の不備は送信者だけに `room:error` の `code: "INVALID_PALETTE"` と `errors: [{line, input, reason}]` で全件返す。画面は `RoomCommandError.errors` を使用する。行番号は空行も含めて1から数え、入力は前後の空白を含む元の行。保存済みの行は一切変更しない。
- 権限違反や撤去済みの駒は `FORBIDDEN`。版違いは `BOARD_REVISION_CONFLICT` と最新のsnapshotを返す。編集内容を自動で上書きしない。
- 正規化後の行が同じなら `room:ack` の `result: "noop"`。変更時は駒と部屋の版を1ずつ進め、`result: "changed"` と `room.sync-required` を使って再取得する。§13と同じ再送判定を使う。保存時にダイスを振らず、ログにも残さない。

### 17.2 保存期間と他機能との関係

移行 `0019_board_palette.sql` で盤面専用列 `board_characters.additional_palette_json` を追加する。駒の表示名変更や手動反映では保持し、キャラ庫・反映基準値・別の部屋にはコピーしない。取り外した駒は配信・編集対象から外す。取り外し直前の行は将来のUndo用に撤去済みの駒にだけ保持し、通常の再投入時には消去する。Undoの操作と復元試験はM4。

送信時は該当駒を発言者として、手入力と同じ判定で通常発言（`log:append`）、ダイス（`dice:roll`）、ステータス操作（§18）に振り分ける。変数展開と秘匿判定は実行時に行う。パレットの閲覧権限によって発言・実行権限が増えることはない。

### 17.3 ココフォリアからの変換と送信（M3 3-4）

- 保存済みの `expression` は発言欄に入れる本文。どの種類でも `name` に空文字を許す。下書きでは `| 本文` と書き、縦棒だけの名前には縦棒を1本足す。例えば `|| 1D6` は名前が `|`。保存済みデータを編集欄に戻すときは `formatPaletteEntry` を使う。通信イベントとDBの列は既存のまま。
- `previewCcfoliaPalette(current, clipboard, additional)` は現在の下書き、貼り付けた文字列、駒の追加ステータスを受け取る。成功時の `draft` のみ編集欄へ移す。失敗時は `errors` の `source`（current または paste）ごとに元の行番号・入力・理由を表示する。JSONの行番号は取り出した `data.commands` 内の位置。JSONの他の情報は下書きにもエラーにも含めない。
- 変換時は通信しない。保存操作でのみ§17.1のイベントを送る。貼り付け欄が空で、保存済みの追加行をすべて空にした場合は、消去件数を示して確認し、同意時のみ空文字を送る。競合時に古い下書きで自動再試行しない。再選択送信の規則は `DICE_PROCESSING_SPEC.md` §5.6。

## 18. ステータス操作コマンド（3-2）

発言欄で先頭の空白を除いた半角 `:` に続いて、HP・MP・SANまたは発言キャラに登録された追加ステータスを指定すると、その駒に対して操作する。`:)`、`:そうだね`、未登録名の `:未知-1`、全角コロンの `：SAN-1d6` は通常発言として選択中のタブに送る。未登録名を含む本文もそのまま参加者に見える。操作対象の駒がないときは「ステータス操作の対象キャラクターが選択されていません。」と案内する。登録名に対する式の誤りや `:ＳＡＮ-1`、`:SAN-１ｄ６` など全角での誤入力は通常発言に変えず、入力を残す。

画面の候補には編集可能な発言キャラの `allStatuses(c)` を使える。表示を外した項目も対象に含む。候補選択だけでは実行しない。

```json
{
  "type": "room:command",
  "commandId": "status-1",
  "expectedRevision": 12,
  "event": {
    "kind": "board-character:status-command",
    "boardCharacterId": "board-id",
    "expectedBoardRevision": 4,
    "text": ":SAN-1d6"
  }
}
```

- 対象は `HP`、`MP`、`SAN`、登録済み追加ステータス。ラベルは大文字小文字・全角半角を区別し、演算子の直前まで一致する最長の登録名を使う。`:幸運=999` は追加ステータス「幸運」がある場合だけ有効。能力値、技能、同名のルーム変数は変更しない。
- 1行に1操作。ラベルの後に `+`、`-`、`=` と式を書く。式には整数、NdM、加減算が使える。例は `:HP-10`、`:侵蝕率+12`、`:MP=2d6+3-1d4`。サーバーが式全体を検査してから、各NdMをBCDiceで振り、数値の出目を加算する。式のダイスは合計200個まで、各1〜10,000面。入力は4096 UTF-16コード単位まで。結果は±10億の範囲で負数・最大値超過も許す。
- 増減は右辺全体を計算してから現在値に加減する。`:SAN-1d6+2` で出目が4なら、SANを6減らす。
- 現在値が未設定なら増減を `STATUS_UNSET` で拒否し、先に `=` で値を設定するよう案内する。現在値が0なら増減できる。
- 式の後ろに空白を挟んでメモを付けられる。式内の加減算を優先し、`:SAN-1d6 + 2 ダメージ` は出目に2を足した値を引く。「ダメージ」だけを変更ログの末尾に添える。メモ内の式や変数は評価しない。ログが生成されなければメモも記録・配信しない。
- 操作できるのはメインのみ。限定タブでは送信せず、入力を残してメインで操作するよう案内する。
- §13の盤面値編集と同じ権限・競合判定。観戦者は不可。現在の権限と駒の版を確認後に評価する。計算済みの値、出目、ログ指定をクライアントから受け取らない。変更、ログ、受付記録は同じD1バッチで確定する。同じ操作の再送は盤面操作の受付記録で重複を防ぐ。競合では最新状態を確認してから再入力する。
- 変更のあった公開キャラ（everyone かつ name-and-portrait）だけ、メインに変更前後とダイスの出目を1件の `status` として残す。秘匿・匿名では作らない。通常発言や別のダイス履歴は作らない。同値なら `noop` でログと版更新はない。
- HP・MP・SANの変更は§14の `currentValues` で両画面の未反映バッジに反映する。追加ステータスは盤面専用。キャラ庫は自動更新しない。
- 不正な式・対象は `INVALID_STATUS_COMMAND`、範囲外は `STATUS_OUT_OF_RANGE`、出目取得失敗は `STATUS_ROLL_FAILED`。失敗時は値もログも変更せず、入力を残す。
