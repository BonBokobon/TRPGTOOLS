import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { CharacterStatus, LibraryCharacter } from "../src/shared/models";
import {
  DEFAULT_FILTER, KIND_FILTERS, STATUS_FILTERS, activeConditions, conditionSummary, emptyListMessage, filterCharacters, listFilterValue, parseListFilter, withFilter,
} from "../src/ui/characters/filter";
import { foldForSearch, matchesQuery } from "../src/ui/characters/logic";
import { SORT_OPTIONS, parseSortOrder, sortCharacters, sortOrderValue } from "../src/ui/characters/sort";

// Issue #48（1-3）: 状態の絞り込み・既存の分類との併用・検索・最終使用順・設定の保存。
const ME = "me";
interface Opts {
  status?: CharacterStatus; isDraft?: boolean; creator?: string; tags?: string[]; tosuzu?: boolean;
  occupation?: string; furigana?: string; updatedAt?: string; lastUsedAt?: string | null;
}
const make = (name: string, o: Opts = {}) => ({
  id: name, name, status: o.status ?? "alive", isDraft: o.isDraft ?? false, creatorPlayerId: o.creator ?? "other",
  tags: o.tags ?? [], template: o.tosuzu ? { type: "tosuzu", grade: 1, class: "A" } : { type: "general" },
  updatedAt: o.updatedAt ?? "2026-12-01T00:00:00Z", lastUsedAt: o.lastUsedAt ?? null,
  data: { furigana: o.furigana ?? "", occupation: o.occupation ?? "", age: null, height: "", birthday: null },
}) as unknown as LibraryCharacter;
const names = (list: LibraryCharacter[]) => list.map((c) => c.name);

const roster = [
  make("生存の自分", { creator: ME }),
  make("死亡の自分", { creator: ME, status: "dead" }),
  make("引退の他人", { status: "retired" }),
  make("行方不明の他人", { status: "missing" }),
  make("作成中の死亡", { isDraft: true, status: "dead" }),
  make("死亡のNPC", { status: "dead", tags: ["NPC"] }),
  make("戸鈴の生存", { tosuzu: true }),
  make("戸鈴の死亡", { tosuzu: true, status: "dead", creator: ME }),
];

describe("状態の絞り込み", () => {
  it("すべて・生存・死亡・引退・行方不明の5つを選べる", () => {
    expect(STATUS_FILTERS.map(([, label]) => label)).toEqual(["すべて", "生存", "死亡", "引退", "行方不明"]);
  });
  it("選んだ状態のキャラだけが出る", () => {
    const pick = (status: (typeof STATUS_FILTERS)[number][0]) => names(filterCharacters(roster, { kind: "all", status }, "", ME));
    expect(pick("all")).toHaveLength(roster.length);
    expect(pick("alive")).toEqual(["生存の自分", "戸鈴の生存"]);
    expect(pick("dead")).toEqual(["死亡の自分", "作成中の死亡", "死亡のNPC", "戸鈴の死亡"]);
    expect(pick("retired")).toEqual(["引退の他人"]);
    expect(pick("missing")).toEqual(["行方不明の他人"]);
  });
});

