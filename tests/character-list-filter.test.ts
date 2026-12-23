import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { CharacterStatus, LibraryCharacter } from "../src/shared/models";
import {
  DEFAULT_FILTER, KIND_FILTERS, STATUS_FILTERS, activeConditions, conditionSummary, emptyListMessage, filterCharacters, isPicked, listFilterValue, parseListFilter, toggleKind, toggleStatus, withFilter,
  type KindKey, type ListFilter,
  filterToggleLabel,
} from "../src/ui/characters/filter";
import { foldForSearch, matchesQuery } from "../src/ui/characters/logic";
import { SORT_KEYS, flipSortDirection, parseSortOrder, sortCharacters, sortDirectionArrow, sortDirectionLabel, sortOrderForKey, sortOrderValue } from "../src/ui/characters/sort";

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
    const pick = (status: (typeof STATUS_FILTERS)[number][0]) => names(filterCharacters(roster, { kinds: [], statuses: status === "all" ? [] : [status] }, "", ME));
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
    expect(names(filterCharacters(roster, { kinds: ["mine"], statuses: ["dead"] }, "", ME))).toEqual(["死亡の自分", "戸鈴の死亡"]);
    expect(names(filterCharacters(roster, { kinds: ["draft"], statuses: ["dead"] }, "", ME))).toEqual(["作成中の死亡"]);
    expect(names(filterCharacters(roster, { kinds: ["npc"], statuses: ["dead"] }, "", ME))).toEqual(["死亡のNPC"]);
    expect(names(filterCharacters(roster, { kinds: ["tosuzu"], statuses: ["alive"] }, "", ME))).toEqual(["戸鈴の生存"]);
    expect(names(filterCharacters(roster, { kinds: ["npc"], statuses: ["alive"] }, "", ME))).toEqual([]);
  });
  it("分類だけを選んだときは今までと同じ結果", () => {
    expect(names(filterCharacters(roster, { kinds: ["mine"], statuses: [] }, "", ME))).toEqual(["生存の自分", "死亡の自分", "戸鈴の死亡"]);
    expect(names(filterCharacters(roster, { kinds: ["tosuzu"], statuses: [] }, "", ME))).toEqual(["戸鈴の生存", "戸鈴の死亡"]);
  });
  it("片方を変えても、もう片方の選択は消えない", () => {
    let filter = withFilter(DEFAULT_FILTER, { kinds: ["mine"] });
    filter = withFilter(filter, { statuses: ["dead"] });
    expect(filter).toEqual({ kinds: ["mine"], statuses: ["dead"] });
    filter = withFilter(filter, { kinds: ["npc"] });
    expect(filter).toEqual({ kinds: ["npc"], statuses: ["dead"] });
  });
  it("検索の文字とも併せて絞り込む", () => {
    expect(names(filterCharacters(roster, { kinds: ["mine"], statuses: ["dead"] }, "戸鈴", ME))).toEqual(["戸鈴の死亡"]);
  });
  it("何も合わなければ空の一覧を返す", () => {
    expect(filterCharacters(roster, { kinds: ["draft"], statuses: ["missing"] }, "", ME)).toEqual([]);
    expect(filterCharacters(roster, DEFAULT_FILTER, "存在しない名前", ME)).toEqual([]);
    expect(filterCharacters([], DEFAULT_FILTER, "", ME)).toEqual([]);
  });
});

