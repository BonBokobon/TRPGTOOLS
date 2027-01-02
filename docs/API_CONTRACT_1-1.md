# 1-1 Character API Contract（決定稿）

- Status: implementation contract
- Owner: GPT（API・バックエンド）
- UI owner: Claude
- Specification basis: `SPEC.md` 3.6 / 3.9 / 3.10、および2026-12-13の閑承認事項
- PR scope: 本ファイルのみ。実装・`TASKS.md`変更は含まない。
- この文書が1-1の唯一の契約正本である。旧ドラフト節・旧記述との優先順位による読み替えは行わない。

## 1. 目的・範囲

キャラクター保管庫（Library）を正本とし、セッション盤面（Board）へキャラクターを複製して利用するためのデータ型、CRUD、部分更新、権限、画像参照解除、盤面snapshot、同期分類および通知契約を定義する。

### 1.1 1-1に含む

- LibraryCharacterの完全な型、正規化、作成時既定値、旧データ変換
- `POST /api/characters`、一覧・取得、`PATCH /api/characters/:id`、`DELETE /api/characters/:id`
- revision必須の部分更新、競合検出、入力検証
- 画像所有者による画像参照解除API
- 観戦者の書き込み拒否、creator-only閲覧・編集・削除権限
- creator-only変更の盤面への伝播、削除・参照解除の同期通知
- BoardCharacter snapshotの完全型、作成時生成・保存
- 発言者表示名の履歴保存および匿名表示時の識別子非公開
- CRUD、権限、同期、画像、旧データの統合テスト

### 1.2 1-1に含めない

- 盤面上での能力値・技能・所持品等の編集操作と操作イベント（2-5）
- LibraryとBoard間の差分プレビュー、手動反映UI・反映処理（2-2）
- 変更履歴の閲覧・巻き戻し機能（1-6）。ただしキャラクター削除時の履歴削除は本契約に含む
- 画像ライブラリの一覧選択UI、警告UI（UI側タスク）
- 能力値ダイス振り、遭遇した超自然の存在、通過シナリオ、パスワード付きメモ
- 背景・パネル・BGM等、キャラクター立ち絵以外のアセット機能

## 2. 用語と共通規則

- **owner**: キャラクターの所有者。移管機能は1-5。
- **creator**: キャラクターを作成したプレイヤー。作成者のみ閲覧設定の権限主体。
- **room role**: セッション内のKP / PL / spectator。プレイヤーに恒久的に付与する属性ではない。
- **Library正本**: `library_characters` のキャラクターデータ。
- **Board snapshot**: 盤面へ投入した時点のLibraryデータの複製。
- **revision**: 対象リソースの単調増加整数。更新が成功した場合にのみ1増加する。
- 成功応答は既存の `ApiResponse<T>` envelope `{ ok: true, data: T }` を維持する。必要な操作に限り `meta` を追加できる。
- `meta.visibilityUpdate` の型は ` { visibility: "creator"; warning?: "FOREIGN_ASSET_WILL_BE_HIDDEN" }` とする。警告は他人所有画像が設定された状態でcreator-onlyへ切り替える場合に、切替者全員へ返す。
- エラー応答は `{ ok: false, error: ApiError }` とする。
- PATCHの通常応答dataは従来どおりLibraryCharacter。creator-only切替では、切替者がcreator本人ならLibraryCharacterを返し、それ以外は秘匿のため `data: { id, visibility }` の最小形を返す。いずれの場合も `meta.visibilityUpdate` に切替結果と必要な警告情報を載せる。
- 既存APIのレスポンスenvelopeを外す一括変更は行わない。
- パスIDの構文不正・不正なURLエンコードは400、形式が正しく存在しないIDは404。キャラクターAPIに限らず `/api/assets/:assetId/content`、`DELETE /api/assets/:assetId`、参照解除APIにも適用する。例外を500として返さない。

## 3. キャラクターデータ型

以下をAPI境界の正規形とする。TypeScript型名・フィールド名はこの契約を正とする。

### 3.1 能力値・一時変更

```ts
type AbilityKey = "str" | "con" | "pow" | "dex" | "app" | "siz" | "int" | "edu";

interface TemporaryAbilityChange {
  id: string;
  label: string;
  amount: number;
}

interface AbilityValue {
  base: number | null;
  increase: number;
  temporaryChanges: TemporaryAbilityChange[];
}

type AbilityScores = Record<AbilityKey, AbilityValue>;
```

有効能力値は `base + increase + sum(temporaryChanges.amount)`。baseがnullの場合は未入力であり、派生値計算は未算出（null）とする。temporaryChangesは能力値ごとの配列で対象能力値を暗黙に決定する。期限・自動失効は設けず、項目は後から編集・削除できる。一時変更はLibraryへ持ち帰り、恒久増加分へ統合しない。

数値フィールドはJSON numberとして有限であり、絶対値は `Number.MAX_SAFE_INTEGER` 以下とする。能力値base/increase、派生値automatic/legacyPendingValue、技能の初期値・職業・興味・成長ポイント、所持品quantity、武器のdurability/ammunition各値、手動職業ポイントは0以上とする。HP・MP・SANのcurrentは未設定のnullまたは -1,000,000,000〜1,000,000,000 の整数とし、負数と最大値超過を許容する。派生値modifierと `temporaryChanges[].amount` は負数を許容し、範囲は `-Number.MAX_SAFE_INTEGER` 以上 `Number.MAX_SAFE_INTEGER` 以下とする。999等のゲーム上の上限は設けない。計算結果が有限値の範囲を超える入力は422とする。

### 3.2 派生値

```ts
interface DerivedNumber {
  automatic: number | null; // サーバー計算専用
  modifier: number; // 利用者が入力する加減値。既定0
  legacyPendingValue: number | null; // 旧manualOverrideの一時保存。サーバー管理・移行専用
}
interface DamageBonus {
  automatic: string; // サーバー計算専用のCoC6標準DB
  modifier: string; // 利用者入力。既定は空文字、最大128文字
  legacyOverride: string | null; // 旧manualOverride。サーバー管理・移行専用
}
interface DerivedResource {
  current: number | null;
  max: DerivedNumber;
}
interface CoC6Derived {
  hp: DerivedResource;
  mp: DerivedResource;
  san: DerivedResource; // max は自動計算専用。modifier は常に0、legacyPendingValueは常にnull
  idea: DerivedNumber;
  luck: DerivedNumber;
  knowledge: DerivedNumber;
  damageBonus: DamageBonus;
}
```

`automatic`、`legacyPendingValue`、`legacyOverride` はサーバー専用フィールドであり、PATCH入力で指定・上書きできない。`modifier` は既定0の利用者入力値で、負数を許容する。サーバーは能力値・技能の変更時に `automatic` を再計算し、有効値を `automatic === null ? null : max(0, automatic + modifier)` とする。修整値の変更後も自動計算値は常に最新値へ更新し、有効値は0未満にしない。Idea/Luck/Knowledgeは修整後の有効値を0〜99に制限する。SAN最大値は修整対象外であり、常に `max(0, 99 - Cthulhu Mythos skill.currentValue)` とする。SANのmodifierは常に0、legacyPendingValueは常にnullで、利用者入力では変更できない。旧SAN manualOverrideは移行時に引き継がず、固定計算値へ正規化する。HP/MP/Idea/Luck/Knowledgeの旧manualOverrideが存在するデータは、自動計算値が得られる場合 `modifier = oldManualOverride - automatic` として有効値を維持する。自動計算値が未算出なら旧値を `legacyPendingValue` に保持し、計算可能になった時点で差分へ変換する。変換前に利用者がmodifierを明示更新した場合は利用者入力を優先し、pending値を解除する。ダメージボーナスは `DamageBonus` とし、`modifier` は既定で空文字の利用者入力、`legacyOverride` は旧 `manualOverride` を保持するサーバー管理フィールドである。旧データの `manualOverride` は `legacyOverride` へ移行し、補正値が空の間は旧値を置き換えとして使う。利用者が `modifier` を明示更新した時点で `legacyOverride` を解除し、以後は自動計算値と補正値を加算する。自動計算値または補正値が `0`・空ならその項を省き、符号のない補正値には `+` を補う。両方が空・`0` の場合は `0` とする。

`modifier` はBCDiceのダイス式に沿った構文のみを保存時に検証する。長さは128文字以下。整数、ダイス（例 `1D6`、`{人数}D6`、`1D{面数}`、`{人数}D{面数}`、`D{面数}`）、四則演算（`+ - * /`）、括弧、除算項末尾の丸め指定（`F`/`C`/`U`/`R`）、変数参照（`{ラベル}`）を許可する。`C` と `U` は切り上げとして扱う。比較演算子・目標値、繰り返し、choice、シークレット接頭辞などは拒否する。変数の存在確認・展開、循環参照検出は盤面で行い、保存時には変数名の存在を検証しない。共有関数 `calculateDamageBonusExpression(automatic, modifier, legacyOverride)` が出力式を組み立てる。

計算式（入力値は有効能力値）：

- Idea automatic = INT × 5; effective = min(99, max(0, automatic + modifier))
- Luck automatic = POW × 5; effective = min(99, max(0, automatic + modifier))
- Knowledge automatic = min(EDU × 5, 99); effective = min(99, max(0, automatic + modifier))
- HP max = max(0, ceil((CON + SIZ) / 2) + modifier)
- MP max = max(0, POW + modifier)
- SAN max = max(0, 99 - Cthulhu Mythos skill.currentValue)（修整値なし・固定）
- Damage Bonus = STR + SIZによるCoC6標準表

