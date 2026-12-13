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

### 2.2 能力値と派生値

- 能力値の増加分は派生値計算に含める。例：STR基本値50＋増加分10＝計算用STR60。
- 一時的な数値変更は任意の欄を作成して入力できる。
- 一時的変更はセッション終了後も保管庫へ持ち帰る。
- 一時的変更は恒久的な増加分へ統合せず、一時的な変更として保持する。
- 派生値は自動計算値と手動修正値を区別する。

**未決:** 一時的変更を派生値計算へ反映する規則の詳細（どの派生値にどう反映するか）。基本値＋恒久増加分を計算用能力値とする点は確定。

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

### 3.1 レスポンス envelope

成功：

```json
{ "ok": true, "data": {} }
```

失敗：

```json
{ "ok": false, "error": { "code": "ERROR_CODE", "message": "説明" } }
```

フィールド単位の検証エラーは、フィールドパスを返す。提案形式：

```json
{
  "ok": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "入力内容を確認してください。",
    "fields": [
      { "path": "data.abilities.str", "code": "OUT_OF_RANGE", "message": "値が範囲外です。" }
    ]
  }
}
```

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

### 3.3 PATCHの未知フィールド

未知フィールドは無視せず400で拒否する。エラーには該当フィールド名を含める。

## 4. データモデル案

以下は意味と境界を示すTypeScript風の提案であり、最終的な命名・null許容・数値範囲はレビュー対象。

### 4.1 能力値

```ts
type AbilityKey = "str" | "con" | "pow" | "dex" | "app" | "siz" | "int" | "edu";

interface AbilityValue {
  base: number | null;
  increase: number;
  temporaryChanges: Array<{
    id: string;
    label: string;
    amount: number;
  }>;
}
type AbilityScores = Record<AbilityKey, AbilityValue>;
```

- `base`は基本値。
- `increase`は恒久的な増加分。
- `temporaryChanges`は任意に追加でき、保管庫へ持ち帰る一時変更。
- 計算用の恒久能力値は `base + increase`。
- 一時変更の実効値への反映規則は未決。

### 4.2 自動計算値と手動修正値

提案：

```ts
type DerivedValue =
  | { mode: "auto"; calculated: number | string | null }
  | { mode: "manual"; value: number | string | null; calculated?: number | string | null };
```

派生値（HP／MP／SAN、アイデア／幸運／知識、ダメージボーナス等）について、自動計算結果と手動値を混同しない。既存UI・仕様と整合する具体的な共通表現はレビューで確定する。

### 4.3 技能

```ts
type SkillCategory = "combat" | "exploration" | "action" | "social" | "knowledge";

interface SkillBreakdown {
  initial: number;
  occupation: number;
  interest: number;
  growth: number;
  other: number;
}

interface CharacterSkill {
  id: string;
  name: string;
  category: SkillCategory;
  specialtyName: string | null;
  breakdown: SkillBreakdown;
  growthChecked: boolean;
  currentValue: number;
  isCustom: boolean;
}
```

「その他」は `breakdown.other`。任意技能の追加・削除は技能レコードの追加・削除で表す。カテゴリ名称の表示ラベルは日本語UI側で管理する。

### 4.4 職業ポイント

```ts
type OccupationPointsFormula =
  | { type: "edu20" }
  | { type: "ability10Edu10"; ability: "str" | "con" | "pow" | "dex" | "app" | "siz" | "int" }
  | { type: "manual"; value: number };
```

### 4.5 追加データ群

```ts
interface CharacterWeapon {
  id: string;
  name: string;
  skill: string;
  damage: string;
  range: string;
  attacksPerRound: number | null;
  durability: number | null;
  ammoCapacity: { max: number | null; current: number | null };
  malfunctionNumber: string;
  memo: string;
}

interface NamedValue {
  id: string;
  name: string;
  value: string;
}

interface CharacterFreeField {
  id: string;
  name: string;
  value: string;
}

interface CharacterDisplaySettings {
  hiddenFields: string[];
}
```

基本項目・財産・魔導書・アーティファクトについては、既存データとの互換性を確認したうえで `LibraryCharacterData` に追加する。魔導書・アーティファクトは呪文とは別の配列または項目として保持する。

### 4.6 生存状態と同期分類

```ts
type CharacterSurvivalStatus = "alive" | "dead" | "retired" | "missing";
type SyncCategory = "currentValues" | "skills" | "inventory" | "status";
```

生存状態は `CharacterSurvivalStatus` とし、同期分類の `status` と名前を分ける。

### 4.7 盤面snapshot

`BoardCharacter.snapshot` は、盤面で編集・差分表示・持ち帰りが必要なデータを含む。少なくとも以下を追加対象とする。

- 武器（攻撃回数・耐久力を含む）
- 装弾数の最大・現在
- `scars`
- `insanityRecords`

傷跡と狂気は別プロパティとし、どちらも部分同期分類 `status` に属する。既存の `derived`・`skills`・`inventory` は維持する。snapshot全体の具体的なPick／型構成と武器・所持品の同期境界はレビュー対象。

## 5. エンドポイント契約案

### 5.1 作成

`POST /api/characters`

- 認証必須。
- 最小リクエストは名前のみで作成可能。
- 省略された項目はサーバー側の既定値で初期化する。
- 作成結果は `LibraryCharacter` を返す。
- revisionの初期値は現行モデルに合わせる（現行読み取りモデルはrevisionを持つ）。

