# 1-1 Character API Contract（レビュー用ドラフト）

- Status: Draft / review required
- Owner: GPT（API・バックエンド）
- UI owner: Claude
- Basis: `main` at `84814ae1a17c4092702a06e6de24e2e8041f3741` and decisions confirmed on 2026-12-13
- Scope: task 1-1 only
- This document is a contract proposal. Items explicitly marked **未決** are not implementation instructions.

## 1. 目的と範囲

キャラクター保管庫とセッション盤面で共有するキャラクターデータの型、およびキャラクターCRUD・部分更新・画像取り外し・部分同期に必要なAPI契約を定義する。

### 1.1 1-1に含む

- `DELETE /api/characters/:id` と、削除時の関連参照の掃除（仕様決定済み。SPEC 3.9）
- 不正なキャラクターIDや不正なURLエンコードによって500になる問題の修正
- PATCHによる部分更新とrevision競合検出
- 画像所有者によるキャラクターからの画像取り外し（機能決定済み。API形式は未決）
- 作成者のみ閲覧への切り替えに伴うAPI側の可視性制御
- キャラクター型の拡張、盤面snapshot、部分同期データ
- CRUD・入力検証・権限・同期の統合テスト

作成者のみ閲覧へ切り替える際の警告UIは1-4の範囲。1-1では警告表示に必要なAPI動作を扱う。

### 1.2 1-1に含めない

- 遭遇した超自然の存在
- 通過したシナリオ
- 能力値のダイス振り
- 初期値技能・成長欄の表示切り替え
- 不定の狂気の目安
- パスワード付きメモ（後続タスク。再設定の扱いも未決）

## 2. 確定済みの仕様判断

### 2.1 キャラクター項目

| 区分 | 項目・扱い |
|---|---|
| 基本 | ふりがな、身長、体重、出身、髪の色、瞳の色、肌の色、誕生日、性格（固定の入力欄） |
| 能力値 | 基本値、恒久的な増加分、一時的な変更 |
| 技能 | 分類（戦闘／探索／行動／交渉／知識）、内訳（初期値・職業・興味・成長分・その他）、専門名、任意技能の追加・削除 |
| 職業ポイント | EDU×20、選択能力値×10＋EDU×10、手動入力 |
| 武器 | 攻撃回数、耐久力、装弾数の最大・現在 |
| 財産 | 手持ち現金、不動産 |
| 神話 | 魔導書・アーティファクト（呪文とは別項目） |
| 自由項目 | 項目名と値の一覧。キャラクターごとに1件ずつ追加。一人称・口調・趣味などに使用 |
| 表示設定 | 項目ごとの表示／非表示。キャラクター単位。値は保持し、秘匿機能とはしない |
| 傷跡 | `scars`。肉体の記録 |
| 狂気 | `insanityRecords`。精神の記録 |

技能の内訳「その他」は技能値の内訳であり、任意技能の追加とは別概念である。

### 2.2 能力値と派生値（2026-12-13 閑決定）

- 派生値計算には、能力値の基本値・恒久的な増加分・一時的変更を含める。
- 一時的変更が複数ある場合は、すべての変更量を合算する。
- 一時的変更は任意の項目を追加して入力できる。
- セッション終了後、一時的変更はキャラ庫へ持ち帰る。
- キャラ庫でも一時的数値として保持し、恒久的な増加分へ統合しない。
- 派生値は自動計算値と手動修正値を区別する。

**未決:** 一時的変更の有効期間、適用対象の指定方法、型の詳細、盤面での編集方法。合算以外の適用規則は決定していない。

例示値の単位・CoC6の能力値尺度との整合は、入力範囲を決める前に確認する。

### 2.3 職業ポイント

選択肢は次の3方式。

1. `EDU × 20`
2. `選択能力値 × 10 + EDU × 10`。能力値はSTR／CON／POW／DEX／APP／SIZ／INTから選択。
3. 手動入力。

選択した方式と、方式2の場合の能力値を保存する。

### 2.4 表示

常に表示する項目：名前、立ち絵、職業、生存状態、能力値、派生値、技能。

項目ごとの表示設定は値の削除・秘匿を意味しない。アクセス制御には使用しない。

### 2.5 部分同期

- 部分同期分類の `SyncCategory` にある `status` と、キャラクターの生存状態を表すフィールドは名前を分離する。
- 傷跡（`scars`）と狂気（`insanityRecords`）は別フィールドとして扱い、入力・表示・差分も分離する。同期分類はいずれも `status`。
- 武器、装弾数、狂気、傷跡を盤面から保管庫へ持ち帰れるデータ構造にする。
- 装弾数は「所持品」分類として部分同期する。
- 傷跡・狂気は「状態」分類として部分同期する。

**未決:** 武器全体と装弾数のフィールド境界、各カテゴリ内でのマージ規則・競合規則。現行の `SyncCategory`（`currentValues | skills | inventory | status`）との対応を実装前にレビューする。

## 3. API共通ルール

### 3.1 成功レスポンスと既存API互換

