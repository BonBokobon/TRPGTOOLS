// 盤面の値の変更と見せ方の切り替え（TASKS 2-5 の画面側）。DOM を使わない部分だけをここに置き、テストする。
// 盤面で変えた値は盤面（snapshot）だけに残し、キャラ庫は変えない。キャラ庫へ持ち帰るのは手動反映（2-2）。
// 送る形は API_CONTRACT_M2 13節（#64）で決まったもの。盤面表示ステータス（13.7）もここで送る。
import type { BoardCharacter, BuiltinStatusId, CharacterStatus, RoomVariable } from "../../shared/models";
import { skillCurrentValue } from "../../shared/skills";
import { STATUS_LABELS } from "../characters/logic";
import {
  BUILTIN_STATUSES, MAX_ADDITIONAL_STATUSES, MAX_DISPLAYED_STATUSES, allStatuses, canWrite, isBuiltinStatus, isHidden, libraryMaxes, statusSettingsOf,
  type PresentedCharacter, type Viewer,
} from "./state";

type Presentation = BoardCharacter["secretPresentation"];

/**
 * 盤面の値を変えられるか。そのキャラを編集できる人全員（SPEC 3.11）: 全員に公開のキャラは観戦者以外、作成者のみ公開は作成者だけ。
 * 中身が隠されて届いたキャラ（作成者以外の秘匿キャラ・匿名キャラ）は変えられない。
 */
export function canEditValues(c: PresentedCharacter, viewer: Viewer): c is BoardCharacter {
  if (isHidden(c) || !canWrite(viewer)) return false;
  const mine = c.creatorPlayerId === viewer.playerId;
  if (c.secretPresentation === "anonymous" && !mine) return false;
  return (c.libraryVisibility === "everyone" || c.libraryVisibility === "spoiler") || mine;
}

/** 発言欄全体が「:名前」の入力途中のときだけ、選択後の文字列を返す。実行時の名前は登録どおり。 */
export function statusCommandCandidates(
  text: string, speaker: PresentedCharacter | null | undefined, viewer: Viewer, isMainTab: boolean,
): string[] {
  if (!isMainTab || !speaker || !canEditValues(speaker, viewer) || speaker.creatorPlayerId !== viewer.playerId) return [];
  const input = text.trimStart();
  if (!input.startsWith(":") || /[\r\n]/.test(text)) return [];
  const key = (name: string) => name.normalize("NFKC").toLowerCase();
  const prefix = key(input.slice(1).trimStart());
  // 「+」「-」「=」や空白を含む追加名もあるので、演算子では分割しない。
  return allStatuses(speaker)
    .filter(({ label }) => key(label).startsWith(prefix))
    .map(({ label }) => `:${label}`);
}

/**
 * 追加チャットパレットを編集できるか（API_CONTRACT_M2 §17）。値を変えられる人と同じ。
 * 例外として観戦者も、キャラクター管理画面で自分が作ったキャラの駒だけは編集できる（発言・ダイス・値の変更はできない）。
 * 見られない人にはサーバーが additionalPalette を送らないので、それも見る。
 */
