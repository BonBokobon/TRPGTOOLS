import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
// d1-auth.integration.test.ts の SQL 分割と同じもの（あちらは GPT 担当なので編集していない）。
function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let quote: "'" | '"' | "`" | "]" | null = null;
  let lineComment = false;
  let blockComment = false;
  let triggerBody = false;
  let triggerBeginDepth = 0;

  for (let i = 0; i < sql.length; i += 1) {
    const char = sql[i];
    const next = sql[i + 1];

    if (lineComment) {
      if (char === "\n") { lineComment = false; current += char; }
      continue;
    }
    if (blockComment) {
      if (char === "*" && next === "/") { blockComment = false; i += 1; }
      continue;
    }
    if (quote) {
      current += char;
      if ((quote === "]" && char === "]") || (quote !== "]" && char === quote)) {
        if (next === quote && quote !== "]") { current += next; i += 1; }
        else quote = null;
      }
      continue;
    }
    if (char === "-" && next === "-") { lineComment = true; i += 1; continue; }
    if (char === "/" && next === "*") { blockComment = true; i += 1; continue; }
    if (char === "'" || char === '"' || char === "`") { quote = char; current += char; continue; }
    if (char === "[") { quote = "]"; current += char; continue; }

    current += char;
    const wordMatch = sql.slice(i).match(/^[A-Za-z_]+/);
    if (wordMatch) {
      const word = wordMatch[0].toUpperCase();
      if (!triggerBody && /\bCREATE\s+(TEMP\s+|TEMPORARY\s+)?TRIGGER\b/i.test(current)) {
        triggerBody = true;
      }
      if (triggerBody && word === "BEGIN") triggerBeginDepth += 1;
      if (triggerBody && word === "END") triggerBeginDepth -= 1;
      i += wordMatch[0].length - 1;
      current += wordMatch[0].slice(1);
      continue;
    }
    if (char === ";" && (!triggerBody || triggerBeginDepth <= 0)) {
      const statement = current.trim();
      if (statement) statements.push(statement);
      current = "";
      triggerBody = false;
      triggerBeginDepth = 0;
    }
  }
  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

export async function applyMigrations(db: D1Database, include: (name: string) => boolean = () => true): Promise<void> {
  const directory = resolve(process.cwd(), "migrations");
  for (const filename of readdirSync(directory).filter((name) => /^\d+.*\.sql$/.test(name)).sort()) {
    if (!include(filename)) continue;
    for (const statement of splitSqlStatements(readFileSync(resolve(directory, filename), "utf8"))) {
      if (!/^PRAGMA\s+foreign_keys\s*=\s*ON\s*$/i.test(statement.trim())) await db.prepare(statement).run();
    }
  }
}