- 成功レスポンスは既存APIの `ApiResponse<T>` envelopeを維持し、`{ ok: true, data: T }` を返す。
- エラーは `{ ok: false, error: { code, message } }` を基本形とする。
- キャラクター取得・更新の `data` の中身は `LibraryCharacter`。envelope自体は外さない。
- 新規APIも既存APIと同じ `ApiResponse<T>` 形式にする。
- envelopeを外す一括変更は行わない。

### 3.2 HTTPステータス（確定）

| HTTP | 用途 |
|---|---|
| 400 | ID形式不正、JSON／リクエスト形式不正、PATCHの未知フィールド |
| 401 | 未認証 |
| 403 | 操作権限なし（ただしキャラクター閲覧APIでは閲覧不可と不存在を区別せず404） |
| 404 | キャラクター不存在、または閲覧不可 |
| 409 | revision競合 |
| 422 | 形式は正しいが値・組み合わせが不正 |

不正なパスIDは安全に検証し、例外を500として漏らさない。パスIDの構文不正は400、存在しないIDは404とする案。

### 3.3 フィールドエラーとPATCH未知フィールド

検証エラーはHTTP 422で返し、fields配列に項目単位の情報を含める。未知フィールドによる400でも同じfields形式を使う。

- pathはドット区切りのデータパス。
- 配列要素に関するエラーは、不安定なindexだけに依存せず、可能な場合はitemIdを含める。
- 未知PATCHフィールドも該当pathをfieldsに含める。
- fieldsの厳密な型名・エラーコード命名は実装前に最終確認する。

未知フィールドは無視せず400で拒否する。

## 4. データモデル案

以下は意味と境界を示すTypeScript風の提案であり、最終的な命名・null許容・数値範囲はレビュー対象。

### 4.1 能力値

```ts
type AbilityKey = "str" | "con" | "pow" | "dex" | "app" | "siz" | "int" | "edu";

interface TemporaryAbilityChange {
  id: string;
  label: string;
  amount: number;
  // 有効期間・適用対象などの追加フィールドは未決。
}

interface AbilityValue {
  base: number | null;
  increase: number;
  temporaryChanges: TemporaryAbilityChange[];
}
type AbilityScores = Record<AbilityKey, AbilityValue>;
```

- `base`は基本値、`increase`は恒久的な増加分。
- `temporaryChanges`はキャラ庫へ持ち帰る一時変更。複数ある場合は変更量をすべて合算する。
- 一時変更の有効期間・適用対象・個別の有効状態は未決であり、上記型の追加項目も未決。

### 4.2 HP／MP／SANと派生値

HP／MP／SANの現在値はプレイ中に増減するため、手動／自動の派生値表現に埋め込まない。最大値と現在値を分離する。

- hp／mp／sanは `{ current: number, max: DerivedValue }` とする。
- currentは現在値であり、自動計算／手動修正の切替対象ではない。
- maxは自動計算値または手動修正値を保持する。
- 古い保存データもAPI境界で新しい正規形に変換して返し、UIに旧新2形式を扱わせない。
- SAN最大値の計算式および既存データの変換規則は未決。

`DerivedValue` の厳密なプロパティ名・union形状は未決。ここでは自動計算値と手動修正値を区別するという意味のみを確定する。

### 4.3 技能

既存の共有型 `Skill` は次の項目を持つ。

```ts
interface Skill {
  id: string;
  name: string;
  baseValue: number;
  occupationPoints: number;
  interestPoints: number;
  growthPoints: number;
  growthChecked: boolean;
  currentValue: number;
}
```

1-1で追加する技能分類・専門名・任意技能の識別などの最終型は未決。従前案で用いていた `CharacterSkill` / `SkillCategory` という名称を含め、既存 `Skill` との統合・置換を確定していない。

- 内訳は初期値・職業・興味・成長分・その他を扱う。
- 現在値を内訳合計から導出するか、既存 `currentValue` を保持するかは未決。
- 技能分類（戦闘／探索／行動／交渉／知識）、専門名、任意技能の追加・削除は要件として扱うが、保存型・同一性・削除可否は未決。
- 「その他」は内訳であり、任意技能とは別。

### 4.4 職業ポイント

```ts
type OccupationPointsFormula =
  | { type: "edu20" }
  | { type: "ability10Edu10"; ability: "str" | "con" | "pow" | "dex" | "app" | "siz" | "int" }
  | { type: "manual"; value: number };
```

### 4.5 追加データ群

現行 `LibraryCharacterData`（mainの共有型）に存在する項目と型は次のとおり。

```ts
interface LibraryCharacterData {
  occupation: string;
  age: number | null;
  gender: string;
  abilities: CoC6Abilities;
  derived: CoC6Derived;
  skills: Skill[];
  inventory: InventoryItem[];
  weapons: Weapon[];
  assets: string;
  income: string;
  appearance: string;
  familyAndFriends: string;
  backstory: string;
  spells: string;
  mythosKnowledge: string;
  scars: string;
  insanityRecords: string;
  memo: string;
  portraitAssetId: string | null;
}
```

現行型の関連定義：

