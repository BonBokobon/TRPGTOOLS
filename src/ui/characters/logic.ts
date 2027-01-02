import { skillCurrentValue } from "../../shared/skills";
import { calculateDamageBonusExpression, isValidDamageBonusModifier } from "../../shared/damage-bonus";
import { calculateDerivedEffective, calculateKnowledgeAutomatic } from "../../shared/derived-values";
import type {
  AbilityKey, CharacterFieldKey, CharacterStatus, LibraryCharacter, LibraryCharacterData, OccupationPointsFormula,
} from "../../shared/models";

/** DOM に依存しない判定と計算。派生値の式は docs/API_CONTRACT_1-1.md 3.2 / 3.4 と src/worker/characters.ts に合わせる
 *  （正はサーバー。画面の値は保存前の見込み）。 */
export const ABILITY_KEYS: AbilityKey[] = ["str", "con", "pow", "dex", "app", "siz", "int", "edu"];
export const ABILITY_LABELS: Record<AbilityKey, string> = {
  str: "STR", con: "CON", pow: "POW", dex: "DEX", app: "APP", siz: "SIZ", int: "INT", edu: "EDU",
};
export const STATUS_LABELS: Record<CharacterStatus, string> = {
  alive: "生存", dead: "死亡", retired: "引退", missing: "行方不明",
};
/** 状態のバッジの class。死亡は赤で目立たせる。 */
export const statusBadgeClass = (status: CharacterStatus) => status === "dead" ? "ce-badge ce-badge-dead" : "ce-badge";

/** 見る人の画面で隠せる項目。常に表示する項目（名前・立ち絵・職業・状態・能力値・派生値・技能）は含めない。 */
export const HIDEABLE_FIELDS: { key: CharacterFieldKey; label: string }[] = [
  { key: "furigana", label: "ふりがな" }, { key: "age", label: "年齢" }, { key: "gender", label: "性別" },
  { key: "height", label: "身長" }, { key: "weight", label: "体重" }, { key: "origin", label: "出身" },
  { key: "hairColor", label: "髪の色" }, { key: "eyeColor", label: "瞳の色" }, { key: "skinColor", label: "肌の色" },
  { key: "birthday", label: "誕生日" }, { key: "personality", label: "性格" },
  { key: "inventory", label: "所持品" }, { key: "weapons", label: "武器" }, { key: "assets", label: "資産" },
  { key: "income", label: "収入" }, { key: "cash", label: "現金" }, { key: "realEstate", label: "不動産" },
  { key: "appearance", label: "容姿" }, { key: "familyAndFriends", label: "家族・友人" }, { key: "backstory", label: "経歴" },
  { key: "spells", label: "呪文" }, { key: "mythosEncounters", label: "遭遇した神話生物" }, { key: "mythosItems", label: "魔導書・アーティファクト" },
  { key: "scars", label: "傷跡" }, { key: "insanityRecords", label: "発狂" }, { key: "memo", label: "メモ" },
];

type Ability = LibraryCharacterData["abilities"][AbilityKey];
/** 一時変更を含む値（派生値に使う）。 */
export const effectiveAbility = (a: Ability): number | null =>
  a.base === null ? null : a.base + a.increase + a.temporaryChanges.reduce((sum, change) => sum + change.amount, 0);
/** 一時変更を含まない値（職業・興味ポイントに使う）。 */
export const permanentAbility = (a: Ability): number | null => a.base === null ? null : a.base + a.increase;

export function damageBonus(total: number): string | null {
  if (total < 2) return null;
  if (total <= 12) return "-1D6";
  if (total <= 16) return "-1D4";
  if (total <= 24) return "0";
  if (total <= 32) return "+1D4";
  if (total <= 40) return "+1D6";
  if (total <= 56) return "+2D6";
  if (total <= 72) return "+3D6";
  if (total <= 88) return "+4D6";
  return `+${5 + Math.floor((total - 89) / 16)}D6`;
}