export function canEditPalette(c: PresentedCharacter, viewer: Viewer): c is BoardCharacter {
  if (isHidden(c) || !Array.isArray(c.additionalPalette)) return false;
  return c.creatorPlayerId === viewer.playerId || (c.libraryVisibility === "everyone" && canEditValues(c, viewer));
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
  /** HP・MP・SAN の盤面だけの最大値。null はキャラクター管理画面の値を使う（API_CONTRACT_M2 13.7）。 */
  maxOverrides: Record<BuiltinStatusId, number | null>;
  /** 追加ステータス（登録順）。消したものは入れない。 */
  extras: DraftExtra[];
  /** 帯に出す順（HP・MP・SAN の id、追加ステータスの key）。 */
  displayed: string[];
}
/** 追加ステータスの下書き。key は既存なら id、新しく足したものは "new-1" など画面だけの名前。 */
export interface DraftExtra { key: string; id: string | null; label: string; current: number; max: number | null }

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
    ...statusDraftOf(c),
  };
}
function statusDraftOf(c: BoardCharacter): Pick<ValuesDraft, "maxOverrides" | "extras" | "displayed"> {
  const settings = statusSettingsOf(c);
  return {
    maxOverrides: { hp: settings.maxOverrides.hp ?? null, mp: settings.maxOverrides.mp ?? null, san: settings.maxOverrides.san ?? null },
    extras: settings.additionalStatuses.map((item) => ({ key: item.id, id: item.id, label: item.label, current: item.currentValue, max: item.maxValue })),
    displayed: [...settings.displayedStatusIds],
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

/** 盤面の値を変えるイベントの中身（API_CONTRACT_M2 13.2）。変わった値だけを、変えた後の値で送る。 */
export interface BoardValuesPatch {
  currentValues?: Partial<Record<"hp" | "mp" | "san", number | null>>;
  status?: CharacterStatus;
  skills?: { id: string; growthChecked: boolean }[];
  inventory?: { id: string; quantity: number }[];
  weapons?: { id: string; ammunitionCurrent?: number | null; durabilityCurrent?: number | null }[];
}

/** 変わった値の1行（確認の一覧とログに使う）。 */
export interface ValueChange { label: string; before: string; after: string; /** 数が増えたか減ったか（現在値だけ）。 */ delta: number | null; /** チャットに残らない変更（最大値・追加・削除・名前・帯の表示）。 */ quiet?: boolean }

const show = (v: number | null | undefined) => v === null || v === undefined ? "—" : String(v);
const numberChange = (label: string, before: number | null | undefined, after: number | null): ValueChange | null =>
  (before ?? null) === after ? null
    : { label, before: show(before), after: show(after), delta: before !== null && before !== undefined && after !== null ? after - before : null };

/**
 * 下書きと盤面の値を比べて、変わった値の一覧と送る中身を作る。
 * patch は update-values（13.2）の中身、settings は update-statuses（13.7）の設定の中身。変わっていなければ null。
 */
export function diffValues(c: BoardCharacter, draft: ValuesDraft): { changes: ValueChange[]; patch: BoardValuesPatch | null; settings: StatusSettingsPatch | null } {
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
  const valueChanges = changes.length;
  const status = diffStatuses(c, draft);
  // 現在値（HP・MP・SAN）の行のすぐ後ろに、追加ステータスの現在値の行を置く（ログと同じ並び）。
  const currents = changes.filter((ch) => ["HP", "MP", "SAN"].includes(ch.label));
  const rest = changes.filter((ch) => !["HP", "MP", "SAN"].includes(ch.label));
  return {
    changes: [...currents, ...status.changes.filter((ch) => !ch.quiet), ...rest, ...status.changes.filter((ch) => ch.quiet)],
    patch: valueChanges ? patch : null,
    settings: status.settings,
  };
}

// ---------- 盤面表示ステータス（2-3、API_CONTRACT_M2 13.7） ----------

/** update-statuses で送る設定の中身。現在値（currentValues）は送るときに足す。 */
export interface StatusSettingsPatch {
  maxOverrides?: Partial<Record<BuiltinStatusId, number | null>>;
  additionalStatuses?: (
    | { op: "add"; label: string; currentValue: number; maxValue: number | null }
    | { op: "update"; id: string; label?: string; currentValue?: number; maxValue?: number | null }
    | { op: "remove"; id: string }
  )[];
  displayedStatusIds?: string[];
}
const showMax = (v: number | null) => v === null ? "なし" : String(v);

/** 帯の表示を、サーバーが自動でそろえる形（消したものを抜き、新しく足したものを空きがある分だけ末尾へ）にしたもの。 */
function autoDisplayed(c: BoardCharacter, draft: ValuesDraft): string[] {
  const keys = new Set(draft.extras.map((e) => e.key));
  const shown = statusSettingsOf(c).displayedStatusIds.filter((id) => isBuiltinStatus(id) || keys.has(id));
  for (const e of draft.extras) if (e.id === null && shown.length < MAX_DISPLAYED_STATUSES) shown.push(e.key);
  return shown;
}
/** 下書きに、まだ送っていない追加ステータスがあるか。あるあいだは帯の表示と並びを変えられない（新しい ID は送るまで分からないため）。 */
export const hasNewExtras = (draft: ValuesDraft) => draft.extras.some((e) => e.id === null);
/** 帯の表示や並びを、サーバーが自動でそろえる形から変えたか。変えているあいだは追加ステータスを足せない。 */
export const displayEdited = (c: BoardCharacter, draft: ValuesDraft) => draft.displayed.join("\n") !== autoDisplayed(c, draft).join("\n");

function diffStatuses(c: BoardCharacter, draft: ValuesDraft): { changes: ValueChange[]; settings: StatusSettingsPatch | null } {
  const settings = statusSettingsOf(c);
  const library = libraryMaxes(c);
  const changes: ValueChange[] = [];
  const out: StatusSettingsPatch = {};
  const overrides: NonNullable<StatusSettingsPatch["maxOverrides"]> = {};
  for (const { id, label } of BUILTIN_STATUSES) {
    const before = settings.maxOverrides[id] ?? null;
    const after = draft.maxOverrides[id];
    if (before === after) continue;
    overrides[id] = after;
    changes.push({
      label: `${label}の最大値`, before: show(before ?? library[id]),
      after: after === null ? `${show(library[id])}（キャラクター管理画面の値）` : String(after), delta: null, quiet: true,
    });
  }
  if (Object.keys(overrides).length) out.maxOverrides = overrides;

  const ops: NonNullable<StatusSettingsPatch["additionalStatuses"]> = [];
  const kept = new Map(draft.extras.filter((e) => e.id !== null).map((e) => [e.id!, e]));
  for (const item of settings.additionalStatuses) {
    if (kept.has(item.id)) continue;
    ops.push({ op: "remove", id: item.id });
    changes.push({ label: `ステータス「${item.label}」を消す`, before: statusLine(item.currentValue, item.maxValue), after: "—", delta: null, quiet: true });
  }
  for (const item of settings.additionalStatuses) {
    const e = kept.get(item.id);
    if (!e) continue;
    const op: { op: "update"; id: string; label?: string; currentValue?: number; maxValue?: number | null } = { op: "update", id: item.id };
    const label = e.label.trim();
    if (label !== item.label) { op.label = label; changes.push({ label: "ステータスの名前", before: item.label, after: label, delta: null, quiet: true }); }
    if (e.current !== item.currentValue) { op.currentValue = e.current; changes.push({ label, before: String(item.currentValue), after: String(e.current), delta: e.current - item.currentValue }); }
    if (e.max !== item.maxValue) { op.maxValue = e.max; changes.push({ label: `${label}の最大値`, before: showMax(item.maxValue), after: showMax(e.max), delta: null, quiet: true }); }
    if (Object.keys(op).length > 2) ops.push(op);
  }
  for (const e of draft.extras) {
    if (e.id !== null) continue;
    const label = e.label.trim();
    ops.push({ op: "add", label, currentValue: e.current, maxValue: e.max });
    changes.push({ label: `ステータス「${label}」を足す`, before: "—", after: statusLine(e.current, e.max), delta: null, quiet: true });
  }
  if (ops.length) out.additionalStatuses = ops;

  if (displayEdited(c, draft)) {
    out.displayedStatusIds = draft.displayed.filter((key) => isBuiltinStatus(key) || kept.has(key));
    const name = (key: string) => BUILTIN_STATUSES.find((b) => b.id === key)?.label ?? draft.extras.find((e) => e.key === key)?.label.trim()
      ?? settings.additionalStatuses.find((item) => item.id === key)?.label ?? key;
    changes.push({ label: "帯に出すもの", before: settings.displayedStatusIds.map(name).join("・") || "なし", after: draft.displayed.map(name).join("・") || "なし", delta: null, quiet: true });
  }
  return { changes, settings: Object.keys(out).length ? out : null };
}
const statusLine = (current: number, max: number | null) => max === null ? String(current) : `${current} / ${max}`;

/** 追加ステータスの名前の確かめ。前後の空白を除いて1〜20文字、同じキャラで重ならない、HP・MP・SAN は使えない（13.7）。 */
export function extraLabelProblem(draft: ValuesDraft, key: string): string | null {
  const e = draft.extras.find((x) => x.key === key);
  if (!e) return null;
  const label = e.label.trim();
  if (!label) return "名前を入れてください。";
  if (Array.from(label).length > 20) return "名前は20文字までです。";
  if (label === "HP" || label === "MP" || label === "SAN") return `「${label}」は最初からあるので使えません。`;
  if (draft.extras.some((x) => x.key !== key && x.label.trim() === label)) return "同じ名前のステータスがあります。";
  return null;
}
/** ルーム変数と同じ名前なら、ダイスではルーム変数が先に使われることを知らせる（同名は使ってよい。13.7）。 */
export function extraLabelWarning(label: string, variables: Pick<RoomVariable, "name">[]): string | null {
  const name = label.trim();
  return name && variables.some((v) => v.name === name)
    ? `ルーム変数「${name}」と同じ名前です。ダイスの {${name}} ではルーム変数が先に使われます。` : null;
}
/** 新しく足すときの名前の確かめ（足す前に出す）。 */
export function newExtraProblem(draft: ValuesDraft, label: string): string | null {
  if (draft.extras.length >= MAX_ADDITIONAL_STATUSES) return `追加ステータスは${MAX_ADDITIONAL_STATUSES}件までです。`;
  return extraLabelProblem({ ...draft, extras: [...draft.extras, { key: "\u0000", id: null, label, current: 0, max: null }] }, "\u0000");
}
let newKey = 0;
/** 追加ステータスを下書きに足す。帯に空きがあれば末尾に出す（サーバーと同じ）。 */
export function addExtra(draft: ValuesDraft, label: string): DraftExtra {
  const e: DraftExtra = { key: `new-${++newKey}`, id: null, label: label.trim(), current: 0, max: null };
  draft.extras.push(e);
  if (draft.displayed.length < MAX_DISPLAYED_STATUSES) draft.displayed.push(e.key);
  return e;
}
/** 追加ステータスを下書きから消す。帯からも抜く（サーバーと同じ）。 */
export function removeExtra(draft: ValuesDraft, key: string): void {
  draft.extras = draft.extras.filter((e) => e.key !== key);
  draft.displayed = draft.displayed.filter((k) => k !== key);
}
/** 帯に出す・出さない。出すときは末尾に。8件を超えるときは出せない（false を返す）。 */
export function toggleDisplayed(draft: ValuesDraft, key: string, on: boolean): boolean {
  if (!on) { draft.displayed = draft.displayed.filter((k) => k !== key); return true; }
  if (draft.displayed.includes(key)) return true;
  if (draft.displayed.length >= MAX_DISPLAYED_STATUSES) return false;
  draft.displayed.push(key);
  return true;
}
/** 帯の並びを1つ上（-1）か下（+1）へ。 */
export function moveDisplayed(draft: ValuesDraft, key: string, step: -1 | 1): void {
  const i = draft.displayed.indexOf(key);
  const j = i + step;
  if (i < 0 || j < 0 || j >= draft.displayed.length) return;
  const next = [...draft.displayed];
  [next[i], next[j]] = [next[j]!, next[i]!];
  draft.displayed = next;
}
/** 下書きの1行の表示（STATES WINDOW のステータスの並び）。帯に出すものを出す順に、出さないものはその後ろに。 */
export interface StatusRow { key: string; label: string; builtin: boolean; displayed: boolean }
export function statusRows(draft: ValuesDraft): StatusRow[] {
  const all: StatusRow[] = [
    ...BUILTIN_STATUSES.map((b) => ({ key: b.id, label: b.label, builtin: true, displayed: false })),
    ...draft.extras.map((e) => ({ key: e.key, label: e.label.trim() || "（名前なし）", builtin: false, displayed: false })),
  ];
  const byKey = new Map(all.map((r) => [r.key, r]));
  const shown = draft.displayed.flatMap((k) => { const r = byKey.get(k); return r ? [{ ...r, displayed: true }] : []; });
  return [...shown, ...all.filter((r) => !draft.displayed.includes(r.key))];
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

/** HP・MP・SAN の今の最大値（盤面で変えた最大値を優先）。 */
export function maxValues(c: BoardCharacter): Record<"hp" | "mp" | "san", number | null> {
  const all = allStatuses(c);
  const max = (id: string) => all.find((v) => v.id === id)?.max ?? null;
  return { hp: max("hp"), mp: max("mp"), san: max("san") };
}

// ---------- 送るイベント（API_CONTRACT_M2 13節） ----------

/**
 * 盤面の値を変えるイベント（API_CONTRACT_M2 13.2）。値は変えた後の値で送り、開いたときの盤面キャラの revision を添える。
 * ほかの人が先に同じキャラの値を変えていたら、サーバーが断る想定（契約 4.3 の競合）。
 */
export function valuesEvent(c: BoardCharacter, patch: BoardValuesPatch, logValues: boolean) {
  // ログはサーバーが値の変更と同じ処理で書く（API_CONTRACT_M2 13.3）。画面は「チャットに残す」の状態だけを送る。
  return { kind: "board-character:update-values" as const, boardCharacterId: c.id, expectedBoardRevision: c.boardRevision, patch, logValues };
}

/**
 * 盤面表示ステータスを変えるイベント（API_CONTRACT_M2 13.7）。STATES WINDOW の「変える」1回分の HP・MP・SAN の現在値も一緒に送り、
 * サーバーは全部を一度に当てる（#76）。
 */
export function statusesEvent(c: BoardCharacter, settings: StatusSettingsPatch, currentValues: BoardValuesPatch["currentValues"], logValues: boolean, expectedBoardRevision = c.boardRevision) {
  return {
    kind: "board-character:update-statuses" as const, boardCharacterId: c.id, expectedBoardRevision,
    patch: { ...(currentValues && Object.keys(currentValues).length ? { currentValues } : {}), ...settings }, logValues,
  };
}

/**
 * 「変える」1回で送るイベント。設定（最大値・追加ステータス・帯の表示）が変わったときは update-statuses に現在値もまとめる。
 * 状態・成長チェック・所持品・武器は update-statuses に入らない（13.7）ので、一緒に変えたときはその後に update-values を続けて送る。
 * 2つ目は1つ目で boardRevision が1進んだ前提で送る（13.7: 設定変更で boardRevision は1だけ進む）。
 */
export function saveEvents(c: BoardCharacter, draft: ValuesDraft, logValues: boolean): BoardValuesEvent[] {
  const { patch, settings } = diffValues(c, draft);
  if (!settings) return patch ? [valuesEvent(c, patch, logValues)] : [];
  const { currentValues, ...rest } = patch ?? {};
  const events: BoardValuesEvent[] = [statusesEvent(c, settings, currentValues, logValues)];
  if (Object.keys(rest).length) events.push({ ...valuesEvent(c, rest, logValues), expectedBoardRevision: c.boardRevision + 1 });
  return events;
}

/** 見せ方を切り替えるイベント（API_CONTRACT_M2 13.4）。upsert では変えられない専用の操作（契約 1-1 の 4.1・4.4）。 */
export function presentationEvent(c: BoardCharacter, secretPresentation: Presentation) {
  return { kind: "board-character:set-presentation" as const, boardCharacterId: c.id, expectedBoardRevision: c.boardRevision, secretPresentation };
}
export type BoardValuesEvent = ReturnType<typeof valuesEvent> | ReturnType<typeof statusesEvent> | ReturnType<typeof presentationEvent>;

// ---------- ログ ----------

/**
 * 値の変更がログに残るキャラか。ほかの人にも名前と値が見えているキャラだけ（全員に公開、かつ名前と立ち絵で出している）。
 * 作成者のみ公開・匿名のキャラはサーバーがログを書かない（閑の決定 2026-12-19、API_CONTRACT_M2 13.3）。
 * 画面ではチェックを押せるかどうかと説明に使う。ログの本文はサーバーが作る。
 */
export const canLogValues = (c: BoardCharacter) => (c.libraryVisibility === "everyone" || c.libraryVisibility === "spoiler") && c.secretPresentation === "name-and-portrait";

// ---------- 見せ方の切り替え ----------

/** 見せ方を切り替える前に出す説明。 */
export function presentationNotes(c: BoardCharacter, to: Presentation): string[] {
  if (to === c.secretPresentation) return [];
  if (to === "anonymous") return [
    "ほかの人の画面では、名前・立ち絵・イメージカラー・値が「？？？」で隠れます。",
    "これからの発言のログは、あなたの画面でも「？？？」になります。前の発言のログは名前のまま残ります。",
  ];
  return [
    (c.libraryVisibility === "everyone" || c.libraryVisibility === "spoiler")
      ? "ほかの人の画面に、名前・立ち絵・イメージカラー・HP・MP・SAN が出るようになります。"
      : "ほかの人の画面に、名前・立ち絵・イメージカラーが出るようになります（キャラクター管理画面で作成者のみ公開なので、値は出ません）。",
    "これからの発言のログには名前が出ます。前の「？？？」のログは「？？？」のまま残ります。",
  ];
}
/**
 * 盤面での見せ方の呼び名。画面では「公開範囲設定」と呼び、選択肢は「全体公開」「作成者のみ」（夏目 12-28、見直し9）。
 * 隠れるもの（名前・立ち絵・イメージカラー・値）は presentationNotes の1か所で書く。
 */
export const PRESENTATION_LABELS: Record<Presentation, string> = { "name-and-portrait": "全体公開", anonymous: "作成者のみ" };