```ts
interface CoC6Abilities {
  str: number | null; con: number | null; pow: number | null; dex: number | null;
  app: number | null; siz: number | null; int: number | null; edu: number | null;
}
interface ResourceValue { current: number; max: number; }
interface CoC6Derived {
  hp: ResourceValue; mp: ResourceValue; san: ResourceValue;
  idea: number | null; luck: number | null; knowledge: number | null; damageBonus: string;
}
interface InventoryItem { id: string; name: string; quantity: number; memo: string; }
interface Weapon {
  id: string; name: string; skill: string; damage: string; range: string;
  ammunition: string; malfunctionNumber: string; memo: string;
}
```

1-1で追加・再構成する基本項目（furigana、height、weight、origin、hairColor、eyeColor、skinColor、birthday、personality）、財産の不動産、魔導書・アーティファクト、自由項目、表示設定、武器耐久力・攻撃回数などの厳密なフィールド名・型・null許容は未決。呪文と魔導書・アーティファクトは別概念として扱う。

傷跡（`scars`）と狂気（`insanityRecords`）は独立したコレクションにする要件だが、現行共有型はどちらもstringであり、レコード要素の型は未決。

- hiddenFieldsは定義済みフィールドキーのみを許可する。自由項目の安定ID形式は未決。
- 常時表示項目の指定は422とする。
- 非表示設定は値を消さず、閲覧権限のある閲覧者に同じ表示設定を適用する。
- `NamedValue`、`CharacterFreeField`、`CharacterDisplaySettings` の統合・使い分けと厳密な型は未決。

### 4.6 生存状態と同期分類

生存状態のプロパティ名はsurvivalStatusを提案する。既存のstatusからの読み替え・移行が必要。実際のenum値は既存型と照合して確定する。

SyncCategoryはcurrentValues | skills | inventory | status。生存状態プロパティとSyncCategory.statusは別名にする。

### 4.7 盤面snapshot

`BoardCharacter.snapshot` は盤面表示・差分・反映に必要なデータを保持する。現行共有型のsnapshotは `derived`、`skills`、`inventory` と `status` で構成されるが、1-1の拡張後の完全な型は以下の追加要件を含む。

- 能力値の一時的変更をsnapshotに含める。
- 武器（攻撃回数・耐久力を含む）、装弾数の最大・現在、`scars`、`insanityRecords` を含める。傷跡と狂気は別プロパティとする。
- snapshotに含めるその他のLibraryCharacterData項目は、盤面での表示・差分要件と合わせて確定する。

**盤面表示設定（secretPresentation）:** 「名前と立ち絵を出す」と「？？？」は盤面上でいつでも切り替えられる。切り替え操作は作成者だけに許可し、所有者・KP・その他参加者は操作できない。切り替え結果は接続中の参加者にも即時反映する。UIは作成者にだけ切り替えボタンを表示する。保存先・更新API・リアルタイム操作の具体的なイベント形式と担当タスクは未決。

**未決:** 一時変更の同期分類、盤面上での値の変更・反映API、同期カテゴリ内のマージ規則、手動修正値・表示設定のsnapshot包含、連れてきた時点の基準値の保存場所。

## 5. エンドポイント契約案

### 5.1 作成

POST /api/characters

- 認証必須。
- 最小リクエストは名前のみ。
- 省略項目はサーバー側の既定値で初期化する。
- 成功時は `{ ok: true, data: LibraryCharacter }` を返す。
- owner／creatorの既定値とisDraftの既定値は未決。現行の招待・Playerモデルに合わせて確定する。

### 5.2 一覧・取得

- `GET /api/characters`
- `GET /api/characters/:id`

現行実装を維持し、creator-onlyキャラクターは作成者以外の一覧に出さず、個別取得は不存在と同じ404にする。

### 5.3 部分更新

PATCH /api/characters/:id

- 認証必須。通常のキャラクター編集はSPEC 3.6に従い全員可。ただし観戦者は書き込み不可。
- revisionを用いた競合検出を行う。revision不一致は409とする。
- 未知フィールドは400、値・組み合わせの不正は422。
- 成功時はrevisionを1増やし、`{ ok: true, data: LibraryCharacter }` を返す。
- 配列は原則その配列単位で置換する案。配列内の新規項目IDをクライアント／サーバーのどちらが生成するかは未決。
- **PATCH payloadの完全な形は未決。** `patch` ラッパーの有無、ネストオブジェクトのマージ規則、更新可能フィールド全一覧、サーバー管理フィールド一覧、`portraitAssetId` の階層、revision欠落時の応答コードを確定してからUI実装へ進む。
- 現行の0-5画像PATCHは `{ portraitAssetId }` を受け付け、revisionを要求せず、成功時の `data` にLibraryCharacterを返す。新しいrevision必須契約との互換・同時リリース手順は未決。APIだけを先行変更して既存UIを壊さない。

### 5.4 削除

DELETE /api/characters/:id

**権限**
- 所有者または作成者のみ削除できる。それ以外の参加者および観戦者は403。
- UIは所有者と作成者にのみ削除ボタンを表示し、削除前に確認ダイアログを表示する（UIはClaude担当）。