| STR + SIZ | DB |
|---:|---:|
| 2–12 | -1D6 |
| 13–16 | -1D4 |
| 17–24 | 0 |
| 25–32 | +1D4 |
| 33–40 | +1D6 |
| 41–56 | +2D6 |
| 57–72 | +3D6 |
| 73–88 | +4D6 |

89以上は16ごとに1D6を加算する（89–104：+5D6、105–120：+6D6、以後同様）。88を超える値にも上限を設けない。2未満は標準表の範囲外として入力エラーとする。HP/MP/SANのcurrentはプレイ値であり、max変更時に自動切り下げしない。

**初期値規則**：currentはnumber|null。新規作成時および必要能力値が未入力の間はnullとする。HP currentはCONとSIZが揃ってmaxが初めて計算可能になった時点でmaxに初期化する。MP currentはPOW入力時点でPOWに初期化する。SAN currentはPOW入力時点でPOW×5に初期化し、SAN max（99−クトゥルフ神話技能値）を超える場合はSAN maxとする。currentが一度numberとして保存された後は、能力値やmaxの再計算で自動変更しない。プレイ中に0となったcurrentは0として保持し、nullに戻さない。

一時変更は派生値に含めるが、職業ポイント計算・技能初期値には含めない。恒久増加分は職業ポイント・技能初期値に含める。

### 3.3 技能

```ts
type SkillCategory = "combat" | "exploration" | "action" | "social" | "knowledge";
interface Skill {
  id: string;
  key: string | null;
  name: string;
  category: SkillCategory;
  specialty: string | null;
  baseValue: number;
  baseValueAdjustment: number; // default 0; signed integer
  occupationPoints: number;
  interestPoints: number;
  growthPoints: number;
  otherPoints: number;
  growthChecked: boolean;
  isCustom: boolean;
}
```

`currentValue` は保存せず、`max(0, max(0, baseValue + baseValueAdjustment) + occupationPoints + interestPoints + growthPoints + otherPoints)` で導出する。`baseValueAdjustment` は符号付き整数（Number.isSafeInteger）で既定値0とし、標準技能のカタログ初期値自体は変更しない。補正後の基礎値は0未満にしない。`occupationPoints`、`interestPoints`、`growthPoints` は0以上の整数とする。`otherPoints` は −Number.MAX_SAFE_INTEGER〜Number.MAX_SAFE_INTEGER の符号付き整数とする。合計が負になる場合も内訳はそのまま保存し、技能値は0とする。技能idはクライアント生成とし、サーバーがUUID形式・配列内重複を検証する。

#### 3.3.1 CoC第6版標準技能カタログ

標準技能カタログはDOM非依存の `src/shared/skills.ts` に置き、WorkerとUIが同一の定義・計算関数を使う。カタログは以下の5分類とし、分類名・技能の配置はCoC第6版シートの分類に合わせる。分類順は戦闘、探索、行動、交渉、知識とする。

| category | 表示名 | 標準技能 |
|---|---|---|
| combat | 戦闘技能 | 回避（`dodge`、DEX×2）、キック（`kick`、25）、組み付き（`grapple`、25）、こぶし（パンチ）（`fighting`、50）、頭突き（`headbutt`、10）、投擲（`throw`、25）、マーシャルアーツ（`martialArts`、1）、拳銃（`handgun`、20）、サブマシンガン（`submachineGun`、15）、ショットガン（`shotgun`、30）、マシンガン（`machineGun`、15）、ライフル（`rifle`、25） |
| exploration | 探索技能 | 応急手当（`firstAid`、30）、鍵開け（`locksmith`、1）、隠す（`conceal`、15）、隠れる（`hide`、10）、聞き耳（`listen`、25）、忍び歩き（`stealth`、10）、写真術（`photography`、10）、精神分析（`psychoanalysis`、1）、追跡（`track`、10）、登攀（`climb`、40）、図書館（`libraryUse`、25）、目星（`spotHidden`、25） |
| action | 行動技能 | 運転（`driveAuto`、20）、機械修理（`mechanicalRepair`、20）、重機械操作（`operateHeavyMachinery`、1）、乗馬（`ride`、5）、水泳（`swim`、25）、製作（`craft`、5）、操縦（`pilot`、1）、跳躍（`jump`、25）、電気修理（`electricalRepair`、10）、ナビゲート（`navigate`、10）、変装（`disguise`、1） |
| social | 交渉技能 | 言いくるめ（`fastTalk`、5）、信用（`creditRating`、15）、説得（`persuade`、15）、値切り（`bargain`、5）、母国語（`nativeLanguage`、EDU×5）、他の言語（`otherLanguage`、1） |
| knowledge | 知識技能 | 医学（`medicine`、5）、オカルト（`occult`、5）、化学（`chemistry`、1）、クトゥルフ神話（`cthulhuMythos`、0）、芸術（`art`、5）、経理（`accounting`、10）、考古学（`archaeology`、1）、コンピューター（`computer`、1）、心理学（`psychology`、5）、人類学（`anthropology`、1）、生物学（`biology`、1）、地質学（`geology`、1）、電子工学（`electronics`、1）、天文学（`astronomy`、1）、博物学（`naturalHistory`、10）、物理学（`physics`、1）、法律（`law`、5）、薬学（`pharmacy`、1）、歴史（`history`、20） |

上表の括弧内数値は標準初期値である。回避は恒久DEX×2、母国語は恒久EDU×5で算出し、一時変更は含めない。必要能力値が未入力の場合の保存値は0とし、能力値が入力・変更された保存時にサーバーが再計算する。既存データの回避・母国語も同じ規則で正規化する。標準技能は合計60件である。

標準技能の表示名・category・baseValueはカタログを正本とする。標準技能（`key !== null` かつ `isCustom === false`）について、クライアントから送られたname/category/baseValueがカタログと異なる場合、サーバーはクライアント値を採用せずカタログ値へ正規化する。`baseValueAdjustment` は利用者が編集できる符号付き整数であり、標準技能のカタログ初期値を変更せずに個別の初期値差を表現する。標準表示名の変更でkeyを変更しない。Fightingのkeyは `fighting`、標準表示名は「こぶし（パンチ）」とする。

#### 3.3.2 標準技能と自由追加技能の識別

- 標準技能は `key` がカタログに存在する文字列、`isCustom: false` の組み合わせに限る。
- 自由追加技能は `key: null`、`isCustom: true` の組み合わせに限る。
- `key: null, isCustom: false` および `key !== null, isCustom: true` は422 `INVALID_SKILL_IDENTITY`。
- 標準技能の複数専門分野は、2件目以降も同じ標準keyを保持する。`key: null` へ変換してはならない。
- 標準技能の専門分野を許すkeyは `driveAuto`、`craft`、`pilot`、`otherLanguage`、`art` とする。それ以外の標準技能にspecialtyが指定された場合は422 `INVALID_SKILL_SPECIALTY`。クトゥルフ神話技能と母国語は常にspecialty=null。母国語の言語名は `LibraryCharacterData.nativeLanguageName` で保持し、技能の識別キー・specialtyには含めない。母国語技能はキャラクターごとに1行のみとする。
- `specialty` はUnicode NFKC正規化と前後空白除去を行う。正規化後の空文字はnullとして保存する。表示値も正規化後の値とする。
- 標準技能の一意性は `(key, normalized specialty)` で判定する。同一keyでspecialtyが異なる行は複数保存できる。同一組の重複は422 `DUPLICATE_SKILL_KEY`。
- 自由追加技能の一意性は `(normalized name, normalized specialty)` で判定する。nameもUnicode NFKC正規化・前後空白除去を行い、空文字は不可。同一組の重複は422 `DUPLICATE_CUSTOM_SKILL`。
- `cthulhuMythos` は専門分野なしの単一行とし、一度保存された行はPATCHで削除できない。行が未保存の場合SAN max計算上の技能値は0とする。

#### 3.3.3 標準技能の永続化

保存判定は「技能ポイントが0か」ではなく「その行に保持すべき情報があるか」で行う。

- 標準技能で、baseValueAdjustment=0、occupationPoints / interestPoints / growthPoints / otherPoints がすべて0、growthChecked=false、specialty=nullの場合は永続化しない。画面表示時は標準カタログから行を再構成する。
- `nativeLanguageName` はLibraryCharacterDataの独立フィールドであり、母国語技能行の永続化条件・技能複合キー・ポイント計算には含めない。母国語技能行が未保存でも言語名は保持され、画面ではカタログ行に言語名を付して表示する。
- baseValueAdjustmentが0以外、上記4内訳のいずれかが0以外、growthChecked=true、またはspecialtyがnull以外の場合は、合計ポイントが0でも永続化する。
- 自由追加技能は、ポイントがすべて0でも明示的に作成された行として永続化する。
- `cthulhuMythos` は未保存なら、他の標準技能と同じく意味のある入力がある場合にのみ新規保存する。一度保存された行は、内訳がすべて0かつgrowthChecked=falseとなっても保持し、通常PATCHで削除しない。
- 戸鈴テンプレートの固定技能行は、固定値を保持するため永続化する。
- PATCHのskillsは配列全体置換である。サーバーは受信配列を検証・正規化した後、上記規則に従って不要な標準ゼロ行のみ除外する。既存クトゥルフ神話技能の欠落は削除要求として扱い、422 `CTHULHU_MYTHOS_SKILL_REQUIRED`。ポイント0でもgrowthChecked・specialty等の意味ある情報を除去してはならない。

#### 3.3.4 共有計算関数

`src/shared/skills.ts` は少なくとも次のDOM非依存関数を提供する。WorkerとUIは同じ関数を使う。

