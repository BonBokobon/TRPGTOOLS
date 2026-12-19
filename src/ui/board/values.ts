// 盤面の値の変更と見せ方の切り替え（TASKS 2-5 の画面側）。DOM を使わない部分だけをここに置き、テストする。
// 盤面で変えた値は盤面（snapshot）だけに残し、キャラ庫は変えない。キャラ庫へ持ち帰るのは手動反映（2-2）。
// サーバーのイベント（GPT 担当）はまだ無いので、送る形はここで仮に決めている（PR 本文の仮置きの一覧を参照）。
import type { BoardCharacter, CharacterStatus } from "../../shared/models";
import { skillCurrentValue } from "../../shared/skills";
import { STATUS_LABELS } from "../characters/logic";
import { canWrite, isHidden, resourceValues, type PresentedCharacter, type Viewer } from "./state";

type Presentation = BoardCharacter["secretPresentation"];

/**
 * 盤面の値を変えられるか。そのキャラを編集できる人全員（SPEC 3.11）: 全員に公開のキャラは観戦者以外、作成者のみ公開は作成者だけ。
 * 中身が隠されて届いたキャラ（作成者以外の秘匿キャラ・匿名キャラ）は変えられない。
 */
export function canEditValues(c: PresentedCharacter, viewer: Viewer): c is BoardCharacter {
  if (isHidden(c) || !canWrite(viewer)) return false;
  const mine = c.creatorPlayerId === viewer.playerId;
  if (c.secretPresentation === "anonymous" && !mine) return false;
  return c.libraryVisibility === "everyone" || mine;
}

/** 見せ方（名前と立ち絵／？？？）を切り替えられるか。作成者本人だけ（SPEC 3.11、契約 1-1 の 4.4）。観戦中はできない。 */
export function canSwitchPresentation(c: PresentedCharacter, viewer: Viewer): c is BoardCharacter {
  return !isHidden(c) && canWrite(viewer) && c.creatorPlayerId === viewer.playerId;
}

// ---------- 値の下書き ----------

/** 盤面の値の画面で変えられる値。ダイアログを開いたときの盤面の値から作り、送る前に元と比べる。 */
export interface ValuesDraft {
  hp: number | null;
  mp: number | null;
  san: number | null;
  status: CharacterStatus;
  /** 技能ID → 成長チェック。 */
  growth: Record<string, boolean>;
  /** 所持品ID → 個数。 */
  quantity: Record<string, number>;
  /** 武器ID → 装弾数・耐久の今の値。 */
  ammunition: Record<string, number | null>;
  durability: Record<string, number | null>;
}

export function draftOf(c: BoardCharacter): ValuesDraft {
  const s = c.snapshot;
  return {
    hp: s.derived?.hp?.current ?? null,
    mp: s.derived?.mp?.current ?? null,
    san: s.derived?.san?.current ?? null,
    status: s.status,
    growth: Object.fromEntries((s.skills ?? []).map((k) => [k.id, k.growthChecked])),
    quantity: Object.fromEntries((s.inventory ?? []).map((i) => [i.id, i.quantity])),
    ammunition: Object.fromEntries((s.weapons ?? []).map((w) => [w.id, w.ammunition?.current ?? null])),
    durability: Object.fromEntries((s.weapons ?? []).map((w) => [w.id, w.durability?.current ?? null])),
  };
}

/**
 * 数を足し引きした後の値。空欄は 0 から数える。
 * 現在値（HP・MP・SAN）が取れる範囲。最大値を超えても、0 を下回ってもよい（閑の決定 2026-12-19、API_CONTRACT_M2 13.2）。
 * 型として安全な範囲だけ決めておく。
 */
export const CURRENT_VALUE_LIMIT = 1_000_000_000;
/** 現在値（HP・MP・SAN）を増減する。マイナスも最大値超えも許す。 */
export function stepCurrentValue(value: number | null, step: number): number {
  return Math.max(-CURRENT_VALUE_LIMIT, Math.min(CURRENT_VALUE_LIMIT, (value ?? 0) + step));
}
/** 所持品の数・装弾数・耐久を増減する。こちらは 0 から 1,000,000,000 まで（API_CONTRACT_M2 13.2）。 */
export function stepCount(value: number | null, step: number): number {
  return Math.max(0, Math.min(CURRENT_VALUE_LIMIT, (value ?? 0) + step));
}