describe("分類の複数選択", () => {
  it("押すたびに付け外しし、画面の並び順にそろえる。「すべて」で全部外す", () => {
    let kinds: KindKey[] = [];
    kinds = toggleKind(kinds, "npc");
    kinds = toggleKind(kinds, "mine");
    expect(kinds).toEqual(["mine", "npc"]);
    kinds = toggleKind(kinds, "npc");
    expect(kinds).toEqual(["mine"]);
    kinds = toggleKind(kinds, "mine");
    expect(kinds).toEqual([]);
    expect(toggleKind(["draft", "tosuzu"], "all")).toEqual([]);
  });
  it("「すべて」が押された状態なのは、分類を1つも選んでいないときだけ", () => {
    expect(isPicked([], "all")).toBe(true);
    expect(isPicked(["mine"], "all")).toBe(false);
    expect(isPicked(["mine", "tosuzu"], "tosuzu")).toBe(true);
    expect(isPicked(["mine"], "npc")).toBe(false);
  });
  it("選んだ分類すべてに当てはまるキャラだけ（AND）", () => {
    expect(names(filterCharacters(roster, { kinds: ["mine", "tosuzu"], statuses: [] }, "", ME))).toEqual(["戸鈴の死亡"]);
    expect(names(filterCharacters(roster, { kinds: ["mine", "tosuzu"], statuses: ["alive"] }, "", ME))).toEqual([]);
    expect(names(filterCharacters(roster, { kinds: ["draft", "npc"], statuses: [] }, "", ME))).toEqual([]);
  });
  it("状態も複数選べ、選んだ状態のどれかのキャラが出る（OR）。「すべて」で全部外す", () => {
    let statuses: ListFilter["statuses"] = toggleStatus([], "missing");
    statuses = toggleStatus(statuses, "alive");
    expect(statuses).toEqual(["alive", "missing"]);
    expect(names(filterCharacters(roster, { kinds: [], statuses }, "", ME))).toEqual(["生存の自分", "行方不明の他人", "戸鈴の生存"]);
    expect(names(filterCharacters(roster, { kinds: ["mine"], statuses: ["alive", "dead"] }, "", ME))).toEqual(["生存の自分", "死亡の自分", "戸鈴の死亡"]);
    expect(toggleStatus(statuses, "alive")).toEqual(["missing"]);
    expect(toggleStatus(statuses, "all")).toEqual([]);
    expect(isPicked([], "all")).toBe(true);
    expect(isPicked(["dead"], "all")).toBe(false);
  });
  it("条件の行には選んだ分類を全部並べる", () => {
    expect(activeConditions({ kinds: ["mine", "tosuzu"], statuses: ["dead"] }, "")).toEqual(["自探索者", "戸鈴高校", "死亡"]);
  });
});

describe("いま効いている条件の表示", () => {
  it("何も選んでいなければ空", () => {
    expect(activeConditions(DEFAULT_FILTER, "  ")).toEqual([]);
  });
  it("分類・状態・検索の文字を順に並べる", () => {
    expect(activeConditions({ kinds: ["tosuzu"], statuses: ["missing"] }, " 探偵 ")).toEqual(["戸鈴高校", "行方不明", "「探偵」"]);
    expect(activeConditions({ kinds: [], statuses: ["dead"] }, "")).toEqual(["死亡"]);
  });
});