**削除動作**
- 盤面で使用したことがあるかに関係なく、キャラ庫のキャラクターを完全に削除する。
- 盤面に現在出ているキャラクターは盤面から削除し、接続中の参加者にも反映する。
- 盤面から既に外されたものを含む盤面記録も削除する。
- 立ち絵の参照は解除するが、画像ファイル自体は削除せず、画像ライブラリに残す。
- 削除は一括処理とし、途中で失敗した場合は何も変更しない。DB上の参照整合性を含め、原子的に処理する。

**ログ**
- 過去ログ本文は残し、盤面キャラクターとの参照だけを解除する。
- 発言者名は発言時点の表示名をログ自体に保存する。現行サーバーはこの値を保存していないため、導入方法は実装時に扱う。
- `anonymous`（「？？？」）で表示されたキャラクターの本名が、削除後に過去ログ等から露見しないようにする。

**成功応答案:** `{ ok: true, data: { id, deleted: true } }`。HTTP envelope内のdata形状は実装前に型を確定する。

### 5.5 画像参照解除

画像ファイル削除とキャラクターからの参照解除は別操作とする。

- 画像所有者が、自分の画像を他人のcreator-onlyキャラクターから外す操作を許可する。
- 解除以外のキャラクター編集権限は与えない。
- 非公開キャラクターの名前・内容・存在を画像所有者へ漏らさない。
- 画像側から操作できる専用APIを設ける案（例：DELETE /api/assets/:id/references）。画像本体は削除しない。

**未決:** 解除対象を他人のcreator-onlyキャラクターに限定するか、複数種類の参照をどう指定するか、盤面側のportrait_asset_idの写しを更新・再配信するか、URL・payload・応答形。解除対象を決めるまではAPI契約を確定しない。

### 5.6 作成者のみ閲覧への切り替え

- visibility: "creator"への変更は、作成者以外の編集権限を持つ参加者も実行できる。ただし観戦者は不可。
- 作成者以外がcreator-onlyへ切り替えた場合、その操作を行った本人は変更直後から当該キャラクターを閲覧できなくなる。
- 画面では、作成者以外が切り替える際に、自分自身も直ちに閲覧できなくなることを確認ダイアログで伝える（UIはClaude担当）。
- creator-only変更後はキャラ庫一覧・取得で作成者以外にキャラクターを見せない。個別取得は不存在と同じ404にする。
- 既存BoardCharacterの配信にも公開範囲変更を反映し、接続中の参加者へ秘匿済みの形で再配信する。古いsnapshotのvisibilityを根拠に公開してはならない。
- 他人所有の画像が設定されている場合、画面が警告できる最小限の情報を返す案（portraitOwner: "self" | "other" | null）。応答の置き場・正確な形式は未決。

**未決:** 画像配信キャッシュの即時失効。現行 `Cache-Control: private, max-age=3600` では取得済み画像が最大1時間残り得る。`private, no-store` へ変更するか、1-1の範囲に含めるかは未決。

### 5.7 操作権限表

| 操作 | 所有者 | 作成者 | その他編集者 | 観戦者 | 画像所有者（他人のcreator-onlyキャラ） |
|---|---|---|---|---|---|
| 作成 | 未決（認証必須） | 未決（認証必須） | 未決（認証必須） | 未決 | 通常の参加者権限に従う（独立した画像所有者権限は付与しない） |
| 公開キャラ閲覧 | 可 | 可 | 可 | 可 | 閲覧権限に従う |
| creator-only閲覧 | 作成者でなければ不可（404） | 可 | 作成者でなければ不可（404） | 不可（404） | 不可（404） |
| 通常編集 | 可 | 可 | 可 | 403 | 不可 |
| creator-onlyへの切り替え | 可（観戦者不可） | 可 | 可（操作後に本人も閲覧不可） | 403 | 不可（通常編集権限なし） |
| 削除 | 可 | 可 | 403 | 403 | 403 |
| 画像追加・立ち絵変更 | 自分所有画像のみ | 自分所有画像のみ | 自分所有画像のみ | 403 | 不可 |
| 自分が設定した画像の参照解除 | 通常権限に従う | 通常権限に従う | 通常権限に従う | 403 | 可（解除のみ） |

owner/creatorが異なる場合のcreator-only閲覧と通常編集の関係、所有者移管後の権限、その他編集者とKP roleの対応、作成権限の正確な範囲は未決。

## 6. revision競合の動作

1. クライアントは取得したrevisionを保持する。
2. PATCHでそのrevisionを送信する。
3. サーバーは更新を原子的に行い、保存済みrevisionと一致しなければ409を返す。
4. 成功時はrevisionを1増やして返す。
5. 競合時にサーバー側で自動マージはしない。クライアントが再取得して差分を判断する。

**提案エラーコード:** `CHARACTER_REVISION_CONFLICT`。

## 7. テスト要件