/** 能力値から出す自動計算値の見込み（契約 3.2 の automatic。保存するとサーバーの値で確定する）。 */
export interface DerivedPreview {
  hpMax: number | null; mpMax: number | null; sanMax: number | null;
  idea: number | null; luck: number | null; knowledge: number | null; damageBonus: string | null;
}
type RollValues = Pick<LibraryCharacterData, "abilities" | "derived" | "skills">;
export function previewDerived(data: RollValues): DerivedPreview {
  const e = (key: AbilityKey) => effectiveAbility(data.abilities[key]);
  const str = e("str"), con = e("con"), pow = e("pow"), siz = e("siz"), int = e("int"), edu = e("edu");
  const mythos = data.skills.find((skill) => skill.key === "cthulhuMythos");
  return {
    hpMax: con === null || siz === null ? null : Math.ceil((con + siz) / 2),
    mpMax: pow,
    // SAN 最大は修整値のない固定値。POW が空でもクトゥルフ神話技能から出せる（契約 3.2）。
    sanMax: Math.max(0, 99 - (mythos ? skillValue(mythos) : 0)),
    idea: int === null ? null : int * 5,
    luck: pow === null ? null : pow * 5,
    knowledge: calculateKnowledgeAutomatic(edu),
    damageBonus: str === null || siz === null ? null : damageBonus(str + siz),
  };
}

/** ダメージボーナスの補正値の上限（契約 3.2）。 */
export const DAMAGE_BONUS_MODIFIER_MAX = 128;

/*
 * 「補正値」の欄が何のための値かの説明（夏目さんの依頼 2026-12-17。閑さんが読んでわかる言葉で）。
 * 能力値・派生値・ダメージボーナス・技能の初期値で、それぞれ足す先が違う。
 */
export const ABILITY_ADJUST_HINT = "能力値の補正値は、シナリオの報酬などで能力値がずっと上がった分を、振った基本値と分けて入れておく欄です。呪文やけがのように、そのうち元に戻る増減は「一時変更」に理由と一緒に入れます。";
export const DERIVED_ADJUST_HINT = "最大値増減と補正値は、シナリオの効果などで、能力値からの計算どおりでない値を使いたいときに入れる欄です。自動の値は書きかえず、そこからの増減だけを持つので、あとで能力値が変わっても増減はそのまま残ります。マイナスも入れられます。";
export const DAMAGE_BONUS_ADJUST_HINT = "ダメージボーナスの補正値は、自動の値に足す分を入れる欄です。BCDice の式で書けます（例: 1D4、+2）。自動の値は能力値から計算したまま残ります。";
export const SKILL_BASE_ADJUST_HINT = "初期値の横の「修正値」は、いあきゃらなどから取り込んだキャラで、元のシートの初期値がこちらの一覧と違った分を入れておく欄です。一覧の初期値はそのままで、このキャラの初期値だけを合わせます（マイナスで減らします）。";
/** 能力値の欄のインフォアイコンから開く説明（夏目さんの依頼 2026-12-17）。 */
export const ABILITY_INFO: readonly string[] = [
  "合計＝基本値＋補正値＋一時変更。派生値には一時変更も含めます。",
  ABILITY_ADJUST_HINT,
];
/** 派生値の欄のインフォアイコンから開く説明（夏目さんの依頼 2026-12-17。常に出すのをやめ、押したときだけ出す）。 */
export const DERIVED_INFO: readonly string[] = [
  "自動の値は能力値から計算します（保存するとサーバーの計算で確定します）。「合計」＝自動の値＋最大値増減（HP・MP）または補正値（アイデア・幸運・知識）で、0より下にはなりません。ここの補正値は派生値に足す値で、能力値の補正値とは別です。",
  DERIVED_ADJUST_HINT,
  "現在値が空欄なら、能力値を入れて保存したときに自動で入ります（SANはPOW×5）。その後は、手で変えるか「能力値をまとめて振る」を押すまで変わりません。",
  // ダメージボーナスの説明も、欄の下に常に出すのをやめてこのポップアップに入れる（夏目さんの返事「そろえる」2026-12-17）。
  DAMAGE_BONUS_ADJUST_HINT,
];
/** ダメージボーナスの補正値の誤り。構文だけを共有の isValidDamageBonusModifier で確かめる（変数の有無は盤面で確かめる）。 */
export function damageBonusModifierProblem(value: string): string | null {
  if (/[\r\n\u2028\u2029]/u.test(value)) return "改行は入れられません。";
  if (value.length > DAMAGE_BONUS_MODIFIER_MAX) return `${DAMAGE_BONUS_MODIFIER_MAX}文字までです。`;
  return isValidDamageBonusModifier(value) ? null : "ダイスの式として読めません。例: 1D4、+2、({STR}-10)/2";
}
/**
 * ダメージボーナスの「自動」と「合計」の見込み。組み立ては共有の calculateDamageBonusExpression に任せる。
 * 補正値が空で旧い手入力の値（legacyOverride）があるあいだは、その値をそのまま使う（契約 3.2）。
 */
