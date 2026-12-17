import type { LibraryCharacter } from "../../shared/models";

// キャラクター管理画面の並べ替え（夏目さんの指定 2026-12-15）。
// 身長・誕生日は自由入力なので、数字を読み取れたものだけを並べる。
// 未入力や読み取れない値のキャラは、昇順でも降順でも一番後ろ（夏目さんの指定「未入力は一番後ろに並べて」）。
// 最終使用順（Issue #48 / TASKS 1-3）も同じ決まりで、まだ使っていない（lastUsedAt が null の）キャラは常に一番後ろ。

export type SortKey = "updated" | "lastUsed" | "name" | "age" | "height" | "birthday";
export type SortDirection = "asc" | "desc";
export interface SortOrder { key: SortKey; direction: SortDirection; }

export const DEFAULT_SORT: SortOrder = { key: "updated", direction: "desc" };

/** 並び順の選択肢。値は「key:direction」。 */
export const SORT_OPTIONS: { value: string; label: string }[] = [
  { value: "updated:desc", label: "更新が新しい順" },
  { value: "updated:asc", label: "更新が古い順" },
  { value: "lastUsed:desc", label: "最終使用が新しい順" },
  { value: "lastUsed:asc", label: "最終使用が古い順" },
  { value: "name:asc", label: "名前順（あ→ん）" },
  { value: "name:desc", label: "名前順（ん→あ）" },
  { value: "age:asc", label: "年齢が若い順" },
  { value: "age:desc", label: "年齢が上の順" },
  { value: "height:asc", label: "身長が低い順" },
  { value: "height:desc", label: "身長が高い順" },
  { value: "birthday:asc", label: "誕生日順（1月→12月）" },
  { value: "birthday:desc", label: "誕生日順（12月→1月）" },
];

export function parseSortOrder(value: string | null | undefined): SortOrder {
  const [key, direction] = String(value ?? "").split(":");
  return SORT_OPTIONS.some((o) => o.value === `${key}:${direction}`) ? { key: key as SortKey, direction: direction as SortDirection } : DEFAULT_SORT;
}
export const sortOrderValue = (order: SortOrder) => `${order.key}:${order.direction}`;

/** 身長を cm の数値で読む。「175」「175cm」「１７５センチ」「1.75m」「1m75」など。読めなければ null。 */
export function parseHeight(text: string): number | null {
  const t = text.normalize("NFKC").replace(/,/g, "").trim();
  if (!t) return null;
  const meterCm = /(\d+)\s*m\s*(\d{1,2})(?!\d)/i.exec(t); // 1m75
  if (meterCm && !/cm/i.test(t)) {
    const m = Number(meterCm[1]), cm = Number(meterCm[2]);
    if (m < 3) return m * 100 + (meterCm[2].length === 1 ? cm * 10 : cm);
  }
  const match = /(\d+(?:\.\d+)?)\s*(cm|センチ|mm|m|メートル)?/i.exec(t);
  if (!match) return null;
  let value = Number(match[1]);
  const unit = (match[2] ?? "").toLowerCase();
  if (unit === "mm") value /= 10;
  else if ((unit === "m" || unit === "メートル") || (!unit && value > 0 && value < 3 && match[1].includes("."))) value *= 100;
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** 誕生日を「月×100＋日」の数値で読む（年は見ない）。「4月1日」「04/01」「1990-04-01」「4月」など。読めなければ null。 */
export function parseBirthday(text: string | null): number | null {
  if (!text) return null;
  const t = text.normalize("NFKC").trim();
  const valid = (month: number, day: number) => month >= 1 && month <= 12 && day >= 0 && day <= 31 ? month * 100 + day : null;
  let m = /(\d{1,2})\s*月\s*(?:(\d{1,2})\s*日?)?/.exec(t);
  if (m) return valid(Number(m[1]), m[2] ? Number(m[2]) : 0);
  m = /\d{3,4}\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/.exec(t); // 1990-04-01
  if (m) return valid(Number(m[1]), Number(m[2]));
  m = /(?:^|[^\d])(\d{1,2})\s*[-/.]\s*(\d{1,2})(?![\d])/.exec(t); // 04/01
  if (m) return valid(Number(m[1]), Number(m[2]));
  return null;
}

const collator = new Intl.Collator("ja", { numeric: true, sensitivity: "base" });

function sortValue(character: LibraryCharacter, key: SortKey): number | string | null {
  switch (key) {
    case "updated": return Date.parse(character.updatedAt) || 0;
    case "lastUsed": {
      const time = character.lastUsedAt ? Date.parse(character.lastUsedAt) : NaN;
      return Number.isFinite(time) ? time : null;
    }
    case "name": return (character.data.furigana || character.name).trim() || null;
    case "age": return typeof character.data.age === "number" ? character.data.age : null;
    case "height": return parseHeight(character.data.height ?? "");
    case "birthday": return parseBirthday(character.data.birthday);
  }
}

/** 並べ替えた新しい配列を返す。未入力は向きに関係なく最後。同じ値どうしは更新が新しい順。 */
export function sortCharacters(characters: LibraryCharacter[], order: SortOrder): LibraryCharacter[] {
  const sign = order.direction === "asc" ? 1 : -1;
  const updated = (c: LibraryCharacter) => Date.parse(c.updatedAt) || 0;
  return characters
    .map((character, index) => ({ character, index, value: sortValue(character, order.key) }))
    .sort((a, b) => {
      if (a.value === null || b.value === null) {
        if (a.value !== b.value) return a.value === null ? 1 : -1;
      } else {
        const diff = typeof a.value === "string" ? collator.compare(a.value, String(b.value)) : a.value - (b.value as number);
        if (diff !== 0) return diff * sign;
      }
      return updated(b.character) - updated(a.character) || a.index - b.index;
    })
    .map((entry) => entry.character);
}