- `standardSkillBaseValue(definition, abilities)`
- `effectiveSkillBaseValue(skill)`
- `skillCurrentValue(skill)`
- `occupationPointsTotal(data)`
- `interestPointsTotal(data)`
- `skillPointsRemaining(data)`
- `normalizeSkills(data)`
- `normalizeSkillName(name, specialty)`

職業ポイントは `occupationPointsFormula` から算出し、興味ポイントは恒久INT×10とする。職業・興味ポイント算出に一時変更は含めない。技能初期値の計算も恒久能力値を使う。

### 3.4 職業ポイント

```ts
type OccupationPointsFormula =
  | { type: "edu20" }
  | { type: "ability10Edu10"; ability: "str" | "con" | "pow" | "dex" | "app" | "siz" | "int" }
  | { type: "manual"; value: number };
```

作成時の既定値は `{ type: "edu20" }`（EDU×20）とする。名前だけの最小payloadでも職業ポイント方式はこの値で初期化する。PATCHで方式を変更する場合はoccupationPointsFormula全体を置換し、部分mergeしない。

方式はEDU×20、選択能力値×10+EDU×10、手動入力の3種。`occupationPointsFormula` をLibraryCharacterDataに保存し、方式2では選択能力値も保存する。恒久増加分を計算に含め、一時変更は含めない。

### 3.5 追加データ型

```ts
interface InventoryItem { id: string; name: string; quantity: number; memo: string; }
interface Weapon {
  id: string; name: string; skill: string; damage: string; range: string;
  attacksPerRound: string;
  durability: { current: number | null; max: number | null };
  ammunition: { current: number | null; max: number | null };
  malfunctionNumber: string; memo: string;
}
interface RealEstate { id: string; name: string; address: string; memo: string; }
interface Spell { id: string; name: string; rulebookPage: string; cost: string; range: string; rounds: string; effect: string; }
interface MythosEncounter { id: string; scenario: string; creature: string; }
interface MythosItem { id: string; name: string; type: "spellbook" | "artifact"; memo: string; }
interface ScarRecord { id: string; description: string; createdAt: string | null; memo: string; }
interface InsanityRecord {
  id: string; type: string; description: string;
  startedAt: string | null; endedAt: string | null; memo: string;
}
interface CharacterFreeField { id: string; label: string; value: string; }
type CharacterFieldKey =
  | "furigana" | "occupation" | "age" | "gender" | "height" | "weight"
  | "origin" | "hairColor" | "eyeColor" | "skinColor" | "birthday" | "personality"
  | "abilities" | "derived" | "skills" | "inventory" | "weapons"
  | "assets" | "income" | "cash" | "realEstate" | "appearance"
  | "familyAndFriends" | "backstory" | "spells" | "mythosEncounters"
  | "mythosItems" | "scars" | "insanityRecords" | "memo";
interface CharacterDisplaySettings {
  hiddenFields: CharacterFieldKey[];
  hiddenFreeFieldIds: string[];
}
```

`assets` は従来の資産・資産状況の自由記述文字列として保持する。`income` は収入の自由記述文字列として保持する。`cash` は手持ち現金、`realEstate` は不動産の構造化配列であり、assets/incomeをcash/realEstateへ統合・置換しない。4項目はそれぞれ独立して保持する。

`realEstate[].address` は1行テキストとし、CR/LF・Unicode行区切りを含めない。`scars` と `insanityRecords` は独立した構造化レコード配列。文字列に統合しない。`freeFields` はキャラクターごとに複数保持できる自由項目であり、安定IDで識別する。固定項目の表示切替はhiddenFields、自由項目の表示切替はhiddenFreeFieldIdsで指定する。いずれも値を削除せず、閲覧権限のある閲覧者に同じ表示設定を適用する。常時表示項目（name、portrait、occupation、status、abilities、derived、skills）の非表示指定は422。

### 3.6 LibraryCharacter完全型

```ts
type CharacterStatus = "alive" | "dead" | "retired" | "missing";
interface LibraryCharacterData {
  furigana: string; occupation: string; age: number | null; gender: string;
  height: string; weight: string; origin: string; hairColor: string;
  eyeColor: string; skinColor: string; birthday: string | null; personality: string;
  abilities: AbilityScores; derived: CoC6Derived; skills: Skill[];
  nativeLanguageName: string; // 母国語の表示用言語名。技能specialtyとは独立
  occupationPointsFormula: OccupationPointsFormula;
  inventory: InventoryItem[]; weapons: Weapon[];
  assets: string; income: string; cash: string; realEstate: RealEstate[];
  appearance: string; familyAndFriends: string; backstory: string;
  spells: Spell[]; mythosEncounters: MythosEncounter[]; mythosItems: MythosItem[];
  scars: ScarRecord[]; insanityRecords: InsanityRecord[];
  freeFields: CharacterFreeField[];
  displaySettings: CharacterDisplaySettings;
  memo: string; portraitAssetId: string | null; imageColor: string | null;
}
type CharacterTemplate =
  | { type: "general" }
  | { type: "tosuzu"; grade: 1 | 2 | 3 | null; class: "A" | "B" | "C" | "D" | "E" | null };

interface LibraryCharacter {
  id: string; ownerPlayerId: string; creatorPlayerId: string;
  name: string; status: CharacterStatus; tags: string[];
  template: CharacterTemplate;
  visibility: "everyone" | "spoiler" | "creator";
  isDraft: boolean; data: LibraryCharacterData;
  revision: number; createdAt: string; updatedAt: string; lastUsedAt: string | null;
}
```

`nativeLanguageName` は母国語技能の表示用言語名で、探索者ごとに編集できる文字列とする。前後空白をtrimし、1〜64文字とする。新規作成時の既定値は `日本語`。母国語技能の表示は `母国語（${nativeLanguageName}）` とし、言語名の変更は技能値・技能識別・ポイント計算・成長チェックに影響しない。PATCHで変更でき、BoardCharacterSnapshotにも投入時点の値を複製する。旧データに `nativeLanguageName` がない場合は `日本語` を補完する。旧nativeLanguage技能のspecialtyに非空文字列がある場合は、その値をnativeLanguageNameへ移し、specialtyをnullに正規化する。

`imageColor` は任意のキャラクターイメージカラーで、正規形は `string | null`。入力は `#` と6桁の16進数からなる `#RRGGBB` のみを受け付け、大文字・小文字を許容するが、サーバーは大文字に正規化して保存する。欠落・既存データで未設定の場合は `null`、明示的な `null` は解除を意味する。形式不正は400 `INVALID_INPUT`。`imageColor` は表示属性であり、`CharacterFieldKey` / `displaySettings.hiddenFields` の対象に含めない。

`name` はPOST / PATCH共通で、前後空白をtrimした保存値を1〜120書記素（grapheme cluster）とする。絵文字・結合文字・ZWJシーケンスは書記素単位で数え、空白のみは不可。`age` はPOST / PATCH共通で `null` または0〜3000の整数とする。小数、負数、3001以上は422 `VALIDATION_ERROR` とする。旧データ正規化でも同じage範囲を適用し、範囲外・整数でない値はnullへ正規化する。

### 3.6.1 キャラクターテンプレート

`LibraryCharacter.template` は編集可能なtagsとは独立したサーバー管理情報である。既定値は `{ type: "general" }`。戸鈴高等学校探索者は `{ type: "tosuzu", grade, class }` とし、gradeは1〜3、classはA〜E。旧データ移行で学年・クラスを復元できない場合に限りnullを許容する。新規作成APIではgrade/classを必須とする。

戸鈴テンプレートの制約:
- occupationは常に「学生」。サーバーは作成時に設定し、PATCHで別の値が指定された場合は422 `TOSUZU_TEMPLATE_CONSTRAINT`。
- 標準技能 `dodge`（回避）、`hide`（隠れる）、`stealth`（忍び歩き）の `otherPoints` は常に15。作成時に3行を初期化し、PATCHで行が欠落した場合はサーバーが補完する。15以外が指定された場合は422 `TOSUZU_TEMPLATE_CONSTRAINT`。他の内訳は通常どおり編集できる。
- tagsの「戸鈴高校」「学年・クラス」表記は初期タグにすぎず、削除・変更してもtemplateおよび制約は変わらない。戸鈴高校の検索・絞り込みはtemplate.typeを参照する。
- templateは通常PATCHで変更不可。一般探索者への変換機能は本契約の範囲外であり、タグ操作で変換してはならない。
- 戸鈴の能力値ロール式はSIZ/EDU=2d6+3、INT=2d6+6、その他=3d6。いあきゃら取り込み時は範囲外値を警告し、利用者の明示的な確認なしに確定しない。

### 3.7 ID生成・配列規則

配列要素ID、`portraitAssetId`、`displaySettings.hiddenFreeFieldIds`、アセットID、およびLibraryCharacter等のサーバー管理IDは、ハイフン付きUUID形式（`8-4-4-4-12`、version nibbleは1〜8、variant nibbleは8/9/a/b）とする。配列要素IDはクライアントが生成し、その他のサーバー管理IDはサーバーが生成する。サーバーはID形式を検証し、同一リクエスト内および置換対象の保存済み配列内で重複があれば422 `DUPLICATE_ITEM_ID` とする。サーバー生成IDとクライアント生成IDを混在させない。技能は3.3.2で定義した複合キー（標準技能はkey+specialty、自由追加技能はname+specialty）で重複検証する。`/api/characters/:id`、`/api/assets/:assetId/content`、`DELETE /api/assets/:assetId`、`DELETE /api/assets/:assetId/references` のパスIDにも同じUUID形式を適用する。

## 4. 盤面snapshotと同期