describe("分類と状態の併用", () => {
  it("分類は今までどおり5つ（すべて・作成中・自探索者・戸鈴高校・NPC）", () => {
    expect(KIND_FILTERS.map(([, label]) => label)).toEqual(["すべて", "作成中", "自探索者", "戸鈴高校", "NPC"]);
  });
  it("両方を選ぶと両方に合うキャラだけ（AND）", () => {
    expect(names(filterCharacters(roster, { kind: "mine", status: "dead" }, "", ME))).toEqual(["死亡の自分", "戸鈴の死亡"]);
    expect(names(filterCharacters(roster, { kind: "draft", status: "dead" }, "", ME))).toEqual(["作成中の死亡"]);
    expect(names(filterCharacters(roster, { kind: "npc", status: "dead" }, "", ME))).toEqual(["死亡のNPC"]);
    expect(names(filterCharacters(roster, { kind: "tosuzu", status: "alive" }, "", ME))).toEqual(["戸鈴の生存"]);
    expect(names(filterCharacters(roster, { kind: "npc", status: "alive" }, "", ME))).toEqual([]);
  });
  it("分類だけを選んだときは今までと同じ結果", () => {
    expect(names(filterCharacters(roster, { kind: "mine", status: "all" }, "", ME))).toEqual(["生存の自分", "死亡の自分", "戸鈴の死亡"]);
    expect(names(filterCharacters(roster, { kind: "tosuzu", status: "all" }, "", ME))).toEqual(["戸鈴の生存", "戸鈴の死亡"]);
  });
  it("片方を変えても、もう片方の選択は消えない", () => {
    let filter = withFilter(DEFAULT_FILTER, { kind: "mine" });
    filter = withFilter(filter, { status: "dead" });
    expect(filter).toEqual({ kind: "mine", status: "dead" });
    filter = withFilter(filter, { kind: "npc" });
    expect(filter).toEqual({ kind: "npc", status: "dead" });
  });
  it("検索の文字とも併せて絞り込む", () => {
    expect(names(filterCharacters(roster, { kind: "mine", status: "dead" }, "戸鈴", ME))).toEqual(["戸鈴の死亡"]);
  });
  it("何も合わなければ空の一覧を返す", () => {
    expect(filterCharacters(roster, { kind: "draft", status: "missing" }, "", ME)).toEqual([]);
    expect(filterCharacters(roster, DEFAULT_FILTER, "存在しない名前", ME)).toEqual([]);
    expect(filterCharacters([], DEFAULT_FILTER, "", ME)).toEqual([]);
  });
});

describe("いま効いている条件の表示", () => {
  it("何も選んでいなければ空", () => {
    expect(activeConditions(DEFAULT_FILTER, "  ")).toEqual([]);
  });
  it("分類・状態・検索の文字を順に並べる", () => {
    expect(activeConditions({ kind: "tosuzu", status: "missing" }, " 探偵 ")).toEqual(["戸鈴高校", "行方不明", "「探偵」"]);
    expect(activeConditions({ kind: "all", status: "dead" }, "")).toEqual(["死亡"]);
  });
});

describe("0件のときの表示", () => {
  it("条件で0人になったときは、条件の行の「条件を解除」へ案内する（ボタンは1つだけ）", () => {
    expect(emptyListMessage(3)).toBe("条件に合うキャラはいません。上の「条件を解除」で全員に戻せます。");
  });
  it("キャラが1人もいないときは今までどおりの案内", () => {
    expect(emptyListMessage(0)).toBe("まだキャラがいません。「新しく作る」から名前だけで作れます。");
  });
  it("キャラがいて0件になるのは、何かの条件が効いているときだけ（だから条件の行と解除ボタンが必ず出ている）", () => {
    const cases: [typeof DEFAULT_FILTER, string][] = [
      [{ kind: "draft", status: "missing" }, ""], [DEFAULT_FILTER, "存在しない名前"], [{ kind: "npc", status: "alive" }, ""],
    ];
    for (const [filter, query] of cases) {
      expect(filterCharacters(roster, filter, query, ME)).toEqual([]);
      expect(activeConditions(filter, query).length).toBeGreaterThan(0);
    }
    expect(activeConditions(DEFAULT_FILTER, "")).toEqual([]);
    expect(filterCharacters(roster, DEFAULT_FILTER, "", ME)).toHaveLength(roster.length);
  });
  it("条件の行の文（読み上げる文）は条件と件数だけ", () => {
    expect(conditionSummary(["自探索者", "死亡"], 30, 0)).toBe("条件: 自探索者・死亡　全30人中 0人");
    expect(conditionSummary(["「探偵」"], 8, 2)).toBe("条件: 「探偵」　全8人中 2人");
  });
});

