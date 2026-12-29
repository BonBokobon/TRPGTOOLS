import { variableProblem, VARIABLE_ERRORS } from "../../shared/room-variable";
import type { RoomRole } from "../../shared/models";
import { isHidden, type BoardState } from "./state";
import type { OutgoingEvent } from "./connection";

type Mutation = Extract<OutgoingEvent, {kind:"room-variable:upsert"|"room-variable:remove"}>;

/** undefined は通常の送信へ、false は確認の取り消し、文字列は送信せずに表示する案内。 */
export function prepareVariable(text:string, state:BoardState, role:RoomRole, main:boolean):Mutation | string | false | undefined {
  const line = text.trim();
  if (!/^\/\s*var(?:\s|$)/.test(line)) return;
  if (role !== "kp") return "ルーム変数を変更できるのはKPだけです。";
  if (!main) return "ルーム変数の変更はメインで行ってください。変更内容は全員に表示されます。";
  const match = /^\/[ \t　]+var[ \t　]+(\S+)(?:[ \t　]+(.+))?$/.exec(line);
  if (!match || /[\r\n\u2028\u2029]/.test(text)) return "「/ var 目標値 60」のように1行で入力してください。削除は「/ var 目標値」です。";
  const [,name,expression] = match;
  const definitions = Object.values(state.variables);
  const old = definitions.find(v => v.name === name);
  if (!expression) {
    if (!old) return VARIABLE_ERRORS.ROOM_VARIABLE_NOT_FOUND;
    const users = definitions.filter(v => v.expression.includes("{"+name+"}")).map(v => v.name);
    const warning = users.length ? "\n参照している変数　"+users.join("、")+"\nキャラにも値がない場合は0になります。" : "";
    if (!window.confirm(`ルーム変数「${name}」（${old.expression}）を削除しますか？${warning}`)) return false;
    return {kind:"room-variable:remove",variableId:old.id};
  }
  if (expression.length > 1000 || name.length > 100) return "名前は30文字、値は1000文字以内で入力してください。";
  const variable = {id:old?.id ?? crypto.randomUUID(),name,expression};
  const problem = variableProblem(definitions,variable);
  if (problem) return VARIABLE_ERRORS[problem];
  const conflict = !old && state.characters.some(c => !isHidden(c) && (
    ["HP","MP","SAN"].includes(name) || c.statusSettings?.additionalStatuses.some(s=>s.label===name) ||
    Object.keys(c.snapshot.abilities ?? {}).some(k=>k.toUpperCase()===name) || c.snapshot.skills?.some(s=>s.name===name)
  ));
  if (conflict && !window.confirm(`「${name}」はキャラにもあります。全員の {${name}} でルーム変数を優先しますか？`)) return false;
  return {kind:"room-variable:upsert",variable};
}