### 4.1 snapshot型

```ts
interface BoardCharacterSnapshot {
  abilities: AbilityScores;
  derived: CoC6Derived;
  skills: Skill[];
  nativeLanguageName: string;
  inventory: InventoryItem[];
  weapons: Weapon[];
  scars: ScarRecord[];
  insanityRecords: InsanityRecord[];
  status: CharacterStatus;
}
```

既存WebSocketイベント `board-character:upsert` のpayload拡張と、既存 `room:event` に含める結果は以下とする。

```ts
interface BoardCharacterUpsertPayload {
  // 既存 event.character の項目を維持する
  id: string;
  roomId: string;
  libraryCharacterId: string;
  secretPresentation?: "name-and-portrait" | "anonymous";
  displayNameOverride: string | null;
  // 今回追加するLibrary側の楽観ロックrevision
  revision: number;
}
// room:event の event.character は既存 BoardCharacter を維持し、
// snapshot のみ BoardCharacterSnapshot に拡張する。
// 独立した BoardCharacterUpsertResult は送信しない。
```

`id`、`roomId`、`libraryCharacterId`、`secretPresentation`、`displayNameOverride` は既存 `event.character` の項目として維持し、`displayNameOverride` は必須の `string | null` とする。Library側 `revision` を必須項目として追加する。snapshot、BoardCharacter ID、creatorPlayerId、boardRevisionはサーバーが確定する。

新規投入でsecretPresentationが省略された場合のみ `name-and-portrait` を既定値とする。同じroom内の既存盤面キャラクターへの再投入で省略された場合は現在値を維持する。既存値と異なるsecretPresentationをupsertで指定した場合、creatorを含む全員の要求を拒否し、既存値を変更しない。secretPresentationの変更は2-5の専用操作でのみ行う。

BoardCharacterは既存WebSocketイベント `board-character:upsert` を通じてLibraryCharacterを投入した時点でsnapshotを生成・保存する。成功時は既存 `room:event` の `event.character: BoardCharacter` を返し、既存BoardCharacterの全項目を維持したうえでsnapshot型を `BoardCharacterSnapshot` に拡張する。受信者ごとに `presentCharacter` 相当の秘匿加工を必ず通し、未加工の独立したresultを送信しない。snapshotは投入時点の値を保持し、Libraryの後続更新で無条件に上書きしない。盤面カードの初期表示は名前と立ち絵。投入時にcreatorは初期表示を `name-and-portrait` または `anonymous` から選べる。既定値は新規投入時のみ `name-and-portrait`。

作成者以外による新規投入で `secretPresentation="anonymous"` が指定された場合は拒否し、BoardCharacterを作成しない。作成者以外による、盤面上に存在する既存BoardCharacter（`is_removed=0`）へのupsertでは、snapshotおよび `libraryRevision` を更新できない。要求されたsnapshotまたは `libraryRevision` が既存値と異なる場合は拒否し、既存値を変更しない。作成者本人によるupsertは、他の規則とrevision検証に従って処理する。

`is_removed=1` のBoardCharacter tombstoneも、`secretPresentation` の再投入判定では既存として扱う。省略時は保存済みの値を維持し、異なる値の指定は拒否する。tombstoneの再有効化時はLibraryの現行データからsnapshotと `libraryRevision` を再生成する。この再生成は、盤面上に存在する既存BoardCharacterへの通常upsertに対する「作成者以外はsnapshotを更新できない」規則とは区別する。

### 4.2 SyncCategory全体対応

`SyncCategory = "currentValues" | "skills" | "inventory" | "status"` を維持し、以下の全項目を分類する。

| category | 対象 |
|---|---|
| currentValues | HP/MP/SAN current、HP/MP最大・Idea/Luck/Knowledgeのmodifier（SAN最大は固定値のため対象外） |
| skills | skills配列、成長チェックを含む技能内訳 |
| inventory | inventory、weapons、weapon ammunition current/max、weapon durability current/max |
| status | CharacterStatus、生存状態、一時能力値変更temporaryChanges、scars、insanityRecords |

能力値のbase（基本値）とincrease（恒久増加分）は反映対象外とし、Library正本を維持する。一時能力値変更temporaryChangesのみstatusとして持ち帰る。2-2の大分類選択・差分プレビュー・反映処理はこの分類を用い、表にない項目を暗黙に同期対象へ追加しない。assets、income、cash、realEstate、spells、mythosEncounters、mythosItems、freeFields、displaySettings、portraitAssetId等は本表の手動反映対象外。

### 4.3 snapshot revision・同期revision規則

BoardCharacterは独立したrevisionを持つ。snapshot作成時は初期revisionを1とする。盤面側のデータ更新は、値が実際に変わった場合のみBoardCharacter revisionを1増加させる。同値更新はrevisionを増やさず、イベントも配信しない。room revisionは当該ルーム内の永続状態が実際に変わったトランザクションごとに1増加させる。1トランザクションで複数BoardCharacterが変わってもroom revisionは1回だけ増加させる。競合時は409とし、revisionを変更しない。

2-2の反映は選択されたSyncCategory単位で行う。反映対象カテゴリだけをLibrary正本へ適用し、非選択カテゴリは変更しない。反映成功時はLibrary revisionを1増加させる。複数カテゴリを一括反映する場合も1トランザクションにつき1回だけ増加させる。競合・失敗時は一部反映せず、revisionも変更しない。

### 4.4 盤面表示・匿名化

`secretPresentation` は `"name-and-portrait" | "anonymous"`。盤面投入時にcreatorが初期値を選択できる。以後の変更もcreator本人だけが可能。owner、KP、その他参加者、spectatorは変更できない。upsertでsecretPresentationを更新してはならない。操作API・イベントは2-5で実装するが、1-1の作成payload・保存フィールド・権限条件は本契約に含む。

`secretPresentation="anonymous"` の盤面表示・立ち絵取得はcreator本人に限り全データを表示する。creator以外（KP・PL・観戦者を含む）には「？？？」を表示し、名前・立ち絵・snapshot・Library ID等を配信しない。匿名イベントおよびログ応答では、creator以外への配信payloadから `playerId`、`actorPlayerId` 等の操作者識別子を除外する。内部DBに監査用識別子を保存することは許容するが、公開・参加者向けpayloadへ含めない。ログの発言者名はcreatorの画面でも「？？？」のままとし、投稿時点の `speaker_display_name="？？？"` / `is_anonymous=true` を保存して受信者ごとに再計算しない。

### 4.5 発言者名の履歴保存

ログテーブルに `speaker_display_name` と `is_anonymous` 列を追加する。投稿時点で盤面キャラクターの `secretPresentation` を確認し、`anonymous` ならvisibility・creatorかどうか・displayNameOverrideに関係なく `is_anonymous=true` / `speaker_display_name="？？？"` を保存する。`name-and-portrait` ならcreator-onlyでも `is_anonymous=false` とし、空でない `displayNameOverride`、なければ盤面キャラクター名を保存する。盤面キャラクターがない場合は認証済みプレイヤーの表示名を保存し、`is_anonymous=false` とする。保存後に受信者ごとに再計算しない。後日の名前変更・削除・匿名設定変更で過去ログを再計算しない。既存ログは匿名状態を復元できる場合はそれに従い、匿名または復元不能ならis_anonymous=true / speaker_display_name="？？？"とする。

## 5. API契約

### 5.1 作成

`POST /api/characters`

- 認証必須。spectator roleは403 `FORBIDDEN`。
- 最小payloadは `{ name: string }`。data等は省略可能。任意の `template` を受け付け、省略時は `{ type: "general" }`。
- 戸鈴作成時のpayloadは `{ name, template: { type: "tosuzu", grade: 1 | 2 | 3, class: "A" | "B" | "C" | "D" | "E" } }`。サーバーは一つのD1トランザクションでtemplate、occupation="学生"、初期タグ「戸鈴高校」と「{grade}年{class}組」、回避・隠れる・忍び歩きのotherPoints=15を初期化する。部分的な作成状態を公開しない。
- サーバーは3.6の正規形と3.7の既定値に従い全フィールドを初期化する。
- ownerPlayerId / creatorPlayerIdは認証済みプレイヤーから設定する。revisionは1。visibilityの既定はeveryone、isDraftはtrue、statusはalive。
- 作成者・所有者のIDをクライアント入力から受け取らない。
- 盤面投入時のsecretPresentationは本APIではなく4.1のBoardCharacter作成payloadで指定する。
- 成功時 `ApiResponse<LibraryCharacter>`。

### 5.2 一覧・取得

- `GET /api/characters`
- `GET /api/characters/:id`

ネタバレ回避（`visibility="spoiler"`）は作成時または作成者のPATCHで指定する。観戦者の書き込み禁止は維持する。以降の通常のowner権限に優先し、編集・公開範囲の再変更・削除は作成者だけに許可する。作成者以外は一覧・詳細とも「基本」「能力値・派生」「技能」のみ閲覧可能で、立ち絵も取得できる。人物・経歴（性格と追記事項を含む）、所持品・資産、呪文・狂気はサーバーが空文字・空配列に置き換え、非公開部分の非表示設定やIDも返さない。保存値は保持する。非表示項目の一時表示は閲覧権限を変更しない。

D1では0023から、spoilerをvisibility=creatorとspoiler_guard=1の組で表す。既存行は0。盤面の複製はcreatorで保持し、配信時に正本のフラグを読む。旧Workerでは非公開扱いとなる。

creator-onlyキャラクターはcreator以外の一覧に含めない。個別取得も不存在と同じ404 `CHARACTER_NOT_FOUND` とし、存在の有無を漏らさない。spectatorは読み取り可能。画像配信もLibrary閲覧権限に従う。