- 名前だけの作成、および作成後の取得。成功レスポンスが `{ ok: true, data }` であること。
- 一部フィールドのみPATCHし、他フィールドが保持される
- revision一致で更新・revision増加
- 古いrevisionで409、DB内容が変わらない
- 未知PATCHフィールドで400、DB内容が変わらない
- 項目値エラーで422、正しいフィールドパスが返る
- 不正なID・不正なURLエンコードで500にならない
- 不存在と閲覧不可が404で区別されない
- creator-onlyへの切り替え後の一覧・取得制御。作成者以外が切り替えた直後に本人が閲覧不可になること
- creator-only変更が既存盤面キャラと接続中の参加者への配信に反映されること
- creator-onlyへの切り替えで画像所有者情報を必要最小限にとどめること
- DELETE: 盤面利用歴の有無にかかわらず完全削除されること
- ログがあるキャラを削除でき、ログ本文と発言者名が残ること
- 盤面に出ているキャラを削除すると、接続中参加者の盤面からも消えること
- 削除後、使用していた画像ファイルをライブラリから削除できること（キャラ・盤面参照が解除済み）
- 所有者と作成者は削除でき、それ以外の参加者と観戦者は403になること
- 画像所有者による参照解除と、他者による不正操作の拒否
- 能力値の増加分と複数の一時的変更の合算が派生値計算に含まれること
- 一時的変更が独立した一時データとして保管庫へ持ち帰られること
- 職業ポイント3方式の保存と計算
- HP／MP／SANの現在値・最大値の分離と旧データ変換
- 観戦者の書き込み・画像追加・立ち絵変更が403
- creator-onlyへの切り替えは作成者以外の編集者も実行できるが、実行者本人は直後から閲覧不可になること。観戦者は403になること。
- 盤面表示設定「名前と立ち絵／？？？」は作成者のみ切り替え可能で、所有者・KP・その他参加者・観戦者は操作できず、接続中参加者へ即時反映されること。
- hiddenFieldsの許可キー検証、常時表示項目の拒否、データ値保持
- 技能内訳「その他」と任意技能追加・削除の分離
- 武器・装弾数・傷跡・狂気がsnapshotに保持され、別々に差分表示される
- 表示設定でデータ値が削除・秘匿扱いされない

## 8. 未決事項（実装前に確認）

1. 一時的変更の有効期間・適用対象・入力型の詳細（複数変更の合算は決定済み）。
2. HP/MP/SAN最大値の計算式、特にSAN最大値と旧データ変換。
3. PATCH payloadのラッパー、ネストマージ規則、更新可能フィールド一覧、portraitAssetIdの階層、revision欠落時コード、配列新規IDの生成主体。
4. snapshotの完全な型、一時変更の同期分類、盤面での値変更・反映APIを担当する後続タスク番号。
5. revision必須化と既存画像UIの同時リリース／互換期間の具体的手順。
6. 画像参照解除APIのURL・対象指定・複数参照の扱い、および盤面側の写しの更新・再配信。
7. creator-only変更時の警告応答形式、盤面への伝播方法の詳細、画像配信キャッシュ（no-store等）の扱い。
8. 基本項目・財産・魔導書・アーティファクト・傷跡・狂気の厳密なフィールド名・型・null許容。
9. NamedValue / CharacterFreeField / CharacterDisplaySettingsの統合、技能型・currentValueの旧データ互換、専門名の同一性と削除規則。
10. hiddenFieldsのキー一覧と自由項目のキー形式。
11. 武器耐久力・攻撃回数の意味、武器と装弾数の同期分類境界。
12. snapshotに含める能力値一時変更以外の項目、手動修正値・表示設定、同期カテゴリ内のマージ規則と基準snapshotの保持場所。
13. 409エラーコード一覧（既存CHARACTER_UPDATE_CONFLICT、CHARACTER_REVISION_CONFLICT、ASSET_IN_USE等の関係）、同値PATCH時のrevision、部分同期競合。fields配列の厳密な型・コードも未決。
14. owner/creator/その他編集者/KPの権限判定順序、所有者移管後の閲覧・編集・削除権限、作成時のowner・creator・isDraft既定値、観戦者の作成可否。
15. 既存CharacterSurvivalStatus enumとの対応とstatusからsurvivalStatusへの移行。
16. 配列フィールドエラーのitemId要件・path表記・エラーコード命名。
17. 盤面表示設定（secretPresentation）の保存・更新API。決定済み要件は§4.7および後続タスクで扱う：いつでも切替可能、作成者のみ操作可能、接続中参加者へ即時反映。

## 9. 作業上の制約

- このPRは契約文書のみ。Worker、型定義、DB migration、UI、テストコードは変更しない。
- `TASKS.md` は変更しない。
- PR #15〜17は独立しており、この作業でマージしない。
- 契約レビュー完了後に、型・API・DB変更を別タスクとして実装する。

---

## 10. 第3回レビュー反映・確定契約（2026-12-13）

本節は第1〜9節のレビュー用記述を更新する。**本節と第1〜9節に矛盾がある場合、本節を優先する。** 本PRの範囲は契約文書のみであり、実装・TASKS.md変更は行わない。

### 10.1 レビュー反映の基本方針

