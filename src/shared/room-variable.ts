import type { RoomVariable } from "./models";

type Definition = Pick<RoomVariable, "id" | "name" | "expression">;

export const VARIABLE_ERRORS = {
  VARIABLE_NAME_CONFLICT: "同じ名前のルーム変数があります。",
  ROOM_VARIABLE_NOT_FOUND: "そのルーム変数は見つかりません。",
  VARIABLE_LIMIT: "ルーム変数は50件までです。",
  VARIABLE_LABEL: "名前は1〜30文字で、波括弧や改行を含めずに入力してください。",
  VARIABLE_CYCLE: "ルーム変数が循環しています。参照先を確認してください。",
  VARIABLE_DEPTH: "ルーム変数の参照は2階層までです。",
  VARIABLE_VALUE: "数値は絶対値1兆以下、小数点以下6桁までです。ダイス式と参照元の個数・面数、0除算も確認してください。",
};

// Validate the changed definition and every caller, including forward references
// that become room variables only after this save. Character values are leaves.
export function variableProblem(existing: Definition[], change: Definition): keyof typeof VARIABLE_ERRORS | undefined {
  const others = existing.filter(v => v.id !== change.id);
  if (others.length >= 50 && others.length === existing.length) return "VARIABLE_LIMIT";
  if (!change.name || /[{}\x00-\x1f\x7f\u2028\u2029]/.test(change.name) ||
      Array.from(new Intl.Segmenter("ja").segment(change.name)).length > 30) return "VARIABLE_LABEL";
  if (others.some(v => v.name === change.name)) return "VARIABLE_NAME_CONFLICT";
  const definitions = [...others, change];
  const names = new Set(definitions.map(v => v.name));
  const refs = new Map(definitions.map(v => [v.name, Array.from(v.expression.matchAll(/\{([^{}]+)\}/g), m => m[1]).filter(name => names.has(name))]));
  const targets = refs.get(change.name)!;
  const callers = others.filter(v => refs.get(v.name)!.includes(change.name));
  if (targets.includes(change.name) || callers.some(v => targets.includes(v.name))) return "VARIABLE_CYCLE";
  if (targets.some(name => refs.get(name)!.length) || (targets.length && callers.length) ||
      callers.some(v => others.some(w => refs.get(w.name)!.includes(v.name)))) return "VARIABLE_DEPTH";
}