### 5.3 PATCH

`PATCH /api/characters/:id`

```ts
type DeepPatch<T> = T extends readonly (infer U)[] ? U[] : T extends object ? { [K in keyof T]?: DeepPatch<T[K]> } : T;
type LibraryCharacterDataPatch = Omit<DeepPatch<LibraryCharacterData>, "occupationPointsFormula"> & {
  occupationPointsFormula?: OccupationPointsFormula;
};

interface PatchCharacterRequest {
  revision: number;
  patch: {
    name?: string;
    status?: CharacterStatus;
    tags?: string[];
    visibility?: "everyone" | "spoiler" | "creator";
    isDraft?: boolean;
    data?: LibraryCharacterDataPatch;
  };
}
```

- revisionは必須。欠落・非整数・負数は400 `INVALID_INPUT`。
- patchは必須の非空object。未知フィールドは400 `UNKNOWN_FIELD`。
- ネストobjectは任意の深さで再帰的にフィールド単位mergeする。配列は深さにかかわらず全体置換する。明示的nullは型がnullを許容するフィールドに限り値として扱う。DeepPatch<T>はこの規則と一致させる。ただし `occupationPointsFormula` は例外として全体置換する。
- 配列は配列全体を置換する。対象配列はskills、inventory、weapons、realEstate、spells、mythosEncounters、mythosItems、scars、insanityRecords、freeFields、tags、および各abilityのtemporaryChanges、displaySettings.hiddenFields、displaySettings.hiddenFreeFieldIds。`occupationPointsFormula` は配列ではないが、PATCH時は同様に全体置換する。
- ネスト配列の要素更新も配列全体置換で表す。配列要素の一部だけをサーバーでmergeしない。
- `derived.*.automatic` と `derived.*.legacyPendingValue` はサーバー専用であり、PATCHで指定した場合400 `UNKNOWN_FIELD`。`derived.*.modifier` とcurrentは許可された型に従い更新できる。modifierを明示更新した派生値にlegacyPendingValueがある場合、その保留値は解除し、利用者のmodifierを優先する。
- id、ownerPlayerId、creatorPlayerId、revision、createdAt、updatedAt、lastUsedAtはサーバー管理で更新不可。
- portraitAssetIdは `patch.data.portraitAssetId`。値が現在値から変わる場合に限り、アセットの存在・所有権を検証する。同値PATCHでは再度の所有権検証を行わない。
- `data.imageColor` は `null` または `#RRGGBB` の6桁16進色のみを受け付ける。大文字・小文字を許容し、保存時は大文字へ正規化する。`null` で解除する。形式不正・文字列以外は400 `INVALID_INPUT`。hiddenFieldsには追加できない。
- 一時変更・技能等の配列ID重複、技能の `(key, normalized specialty)` または `(normalized name, normalized specialty)` 重複、技能識別子の不正な組み合わせ、常時表示項目の非表示指定は422。
- 標準技能のbaseValue/name/categoryは3.3の共有カタログからサーバーが正規化する。回避・母国語は能力値変更時にも再計算する。
- skills配列は3.3.3の永続化規則を適用する。クトゥルフ神話技能の既存行は削除不可。
- templateはPATCH対象外。戸鈴テンプレートの場合、occupationと固定技能otherPointsが3.6.1に適合しないPATCHは422とし、欠落した固定技能行はサーバーが補完する。tagsを変更してもtemplateは変更しない。
- spectatorは403。creator-onlyキャラクターを閲覧・編集できるのはcreatorのみ。creator以外が切り替えた場合も直後から閲覧・編集不可となる。削除できるのはownerまたはcreatorのみ。
- 書き込み時にrevisionが一致しなければ409 `CHARACTER_REVISION_CONFLICT`。成功時はその書き込みで確定した版を返す（公開範囲を変更した場合は5.6に従う）。応答前に次の編集が保存されても、先の保存を競合扱いにせず、必要な盤面への再取得通知も省かない。
- 同値PATCHは保存値・revision・updatedAt・通知を変更せず、現在のLibraryCharacterを返す。
- 値が変化した場合のみ1トランザクションで保存しrevisionを1増加、updatedAtを更新する。
- portraitAssetId更新APIと画像UIは同一リリース単位で切り替える。旧専用経路は設けず、旧形式と新形式を同一稼働期間に混在させない。

### 5.4 削除

`DELETE /api/characters/:id`

- ownerまたはcreatorのみ実行可能。owner≠creatorでもownerは削除可能。その他は403。
- spectatorは常に403。
- 削除処理はD1の単一トランザクションで原子的に実行する。ログのboardCharacter参照を先にNULL化し、BoardCharacter、LibraryCharacter、および当該キャラクターの変更履歴を削除する。関連room revisionを更新する。
- D1の外部キー・トリガー・asset_references派生インデックスの掃除を前提とする。アプリケーション側でも正本portraitAssetIdと盤面側portraitAssetIdの参照解除を検証する。トリガーとアプリケーション処理は二重実行で不整合を起こさない冪等な設計とする。
- ログ本文とspeakerDisplayNameは保持する。匿名ログは常に「？？？」のまま。
- 画像ファイル本体は削除しない。
- トランザクション成功後、関連ルームのDurable Object WebSocket配信経路を通じて削除イベントを配信する。配信失敗時は永続化済み状態を戻さず、再接続時のrevision付き再取得で収束させる。
- 成功応答は `{ ok: true, data: { id: string, deleted: true, affectedRoomRevisions: Record<string, number> } }`。

### 5.5 画像参照解除

`DELETE /api/assets/:assetId/references`

request: bodyなし。

response: `{ ok: true, data: { detached: true } }`

- 認証必須。対象assetの所有者本人のみ実行できる。
- assetIdを参照するキャラクターのうち、実行者が閲覧できないcreator-onlyキャラクターだけを対象とし、Libraryと全関連Boardの参照を解除する。閲覧可能なキャラクターは対象外。
- 対象キャラクターの存在・名前・内容・creator・Library ID・Board ID・room ID・参照数・revisionを漏らさない。対象なし・権限外・参照なしは同じ404 `ASSET_REFERENCE_NOT_FOUND`。
- 競合が一件でもあれば全体をロールバックし409。変更されたLibrary/Board/room revisionはそれぞれ1増加。画像本体は削除しない。
- `asset_references` はportraitAssetIdを正本とするD1トリガー派生インデックス。
- 成功後の通知は受信者ごとに権限を再評価し、権限のない受信者にはresource IDを含めない。画像所有者向け応答はdetachedのみ。

### 5.6 creator-only切替応答

everyoneからcreatorへの切替はspectator以外の全員が実行できる。creator以外が切り替えた場合、切替者本人も直後から対象キャラクターを閲覧・編集できない。削除はownerまたはcreatorの権限に限る。creator以外による切替成功時は秘匿情報を返さず、`{ ok: true, data: { id, visibility: "creator" } }` の最小形を返す。creator本人による切替では通常のLibraryCharacter応答を返す。

切替時に他人所有画像が設定されている場合、切替者全員に警告を返す。警告には所有者ID・画像名・URLを含めない。警告は `meta.visibilityUpdate` に載せ、`{ warning: "FOREIGN_ASSET_WILL_BE_HIDDEN" }` を含める。`meta.visibilityUpdate` は切替結果（visibility）とwarning codeのみを持つ。owner向け削除対象一覧は1-5の責務とし、本PRでは定義しない。


### 5.7 いあきゃら閲覧リンク取り込み

`POST /api/characters/:id/iachara-preview`

request:
```ts
interface IacharaPreviewRequest {
  url: string;
  includePortrait?: boolean; // default false
}
```

responseは解析結果のpreviewのみとし、このAPIではLibraryCharacterを変更しない。利用者はpreviewを確認・修正した後、既存の `PATCH /api/characters/:id` で確定する。previewには基本情報・能力値・技能内訳・解析警告を含める。未分類技能が1件でもある場合、確定PATCHを許可しない。

- 認証必須。対象キャラクターを編集できるowner/creatorのみ実行可能。spectatorは403。
- 取り込み操作直前に次の注意書きを表示し、利用者の確認を得る。

  **外部サービスのデータ取り込みについて**

  本機能は、ご自身が利用・管理するキャラクター情報をCheese Nanへ移行するためのものです。
  - 取り込めるのは、6版のシートのみです。
  - 取り込み元サービスの利用規約を遵守してください。
  - 第三者のキャラクター情報や画像を、権利者の許可なく取り込まないでください。
  - 取り込んだ情報・画像の無断転載、再配布、公開を行わないでください。
  - 画像等の著作権・利用条件については、利用者ご自身で確認してください。