ClaudeのF-1〜F-17は、F-13の権限提案の一部と、既に決定済みの傷跡・狂気形式、画像キャッシュ、履歴削除に関する未決扱いを除き、現行コード・SPECとの不整合として採用する。ぼんの独立検証で裏付けられた指摘を以下の契約に反映する。

### 10.2 能力値・一時変更・派生値（F-3、F-5）

一時変更は能力値ごとの配列で保持する。期限・自動失効は設けず、作成後も自由に編集・削除できる。対象能力値は配列を所有するAbilityKey自身であり、別能力値を指定するtargetフィールドは持たない。

```ts
type AbilityKey = "str" | "con" | "pow" | "dex" | "app" | "siz" | "int" | "edu";
interface TemporaryAbilityChange {
  id: string;
  label: string;
  amount: number;
}
interface AbilityValue {
  base: number | null;
  increase: number; // 恒久増加分
  temporaryChanges: TemporaryAbilityChange[];
}
type AbilityScores = Record<AbilityKey, AbilityValue>;
```

有効能力値は `base + increase + sum(temporaryChanges.amount)` とする。baseがnullの場合は未入力として扱い、派生値計算に0として投入しない（必要入力不足として派生値を未算出にする）。

派生値は次のとおり再計算する。
- Idea = INT有効値 × 5
- Luck = POW有効値 × 5
- Knowledge = EDU有効値 × 5
- HP max = floor((CON有効値 + SIZ有効値) / 2)
- MP max = POW有効値
- Damage Bonus = STR有効値 + SIZ有効値によるCoC6標準表
- SAN max = 99 - Cthulhu Mythos技能のcurrentValue

自動計算値と手動修正値は別々に保持する。手動修正値がある場合、表示・ゲーム上の有効値は手動修正値を優先するが、自動計算値も常に更新して保持する。手動修正値を解除すれば最新の自動計算値へ戻る。HP/MP/SANのcurrentはプレイ中の現在値であり、maxの自動計算・手動修正とは独立する。currentがmaxを超えた場合に自動切り下げはしない。

一時変更は派生値の計算に含める。一方、職業ポイントの計算および技能初期値には含めない。恒久増加分は能力値の有効値として職業ポイント・技能初期値の計算に含める。

### 10.3 SAN最大値と神話技能の識別（F-4）

技能には安定した `key` を持たせる。CoC6標準技能「クトゥルフ神話」は `cthulhuMythos` を固定キーとし、表示名変更ではキーを変更しない。SAN maxは `99 - currentValue`。該当技能が存在しない場合は0として扱い、SAN maxは99とする。標準技能の削除は許可せず、名称変更は表示名だけに適用する。

### 10.4 技能の完全型と計算（F-1、F-14）

```ts
type SkillCategory = "combat" | "exploration" | "action" | "social" | "knowledge";
interface Skill {
  id: string;
  key: string | null; // 標準技能は固定キー、自由追加技能はnull
  name: string;
  category: SkillCategory;
  specialty: string | null;
  baseValue: number;
  occupationPoints: number;
  interestPoints: number;
  growthPoints: number;
  otherPoints: number;
  growthChecked: boolean;
  isCustom: boolean;
}
```

`currentValue` は保存せず、`baseValue + occupationPoints + interestPoints + growthPoints + otherPoints` から導出する。旧データにcurrentValueがあれば移行時の照合にのみ使用し、内訳合計を正とする。新規項目のidはサーバーが生成する。技能配列のPATCHは配列全体置換とし、要素の追加・削除は置換配列で表現する。

### 10.5 LibraryCharacterData・追加項目の完全形（F-1）

```ts
interface CharacterFreeField { id: string; label: string; value: string; }
interface CharacterDisplaySettings { hiddenFields: string[]; }
interface DerivedNumber { automatic: number | null; manualOverride: number | null; }
interface DerivedResource { current: number; max: DerivedNumber; }
interface CoC6Derived {
  hp: DerivedResource; mp: DerivedResource; san: DerivedResource;
  idea: DerivedNumber; luck: DerivedNumber; knowledge: DerivedNumber;
  damageBonus: { automatic: string; manualOverride: string | null };
}
interface Weapon {
  id: string; name: string; skill: string; damage: string; range: string;
  attacksPerRound: string; durability: { current: number | null; max: number | null };
  ammunition: { current: number | null; max: number | null };
  malfunctionNumber: string; memo: string;
}
interface RealEstate { id: string; name: string; value: string; memo: string; }
interface MythosItem { id: string; name: string; type: "spellbook" | "artifact"; memo: string; }
interface ScarRecord { id: string; description: string; createdAt: string | null; memo: string; }
interface InsanityRecord { id: string; type: string; description: string; startedAt: string | null; endedAt: string | null; memo: string; }
interface LibraryCharacterData {
  furigana: string; occupation: string; age: number | null; gender: string;
  height: string; weight: string; origin: string; hairColor: string;
  eyeColor: string; skinColor: string; birthday: string | null; personality: string;
  abilities: AbilityScores; derived: CoC6Derived; skills: Skill[];
  inventory: InventoryItem[]; weapons: Weapon[];
  cash: string; realEstate: RealEstate[];
  appearance: string; familyAndFriends: string; backstory: string;
  spells: string; mythosKnowledge: string; mythosItems: MythosItem[];
  scars: ScarRecord[]; insanityRecords: InsanityRecord[];
  freeFields: CharacterFreeField[];
  displaySettings: CharacterDisplaySettings;
  memo: string; portraitAssetId: string | null;
}
```

