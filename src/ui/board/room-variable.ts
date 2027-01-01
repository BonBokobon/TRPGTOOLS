import { variableCallers, variableProblem, VARIABLE_ERRORS } from "../../shared/room-variable";
import type { RoomRole, RoomVariable } from "../../shared/models";
import { isHidden, type BoardState } from "./state";
import type { OutgoingEvent } from "./connection";
import { askConfirm, type ConfirmText } from "../confirm";

type Mutation = Extract<OutgoingEvent, {kind:`room-variable:${string}`}>;

/** false は確認の取り消し、文字列は送信せずに表示する案内。確認を出すときだけ、答えを待つ。 */
export type Prepared = Mutation | string | false;
type Live = () => BoardState | null | undefined;

/** 確認を出しているあいだに、KPの別の画面で変わった・消えた変数には送らない。 */
async function confirmed(text:ConfirmText, targets:RoomVariable[], live:Live):Promise<true | string | false> {
  if (!await askConfirm(text)) return false;
  const now = live()?.variables;
  return !!now && targets.every(v => now[v.id]?.updatedAt === v.updatedAt)
    || "確認しているあいだに変数が変わりました。今の内容を見て、もう一度やり直してください。";
}

/** undefined は通常の送信へ。 */
export function prepareVariable(text:string, live:() => BoardState, role:RoomRole, main:boolean):Prepared | Promise<Prepared> | undefined {
  const line = text.trim();
  if (!/^\/\s*var(?:\s|$)/i.test(line)) return;
  if (role !== "kp") return "ルーム変数を変更できるのはKPだけです。";
  if (!main) return "ルーム変数の変更はメインで行ってください。変更内容は全員に表示されます。";
  const match = /^\/[ \t　]+var[ \t　]+(\S+)(?:[ \t　]+(.+))?$/.exec(line);
  if (!match || /[\r\n\u2028\u2029]/.test(text)) return "「/ var 目標値 60」のように1行で入力してください。削除は「/ var 目標値」です。";
  const [,name,expression] = match;
  const definitions = Object.values(live().variables);
  const old = definitions.find(v => v.name === name);
  if (!expression) {
    if (!old) return VARIABLE_ERRORS.ROOM_VARIABLE_NOT_FOUND;
    return prepareRemoval(live, [old]);
  }
  return prepareSave(live, old, name, expression);
}

export async function prepareRemoval(live:() => BoardState, targets:RoomVariable[]):Promise<Prepared> {
  const ids = targets.map(v => v.id);
  const names = new Set(targets.map(v => v.name));
  const definitions = Object.values(live().variables);
  const users = new Set(targets.flatMap(v => variableCallers(definitions,v.name)).filter(n => !names.has(n)));
  const warning = users.size ? "参照している変数　"+[...users].join("、")+"\nキャラにも値がない場合は0になります。" : "";
  const one = targets.length === 1;
  const answer = await confirmed({
    title: one ? `ルーム変数「${targets[0].name}」を削除しますか？` : `ルーム変数を${targets.length}件削除しますか？`,
    body: [one ? `今の値　${targets[0].expression}` : targets.map(v => `「${v.name}」（${v.expression}）`).join("、"), warning].filter(Boolean).join("\n"),
    cancel: "やめる", ok: "削除する",
  }, targets, live);
  if (answer !== true) return answer;
  return ids.length === 1 ? {kind:"room-variable:remove",variableId:ids[0]} as const
    : {kind:"room-variable:remove-many",variableIds:ids} as const;
}

export function prepareSave(live:() => BoardState, old:RoomVariable | undefined, name:string, expression:string):Prepared | Promise<Prepared> {
  const state = live();
  const definitions = Object.values(state.variables);
  if (!expression) return "値を入力してください。";
  if (expression.length > 1000 || name.length > 100) return "名前は30文字、値は1000文字以内で入力してください。";
  const variable = {id:old?.id ?? crypto.randomUUID(),name,expression};
  const problem = variableProblem(definitions,variable);
  if (problem) return VARIABLE_ERRORS[problem];
  const questions:ConfirmText[] = [];
  if (old && old.name !== name) {
    const users = variableCallers(definitions, old.name);
    questions.push({
      title: `「${old.name}」を「${name}」に変更しますか？`,
      body: (users.length ? "参照している変数　"+users.join("、")+"\n" : "")+`式の {${old.name}} は書き換えません。キャラにも値がなければ0になります。`,
      cancel: "編集に戻る", ok: "名前を変える", danger: false,
    });
  }
  const conflict = old?.name !== name && state.characters.some(c => !isHidden(c) && (
    ["HP","MP","SAN"].includes(name) || c.statusSettings?.additionalStatuses.some(s=>s.label===name) ||
    Object.keys(c.snapshot.abilities ?? {}).some(k=>k.toUpperCase()===name) || c.snapshot.skills?.some(s=>s.name===name)
  ));
  if (conflict) questions.push({
    title: `「${name}」はキャラにもあります。`, body: `全員の {${name}} で、ルーム変数の値を使うようになります。`,
    cancel: "編集に戻る", ok: "ルーム変数を優先する", danger: false,
  });
  const event = {kind:"room-variable:upsert",variable} as const;
  return questions.length ? askAll(questions, old, live, event) : event;
}
async function askAll(questions:ConfirmText[], old:RoomVariable | undefined, live:Live, event:Mutation):Promise<Prepared> {
  for (const question of questions) {
    const answer = await confirmed(question, old ? [old] : [], live);
    if (answer !== true) return answer;
  }
  return event;
}