describe("一覧画面の作り（list.ts）", () => {
  const source = readFileSync(new URL("../src/ui/characters/list.ts", import.meta.url), "utf8");
  it("「条件を解除」のボタンは条件の行の1か所だけ", () => {
    expect(source.match(/button\("条件を解除"/g)).toHaveLength(1);
  });
  it("読み上げ（role=status）は条件の文の要素にだけ付け、ボタンを含む行には付けない", () => {
    expect(source).toMatch(/className: "cl-result-text", role: "status"/);
    expect(source).not.toMatch(/className: "cl-result", role: "status"/);
  });
  it("タグがないカードでもタグの行を置く（空の行は読み上げない）", () => {
    expect(source).not.toMatch(/character\.tags\.length \? h\("span", \{ className: "ce-badges cl-tags" \}/);
    expect(source).toMatch(/tagRow\(character\.tags\)/);
    expect(source).toMatch(/if \(!tags\.length\) row\.setAttribute\("aria-hidden", "true"\)/);
  });
});

describe("絞り込みの保存と復元", () => {
  it("保存した値を読み戻すと同じ絞り込みになる", () => {
    for (const [kind] of KIND_FILTERS) for (const [status] of STATUS_FILTERS) {
      expect(parseListFilter(listFilterValue({ kind, status }))).toEqual({ kind, status });
    }
  });
  it("保存がない・壊れているときは「すべて」に戻す", () => {
    expect(parseListFilter(null)).toEqual(DEFAULT_FILTER);
    expect(parseListFilter("")).toEqual(DEFAULT_FILTER);
    expect(parseListFilter("{壊れた")).toEqual(DEFAULT_FILTER);
    expect(parseListFilter("\"mine\"")).toEqual(DEFAULT_FILTER);
  });
  it("片方だけ読めないときは、読める方を残す", () => {
    expect(parseListFilter(JSON.stringify({ kind: "npc", status: "zombie" }))).toEqual({ kind: "npc", status: "all" });
    expect(parseListFilter(JSON.stringify({ kind: "??", status: "retired" }))).toEqual({ kind: "all", status: "retired" });
  });
});

describe("検索", () => {
  const c = make("夏目 漱石", { furigana: "なつめ そうせき", occupation: "小説家", tags: ["継続", "NPC"] });
  it("名前・ふりがな・職業・タグで探せる（今までどおり）", () => {
    expect(matchesQuery(c, "夏目")).toBe(true);
    expect(matchesQuery(c, "なつめ")).toBe(true);
    expect(matchesQuery(c, "小説")).toBe(true);
    expect(matchesQuery(c, "継続")).toBe(true);
    expect(matchesQuery(c, "npc")).toBe(true);
    expect(matchesQuery(c, "医者")).toBe(false);
    expect(matchesQuery(c, "   ")).toBe(true);
  });
  it("カタカナ・全角英字・空白の違いを無視しても探せる", () => {
    expect(matchesQuery(c, "ナツメ")).toBe(true);
    expect(matchesQuery(c, "ﾅﾂﾒ")).toBe(true);
    expect(matchesQuery(c, "ＮＰＣ")).toBe(true);
    expect(matchesQuery(c, "夏目漱石")).toBe(true);
    expect(matchesQuery(c, "なつめそうせき")).toBe(true);
  });
  it("文字のそろえ方", () => {
    expect(foldForSearch("ナツメ　ソウセキ")).toBe("なつめそうせき");
    expect(foldForSearch("ＡＢＣ ｶﾞ")).toBe("abcが");
  });
});

describe("最終使用順", () => {
  const list = [
    make("未使用・更新新", { lastUsedAt: null, updatedAt: "2026-12-10T00:00:00Z" }),
    make("先月", { lastUsedAt: "2026-11-01T00:00:00Z" }),
    make("昨日", { lastUsedAt: "2026-12-16T00:00:00Z" }),
    make("未使用・更新古", { lastUsedAt: null, updatedAt: "2026-01-01T00:00:00Z" }),
    make("先週", { lastUsedAt: "2026-12-09T00:00:00Z" }),
  ];
  it("並び順の選択肢に新しい順・古い順がある。ほかの並べ替えも残っている", () => {
    const values = SORT_OPTIONS.map((o) => o.value);
    expect(values).toContain("lastUsed:desc");
    expect(values).toContain("lastUsed:asc");
    for (const key of ["updated", "name", "age", "height", "birthday"]) {
      expect(values).toContain(`${key}:asc`);
      expect(values).toContain(`${key}:desc`);
    }
    expect(SORT_OPTIONS.find((o) => o.value === "lastUsed:desc")?.label).toBe("最終使用が新しい順");
    expect(SORT_OPTIONS.find((o) => o.value === "lastUsed:asc")?.label).toBe("最終使用が古い順");
  });
  it("新しい順・古い順のどちらでも、まだ使っていないキャラは一番後ろ", () => {
    expect(names(sortCharacters(list, { key: "lastUsed", direction: "desc" }))).toEqual(["昨日", "先週", "先月", "未使用・更新新", "未使用・更新古"]);
    expect(names(sortCharacters(list, { key: "lastUsed", direction: "asc" }))).toEqual(["先月", "先週", "昨日", "未使用・更新新", "未使用・更新古"]);
  });
  it("読めない日時も未使用と同じく一番後ろ", () => {
    const broken = [make("壊れた", { lastUsedAt: "not-a-date" }), make("使用済み", { lastUsedAt: "2026-12-01T00:00:00Z" })];
    expect(names(sortCharacters(broken, { key: "lastUsed", direction: "asc" }))).toEqual(["使用済み", "壊れた"]);
  });
  it("同じ日時どうしは更新が新しい順、それも同じなら元の順（何度並べても同じ）", () => {
    const at = "2026-12-01T00:00:00Z";
    const tie = [
      make("更新古", { lastUsedAt: at, updatedAt: "2026-01-01T00:00:00Z" }),
      make("同じA", { lastUsedAt: at, updatedAt: "2026-06-01T00:00:00Z" }),
      make("更新新", { lastUsedAt: at, updatedAt: "2026-12-01T00:00:00Z" }),
      make("同じB", { lastUsedAt: at, updatedAt: "2026-06-01T00:00:00Z" }),
    ];
    const expected = ["更新新", "同じA", "同じB", "更新古"];
    expect(names(sortCharacters(tie, { key: "lastUsed", direction: "desc" }))).toEqual(expected);
    expect(names(sortCharacters(tie, { key: "lastUsed", direction: "asc" }))).toEqual(expected);
    expect(names(sortCharacters(sortCharacters(tie, { key: "lastUsed", direction: "desc" }), { key: "lastUsed", direction: "desc" }))).toEqual(expected);
  });
  it("保存した並び順を読み戻せる", () => {
    for (const direction of ["asc", "desc"] as const) {
      const order = { key: "lastUsed" as const, direction };
      expect(parseSortOrder(sortOrderValue(order))).toEqual(order);
    }
  });
  it("絞り込んだあとも並び順は保たれる", () => {
    const mixed = [make("死亡・古", { status: "dead", lastUsedAt: "2026-01-01T00:00:00Z" }), make("生存", { lastUsedAt: "2026-12-01T00:00:00Z" }),
      make("死亡・未使用", { status: "dead" }), make("死亡・新", { status: "dead", lastUsedAt: "2026-12-10T00:00:00Z" })];
    const sorted = sortCharacters(mixed, { key: "lastUsed", direction: "desc" });
    expect(names(filterCharacters(sorted, { kind: "all", status: "dead" }, "", ME))).toEqual(["死亡・新", "死亡・古", "死亡・未使用"]);
  });
});

describe("一覧画面のスマホ表示（CSS）", () => {
  const css = readFileSync(new URL("../src/ui/characters/characters.css", import.meta.url), "utf8");
  const media = css.slice(css.lastIndexOf("@media (max-width:720px)"));
  it("絞り込みの列は1列ずつ幅いっぱいに並び、ボタンは押しやすい高さ", () => {
    expect(media).toContain(".cl-filter-row{flex:1 1 100%}");
    expect(media).toContain(".cl-filters button{min-height:40px}");
  });
  it("ボタンは入りきらなければ折り返す（横にはみ出さない）", () => {
    expect(css).toMatch(/\n\.cl-filters\{[^}]*flex-wrap:wrap/);
    expect(css).toMatch(/\n\.cl-result\{[^}]*flex-wrap:wrap/);
  });
  it("タグの行はタグがなくても1行ぶんの高さを取る", () => {
    expect(css).toMatch(/\n\.cl-tags\{[^}]*min-height:calc\(clamp\(9px,7cqi,12px\) \* 1\.5 \+ 2px\)/);
  });
  it("死亡したキャラのカードは立ち絵と背景を白黒にし、名前は赤のまま", () => {
    expect(css).toContain(".cl-card-dead .cl-art{filter:grayscale(1)}");
    expect(css).toContain(".cl-name.ce-dead-name{color:#FF0000}");
  });
  it("0件の知らせは一覧の幅いっぱいに出す", () => {
    expect(css).toContain(".cl-grid>.ce-empty{grid-column:1/-1}");
  });
});