`scars` と `insanityRecords` は別々のレコード配列であり、文字列へ統合しない。武器の技能・ダメージ・射程・攻撃回数・耐久力・装弾数・故障ナンバー・メモを一つのWeapon要素として保持する。武器と所持品は `inventory` 同期分類に含め、傷跡・狂気は `status` に含める。不動産・魔導書・アーティファクト・自由項目はキャラ庫正本の情報であり、1-1では盤面からの反映対象にしない。

`hiddenFields` は固定フィールドキーのみを受け付ける。自由項目は安定IDを持ち、固定フィールドのhiddenFieldsには含めない。常時表示項目の非表示指定は422で拒否する。

### 10.6 盤面snapshotと1-1の境界（F-1、F-6、F-10）

```ts
interface BoardCharacterSnapshot {
  abilities: AbilityScores;
  derived: CoC6Derived;
  skills: Skill[];
  inventory: InventoryItem[];
  weapons: Weapon[];
  scars: ScarRecord[];
  insanityRecords: InsanityRecord[];
  status: CharacterStatus;
}
```

snapshotには能力値（基本値・恒久増加分・一時変更）、派生値、技能、所持品、武器、傷跡、狂気、生存状態を含める。キャラ庫から盤面へ連れてきた時点のデータをsnapshotとして保存する。1-1はこの型とsnapshotの生成・保存までを定義する。盤面上での編集操作・イベント・持ち帰り処理は1-1に含めない。

盤面編集操作は新設タスク **2-5「盤面キャラクターの値・表示操作」** とする。キャラ庫と盤面の差分プレビューおよび手動反映は既存の2-2を担当とする。2-5は2-1の盤面キャラクター作成に依存し、2-2の反映ロジックと契約を共有する。TASKS.md自体は本PRでは変更しない。

### 10.7 PATCH契約（F-2）

`PATCH /api/characters/:id` のbodyは次の形に固定する。

```ts
interface PatchCharacterRequest {
  revision: number;
  patch: Partial<Pick<LibraryCharacter,
    "name" | "status" | "tags" | "visibility" | "isDraft">> & {
      data?: Partial<LibraryCharacterData>;
    };
}
```

- revisionは必須。欠落・非整数・負数は400 `INVALID_INPUT`。
- patchは必須の非空object。未知フィールドは400 `UNKNOWN_FIELD`。
- data内の通常オブジェクトはフィールド単位でmergeする。配列（skills、inventory、weapons、realEstate、mythosItems、scars、insanityRecords、freeFields）は配列単位で置換する。
- id、ownerPlayerId、creatorPlayerId、revision、createdAt、updatedAt、lastUsedAtはサーバー管理であり更新不可。
- portraitAssetIdは `patch.data.portraitAssetId`。画像の所有権・存在確認を行う。
- revision不一致は409 `CHARACTER_REVISION_CONFLICT`。成功時だけrevisionを1増やす。
- 配列要素の新規idはクライアントが生成し、同一PATCH内・保存済み配列内で重複を拒否する。
- 0-5の旧画像UIは `{ portraitAssetId }`・revisionなしである。1-1 APIへの切替と同じ変更単位でUIを更新する。旧形式を黙って受理する互換期間は設けない。移行中のUIが残る場合は旧専用エンドポイントを維持し、新PATCHへ段階移行する。

### 10.8 role・権限（F-7、F-13、観戦者の見落とし）

権限は認証済みセッションの `roomId` と `role` で判定する。roleは部屋単位であり、プレイヤーの恒久属性として扱わない。観戦者招待機能の実装前であっても、APIは将来の `spectator` roleを拒否できるようにする。観戦roleのセッションではキャラ庫を含む全書き込みを403で拒否し、読み取りのみ許可する。

- creator-onlyキャラクターは作成者のみ閲覧・編集できる。ownerがcreatorと異なる場合も同じ。
- ownerは作成者でなくても削除できる。creatorも削除できる。
- ownerでないcreator-onlyキャラクターについて、ownerには内容を閲覧・編集させない。削除だけ許可する。
- KP roleは観戦者と同一視しない。KPであることだけではキャラクターの閲覧・編集・表示切替権限を付与しない。
- 観戦者によるキャラクター作成は403 `FORBIDDEN`。
- 盤面のsecretPresentation切替はBoardCharacterのcreatorPlayerIdと実行者を照合し、作成者本人だけに許可する。upsertイベントでsecretPresentationを更新させない。専用操作を2-5で設ける。

### 10.9 盤面表示・ログ（F-7、F-8）

