import type { RoomVariable } from "./models";

type Definition = Pick<RoomVariable, "id" | "name" | "expression">;

export function orderedVariables(variables: Record<string, RoomVariable>) {
  return Object.values(variables).sort((a,b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
}

export function reorderedVariables(current: Record<string, RoomVariable>, ids: string[]) {
  return Object.fromEntries(ids.map((id,index) => [id, {...current[id],sortOrder:index+1}]));
}

export const VARIABLE_ERRORS = {
  VARIABLE_NAME_CONFLICT: "同じ名前のルーム変数があります。",
  ROOM_VARIABLE_NOT_FOUND: "そのルーム変数は見つかりません。",
  VARIABLE_LIMIT: "ルーム変数は50件までです。",
  VARIABLE_LABEL: "名前は1〜30文字で、波括弧や改行を含めずに入力してください。",
  VARIABLE_CYCLE: "ルーム変数が循環しています。参照先を確認してください。",
  VARIABLE_DEPTH: "ルーム変数の参照は2階層までです。",
  VARIABLE_VALUE: "数値は絶対値1兆以下、小数点以下6桁までです。ダイス式と参照元の個数・面数、0除算も確認してください。",
};

/** Include indirect callers in legacy rooms, even when the graph contains a cycle. */
export function variableCallers(definitions: Definition[], name: string): string[] {
  const reverse = new Map<string, Set<string>>();
  for (const item of definitions) {
    for (const [, target] of item.expression.matchAll(/\{([^{}]+)\}/g)) {
      const callers = reverse.get(target) ?? new Set<string>();
      callers.add(item.name);
      reverse.set(target, callers);
    }
  }
  const seen = new Set([name]);
  for (const target of seen) {
    for (const caller of reverse.get(target) ?? []) seen.add(caller);
  }
  seen.delete(name);
  return [...seen];
}

export function variableProblem(existing: Definition[], change: Definition,
  validExpression?: (expanded: string) => boolean): keyof typeof VARIABLE_ERRORS | undefined {
  const others = existing.filter(v => v.id !== change.id);
  if (others.length >= 50 && others.length === existing.length) return "VARIABLE_LIMIT";
  if (!change.name || /[{}\x00-\x1f\x7f\u2028\u2029]/.test(change.name) ||
      Array.from(new Intl.Segmenter("ja").segment(change.name)).length > 30) return "VARIABLE_LABEL";
  if (others.some(v => v.name === change.name)) return "VARIABLE_NAME_CONFLICT";
  const definitions = [...others, change];
  const values = new Map(definitions.map(v => [v.name,v.expression]));
  const affected = new Set([change.name, ...variableCallers(definitions, change.name)]);
  const old = existing.find(v => v.id === change.id);
  if (old && old.name !== change.name) {
    for (const caller of variableCallers(definitions, old.name)) affected.add(caller);
  }

  // Walk each affected root separately. Unresolved character labels stay
  // symbolic and consume no room-variable level.
  for (const root of affected) {
    let problem: keyof typeof VARIABLE_ERRORS | undefined;
    let remaining = 16384;
    function expand(name: string, path: string[]): string {
      if (problem) return "";
      if (path.includes(name)) { problem = "VARIABLE_CYCLE"; return ""; }
      if (path.length >= 2) { problem = "VARIABLE_DEPTH"; return ""; }
      const expression = values.get(name)!;
      remaining -= expression.length;
      if (remaining < 0) { problem = "VARIABLE_VALUE"; return ""; }
      return expression.replace(/\{([^{}]+)\}/g, (ref, key: string) =>
        values.has(key) ? "("+expand(key, [...path,name])+")" : ref);
    }
    const expanded = expand(root, []);
    if (problem) return problem;
    if (expanded.length > 16384 || (validExpression && !validExpression(expanded))) return "VARIABLE_VALUE";
  }
}