- 1回の明示的な利用者操作につき1リンク・1キャラクターを1回だけ取得する。バックグラウンド巡回・一括取得・自動再試行を行わない。
- HTTPSの許可済み `iachara.com` 閲覧URLのみ受け付ける。リダイレクトの各段階でhostを再検査し、許可外hostへの遷移は拒否する。任意URLを取得できるSSRF経路を作らない。
- いあきゃらのログインCookie、セッション情報、利用者の認証情報を受け取らない。
- HTMLは一時解析のみとし、HTML全文・不要な個人情報・元サービスの画像URLをDBやログへ保存しない。
- 解析失敗、timeout、DOM変更、必須項目欠落、許可外リダイレクト、未分類技能がある場合はfail-closedとし、部分保存しない。
- 立ち絵取り込みは任意チェックで初期OFF。ONの場合のみ既存画像ライブラリのアップロード経路を利用し、利用者が確定する前にキャラクターのportraitAssetIdを変更しない。
- ON時は描画後のHTMLで `img` の `src` が `image.iaproject.app` を指す先頭の1枚を候補にする。順番はDOM順とし、画像名や画面上の座標には依存しない。先頭が許可条件を満たさない場合や取得に失敗した場合は次の画像を試さない。配信元の画像がない場合だけ、従来どおり立ち絵の目印で一意に識別できる埋め込み画像または閲覧ホスト上の画像を使う。画像の転送は追わない。成功時の `portraitUrl` は一時的な画像データURI。元URLは返さない。
- プレビューでは「この画像を使う」と「立ち絵なし」を並べ、初期状態ではどちらも選ばない。利用者がどちらかを選択するまで確定できない。別の画像が表示された場合も「立ち絵なし」を選べば、候補を保存せず、再取得せず既存の立ち絵を保持できる。確定までは選び直せる。
- 画像取得はWorkerが行う。HTTPSの `iachara.com`、`www.iachara.com`、`image.iaproject.app` に完全一致する場合だけ許可する。後者は画像専用で、閲覧リンク・描画先には許可しない。PNG・JPEG・GIF・WebPを対象とし、画像配信先に限り拡張子なしの英数字・ハイフン・アンダースコアからなるファイル名も扱う。クエリ、フラグメント、認証情報、非標準ポートを拒否する。Cookieや認証ヘッダーを転送せず、再試行なし。容量、画像形式とMIMEの一致、画像寸法を検査する。
- 未取得時は `portraitUrl: null` と警告 `portrait-unavailable` を返す。画像を処理できない場合も確定を止める。「立ち絵なし」を明示した場合のみ、再取得せず既存の立ち絵を保持したまま通常のJSONで確定できる。
- 画像ありの確定は1対2で切り抜き、最適化した画像を添えて `PATCH /api/characters/:id` に送る。`multipart/form-data` の `character` は通常の `{revision, patch}` のJSON文字列（立ち絵のみ更新の場合は空のpatch可）、`image` はファイル1件。権限・画像制限・容量・revisionを検査し、サーバーが採番した画像の登録とキャラ更新を同じD1バッチで行う。失敗時は未登録と確認できたR2オブジェクトを削除する。
- 技能の「その他」は −10000〜10000、初期値・職業・興味・成長・合計は0〜10000の整数とする。合計が負の場合や、内訳の和と合計が一致しない場合は取り込みを停止する。手入力時の下限処理は適用しない。
- いあきゃら側の標準初期値が本カタログより大きい場合は差分を取り込み元の「その他」に加えて `otherPoints` に保存し、合計値を維持する。戸鈴の回避・隠れる・忍び歩きは3.6.1に従い「その他」を常に+15とする。
- いあきゃら側の標準初期値が本カタログより小さい場合は差分（取り込み初期値 - カタログ初期値）を`baseValueAdjustment`へ設定し、previewで差分を警告表示する。利用者はpreviewで補正値を確認・編集できる。補正後の基礎値は0未満にしない。これによりカタログ初期値を維持したまま、取り込み元の技能値を再現できる。
- 取り込みはユーザー自身が利用・管理するキャラクターを対象とする。注意書きは規約・著作権上の許諾を代替しない。実装直前に公式規約・Browser Runの現行条件を確認し、確認日・URL・判断を記録する。

#### 閲覧ページの描画と解析（#49）

- Browser Run の `content` を1操作につき1回使う。入力、転送先、最終URLのホストは引き続き `iachara.com` と `www.iachara.com` のみ。描画中に限り、次の3ホストへのHTTPS通信を完全一致で追加許可する。WorkerからこれらのAPIを直接呼ばない。
  - `apiv3.iachara.com` はゲスト用トークン、表示に必要な利用者情報とキャラデータの取得に使う。
  - `identitytoolkit.googleapis.com` はゲストログインに使う。
  - `securetoken.googleapis.com` は表示準備中のトークン更新に使う。
- ゲスト用トークンはページ自身が使い捨てブラウザ内で取得する。利用者本人の認証情報は使わない。Browser Run の描画には広告・解析・フォント用ホストや画像配信ホストを追加しない。許可外の立ち絵は従来どおり `portrait-unavailable` とする。
- PC表示のラベルと要素の並びから基本情報、能力値、派生値、列ごとの技能を読む。表示されない初期技能を推測で足さない。数値欄の空文字は0とする。列の件数違い、内訳と合計の不一致、必須項目の欠落時はプレビュー全体を拒否する。従来の表形式も維持する。
- HTTP 422 は `IACHARA_LOADING`（描画待ちのまま）、`IACHARA_PRIVATE`（非公開）、`IACHARA_EDITION_7`（7版を検出）、`IACHARA_PARSE_FAILED`（構造・値の不一致）を分ける。「ビルド」と「MOV」を検出した7版は6版への誤取り込みを防ぐため、専用の案内を表示して停止する（2027-01-01 閑確認済み）。アプリの失敗ログには固定の分類コードだけを出し、閲覧URL・HTML・キャラ情報・トークン・例外本文を出さない。

#### 利用条件の確認（2027-01-01）

