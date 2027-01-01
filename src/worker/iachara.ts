import { readIacharaView } from "./iachara-view";
import { readIacharaPortrait } from "./iachara-portrait";
import { authenticate, type Env } from "./auth";

type BrowserContentResult = {
  success?: boolean;
  result?: string;
  errors?: Array<{ code?: number; message?: string }>;
  status?: number;
  meta?: {
    finalUrl?: string;
    redirectChain?: Array<string | { url?: string }>;
    status?: number;
  };
};

const fail = (status: number, code: string, message: string) => {
  if (code.startsWith("IACHARA_")) console.warn(code);
  return Response.json({ ok: false, error: { code, message } }, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
};
const ok = (data: unknown) =>
  Response.json({ ok: true, data }, { headers: { "Cache-Control": "private, no-store" } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const VIEW_PATH = /^\/view\/[0-9]+\/?$/;
const MAX_HTML_BYTES = 5 * 1024 * 1024;
const htmlWithinLimit = (html: string) =>
  html.length <= MAX_HTML_BYTES && new TextEncoder().encode(html).byteLength <= MAX_HTML_BYTES;

const INFO_LABELS = new Set([
  "ふりがな", "職業", "年齢", "性別", "身長", "体重", "出身", "誕生日",
  "髪の色", "瞳の色", "肌の色",
]);
type AbilityKey = "str" | "con" | "pow" | "dex" | "app" | "siz" | "int" | "edu";
const ABILITY_LABELS: Record<AbilityKey, string[]> = {
  str: ["str", "筋力"],
  con: ["con", "体力"],
  pow: ["pow", "精神力"],
  dex: ["dex", "敏捷"],
  app: ["app", "外見"],
  siz: ["siz", "体格"],
  int: ["int", "知性", "知力"],
  edu: ["edu", "教育"],
};
const DERIVED_LABELS: Record<string, string[]> = {
  san: ["san", "正気度", "正気"],
  hp: ["hp", "耐久力", "耐久力現在", "耐久力現在値", "耐久値"],
  mp: ["mp", "マジックポイント", "魔力"],
  damageBonus: ["db", "ダメージボーナス"],
  idea: ["アイデア", "idea"],
  luck: ["幸運", "luck"],
  knowledge: ["知識", "knowledge"],
};
const NORMALIZE_LABEL = (value: string) =>
  value.normalize("NFKC").toLowerCase().replace(/[\s　:：()（）［］\[\]・]/g, "");

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;|&#160;|&#xA0;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, n: string) => String.fromCodePoint(parseInt(n, 16)));
}

function cellText(html: string): string {
  return decodeEntities(html
    .replace(/<(script|style|svg|noscript|template)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
  ).trim();
}

type TableRow = string[];
function readTables(html: string): TableRow[][] {
  const tables: TableRow[][] = [];
  for (const table of html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    const rows: TableRow[] = [];
    for (const row of table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells = [...row[1].matchAll(/<(td|th)\b[^>]*>([\s\S]*?)<\/\1>/gi)]
        .map((cell) => cellText(cell[2]));
      if (cells.length) rows.push(cells);
    }
    if (rows.length) tables.push(rows);
  }
  return tables;
}

function readPairs(html: string, tables: TableRow[][]): Map<string, string> {
  const pairs = new Map<string, string>();
  const add = (label: string, value: string) => {
    const key = NORMALIZE_LABEL(label);
    if (key && value && !pairs.has(key)) pairs.set(key, value);
  };
  for (const rows of tables) {
    if (isSkillTable(rows)) continue;
    for (const row of rows) {
      for (let i = 0; i + 1 < row.length; i += 2) add(row[i], row[i + 1]);
    }
  }
  for (const match of html.matchAll(/<dt\b[^>]*>([\s\S]*?)<\/dt>\s*<dd\b[^>]*>([\s\S]*?)<\/dd>/gi)) {
    add(cellText(match[1]), cellText(match[2]));
  }
  return pairs;
}

function lookup(pairs: Map<string, string>, aliases: string[]): string | null {
  // ラベルの部分一致は「体力」と「耐久力」のような別項目を誤認するため使わない。
  for (const alias of aliases) {
    const value = pairs.get(NORMALIZE_LABEL(alias));
    if (value !== undefined) return value;
  }
  return null;
}

function firstInteger(value: string | null): number | null {
  if (value === null) return null;
  const match = value.normalize("NFKC").replace(/,/g, "").match(/-?\d+/);
  if (!match) return null;
  const number = Number(match[0]);
  return Number.isSafeInteger(number) && number >= 0 && number <= 10000 ? number : null;
}

function requiredInteger(pairs: Map<string, string>, aliases: string[], field: string): number {
  const value = firstInteger(lookup(pairs, aliases));
  if (value === null) throw new Error(`missing:${field}`);
  return value;
}

function splitSkillName(raw: string): { name: string; specialty: string | null } {
  const value = raw.trim();
  const match = value.match(/^(.+?)[（(〈《](.+?)[）)〉》]$/);
  if (!match) return { name: value, specialty: null };
  return { name: match[1].trim(), specialty: match[2].trim() || null };
}

function isSkillTable(rows: TableRow[]): boolean {
  return rows.some((row) => {
    const labels = row.map(NORMALIZE_LABEL);
    return ["初期", "初期値"].some((x) => labels.includes(NORMALIZE_LABEL(x))) &&
      labels.includes("職業") && labels.includes("興味") && labels.includes("成長") &&
      (labels.includes("他") || labels.includes("その他")) && labels.includes("合計");
  });
}

function parseSkills(tables: TableRow[][]): Array<{
  name: string; specialty: string | null; base: number; occupation: number;
  interest: number; growth: number; other: number; total: number;
}> {
  for (const rows of tables) {
    const headerIndex = rows.findIndex((row) => {
      const labels = row.map(NORMALIZE_LABEL);
      return ["初期", "初期値"].some((x) => labels.includes(NORMALIZE_LABEL(x))) &&
        labels.includes("職業") && labels.includes("興味") && labels.includes("成長") &&
        (labels.includes("他") || labels.includes("その他")) && labels.includes("合計");
    });
    if (headerIndex < 0) continue;
    const header = rows[headerIndex].map(NORMALIZE_LABEL);
    const index = (labels: string[]) => header.findIndex((x) => labels.includes(x));
    const columns = {
      base: index(["初期", "初期値"]),
      occupation: index(["職業"]),
      interest: index(["興味"]),
      growth: index(["成長"]),
      other: index(["他", "その他"]),
      total: index(["合計"]),
    };
    const nameIndex = header.findIndex((_x, i) => !Object.values(columns).includes(i));
    if (nameIndex < 0 || Object.values(columns).some((i) => i < 0)) throw new Error("skill-header");
    const result = [];
    for (const row of rows.slice(headerIndex + 1)) {
      if (row.length <= Math.max(nameIndex, ...Object.values(columns))) continue;
      const rawName = row[nameIndex].trim();
      if (!rawName || /^(技能|技能名|合計|小計)$/.test(rawName)) continue;
      const read = (key: keyof typeof columns) => {
        const text = row[columns[key]]?.normalize("NFKC").replace(/,/g, "").trim() ?? "";
        if (!text || text === "-" || text === "—") return 0;
        const pattern = key === "other" ? /^-?\d+$/ : /^\d+$/;
        if (!pattern.test(text)) throw new Error("skill-number");
        const n = Number(text);
        if (!Number.isSafeInteger(n) || Math.abs(n) > 10000) throw new Error("skill-range");
        return n;
      };
      const values = {
        base: read("base"), occupation: read("occupation"), interest: read("interest"),
        growth: read("growth"), other: read("other"), total: read("total"),
      };
      if (values.base + values.occupation + values.interest + values.growth + values.other !== values.total) {
        throw new Error("skill-total");
      }
      result.push({ ...splitSkillName(rawName), ...values });
    }
    if (!result.length) throw new Error("skill-empty");
    return result;
  }
  throw new Error("skill-table-missing");
}

function parseName(html: string): string {
  const heading = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
  const og = html.match(/<meta\b[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["'][^>]*>/i)?.[1];
  const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  const name = cellText(heading ?? og ?? title ?? "");
  return name.replace(/\s*[|｜].*$/, "").trim();
}

function parseIacharaHtml(html: string) {
  if (!html || !htmlWithinLimit(html)) throw new Error("html-size");
  const view = readIacharaView(html, INFO_LABELS);
  const tables = view?.tables ?? readTables(html);
  const pairs = readPairs(view ? "" : html, tables);
  const name = view?.name ?? parseName(html);
  if (!name) throw new Error("name-missing");

  const abilities = {} as Record<AbilityKey, number>;
  for (const key of Object.keys(ABILITY_LABELS) as AbilityKey[]) {
    abilities[key] = requiredInteger(pairs, ABILITY_LABELS[key], `ability:${key}`);
  }
  const derived = {
    san: requiredInteger(pairs, DERIVED_LABELS.san, "derived:san"),
    hp: requiredInteger(pairs, DERIVED_LABELS.hp, "derived:hp"),
    mp: requiredInteger(pairs, DERIVED_LABELS.mp, "derived:mp"),
    damageBonus: lookup(pairs, DERIVED_LABELS.damageBonus)?.trim() ?? "",
    idea: requiredInteger(pairs, DERIVED_LABELS.idea, "derived:idea"),
    luck: requiredInteger(pairs, DERIVED_LABELS.luck, "derived:luck"),
    knowledge: requiredInteger(pairs, DERIVED_LABELS.knowledge, "derived:knowledge"),
  };
  if (!derived.damageBonus) throw new Error("derived:damageBonus");
  const info: [string, string][] = [];
  for (const rows of tables) {
    if (isSkillTable(rows)) continue;
    for (const row of rows) {
      for (let i = 0; i + 1 < row.length; i += 2) {
        const label = row[i].trim();
        if (INFO_LABELS.has(label) && row[i + 1]) {
          const value = label === "年齢" ? String(firstInteger(row[i + 1]) ?? row[i + 1]) : row[i + 1];
          info.push([label, value]);
        }
      }
    }
  }
  const uniqueInfo = [...new Map(info.map(([label, value]) => [label, value])).entries()];
  const warnings: string[] = [];
  return {
    name,
    info: uniqueInfo,
    abilities,
    derived,
    skills: parseSkills(tables),
    portraitUrl: null as string | null,
    warnings,
  };
}

function allowedIacharaUrl(value: unknown): URL | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== "https:" || !["iachara.com", "www.iachara.com"].includes(url.hostname) ||
      url.username || url.password || url.port || url.search || url.hash || !VIEW_PATH.test(url.pathname)) return null;
  return url;
}

function isAllowedRedirect(value: unknown): boolean {
  const raw = typeof value === "string" ? value : value && typeof value === "object" && "url" in value
    ? String((value as { url?: unknown }).url ?? "") : "";
  if (!raw) return false;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && ["iachara.com", "www.iachara.com"].includes(url.hostname) &&
      !url.username && !url.password && !url.port;
  } catch { return false; }
}

async function readBoundedJson(request: Request): Promise<{ ok: true; value: unknown } | { ok: false; tooLarge: boolean }> {
  if (!request.body) return { ok: false, tooLarge: false };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > 4096) { await reader.cancel(); return { ok: false, tooLarge: true }; }
      chunks.push(value);
    }
  } catch { return { ok: false, tooLarge: false }; }
  finally { try { reader.releaseLock(); } catch { /* stream may already be cancelled */ } }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return { ok: true, value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown }; }
  catch { return { ok: false, tooLarge: false }; }
}
export async function handleIacharaPreview(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  const match = url.pathname.match(/^\/api\/characters\/([^/]+)\/iachara-preview$/);
  if (!match) return null;
  if (request.method !== "POST") return fail(405, "METHOD_NOT_ALLOWED", "Use POST for an iAchara preview.");

  const auth = await authenticate(request, env);
  if (!auth) return fail(401, "UNAUTHENTICATED", "Session expired.");
  if (auth.claims.role === "spectator") return fail(403, "FORBIDDEN", "Spectators cannot import character data.");

  let characterId: string;
  try { characterId = decodeURIComponent(match[1]); }
  catch { return fail(400, "INVALID_INPUT", "Character ID encoding is invalid."); }
  if (!UUID.test(characterId)) return fail(400, "INVALID_INPUT", "Character ID is invalid.");

  const character = await env.DB.prepare(
    "SELECT owner_player_id,creator_player_id FROM library_characters WHERE id=?"
  ).bind(characterId).first<{ owner_player_id: string; creator_player_id: string }>();
  if (!character || (character.owner_player_id !== auth.player.id && character.creator_player_id !== auth.player.id)) {
    return fail(404, "CHARACTER_NOT_FOUND", "Character not found.");
  }

  const contentType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") return fail(415, "UNSUPPORTED_MEDIA_TYPE", "Use application/json for the preview request.");
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader);
    if (!Number.isSafeInteger(contentLength) || contentLength < 0) return fail(400, "INVALID_INPUT", "Preview request content length is invalid.");
    if (contentLength > 4096) return fail(413, "INVALID_INPUT", "Preview request body is too large.");
  }
  const parsedBody = await readBoundedJson(request);
  if (!parsedBody.ok) return parsedBody.tooLarge
    ? fail(413, "INVALID_INPUT", "Preview request body is too large.")
    : fail(400, "INVALID_INPUT", "A valid JSON object is required.");
  const body = parsedBody.value;
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail(400, "INVALID_INPUT", "A JSON object is required.");
  const input = body as Record<string, unknown>;
  const unknown = Object.keys(input).find((key) => !["url", "includePortrait"].includes(key));
  if (unknown) return fail(400, "UNKNOWN_FIELD", `Unknown field: ${unknown}.`);
  if (input.includePortrait !== undefined && typeof input.includePortrait !== "boolean") {
    return fail(400, "INVALID_INPUT", "includePortrait must be a boolean.");
  }
  const sourceUrl = allowedIacharaUrl(input.url);
  if (!sourceUrl) return fail(400, "IACHARA_URL_INVALID", "Use an HTTPS いあきゃら character view link.");
  if (!env.BROWSER) return fail(503, "IACHARA_FETCH_UNAVAILABLE", "The character preview service is not configured.");

  let browserResponse: Response;
  try {
    browserResponse = await env.BROWSER.quickAction("content", {
      url: sourceUrl.toString(),
      waitForTimeout: 25000,
      actionTimeout: 60000,
      allowRequestPattern: [
        "^https://(www\\.)?iachara\\.com/",
        "^https://apiv3\\.iachara\\.com/",
        "^https://identitytoolkit\\.googleapis\\.com/",
        "^https://securetoken\\.googleapis\\.com/",
      ],
    });
  } catch {
    return fail(502, "IACHARA_FETCH_FAILED", "The character page could not be loaded.");
  }
  if (!browserResponse.ok) return fail(502, "IACHARA_FETCH_FAILED", "The character page could not be loaded.");
  const result = await browserResponse.json().catch(() => null) as BrowserContentResult | null;
  if (!result || result.success !== true || typeof result.result !== "string" || result.result.length === 0 ||
      !htmlWithinLimit(result.result) || !result.meta?.finalUrl) {
    return fail(502, "IACHARA_FETCH_FAILED", "The character page could not be loaded.");
  }
  const redirects = result.meta.redirectChain;
  if ((redirects !== undefined && (!Array.isArray(redirects) || redirects.some((entry) => !isAllowedRedirect(entry)))) ||
      !isAllowedRedirect(result.meta.finalUrl)) {
    return fail(400, "IACHARA_REDIRECT_BLOCKED", "The character page redirected to an unapproved address.");
  }
  if (result.meta?.finalUrl) {
    const final = new URL(result.meta.finalUrl);
    if (final.hostname !== sourceUrl.hostname && final.hostname !== "iachara.com" && final.hostname !== "www.iachara.com") {
      return fail(400, "IACHARA_REDIRECT_BLOCKED", "The character page redirected to an unapproved address.");
    }
  }
  const status = result.meta?.status ?? result.status;
  if (status !== undefined && (status < 200 || status >= 300)) {
    return fail(502, "IACHARA_FETCH_FAILED", "The character page could not be loaded.");
  }

  try {
    const preview = parseIacharaHtml(result.result);
    if (input.includePortrait === true) {
      preview.portraitUrl = await readIacharaPortrait(result.result, result.meta.finalUrl);
      if (!preview.portraitUrl) preview.warnings.push("portrait-unavailable");
    }
    return ok(preview);
  } catch (error) {
    switch (error instanceof Error ? error.message : "") {
      case "loading": return fail(422, "IACHARA_LOADING", "The character page is still loading.");
      case "private": return fail(422, "IACHARA_PRIVATE", "The character sheet is private.");
      case "edition7": return fail(422, "IACHARA_EDITION_7", "Seventh edition sheets are not supported.");
    }
    return fail(422, "IACHARA_PARSE_FAILED", "The character sheet structure could not be read. No character data was changed.");
  }
}

export const __test = { allowedIacharaUrl, parseIacharaHtml, isAllowedRedirect };