export function previewDamageBonus(data: RollValues): { automatic: string | null; used: string | null } {
  const automatic = previewDerived(data).damageBonus;
  const { modifier, legacyOverride } = data.derived.damageBonus;
  if (automatic === null && !modifier.trim() && legacyOverride === null) return { automatic, used: null };
  return { automatic, used: calculateDamageBonusExpression(automatic ?? "", modifier, legacyOverride) };
}

/** 修整値を足した有効値。式・上限・null の扱いは共有の calculateDerivedEffective に任せる（画面で式を持たない）。 */
export function derivedEffective(automatic: number | null, modifier: number, capAt99: boolean): number | null {
  try {
    return calculateDerivedEffective(automatic, modifier, capAt99);
  } catch {
    return null; // 安全な整数の範囲を超える組み合わせ。保存するとサーバーが入力エラーを返す。
  }
}
/** 画面に出す「合計」の見込み。HP・MP 最大は上限なし、アイデア・幸運・知識は 0〜99、SAN 最大は固定値。 */
export function previewEffective(data: RollValues): Omit<DerivedPreview, "damageBonus"> {
  const p = previewDerived(data);
  const d = data.derived;
  return {
    hpMax: derivedEffective(p.hpMax, d.hp.max.modifier, false),
    mpMax: derivedEffective(p.mpMax, d.mp.max.modifier, false),
    sanMax: p.sanMax,
    idea: derivedEffective(p.idea, d.idea.modifier, true),
    luck: derivedEffective(p.luck, d.luck.modifier, true),
    knowledge: derivedEffective(p.knowledge, d.knowledge.modifier, true),
  };
}

/**
 * 能力値をまとめて振り直したあと、HP・MP・SAN の現在値を新しい能力値に合わせる（夏目さんの指定）。
 * 値の決め方は保存時の初期値と同じ（契約 3.2）: HP・MP は修整後の最大値、SAN は POW×5（SAN 最大を超えない）。
 * 必要な能力値が空なら、その現在値は変えない。
 */
export function resetCurrentValues(data: LibraryCharacterData): void {
  const e = previewEffective(data);
  const pow = effectiveAbility(data.abilities.pow);
  const d = data.derived;
  if (e.hpMax !== null) d.hp.current = e.hpMax;
  if (e.mpMax !== null) d.mp.current = e.mpMax;
  if (pow !== null && e.sanMax !== null) d.san.current = Math.min(pow * 5, e.sanMax);
}

export const skillValue = skillCurrentValue;

export function occupationTotal(data: LibraryCharacterData): number | null {
  const p = (key: AbilityKey) => permanentAbility(data.abilities[key]);
  const formula: OccupationPointsFormula = data.occupationPointsFormula;
  if (formula.type === "manual") return formula.value;
  const edu = p("edu");
  if (edu === null) return null;
  if (formula.type === "edu20") return edu * 20;
  const ability = p(formula.ability);
  return ability === null ? null : ability * 10 + edu * 10;
}
/** CoC6 の興味ポイントは INT×10（恒久増加は含め、一時変更は含めない）。 */
export function interestTotal(data: LibraryCharacterData): number | null {
  const int = permanentAbility(data.abilities.int);
  return int === null ? null : int * 10;
}

export interface DraftCheck {
  missingAbilities: AbilityKey[];
  occupationRemaining: number | null;
  interestRemaining: number | null;
  /** true なら下書きを外す。 */
  complete: boolean;
}
/** 下書きが外れる条件（2026-12-15 決定）: 能力値8種がすべて入っていて、職業ポイントと興味ポイントを使い切っている。 */
export function checkDraft(data: LibraryCharacterData): DraftCheck {
  const missingAbilities = ABILITY_KEYS.filter((key) => data.abilities[key].base === null);
  const occupation = occupationTotal(data), interest = interestTotal(data);
  const spentOccupation = data.skills.reduce((sum, s) => sum + s.occupationPoints, 0);
  const spentInterest = data.skills.reduce((sum, s) => sum + s.interestPoints, 0);
  const occupationRemaining = occupation === null ? null : occupation - spentOccupation;
  const interestRemaining = interest === null ? null : interest - spentInterest;
  return {
    missingAbilities, occupationRemaining, interestRemaining,
    complete: missingAbilities.length === 0 && occupationRemaining === 0 && interestRemaining === 0,
  };
}