/** 盤面の値を変えるイベントの中身（仮）。変わった値だけを、変えた後の値で送る。 */
export interface BoardValuesPatch {
  currentValues?: Partial<Record<"hp" | "mp" | "san", number | null>>;
  status?: CharacterStatus;
  skills?: { id: string; growthChecked: boolean }[];
  inventory?: { id: string; quantity: number }[];
  weapons?: { id: string; ammunitionCurrent?: number | null; durabilityCurrent?: number | null }[];
}

/** 変わった値の1行（確認の一覧とログに使う）。 */
export interface ValueChange { label: string; before: string; after: string; /** 数が増えたか減ったか（現在値だけ）。 */ delta: number | null }

const show = (v: number | null | undefined) => v === null || v === undefined ? "—" : String(v);
const numberChange = (label: string, before: number | null | undefined, after: number | null): ValueChange | null =>
  (before ?? null) === after ? null
    : { label, before: show(before), after: show(after), delta: before !== null && before !== undefined && after !== null ? after - before : null };

/** 下書きと盤面の値を比べて、変わった値の一覧と送る中身を作る。何も変わっていなければ patch は null。 */
export function diffValues(c: BoardCharacter, draft: ValuesDraft): { changes: ValueChange[]; patch: BoardValuesPatch | null } {
  const s = c.snapshot;
  const changes: ValueChange[] = [];
  const patch: BoardValuesPatch = {};
  const current: NonNullable<BoardValuesPatch["currentValues"]> = {};
  for (const [key, label] of [["hp", "HP"], ["mp", "MP"], ["san", "SAN"]] as const) {
    const change = numberChange(label, s.derived?.[key]?.current, draft[key]);
    if (change) { changes.push(change); current[key] = draft[key]; }
  }
  if (Object.keys(current).length) patch.currentValues = current;
  if (draft.status !== s.status) {
    changes.push({ label: "状態", before: STATUS_LABELS[s.status], after: STATUS_LABELS[draft.status], delta: null });
    patch.status = draft.status;
  }
  const skills: NonNullable<BoardValuesPatch["skills"]> = [];
  for (const skill of s.skills ?? []) {
    const after = draft.growth[skill.id];
    if (after === undefined || after === skill.growthChecked) continue;
    skills.push({ id: skill.id, growthChecked: after });
    changes.push({ label: `成長チェック: ${skillName(skill, s.nativeLanguageName)}`, before: skill.growthChecked ? "あり" : "なし", after: after ? "あり" : "なし", delta: null });
  }
  if (skills.length) patch.skills = skills;
  const inventory: NonNullable<BoardValuesPatch["inventory"]> = [];
  for (const item of s.inventory ?? []) {
    const after = draft.quantity[item.id];
    if (after === undefined) continue;
    const change = numberChange(`${item.name || "所持品"}の数`, item.quantity, after);
    if (change) { changes.push({ ...change, delta: null }); inventory.push({ id: item.id, quantity: after }); }
  }
  if (inventory.length) patch.inventory = inventory;
  const weapons: NonNullable<BoardValuesPatch["weapons"]> = [];
  for (const weapon of s.weapons ?? []) {
    const entry: NonNullable<BoardValuesPatch["weapons"]>[number] = { id: weapon.id };
    const ammo = draft.ammunition[weapon.id];
    const ammoChange = ammo === undefined ? null : numberChange(`${weapon.name || "武器"}の装弾数`, weapon.ammunition?.current, ammo);
    if (ammoChange) { changes.push({ ...ammoChange, delta: null }); entry.ammunitionCurrent = ammo; }
    const dur = draft.durability[weapon.id];
    const durChange = dur === undefined ? null : numberChange(`${weapon.name || "武器"}の耐久`, weapon.durability?.current, dur);
    if (durChange) { changes.push({ ...durChange, delta: null }); entry.durabilityCurrent = dur; }
    if (ammoChange || durChange) weapons.push(entry);
  }
  if (weapons.length) patch.weapons = weapons;
  return { changes, patch: changes.length ? patch : null };
}

/** 技能の表示名。母国語は探索者の言語名を添える（キャラ庫と同じ）。 */
export function skillName(skill: { key: string | null; name: string; specialty: string | null }, nativeLanguageName: string): string {
  if (skill.key === "nativeLanguage") return `母国語（${nativeLanguageName || "日本語"}）`;
  return skill.specialty ? `${skill.name}（${skill.specialty}）` : skill.name;
}

