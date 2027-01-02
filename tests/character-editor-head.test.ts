import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fetchOtherRooms, otherRoomsCount, otherRoomsLabel } from "../src/ui/other-rooms";

const editor = readFileSync("src/ui/characters/editor.ts", "utf8");

describe("編集画面の見出しの札（夏目さんの指定 2026-12-19）", () => {
  it("「生存」と「死亡」の札は出さない。引退・行方不明だけ札にし、死亡は読み上げ用の文字だけ残す", () => {
    expect(editor).toMatch(/W\(\)\.status === "retired" \|\| W\(\)\.status === "missing" \? h\("span", \{ className: statusBadgeClass\(W\(\)\.status\)/);
    expect(editor).toMatch(/W\(\)\.status === "dead" \? h\("span", \{ className: "ce-visually-hidden", textContent: STATUS_LABELS\.dead \}\)/);
    expect(editor).not.toMatch(/^\s*h\("span", \{ className: statusBadgeClass\(W\(\)\.status\), textContent: STATUS_LABELS\[W\(\)\.status\] \}\),$/m);
  });
});

describe("キャラのページの「他の部屋にもいます」（#63 の残り）", () => {
  it("ページを読み込んだあと、全体公開のキャラだけ一度だけ件数を取りに行く", () => {
    expect(editor).toMatch(/renderAll\(\);\s*loadOtherRooms\(fresh\);/);
    // 作成者のみから全体公開に変えて保存したときも取りに行く（ぼんさんのレビュー #67）
    expect(editor).toMatch(/base = data;[\s\S]{0,200}?renderAll\(\);\s*\/\/[^\n]*\n\s*loadOtherRooms\(data\);/);
    expect(editor).toMatch(/if \(!roomId \|\| deps\.otherRooms \|\| roomsRequested \|\| character\.visibility !== "everyone"\) return;/);
    expect(editor).toContain("fetchOtherRooms([character], (id) => api.otherRooms(id, roomId))");
    expect(editor).toContain("deps.otherRooms ?? fetchedRooms ?? noOtherRooms");
  });
  it("取れた件数は札の文字になり、作成者のみのキャラと失敗時は何も出さない", async () => {
    const source = await fetchOtherRooms([{ id: "a", visibility: "everyone" }], async () => ({ count: 2 }));
    expect(otherRoomsLabel(otherRoomsCount({ id: "a", visibility: "everyone" }, source))).toBe("他の部屋にもいます（2部屋）");
    expect(otherRoomsLabel(otherRoomsCount({ id: "a", visibility: "creator" }, source))).toBeNull();
    const failed = await fetchOtherRooms([{ id: "a", visibility: "everyone" }], async () => { throw new Error("x"); });
    expect(otherRoomsLabel(otherRoomsCount({ id: "a", visibility: "everyone" }, failed))).toBeNull();
  });
});
