import { describe, expect, it } from "vitest";
import { parseBirthday, parseHeight, parseSortOrder, sortCharacters } from "../src/ui/characters/sort";
import type { LibraryCharacter } from "../src/shared/models";

const make = (name: string, data: { age?: number | null; height?: string; birthday?: string | null; furigana?: string }, updatedAt = "2026-12-01T00:00:00Z") =>
  ({ id: name, name, updatedAt, data: { age: null, height: "", birthday: null, furigana: "", ...data } }) as unknown as LibraryCharacter;
const names = (list: LibraryCharacter[]) => list.map((c) => c.name);

describe("parseHeight", () => {
  it("reads common free-text heights as cm", () => {
    expect(parseHeight("175")).toBe(175);
    expect(parseHeight("175cm")).toBe(175);
    expect(parseHeight("１６２センチ")).toBe(162);
    expect(parseHeight("1.75m")).toBe(175);
    expect(parseHeight("1m75")).toBe(175);
    expect(parseHeight("約180cmくらい")).toBe(180);
  });
  it("returns null when nothing can be read", () => {
    expect(parseHeight("")).toBeNull();
    expect(parseHeight("高い")).toBeNull();
  });
});

describe("parseBirthday", () => {
  it("reads month and day, ignoring the year", () => {
    expect(parseBirthday("4月1日")).toBe(401);
    expect(parseBirthday("１２月２５日")).toBe(1225);
    expect(parseBirthday("04/01")).toBe(401);
    expect(parseBirthday("1990-04-01")).toBe(401);
    expect(parseBirthday("1990年4月1日")).toBe(401);
    expect(parseBirthday("7月")).toBe(700);
  });
  it("returns null for empty or unreadable values", () => {
    expect(parseBirthday(null)).toBeNull();
    expect(parseBirthday("不明")).toBeNull();
    expect(parseBirthday("13月40日")).toBeNull();
  });
});

describe("sortCharacters", () => {
  const list = [make("A", { age: 30, height: "170cm", birthday: "12月1日" }), make("B", { age: null, height: "", birthday: null }),
    make("C", { age: 20, height: "160", birthday: "1月5日" }), make("D", { age: 45, height: "不明", birthday: "3/3" })];
  it("sorts both ways and keeps missing values last", () => {
    expect(names(sortCharacters(list, { key: "age", direction: "asc" }))).toEqual(["C", "A", "D", "B"]);
    expect(names(sortCharacters(list, { key: "age", direction: "desc" }))).toEqual(["D", "A", "C", "B"]);
    expect(names(sortCharacters(list, { key: "height", direction: "asc" }))).toEqual(["C", "A", "B", "D"]);
    expect(names(sortCharacters(list, { key: "height", direction: "desc" }))).toEqual(["A", "C", "B", "D"]);
    expect(names(sortCharacters(list, { key: "birthday", direction: "asc" }))).toEqual(["C", "D", "A", "B"]);
    expect(names(sortCharacters(list, { key: "birthday", direction: "desc" }))).toEqual(["A", "D", "C", "B"]);
  });
  it("breaks ties by newest update and does not change the input", () => {
    const tie = [make("old", { age: 20 }, "2026-01-01T00:00:00Z"), make("new", { age: 20 }, "2026-12-01T00:00:00Z")];
    expect(names(sortCharacters(tie, { key: "age", direction: "asc" }))).toEqual(["new", "old"]);
    expect(names(tie)).toEqual(["old", "new"]);
  });
  it("sorts names by furigana when present", () => {
    const list2 = [make("渡辺", { furigana: "わたなべ" }), make("相田", { furigana: "あいだ" })];
    expect(names(sortCharacters(list2, { key: "name", direction: "asc" }))).toEqual(["相田", "渡辺"]);
  });
  it("falls back to newest-first for unknown saved values", () => {
    expect(parseSortOrder("bogus:asc")).toEqual({ key: "updated", direction: "desc" });
    expect(parseSortOrder("height:desc")).toEqual({ key: "height", direction: "desc" });
  });
});