- [いあきゃら利用規約](https://iachara.notion.site/1c8c98dbba51816a8114dfde21b653c1) 第2・12・15条を確認。投稿者等の権利留保、権利侵害・運営妨害・不正アクセス・他ユーザーの個人情報収集等の禁止を踏まえ、本人が権利を持ち管理する公開シートの単発移行に限定する。この範囲で一律に禁止する記載は確認できなかった。運営者から個別の許諾を得たという意味ではない。個別規定が優先し、アクセス制限や想定外の認証要求があれば中止する。
- Cloudflare Browser Run の[利用制限](https://developers.cloudflare.com/browser-run/limits/)と[料金](https://developers.cloudflare.com/browser-run/pricing/)を確認。Workers Free はアカウント全体でブラウザ時間が1日10分、Quick Actions は10秒に1回。無料枠のまま利用し、上限・失敗時に自動再試行しない。実際の残枠・実ページの描画はこの確認に含まない。


## 6. 権限表

| 操作 | owner | creator | KP | PL | spectator |
|---|---|---|---|---|---|
| everyoneの閲覧 | 可 | 可 | 通常の閲覧条件 | 可 | 可 |
| creator-onlyの閲覧 | creatorと同一の場合のみ | 可 | creatorでなければ不可 | creatorでなければ不可 | creatorでなければ不可 |
| 通常編集 | creatorと同一の場合のみcreator-onlyで可 | 可 | 通常の編集条件に従う | everyoneなら可 | 不可 |
| 削除 | 可 | 可 | owner/creatorでなければ不可 | owner/creatorでなければ不可 | 不可 |
| creator-onlyへのvisibility切替 | 可（spectator以外） | 可 | 可 | 可 | 不可 |
| secretPresentation切替 | creator本人の場合のみ | 可 | creatorでなければ不可 | creatorでなければ不可 | 不可 |
| キャラクター作成 | 可 | 可 | 可 | 可 | 不可 |
| 自分の画像参照解除 | 画像所有者なら可 | 画像所有者なら可 | 画像所有者なら可 | 画像所有者なら可 | 不可 |

KP roleはキャラクター権限を自動付与しない。観戦セッション中はLibraryを含む全書き込みを拒否する。

## 7. creator-only伝播と通知機構

### 7.1 visibility伝播

visibility変更時はLibraryCharacterを正本として、同じキャラクターを参照する全BoardCharacterのlibraryVisibilityを同一D1トランザクションで更新する。各変更BoardCharacter revisionを1増加、各affected room revisionを1増加させる。snapshot内の古いvisibilityを認可・画像配信判定に使用しない。閲覧権限の再評価は必ず最新Library正本を参照する。

### 7.2 配信手段

永続化成功後、既存Durable Objectsのroom WebSocket経路で通知する。共通envelopeはeventId、type、roomId、roomRevision。resource IDと詳細dataは受信者の閲覧権限がある場合だけ含める。

- `character.updated`: 権限のある受信者への変更通知
- `character.visibility-changed`: creator本人など権限のある受信者への詳細通知。権限を失う受信者にはIDなしの `room.sync-required`
- `character.portrait-removed` / `character.deleted`: 受信者ごとに権限を再評価して通知

閲覧権限のない受信者にはLibraryCharacter ID（libraryCharacterId / characterId）を送信してはならない。匿名または非公開の盤面キャラクターについても、秘匿されたキャラクターを特定できるIDを送信しない。公開キャラクターの更新は、閲覧権限のある参加者へ既存の盤面配信契約（`presentCharacter` を含む `room:event`）に従ってLibraryCharacter IDを含めて配信してよい。通知イベントは既存 `room:event` envelope上で配信し、イベント種別として `character.updated` / `character.visibility-changed` / `character.portrait-removed` / `character.deleted` / `room.sync-required` を用いる。revision欠番時は最新状態を再取得する。配信失敗時はDBをロールバックせず、再接続時のrevision付き再同期で収束させる。

### 7.3 D1 history・trigger前提

- `library_characters` のportrait_asset_idを参照の正本とする。
- `asset_references` はD1トリガーによる派生インデックスとし、キャラクター保存・更新・削除と同じトランザクション内で自動同期する。
- 参照解除・削除時はキャラクター正本、BoardCharacter側の複製、派生インデックスを照合する。トリガーの存在だけに依存してアプリケーション側の整合性検証を省略しない。
- キャラクター変更履歴は1-6の責務。キャラクター削除時は対象履歴も同一削除処理で削除する。ログは履歴と異なり保持する。
- speakerDisplayNameはログ行に保存し、キャラクター・プレイヤーの現在値から再計算しない。

## 8. 旧データ変換・既定値

### 8.1 作成時既定値

- string: 空文字
- nullable number / date: null
- 配列: 空配列
- AbilityValue: `{ base: null, increase: 0, temporaryChanges: [] }`
- DerivedNumber: `{ automatic: null, modifier: 0, legacyPendingValue: null }`
- DerivedText: `{ automatic: "", manualOverride: null }`
- Resource current: null（能力値入力時の初期化規則は3.2）
- CharacterDisplaySettings: hiddenFields / hiddenFreeFieldIdsとも空配列
- imageColor: null
- occupationPointsFormula: `{ type: "edu20" }`（EDU×20）
- visibility=everyone、isDraft=true、status=alive、tags=[]、template={ type: "general" }
- revision=1

### 8.2 旧データ変換表

| 旧データ | 正規形への変換 |
|---|---|
| 能力値number/null | baseへ移し、increase=0、temporaryChanges=[] |
| 旧Derived Resource current/max number | currentを保持。数値maxはautomaticへ移しmodifier=0、legacyPendingValue=null |
| 旧HP/MP max・Idea/Luck/KnowledgeのmanualOverride | 自動計算値が得られる場合は、上限適用後のautomaticを基準に `modifier = manualOverride - automatic` とする。Idea/Luck/Knowledgeの有効値は99で止めるため、旧手動値が99を超えていても移行後の有効値は99。automaticがnullなら旧manualOverrideをlegacyPendingValueへ保持し、後日、上限適用後のautomaticを基準に差分へ変換 |
| 旧SAN max manualOverride | 破棄し、`max(0, 99 - Cthulhu Mythos skill.currentValue)` の固定値へ正規化。modifier=0、legacyPendingValue=null |
| 旧idea/luck/knowledge number/null | automaticへ移しmodifier=0、legacyPendingValue=null |
| 旧damageBonus string | automaticへ移しmanualOverride=null |
| 旧Skill.currentValue | baseValue等の既存内訳を正とし、currentValueは移行照合にのみ使用。内訳欠落時は旧baseValueと残存内訳を使い、差分はotherPointsへ格納。baseValueAdjustmentは0で初期化 |
| 旧技能のkey単独重複 | specialtyをNFKC・trim正規化したうえで `(key, specialty)` へ移行。同一keyでspecialtyが異なる行は両方を保持する。同一組の重複は自動削除せず移行エラーとして記録し、手動解消対象にする |
| 旧 `key:null, isCustom:false` 技能 | nameが標準カタログに一致し、同一標準技能の別specialty行として一意に復元できる場合は該当keyを付与して標準技能へ戻す。復元できない行は内容を保持した自由追加技能（key=null, isCustom=true）へ正規化する |
| 旧タグ「戸鈴高校」を持つキャラクター | templateを `type:"tosuzu"` に移行する。タグ内の「1年A組」等からgrade/classを復元できる場合は設定し、復元できない場合はnullとする。occupationと固定技能は3.6.1の制約へ正規化する。タグがないキャラクターは `{ type:"general" }` |
| 旧assets | assetsへそのまま保持 |
| 旧income | incomeへそのまま保持 |
| 旧realEstate[].value | addressは空文字。既存memoの末尾へ `旧『価値』欄: …` として追記し、旧valueは正規形に残さない |
| 旧inventory / weapons | 既存要素を保持。不足フィールドは正規形の既定値を補完 |
| 旧 `spells` string | 空文字なら空配列、非空なら単一Spellへ変換し、旧文を `effect` に原文のまま保持。他フィールドは空文字 |
| 旧 `mythosKnowledge` string | 空文字なら空配列、非空なら単一MythosEncounterへ変換し、旧文を `creature` に原文のまま保持。`scenario` は空文字 |
| 旧 `displaySettings.hiddenFields` の `mythosKnowledge` | `mythosEncounters` へ名称変更して保持 |
| 旧scars string | 空文字なら空配列、非空なら単一ScarRecordへ変換 |
| 旧insanityRecords string | 空文字なら空配列、非空なら単一InsanityRecordへ変換 |
| 旧hiddenFields | CharacterFieldKeyとして認識できる値をhiddenFieldsへ移行。自由項目識別子はhiddenFreeFieldIdsへ移行 |
| 欠落配列 | 空配列 |
| 旧 `ammunition`（文字列） | 旧武器レコードに属する場合、数値として解釈できる値は `weapons[].ammunition.current` へ移し、maxはnull。数値化できない値は原文を武器memoへ保持する。 |
| 旧Skillでkey/category/specialty/isCustom/otherPointsが欠落 | 既知の標準技能名から固定keyとcategoryを付与し、専門技能はspecialtyへ移す。標準技能以外はkey=null、categoryは既存分類またはknowledge、specialty=null、isCustom=trueとする。旧「クトゥルフ神話」はkey=`cthulhuMythos` とする。otherPointsは既存currentValueと他の内訳の差分を格納する |
| `occupationPointsFormula` 欠落 | `{ type: "edu20" }` を設定する（EDU×20）。 |
| 欠落文字列 | 空文字。ただしnativeLanguageNameの欠落は「日本語」へ補完する |
| imageColor欠落 / null | null。正規形式の既存値は大文字に正規化し、形式不正な旧値はnullへ正規化 |

変換はGET/PATCH/一覧のAPI境界で一貫して適用し、UIへ旧新2形式を露出しない。変換後の正規形保存は、当該レコードを更新するトランザクション内で行う。

### 8.3 ログ移行

ログに `speaker_display_name` と `is_anonymous` を追加する。匿名状態を復元できない既存ログはis_anonymous=true / speaker_display_name="？？？"とする。非匿名と確定できる場合のみ当時の発言者名を保存し、後から再計算しない。

## 9. エラー契約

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

HTTP statusとcode：

| HTTP | code | 条件 |
|---:|---|---|
| 400 | INVALID_INPUT | JSON/body形式不正、ID構文不正、revision欠落・非整数・負数、`data.imageColor` の形式不正 |
| 400 | UNKNOWN_FIELD | PATCHの未知キー、サーバー専用フィールド指定 |
| 401 | UNAUTHENTICATED | 未認証 |
| 403 | FORBIDDEN | roleまたは操作権限なし |
| 404 | CHARACTER_NOT_FOUND | キャラクター不存在または閲覧不可 |
| 404 | ASSET_NOT_FOUND | アセット不存在 |
| 404 | ASSET_REFERENCE_NOT_FOUND | 参照解除対象なし・権限外。存在を区別しない |
| 409 | CHARACTER_REVISION_CONFLICT | PATCH/解除対象revision不一致 |
| 409 | CHARACTER_UPDATE_CONFLICT | 既存0-5画像更新経路の旧競合コードのみ |
| 409 | ASSET_IN_USE | 参照中アセットの削除競合 |
| 422 | VALIDATION_ERROR | 型・値・組み合わせ不正 |
| 422 | DUPLICATE_ITEM_ID | 配列内ID重複 |
| 422 | INVALID_ITEM_ID | クライアント生成の配列要素ID形式不正 |
| 422 | DUPLICATE_SKILL_KEY | 標準技能のkey+specialty重複 |
| 422 | DUPLICATE_CUSTOM_SKILL | 自由追加技能のname+specialty重複 |
| 422 | INVALID_SKILL_IDENTITY | key/isCustomの組み合わせ不正 |
| 422 | INVALID_SKILL_SPECIALTY | 専門分野非対応または形式不正 |
| 422 | CTHULHU_MYTHOS_SKILL_REQUIRED | 既存クトゥルフ神話技能の削除要求 |
| 422 | TOSUZU_TEMPLATE_CONSTRAINT | 戸鈴テンプレートの固定条件違反 |
| 422 | INVALID_SKILL_ADJUSTMENT | baseValueAdjustmentが安全な整数でない、または補正後の基礎値が不正 |
| 422 | IMAGE_DIMENSIONS_INVALID | 画像寸法不正 |
| 503 | ASSET_STORAGE_CLEANUP_PENDING | ストレージ後処理が未完了 |

fieldsは必要な場合に付与する。pathはドット区切り。配列要素のエラーはindexだけに依存せずitemIdを含める。fields内codeは大文字スネークケースとし、トップレベルcodeとは別に項目固有の原因を示す。入力値不正は原則422、未知フィールド・リクエスト構造不正は400、revision競合は409と混同しない。ただし `data.imageColor` は契約で定めた形式（`#RRGGBB` またはnull）に適合しない場合、400 `INVALID_INPUT` とする。

## 10. テスト・受け入れ条件

- 作成時の全既定値と最小payload
- 旧データ全変換表、assets/income保持、spells/mythosEncounters/scars/insanityRecordsの構造化変換と旧表示設定キーの移行
- 能力値・一時変更・恒久増加・派生値modifier・旧manualOverride移行と保留値解決・初回current初期化
- HP端数切り上げ、Knowledge上限99、SAN max、DB標準表全境界
- 職業ポイント方式3種、恒久増加と一時変更の計算対象差
- 標準技能カタログ60件のkey・表示名・category・初期値と6版シート分類の一致
- 標準技能baseValue/name/categoryのクライアント改変をサーバーが採用せず、カタログ値へ正規化すること
- baseValueAdjustmentの既定0、正負整数の保存、補正後基礎値の0下限、SAN maxを含むcurrentValueへの反映
- いあきゃら初期値がカタログより低い技能をbaseValueAdjustmentで再現し、preview上で利用者が確認・編集できること
- 回避DEX×2・母国語EDU×5の再計算（能力値未入力・入力後・変更後）
- nativeLanguageNameのPOST/PATCH検証（trim後1〜64文字）、既定値、旧specialty移行、盤面snapshotへの複製、変更しても技能値・技能行識別・ポイント計算が不変であること
- nativeLanguageNameの新規既定値「日本語」、探索者ごとの変更・取得・盤面snapshotへの引き継ぎ、空文字・長さ超過の拒否
- 旧nativeLanguage.specialtyの言語名をnativeLanguageNameへ移行し、specialty=nullへ正規化すること
- skill.currentValue導出、fighting key維持と「こぶし（パンチ）」表示
- 同一keyで異なるspecialtyを複数保存でき、NFKC・trim・空欄/null統一後の同一組重複を拒否すること
- key/isCustom不正組み合わせ、specialty非対応key、クトゥルフ神話技能へのspecialty指定を拒否すること
- 標準技能の不要なゼロ行は保存しないが、成長チェック・specialty・内訳ポイントがあれば保存すること。自由追加技能は0ポイントでも保存すること
- 既存クトゥルフ神話技能は0ポイントでも保持され、PATCHで削除できないこと。未保存時のSAN max計算値は技能値0として扱うこと
- 旧key:null / isCustom:falseの専門技能行と旧key単独重複データの移行・衝突検出
- 戸鈴templateの作成時原子初期化、職業学生、固定+15、タグ削除後も制約維持、PATCH不正値拒否・欠落行補完
- 旧タグから戸鈴templateへの移行と学年・クラスを復元できないケースの保持
- 配列ID重複、nested merge、配列replace、同値PATCH、automatic拒否
- spectatorのLibrary書き込み・作成・画像変更拒否
- creator-onlyの一覧・取得・編集・owner削除・creator削除
- secretPresentation初期値選択、creator-only切替、upsertによる変更拒否
- `secretPresentation=anonymous` の盤面キャラはcreator本人には全表示し、creator以外（KP・PL・観戦者を含む）には「？？？」とし、名前・立ち絵・snapshot・Library ID等を配信しないこと。ログの発言者名はcreator画面でも「？？？」のまま、投稿時点の `speaker_display_name="？？？"` / `is_anonymous=true` で固定し、受信者ごとに再計算しないこと。`name-and-portrait` はcreator-onlyを含め盤面表示名をspeaker_display_nameへ保存すること。盤面キャラなしは認証済みプレイヤー表示名を保存すること
- 匿名キャラをsecretPresentation省略で再投入してもanonymousのまま維持されること
- 既存値と異なるsecretPresentationをupsertで指定すると拒否され、既存値が変わらないこと
- 作成者以外の新規投入で `anonymous` を指定すると拒否され、BoardCharacterが作成されないこと
- 作成者以外の既存BoardCharacterへのupsertでsnapshotまたは `libraryRevision` が変わる要求は拒否され、既存値が変わらないこと
- `is_removed=1` のtombstone再投入ではsecretPresentation省略時に保存値を維持し、再有効化時のsnapshot / `libraryRevision` はLibrary現行データから再生成すること
- 匿名ログ・イベント・応答からplayerId/actorPlayerIdが除かれ、is_anonymous=true / speaker_display_name="？？？"で固定されること
- 閲覧権限のない受信者および匿名/非公開盤面キャラの通知に識別可能なLibraryCharacter IDが含まれず、公開キャラ更新は閲覧権限のある参加者へ届くこと
- visibility伝播、画像参照解除、削除のD1原子性・trigger整合性・room revision・WebSocket通知
- 配信失敗後の再接続revision同期
- 画像参照解除はbodylessで閲覧できないcreator-onlyキャラクターだけを対象とし、応答にID・件数・revisionを含まないこと
- spectator以外のcreator-only切替、creator以外の切替者本人の閲覧遮断、最小応答、切替者全員への他人所有画像警告とmeta.visibilityUpdate
- 画像参照解除でLibrary/Board両方のportraitAssetIdが解除され、画像本体が残ること
- `Cache-Control: private, no-store`
- 発言者名列の追加と既存ログ移行
- 削除時の履歴削除とログ保持
- 不正URLエンコードIDが500にならないこと
- POST / PATCH共通で、`imageColor` はnullまたは `#RRGGBB` のみ受け付け、小文字入力は大文字に正規化する。形式不正・文字列以外は400 `INVALID_INPUT` とする。既定値と旧データ欠落値はnull。
- POST / PATCH共通で、nameはtrim後1〜120書記素（grapheme cluster）、ageはnullまたは0〜3000の整数とする。絵文字を含むnameの120 / 121書記素、ageの0 / 3000 / 3001 / 小数 / 負数をPOST / PATCH双方で検証すること
- 数値フィールドは3.1の有限値・`Number.MAX_SAFE_INTEGER` 範囲に従い、999を超える能力値・派生値が作成後の無関係なPATCHでも422にならず保持されること
- 配列要素ID、portraitAssetId、hiddenFreeFieldIds、アセットIDのUUID形式を検証し、不正形式は契約どおり400または422とすること
- `GET /api/assets/:assetId/content` と `DELETE /api/assets/:assetId` の不正ID形式・不正URLエンコードが400 `INVALID_INPUT` になること
- weaponの `durability` / `ammunition` 内部に未知フィールドがあるPOST/PATCHを400 `UNKNOWN_FIELD` として拒否すること

## 11. タスク境界・実装時対応

- 1-1: 本文書で定義した型、CRUD/PATCH、削除、秘匿キャラクターの画像参照解除、権限、creator-only伝播、snapshot生成・保存、統合テスト。
- 1-5: ownerが閲覧できないcreator-onlyキャラクターを削除対象として発見する一覧・導線。
- 2-2: SyncCategoryに従う差分プレビューと手動反映。Library revision更新規則は4.3に従う。能力値base / increaseは持ち帰らず、一時変更temporaryChangesのみstatusとして持ち帰る。
- 2-5: 盤面上の値編集、secretPresentation切替、盤面操作イベント。同期分類とrevision規則は4章に従う。
- 1-6: 変更履歴機能。削除時の対象履歴削除は1-1。
- TASKS.mdのタスク追加・担当整理は本PRでは行わない。2-5の追加と2-2の同期分類追記は、別途ぼんがTASKS.mdへ反映する。

実装時に対応する事項：upsert競合対策、fieldsの詳細検証、Durable Objects配信の再送・再同期。技能カタログ・正規化・永続化・戸鈴テンプレートの検証は1-2の実装と受け入れテストで対応する。

## 12. 2026-12-13 閑承認事項

以下は決定済みであり、再確認事項ではない。

1. roleはセッションのroom roleで判定し、spectator sessionではLibraryもread-only。
2. 派生値はIdea/Luck/Knowledge/HP/MP/DB/SANを再計算する。modifier対象はHP/MP最大・Idea/Luck/Knowledgeの5項目。SAN最大は固定式でmodifierなし、DBは文字列manualOverrideを保持。
3. 一時変更は職業ポイント・技能初期値に含めず、恒久増加は含める。
4. 匿名ログはcreatorの画面でも「？？？」。
5. 盤面初期表示は名前＋立ち絵を既定とし、投入時にcreatorが「？？？」を選べる。
6. spectatorのキャラクター作成は403。
7. 1-1は型・snapshot・CRUD契約まで。盤面操作は2-5、反映は2-2。
8. scars / insanityRecordsは別々の構造化配列。
9. 画像Cache-Controlはprivate, no-store。
10. キャラクター削除時に当該キャラクターの変更履歴を削除し、ログは保持。
11. creator-onlyではowner≠creatorのownerは閲覧・編集不可、削除のみ可能。
12. 一時変更の同期分類はstatus。2-2の同期分類全体に固定。
13. 匿名時は配信payload・ログ応答からplayerId / actorPlayerIdを除外。
14. 自由項目にも表示切替を設ける。
15. HP maxは端数切り上げ、Knowledgeは99上限。
16. 配列要素IDはクライアント生成、サーバーは重複検証。
17. 能力値baseとincreaseは2-2の反映対象外。一時変更temporaryChangesのみstatusとして持ち帰る。
18. owner向け削除対象一覧は1-5へ移す。


## 13. 2026-12-17 M1-2 閑決定事項

1. 技能分類はCoC第6版シートの分類に合わせる（戦闘・探索・行動・交渉・知識の5分類）。
2. Fightingの標準表示名は「こぶし（パンチ）」、keyは `fighting` を維持する。
3. 分野違いの標準技能は `key + specialty` の組で複数保持する。2件目以降を `key:null` にしない。
4. 戸鈴判定はtagsではなくtemplateで保持し、タグ削除後も制約を維持する。
5. 戸鈴の「その他+15」はサーバー側でも固定し、作成APIで原子的に初期化する。
6. いあきゃら取り込みは閲覧リンク取得方式とし、取り込み操作直前に利用上の注意書きを表示する。1リンク1回取得、許可ドメイン検査、認証情報を受け取らない、HTMLを保存しない、失敗時に部分保存しない条件を維持する。立ち絵取り込みは任意チェックで初期OFF。
7. いあきゃら側の初期値が標準カタログより小さい場合は確認画面で警告し、利用者の手動調整が終わるまで確定できない。
8. 0ポイント技能は、ポイント0だけを理由に削除しない。標準技能のうち保持すべき情報がない行のみ省略し、成長チェック・専門分野・ポイント内訳があれば保存する。自由追加技能は0ポイントでも保存し、既存クトゥルフ神話技能は保持する。
9. 標準技能のカタログ初期値はサーバー正本として固定し、個別の初期値差は符号付き整数`baseValueAdjustment`（既定0）で表現する。補正後の基礎値は0未満にしない。