/** 成長チェックの一覧の1行。技能値が 0 の技能は「技能値のある技能だけ」で隠す。 */
export interface GrowthRow { id: string; label: string; value: number; checked: boolean }
export function growthRows(c: BoardCharacter, draft: ValuesDraft, query = "", onlyWithValue = true): GrowthRow[] {
  const q = query.trim().toLowerCase();
  return (c.snapshot.skills ?? [])
    .map((skill) => ({ id: skill.id, label: skillName(skill, c.snapshot.nativeLanguageName), value: skillCurrentValue(skill), checked: draft.growth[skill.id] ?? skill.growthChecked }))
    .filter((row) => !q || row.label.toLowerCase().includes(q))
    // 成長チェックが付いている技能は、技能値が 0 でも出す（外せるように）。
    .filter((row) => !onlyWithValue || row.value > 0 || row.checked);
}

/** 現在値の行（HP・MP・SAN）。最大値は表示だけで、ここでは変えない。 */
export function maxValues(c: BoardCharacter): Record<"hp" | "mp" | "san", number | null> {
  const [hp, mp, san] = resourceValues(c);
  return { hp: hp?.max ?? null, mp: mp?.max ?? null, san: san?.max ?? null };
}

// ---------- 送るイベント（仮） ----------

/**
 * 盤面の値を変えるイベント（仮の名前と形）。値は変えた後の値で送り、開いたときの盤面キャラの revision を添える。
 * ほかの人が先に同じキャラの値を変えていたら、サーバーが断る想定（契約 4.3 の競合）。
 */
export function valuesEvent(c: BoardCharacter, patch: BoardValuesPatch, logValues: boolean) {
  // ログはサーバーが値の変更と同じ処理で書く（API_CONTRACT_M2 13.3）。画面は「チャットに残す」の状態だけを送る。
  return { kind: "board-character:update-values" as const, boardCharacterId: c.id, expectedBoardRevision: c.boardRevision, patch, logValues };
}

/** 見せ方を切り替えるイベント（仮の名前と形）。upsert では変えられない専用の操作（契約 1-1 の 4.1・4.4）。 */
export function presentationEvent(c: BoardCharacter, secretPresentation: Presentation) {
  return { kind: "board-character:set-presentation" as const, boardCharacterId: c.id, expectedBoardRevision: c.boardRevision, secretPresentation };
}
export type BoardValuesEvent = ReturnType<typeof valuesEvent> | ReturnType<typeof presentationEvent>;

// ---------- ログ ----------

/**
 * 値の変更がログに残るキャラか。ほかの人にも名前と値が見えているキャラだけ（全員に公開、かつ名前と立ち絵で出している）。
 * 作成者のみ公開・匿名のキャラはサーバーがログを書かない（閑の決定 2026-12-19、API_CONTRACT_M2 13.3）。
 * 画面ではチェックを押せるかどうかと説明に使う。ログの本文はサーバーが作る。
 */
export const canLogValues = (c: BoardCharacter) => c.libraryVisibility === "everyone" && c.secretPresentation === "name-and-portrait";

// ---------- 見せ方の切り替え ----------

/** 見せ方を切り替える前に出す説明。 */
export function presentationNotes(c: BoardCharacter, to: Presentation): string[] {
  if (to === c.secretPresentation) return [];
  if (to === "anonymous") return [
    "ほかの人の画面では、名前・立ち絵・イメージカラー・値が「？？？」で隠れます。",
    "カードは位置も並び順もそのままで「？？？」に変わるので、ほかの人にもどのキャラが「？？？」になったかは分かります。",
    "これからの発言のログは、あなたの画面でも「？？？」になります。前の発言のログは名前のまま残ります。",
  ];
  return [
    c.libraryVisibility === "everyone"
      ? "ほかの人の画面に、名前・立ち絵・イメージカラー・HP・MP・SAN が出るようになります。"
      : "ほかの人の画面に、名前・立ち絵・イメージカラーが出るようになります（作成者のみ公開なので、値は出ません）。",
    "これからの発言のログには名前が出ます。前の「？？？」のログは「？？？」のまま残ります。",
  ];
}
export const PRESENTATION_LABELS: Record<Presentation, string> = { "name-and-portrait": "名前と立ち絵を見せる", anonymous: "？？？で出す" };