describe("0件のときの表示", () => {
  it("絞り込みの結果0人のときは、一覧に何も出さない（条件の行と「条件を解除」は上に出ている）", () => {
    expect(emptyListMessage(3)).toBeNull();
  });
  it("キャラが1人もいないときは今までどおりの案内", () => {
    expect(emptyListMessage(0)).toBe("まだキャラがいません。「新しく作る」から名前だけで作れます。");
  });
  it("キャラがいて0件になるのは、何かの条件が効いているときだけ（だから条件の行と解除ボタンが必ず出ている）", () => {
    const cases: [typeof DEFAULT_FILTER, string][] = [
      [{ kinds: ["draft"], statuses: ["missing"] }, ""], [DEFAULT_FILTER, "存在しない名前"], [{ kinds: ["npc"], statuses: ["alive"] }, ""],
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
  it("切れたタグも指を置けば全部読める（title にタグを並べる）", () => {
    expect(source).toMatch(/row\.title = tags\.join\("・"\)/);
  });
  it("タグは数で打ち切らず、1行に入るだけ並べる（夏目さんの指定 2026-12-19）", () => {
    expect(source).not.toMatch(/tags\.slice\(0, 3\)/);
    expect(source).toMatch(/\.\.\.tags\.map\(\(tag\) => h\("span", \{ className: "ce-badge ce-badge-tag"/);
  });
  it("検索の文字はタブを閉じるまで残し、条件を解除すると消す（夏目さんの指定 2026-12-19）", () => {
    expect(source).toContain('const SEARCH_STORAGE = "trpgtools.characterList.search"');
    expect(source).toMatch(/value: readSession\(SEARCH_STORAGE\) \?\? ""/);
    expect(source).toMatch(/search\.value = ""; writeSession\(SEARCH_STORAGE, ""\)/);
    // 退出したときと新しい招待で入るときは消す（ぼんさんのレビュー #67）
    expect(source).toContain('export function clearListSearch(): void { writeSession(SEARCH_STORAGE, ""); }');
    const app = readFileSync("src/ui/characters/characters.ts", "utf8");
    expect(app).toMatch(/function showLogin[\s\S]*?sessionStorage\.removeItem\(SESSION_KEY\);\s*clearListSearch\(\);/);
    expect(app).toMatch(/if \(invite\) \{[\s\S]*?sessionStorage\.removeItem\(SESSION_KEY\);\s*clearListSearch\(\);/);
  });
  it("編集画面から戻ったら、読み込みのあとで元のスクロール位置へ戻す（夏目さんの指定 2026-12-19）", () => {
    expect(source).toMatch(/render\(\);\s*if \(deps\.restoreScroll\) window\.scrollTo\(0, deps\.restoreScroll\);/);
    const app = readFileSync("src/ui/characters/characters.ts", "utf8");
    expect(app).toMatch(/if \(r\.kind === "edit" && view && !editor\) listScroll = window\.scrollY;\s*view\?\.destroy\(\); editor = null;/);
    expect(app).toContain("restoreScroll: listScroll");
  });
  it("絞り込みで誰も当てはまらないときは、カードの代わりに絵と一言を出す（夏目さんの指定 2026-12-19）", () => {
    expect(source).toContain('import noMatchArtUrl from "./images/no-match.webp"');
    // 絵と一言は2組からランダム。誰もいない間は同じ組のまま（夏目さんの指定 2026-12-19）
    expect(source).toContain('import noMatchMapUrl from "./images/no-match-map.webp"');
    expect(source).toContain('{ src: noMatchArtUrl, text: "そんな奴はいねーですよ。いまのところは" }');
    expect(source).toContain('{ src: noMatchMapUrl, text: "ええっと、どなたのことでしょうか……？" }');
    expect(source).toContain("noMatchPick ??= Math.floor(Math.random() * NO_MATCH_ART.length);");
    expect(source).toContain("if (shown.length) noMatchPick = null;");
    expect(source).toMatch(/\[empty \? h\("li", \{ className: "ce-empty", textContent: empty \}\) : noMatch\(\)\]/);
    const css = readFileSync("src/ui/characters/characters.css", "utf8");
    expect(css).toContain(".cl-grid>.cl-none{grid-column:1/-1;justify-self:center;width:min(80%,480px)");
    expect(css).toMatch(/\.cl-none-text\{margin:8px 0 0;font-size:14px;[^}]*font-weight:400;[^}]*color:rgb\(255 255 255 \/ \.5\)/);
    expect(css).toMatch(/\.cl-none-art\{[^}]*opacity:\.8/);
    expect(css).toMatch(/@media \(max-width:720px\)\{[^@]*\.cl-none-text\{font-size:10px\}/);
  });
  it("一覧に入ったときだけ、カードを順にフェードインさせる（夏目さんの指定 2026-12-19）", () => {
    expect(source).toMatch(/if \(intro\) \{[\s\S]*?grid\.dataset\.intro = "";\s*intro = false;\s*\} else delete grid\.dataset\.intro;/);
    const css = readFileSync("src/ui/characters/characters.css", "utf8");
    expect(css).toContain(".cl-grid[data-intro]>li:not(.cl-none){animation:cl-card-in .52s");
    expect(css).toContain("calc(var(--cl-i,0) * 130ms) both");
    expect(css).toMatch(/prefers-reduced-motion:reduce\)\{[^}]*\}\.cl-grid\[data-intro\]>li:not\(\.cl-none\)\{animation:none\}/);
  });
  it("立ち絵がないカードは、Figma の Character Card の絵に差し替える（夏目さんの指定 2026-12-19）", () => {
    expect(source).not.toContain('className: "cl-art-empty", textContent: "立ち絵なし"');
    expect(source).toMatch(/if \(!id\) return h\("span", \{ className: "cl-art cl-art-card" \}, h\("span", \{ className: "ce-visually-hidden", textContent: "立ち絵なし" \}\)\);/);
    const css = readFileSync("src/ui/characters/characters.css", "utf8");
    expect(css).toContain('.cl-art.cl-art-card{background:#000 url("./images/no-portrait-card.webp") center/cover no-repeat}');
  });
});

describe("絞り込みの保存と復元", () => {
  it("保存した値を読み戻すと同じ絞り込みになる", () => {
    const choices: KindKey[][] = [[], ["draft"], ["mine", "tosuzu"], ["draft", "mine", "tosuzu", "npc"]];
    const statusChoices: ListFilter["statuses"][] = [[], ["dead"], ["alive", "missing"], ["alive", "dead", "retired", "missing"]];
    for (const kinds of choices) for (const statuses of statusChoices) {
      expect(parseListFilter(listFilterValue({ kinds, statuses }))).toEqual({ kinds, statuses });
    }
  });
  it("1つずつしか選べなかったころの保存も読める", () => {
    for (const [kind] of KIND_FILTERS) for (const [status] of STATUS_FILTERS) {
      expect(parseListFilter(JSON.stringify({ kind, status }))).toEqual({ kinds: kind === "all" ? [] : [kind], statuses: status === "all" ? [] : [status] });
    }
  });
  it("分類の重複・読めない値は除き、並び順をそろえる", () => {
    expect(parseListFilter(JSON.stringify({ kinds: ["npc", "??", "mine", "npc", "all"], statuses: ["missing", "zombie", "alive", "all"] }))).toEqual({ kinds: ["mine", "npc"], statuses: ["alive", "missing"] });
  });
  it("保存がない・壊れているときは「すべて」に戻す", () => {
    expect(parseListFilter(null)).toEqual(DEFAULT_FILTER);
    expect(parseListFilter("")).toEqual(DEFAULT_FILTER);
    expect(parseListFilter("{壊れた")).toEqual(DEFAULT_FILTER);
    expect(parseListFilter("\"mine\"")).toEqual(DEFAULT_FILTER);
  });
  it("片方だけ読めないときは、読める方を残す", () => {
    expect(parseListFilter(JSON.stringify({ kinds: ["npc"], statuses: "zombie" }))).toEqual({ kinds: ["npc"], statuses: [] });
    expect(parseListFilter(JSON.stringify({ kinds: "??", statuses: ["retired"] }))).toEqual({ kinds: [], statuses: ["retired"] });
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
  it("並び順は項目6つと向きの↑↓に分かれる（夏目さんの指定 2026-12-23）", () => {
    expect(SORT_KEYS.map((k) => k.label)).toEqual(["更新", "最終使用", "名前", "年齢", "身長", "誕生日"]);
    // 項目を選び直すと、その項目のふだんの向きになる。
    expect(sortOrderForKey("updated")).toEqual({ key: "updated", direction: "desc" });
    expect(sortOrderForKey("lastUsed")).toEqual({ key: "lastUsed", direction: "desc" });
    for (const key of ["name", "age", "height", "birthday"] as const) expect(sortOrderForKey(key).direction).toBe("asc");
    expect(flipSortDirection({ key: "lastUsed", direction: "desc" })).toEqual({ key: "lastUsed", direction: "asc" });
    expect(sortDirectionArrow("asc")).toBe("↑");
    expect(sortDirectionArrow("desc")).toBe("↓");
    expect(sortDirectionLabel({ key: "lastUsed", direction: "desc" })).toBe("並びの向き: 新しい順（押すと古い順）");
    expect(sortDirectionLabel({ key: "name", direction: "asc" })).toBe("並びの向き: あ→ん（押すとん→あ）");
  });
  it("前に保存した「key:direction」はそのまま読める。読めない値は更新の新しい順", () => {
    expect(parseSortOrder("height:desc")).toEqual({ key: "height", direction: "desc" });
    expect(parseSortOrder("height:up")).toEqual({ key: "updated", direction: "desc" });
    expect(parseSortOrder("weight:asc")).toEqual({ key: "updated", direction: "desc" });
  });
  it("向きを変えても、未入力は一番後ろ（夏目さんの指定）", () => {
    const tall = (name: string, height: string) => { const c = make(name); c.data.height = height; return c; };
    const people = [make("未入力"), tall("低い", "150cm"), tall("高い", "180")];
    expect(names(sortCharacters(people, { key: "height", direction: "asc" }))).toEqual(["低い", "高い", "未入力"]);
    expect(names(sortCharacters(people, flipSortDirection({ key: "height", direction: "asc" })))).toEqual(["高い", "低い", "未入力"]);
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
    expect(names(filterCharacters(sorted, { kinds: [], statuses: ["dead"] }, "", ME))).toEqual(["死亡・新", "死亡・古", "死亡・未使用"]);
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
  it("タグは1行ぶんの高さで切り、入らないタグは2行目に送って隠す", () => {
    const row = css.match(/\n\.cl-tags\{([^}]*)\}/)?.[1] ?? "";
    for (const rule of ["flex-wrap:wrap", "overflow:hidden", "height:calc(clamp(9px,7cqi,12px) * 1.5 + 2px)", "align-content:flex-start"]) expect(row).toContain(rule);
  });
  it("タグは縮めず、1つ目だけで入らないときだけ行の幅で「…」に切る", () => {
    const badge = css.match(/\n\.cl-tags \.ce-badge\{([^}]*)\}/)?.[1] ?? "";
    for (const rule of ["flex:0 0 auto", "max-width:100%", "white-space:nowrap", "overflow:hidden", "text-overflow:ellipsis"]) expect(badge).toContain(rule);
  });
  it("死亡したキャラのカードは立ち絵と背景を白黒にし、名前は赤のまま", () => {
    expect(css).toContain(".cl-card-dead .cl-art{filter:grayscale(1)}");
    expect(css).toContain(".cl-name.ce-dead-name{color:#FF0000}");
  });
  it("0件の知らせは一覧の幅いっぱいに出す", () => {
    expect(css).toContain(".cl-grid>.ce-empty{grid-column:1/-1}");
  });
});

describe("絞り込みの開け閉め（夏目さんの指定 2026-12-17）", () => {
  it("ボタンには選んでいる数を添え、何も選んでいなければ数を出さない", () => {
    expect(filterToggleLabel({ kinds: [], statuses: [] })).toBe("絞り込み");
    expect(filterToggleLabel({ kinds: ["mine", "npc"], statuses: ["dead"] })).toBe("絞り込み（3）");
  });
  it("分類と状態はひとつのボタンでまとめて開け閉めし、最初は閉じている", () => {
    const source = readFileSync(new URL("../src/ui/characters/list.ts", import.meta.url), "utf8");
    expect(source).toMatch(/className: "cl-filter-block", id: uid\("filters"\), hidden: true/);
    expect(source).toContain('filterToggle.setAttribute("aria-expanded", "false")');
    expect(source).toContain('filterToggle.setAttribute("aria-controls", filters.id)');
    expect(source).toContain("search, sortBox, filterToggle, filters)");
  });
});