const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter("ja", { granularity: "grapheme" }) : null;
/** 絵文字・結合文字は1文字として数える（契約 3.6）。 */
export const graphemeLength = (text: string) => segmenter ? [...segmenter.segment(text)].length : [...text].length;
export const NAME_MAX = 120;
export function nameProblem(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "名前を入れてください。";
  if (graphemeLength(trimmed) > NAME_MAX) return `名前は${NAME_MAX}文字までです。`;
  return null;
}

export type NumberParse = { ok: true; value: number | null } | { ok: false; message: string };
/** 入力欄の文字列を数値へ。空欄は nullable のとき null、そうでなければ 0。整数のみ受け付ける。 */
export function parseInteger(text: string, options: { nullable?: boolean; min?: number; max?: number } = {}): NumberParse {
  const value = text.trim().replace(/[０-９－]/g, (c) => c === "－" ? "-" : String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  if (value === "") return { ok: true, value: options.nullable ? null : 0 };
  if (!/^-?\d+$/.test(value)) return { ok: false, message: "整数を入れてください。" };
  const n = Number(value);
  const min = options.min ?? 0, max = options.max ?? Number.MAX_SAFE_INTEGER;
  if (!Number.isSafeInteger(n) || n < min) return { ok: false, message: min < -1_000_000 ? "数が大きすぎます。" : `${min}以上を入れてください。` };
  if (n > max) return { ok: false, message: `${max}以下を入れてください。` };
  return { ok: true, value: n };
}
/**
 * マウスホイールで数を1つ増減した後の文字列。空欄は0から数える。
 * 今の値が読めない（入力途中のエラー）ときや、範囲の端でそれ以上動かせないときは null。
 */
export function stepInteger(text: string, step: 1 | -1, options: { nullable?: boolean; min?: number; max?: number } = {}): string | null {
  const parsed = parseInteger(text, options);
  if (!parsed.ok) return null;
  const min = options.min ?? 0, max = options.max ?? Number.MAX_SAFE_INTEGER;
  const next = Math.min(max, Math.max(min, (parsed.value ?? 0) + step));
  return parsed.value !== null && next === parsed.value ? null : String(next);
}
export const AGE_MAX = 3000;
/** 技能の「その他」に入れられる数。いあきゃらからの取り込み（契約 5.7）と同じ範囲（夏目 2027-01-02）。 */
export const OTHER_POINTS_RANGE = { min: -10000, max: 10000 };

export const clone = <T>(value: T): T => structuredClone(value);
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** before→after の差分だけを返す。object は項目ごと、配列と occupationPointsFormula は丸ごと（契約 5.3）。 */
function diff(before: unknown, after: unknown, wholeKeys: Set<string>): unknown {
  if (isPlainObject(before) && isPlainObject(after)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(after)) {
      if (wholeKeys.has(key)) {
        if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) out[key] = after[key];
        continue;
      }
      const child = diff(before[key], after[key], wholeKeys);
      if (child !== undefined) out[key] = child;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return JSON.stringify(before) === JSON.stringify(after) ? undefined : after;
}
/** サーバー専用の automatic・legacyPendingValue・legacyOverride を送らないよう、派生値から外す（契約 3.2）。 */
function withoutAutomatic(data: LibraryCharacterData): Record<string, unknown> {
  const copy = clone(data) as unknown as Record<string, unknown>;
  const derived = copy.derived as Record<string, Record<string, unknown>>;
  for (const key of Object.keys(derived)) {
    const item = derived[key];
    delete item.automatic;
    delete item.legacyPendingValue;
    delete item.legacyOverride;
    if (isPlainObject(item.max)) { delete item.max.automatic; delete item.max.legacyPendingValue; }
  }
  // SAN 最大は修整できない。画面からは何も送らない。
  const san = derived.san;
  if (isPlainObject(san?.max)) delete san.max.modifier;
  return copy;
}

export interface CharacterPatch {
  name?: string; status?: CharacterStatus; tags?: string[]; visibility?: "everyone" | "spoiler" | "creator";
  isDraft?: boolean; data?: Record<string, unknown>;
}
/** 編集前（サーバーの値）と編集中の値から PATCH の中身を作る。変更がなければ null。isDraft は条件から決める。 */
export function buildPatch(base: LibraryCharacter, work: LibraryCharacter): CharacterPatch | null {
  const patch: CharacterPatch = {};
  const name = work.name.trim();
  if (name !== base.name) patch.name = name;
  if (work.status !== base.status) patch.status = work.status;
  if (JSON.stringify(work.tags) !== JSON.stringify(base.tags)) patch.tags = work.tags;
  if (work.visibility !== base.visibility) patch.visibility = work.visibility;
  const data = diff(withoutAutomatic(base.data), withoutAutomatic(work.data), new Set(["occupationPointsFormula"]));
  if (data !== undefined) patch.data = data as Record<string, unknown>;
  // 旧い手入力の値をやめたときは、補正値が空のままでも送る。サーバーは補正値を受け取った時点で旧い値を外す（契約 3.2）。
  if (base.data.derived.damageBonus.legacyOverride !== null && work.data.derived.damageBonus.legacyOverride === null) {
    const out = (patch.data ??= {});
    const derived = (out.derived ??= {}) as Record<string, unknown>;
    const db = (derived.damageBonus ??= {}) as Record<string, unknown>;
    db.modifier = work.data.derived.damageBonus.modifier;
  }
  if (!Object.keys(patch).length) return null;
  const isDraft = !checkDraft(work.data).complete;
  if (isDraft !== base.isDraft) patch.isDraft = isDraft;
  return patch;
}
/** 保存していない変更があるか（下書きの切り替えだけの変更は数えない）。 */
export const hasChanges = (base: LibraryCharacter, work: LibraryCharacter) => buildPatch(base, work) !== null;

/** タグはカンマ・読点・改行で区切る。 */
export const parseTags = (text: string) =>
  [...new Set(text.split(/[,、，\n]/).map((tag) => tag.trim()).filter(Boolean))];

const SERVER_MESSAGES: Record<string, string> = {
  INVALID_INPUT: "送った内容の形式が正しくありません。再読み込みしてやり直してください。",
  UNKNOWN_FIELD: "送った内容に知らない項目がありました。再読み込みしてやり直してください。",
  UNAUTHENTICATED: "ログインの期限が切れました。招待リンクを開き直してください。",
  FORBIDDEN: "この操作はできません（観戦中か、権限がありません）。",
  CHARACTER_NOT_FOUND: "このキャラは削除されたか、見られなくなりました。",
  CHARACTER_REVISION_CONFLICT: "他の人が先に保存しました。",
  VALIDATION_ERROR: "入力に正しくない値があります。",
  DUPLICATE_ITEM_ID: "同じ行が重複しています。再読み込みしてやり直してください。",
  INVALID_ITEM_ID: "行の識別子が正しくありません。再読み込みしてやり直してください。",
  DUPLICATE_SKILL_KEY: "同じ技能（同じ分野）が2つあります。分野を変えるか、1つを削除してください。",
  DUPLICATE_CUSTOM_SKILL: "同じ名前の追加技能が2つあります。名前を変えるか、1つを削除してください。",
  INVALID_SKILL_IDENTITY: "技能の種類が正しくありません。再読み込みしてやり直してください。",
  INVALID_SKILL_SPECIALTY: "この技能には分野を付けられません。",
  INVALID_SKILL_ADJUSTMENT: "初期値の修正値が正しくありません。修正後の初期値が0より下にならないようにしてください。",
  CTHULHU_MYTHOS_SKILL_REQUIRED: "クトゥルフ神話の技能は消せません。",
  TOSUZU_TEMPLATE_CONSTRAINT: "戸鈴高校の探索者は、職業「学生」と回避・隠れる・忍び歩きのその他 +15 を変えられません。",
  ASSET_NOT_FOUND: "立ち絵の画像が見つかりません。選び直してください。",
  PLAYER_QUOTA_EXCEEDED: "画像ライブラリの空き容量が足りません。",
  IACHARA_URL_INVALID: "いあきゃらの閲覧リンク（https://iachara.com/view/ と番号）を入れてください。",
  IACHARA_FETCH_UNAVAILABLE: "いあきゃらの読み取りは、いまサーバー側で使えません。時間をおいて試してください。",
  IACHARA_FETCH_FAILED: "いあきゃらのページを読めませんでした。公開された閲覧ページか確かめてから、もう一度押してください。",
  IACHARA_REDIRECT_BLOCKED: "リンク先がいあきゃら以外のページへ移ったので、読むのをやめました。閲覧リンクを確かめてください。",
  IACHARA_LOADING: "いあきゃらのページの読み込みが終わりませんでした。時間をおいて、もう一度試してください。",
  IACHARA_PRIVATE: "非公開のシートは取り込めません。公開された閲覧リンクか確認してください。",
  IACHARA_EDITION_7: "7版のシートは取り込めません。6版のシートを選んでください。",
  IACHARA_PARSE_FAILED: "いあきゃらのページの項目を読み取れませんでした。キャラは変えていません。URLを確認してください。",
  NETWORK: "通信に失敗しました。接続を確認してください。",
};
export const characterMessage = (code: string, fallback: string) => SERVER_MESSAGES[code] ?? fallback;

/** 「最近の更新」表示用。 */
export function formatUpdated(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const same = date.toDateString() === now.toDateString();
  const pad = (n: number) => String(n).padStart(2, "0");
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return same ? `今日 ${time}` : `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${time}`;
}

/** 検索用に文字をそろえる: 全角英数・半角カナを NFKC でそろえ、小文字に、カタカナをひらがなに、空白を取り除く。 */
export function foldForSearch(text: string): string {
  return text.normalize("NFKC").toLowerCase()
    .replace(/[\u30a1-\u30f6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60))
    .replace(/\s+/g, "");
}

/**
 * 名前・ふりがな・職業・タグのどれかに検索の文字が入っているか。
 * 前からの一致（小文字にしただけの部分一致）に加えて、カタカナとひらがな・全角と半角・空白の違いを無視しても探す
 * （例: 「ナツメ」で ふりがな「なつめ」、「ｎｐｃ」で「NPC」）。前から見つかっていたものは今も必ず見つかる。
 */
export function matchesQuery(character: LibraryCharacter, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const folded = foldForSearch(q);
  return [character.name, character.data.furigana, character.data.occupation, ...character.tags]
    .some((text) => {
      const value = text ?? "";
      return value.toLowerCase().includes(q) || (folded !== "" && foldForSearch(value).includes(folded));
    });
}

/**
 * 「NPC」タグのあるキャラか（夏目さんの指定 2026-12-15: NPCタグのキャラだけを出すタブ）。
 * 全角・小文字の書き方（ＮＰＣ、npc）も同じタグとみなす。
 */
export const hasNpcTag = (character: LibraryCharacter) =>
  character.tags.some((tag) => tag.normalize("NFKC").trim().toUpperCase() === "NPC");

/** 削除はオーナーか作成者だけ（契約 5.4）。 */
export const canDelete = (character: LibraryCharacter, playerId: string) =>
  character.ownerPlayerId === playerId || character.creatorPlayerId === playerId;

// ---------- 能力値のロール（CoC6 の作成ルール。画面だけの機能で、契約には関わらない） ----------
export interface DiceFormula { dice: number; sides: number; bonus: number; label: string }
const formula = (dice: number, sides: number, bonus = 0): DiceFormula =>
  ({ dice, sides, bonus, label: `${dice}d${sides}${bonus ? `+${bonus}` : ""}` });
/** 個別に振るボタンの式（3d6・2d6+6・3d6+3）。 */
export const ROLL_FORMULAS: DiceFormula[] = [formula(3, 6), formula(2, 6, 6), formula(3, 6, 3)];
const [D3D6, D2D6P6, D3D6P3] = ROLL_FORMULAS as [DiceFormula, DiceFormula, DiceFormula];
/** 能力値ごとの標準の式（まとめて振るときに使う）。 */
export const ABILITY_ROLLS: Record<AbilityKey, DiceFormula> = {
  str: D3D6, con: D3D6, pow: D3D6, dex: D3D6, app: D3D6, siz: D2D6P6, int: D2D6P6, edu: D3D6P3,
};
/** 0 以上 1 未満の乱数。既定は crypto を使う（テストでは差し替える）。 */
export type Random = () => number;
export const cryptoRandom: Random = () => crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32;
export interface RollResult { formula: DiceFormula; dice: number[]; total: number }
export function rollFormula(f: DiceFormula, random: Random = cryptoRandom): RollResult {
  const faces = Array.from({ length: f.dice }, () => Math.min(f.sides, Math.floor(random() * f.sides) + 1));
  return { formula: f, dice: faces, total: faces.reduce((sum, face) => sum + face, 0) + f.bonus };
}
export const rollAllAbilities = (random: Random = cryptoRandom): [AbilityKey, RollResult][] =>
  ABILITY_KEYS.map((key) => [key, rollFormula(ABILITY_ROLLS[key], random)]);

/** 1行の欄（不動産の住所、契約 3.6）に入った改行を空白にする。CR/LF と Unicode の行区切り（U+2028・U+2029）が対象。 */
export const toOneLine = (value: string) => value.replace(/[\r\n\u2028\u2029]+/gu, " ");