例：

```json
{ "name": "探索者" }
```

**未決:** 作成時にownerとcreatorをどの条件で同一／別にするか、isDraftの既定値、作成者以外が作成する経路の有無。

### 5.2 一覧・取得

- `GET /api/characters`
- `GET /api/characters/:id`

現行実装を維持し、creator-onlyキャラクターは作成者以外の一覧に出さず、個別取得は不存在と同じ404にする。

### 5.3 部分更新

`PATCH /api/characters/:id`

- 認証・更新権限必須。
- `revision`を必須とする。
- `revision`以外の指定フィールドだけを更新する。
- 未知フィールドは400。
- revision不一致は409。
- 検証エラーは422とし、フィールドパスを返す。
- 成功時はrevisionを1増やし、更新後の完全な `LibraryCharacter` を返す。
- 省略フィールドは変更しない。nullを許可するフィールドではnullを明示的な更新値として扱う。

例（形の提案）：

```json
{
  "revision": 5,
  "patch": {
    "name": "新しい名前",
    "data": {
      "occupation": "探偵"
    }
  }
}
```

**レビュー要確認:** 既存UIのPATCH payloadとの互換性、`patch`ラッパーを採用するかフラット形式にするか、ネストしたオブジェクトを置換するか再帰的マージするか。部分更新であることとrevision必須は決定事項。

### 5.4 削除

`DELETE /api/characters/:id`

- 認証・削除権限必須。
- 成功時の応答形式・削除時の参照掃除の対象はSPEC 3.9に従う。
- 参照掃除は実装漏れを防ぐため、DBトランザクションまたは整合性を保証する同等の処理で行う。
- 不存在・閲覧不可の扱いは404に統一する案。削除権限とowner／creatorの関係はレビューで照合する。

### 5.5 画像取り外し

画像所有者がキャラクターから画像参照を取り外せる機能は決定済み。API形状は未決。

既存実装には `PATCH /api/characters/:id` の `portraitAssetId: null` がある。一般PATCHへ統合するか、専用操作にするかをレビュー対象とする。画像ファイル自体の削除と、キャラクターからの参照解除を混同しない。

### 5.6 作成者のみ閲覧への切り替え

- `visibility: "creator"` への変更をAPIで受け付ける。
- 以降、作成者以外には一覧・取得でキャラクターを見せず、404で応答する。
- 警告UIは1-4。APIは警告表示のためのフラグや追加応答が必要か、既存UI設計と合わせてレビューする。

## 6. revision競合の動作

1. クライアントは取得したrevisionを保持する。
2. PATCHでそのrevisionを送信する。
3. サーバーは更新を原子的に行い、保存済みrevisionと一致しなければ409を返す。
4. 成功時はrevisionを1増やして返す。
5. 競合時にサーバー側で自動マージはしない。クライアントが再取得して差分を判断する。

**提案エラーコード:** `CHARACTER_REVISION_CONFLICT`。

## 7. テスト要件

- 名前だけの作成、および作成後の取得
- 一部フィールドのみPATCHし、他フィールドが保持される
- revision一致で更新・revision増加
- 古いrevisionで409、DB内容が変わらない
- 未知PATCHフィールドで400、DB内容が変わらない
- 項目値エラーで422、正しいフィールドパスが返る
- 不正なID・不正なURLエンコードで500にならない
- 不存在と閲覧不可が404で区別されない
- creator-onlyへの切り替え後の一覧・取得制御
- DELETEとSPEC 3.9に定める参照掃除
- 画像所有者による参照解除と、他者による不正操作の拒否
- 能力値の増加分が派生値計算に含まれる
- 一時的変更が独立した一時データとして保管庫へ持ち帰られる
- 職業ポイント3方式の保存と計算
- 技能内訳「その他」と任意技能追加・削除の分離
- 武器・装弾数・傷跡・狂気がsnapshotに保持され、別々に差分表示される
- 表示設定でデータ値が削除・秘匿扱いされない

## 8. 未決事項（実装前に確認）

1. 一時的能力値変更を派生値計算へ反映する具体的な規則。
2. 作成APIにおけるowner／creator、isDraft等の既定値と権限。
3. PATCH payloadの形（ラッパー有無）とネストオブジェクトのマージ規則。
4. 削除権限（owner／creator）とSPEC 3.9の参照掃除対象の詳細照合。
5. 画像取り外しAPIの形。既存portrait PATCHとの統合可否。
6. 武器全体と装弾数の部分同期分類の境界、およびカテゴリ内のマージ規則。
7. creator-only切り替え時、UI警告のためにAPIが追加情報を返す必要があるか。
8. 基本項目・財産・魔導書・アーティファクト等の厳密なフィールド名・型・null許容。
9. 自動計算と手動修正の共通データ表現、および計算対象の派生値の範囲。
10. APIエラーの `fields` 形式とエラーコード命名の最終確定。

## 9. 作業上の制約

- このPRは契約文書のみ。Worker、型定義、DB migration、UI、テストコードは変更しない。
- `TASKS.md` は変更しない。
- PR #15〜17は独立しており、この作業でマージしない。
- 契約レビュー完了後に、型・API・DB変更を別タスクとして実装する。