盤面にキャラクターを初めて追加したときのsecretPresentationは `name-and-portrait`（名前と立ち絵）とする。以後の切替は作成者のみ可能。所有者、KP、その他参加者、観戦者は切替不可。表示切替はキャラクターのsnapshotやHP等を上書きせず、専用操作として即時配信する。

ログには投稿時点の発言者表示名をサーバー側で確定して保存する。匿名表示（`anonymous`／「？？？」）の投稿は、作成者を含む全閲覧者に「？？？」を表示し、後から本名へ復元しない。ログのactorPlayerId等の内部識別子を画面表示名として使わない。匿名イベントのactorPlayerIdが残ることは内部監査情報として許容するが、表示・公開payloadから本人を推定できる形で漏らさない。

### 10.10 creator-only伝播・画像参照解除・キャッシュ（F-9、F-11、F-12）

creator-onlyへの変更はLibraryCharacterの正本だけでなく、関連するBoardCharacterの `libraryVisibility` へ同一トランザクションで反映し、room revisionを増加させた後に参加者へ再配信する。既存snapshotの古いvisibilityを公開判定に使わない。名前と立ち絵の表示を選んだcreator-onlyキャラクターは、SPEC 3.9どおり盤面で名前・立ち絵のみを表示できる。anonymousは立ち絵を配信せず「？？？」とする。

画像参照解除は画像所有者が自分の画像について行える専用操作とする。キャラ庫側portraitAssetIdと盤面側portraitAssetIdの双方を解除し、盤面revision更新・再配信を行う。解除対象キャラクターの内容や存在を画像所有者へ漏らさない。画像本体は削除しない。

画像配信のCache-Controlは `private, no-store` とする。非公開化・匿名化・参照解除・削除後に、ブラウザキャッシュから古い画像が再表示されることを防ぐ。

キャラクター削除は原子的に行う。ログのboardCharacterId参照を先にNULL化し、盤面キャラクターとキャラ庫キャラクターを削除し、関連room revisionを更新する。全処理が成功した場合のみリアルタイム配信する。ログ本文と投稿時点のspeakerDisplayNameは保持する。

### 10.11 エラー契約（F-16）

```ts
interface ApiFieldError {
  path: string;
  code: string;
  message: string;
  itemId?: string;
}
interface ApiError {
  code: string;
  message: string;
  fields?: ApiFieldError[];
}
```

- 400: `INVALID_INPUT`、`UNKNOWN_FIELD`。fieldsを必要に応じて含める。
- 401: `UNAUTHENTICATED`。
- 403: `FORBIDDEN`。
- 404: `CHARACTER_NOT_FOUND`、`ASSET_NOT_FOUND`。閲覧不可と不存在は区別しない。
- 409: `CHARACTER_REVISION_CONFLICT`、`CHARACTER_UPDATE_CONFLICT`、`ASSET_IN_USE`、`ASSET_NOT_FOUND`（更新時の参照競合）。
- 422: `VALIDATION_ERROR`、`IMAGE_DIMENSIONS_INVALID`。
- 503: `ASSET_STORAGE_CLEANUP_PENDING`。

fields.pathはドット区切り。配列要素の問題はitemIdを含め、配列indexだけに依存しない。既存の`CHARACTER_UPDATE_CONFLICT`は0-5の旧画像更新競合に残し、新PATCHのrevision不一致には`CHARACTER_REVISION_CONFLICT`を用いる。

### 10.12 旧データと初期値（F-15）

キャラクター作成時は全フィールドを正規形の既定値で初期化する。文字列は空文字、nullable数値・日付はnull、配列は空配列、数値の恒久増加分は0、手動修正値はnullとする。HP/MP/SANのcurrentは0で開始し、maxは入力済み能力値から自動計算する。能力値が不足して自動計算できない場合はautomaticをnullとする。既存データはAPI境界で正規形へ変換し、欠落配列を空配列、欠落文字列を空文字、旧scars/insanityRecordsの文字列を単一レコードへ変換する。実データの有無に依存して変換を省略しない。

### 10.13 その他の確定事項（F-17）

- 生存状態の型名は現行共有型どおり `CharacterStatus` とし、`CharacterSurvivalStatus` は導入しない。
- PATCHを含む更新APIではrevisionを必須とする。
- TASKS.mdの担当表は本PRでは変更しない。タスク分担の修正は別途ぼんと確認する。
- 変更履歴の削除済みキャラクター記録の扱いは、最新決定に従いキャラクター削除時に当該キャラクターの履歴も削除する。ログは別扱いで保持する。
- F-10の盤面操作・反映範囲は10.6のとおり分離する。
- F-17の能力値尺度例はCoC6標準尺度を前提にし、上限・下限を契約で新設しない。入力値の整数検証のみを行う。

### 10.14 実装開始条件

本契約のレビュー後に実装へ進む。1-1の実装範囲はLibraryCharacterの完全型、CRUD/PATCH、削除・画像参照解除、creator-only権限と伝播、BoardCharacter snapshotの型・生成・保存、および統合テストである。盤面上の値編集・secretPresentation操作は2-5、手動反映は2-2で実装する。
