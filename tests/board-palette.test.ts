import { describe, expect, it } from "vitest";
import type { BoardCharacter, BoardCharacterSnapshot, LibraryCharacter, LibraryCharacterData, Skill } from "../src/shared/models";
import { expand, evaluate } from "../src/worker/dice-engine";
import { diceInput } from "../src/ui/board/dice";
import { additionalPaletteLines, chatPalette, sanCheck, filterPalette, favoriteKey, favoritesFirst, insertPaletteLine, legacyFavorites, migrateExtraStars, readFavorites } from "../src/ui/board/palette";

const ID = "11111111-1111-4111-8111-111111111111";
function emptyData(): LibraryCharacterData {
  const ability = () => ({ base: null, increase: 0, temporaryChanges: [] });
  const number = () => ({ automatic: null, modifier: 0, legacyPendingValue: null });
  const resource = () => ({ current: null, max: number() });
  return {
    furigana: "", occupation: "", age: null, gender: "", height: "", weight: "", origin: "", hairColor: "", eyeColor: "",
    skinColor: "", birthday: null, personality: "",
    abilities: { str: ability(), con: ability(), pow: ability(), dex: ability(), app: ability(), siz: ability(), int: ability(), edu: ability() },
    derived: { hp: resource(), mp: resource(), san: resource(), idea: number(), luck: number(), knowledge: number(), damageBonus: { automatic: "", modifier: "", legacyOverride: null } },
    skills: [], nativeLanguageName: "日本語", occupationPointsFormula: { type: "edu20" }, inventory: [], weapons: [], assets: "", income: "", cash: "",
    realEstate: [], appearance: "", familyAndFriends: "", backstory: "", spells: [], mythosEncounters: [], mythosItems: [],
    scars: [], insanityRecords: [], freeFields: [], displaySettings: { hiddenFields: [], hiddenFreeFieldIds: [] }, memo: "",
    portraitAssetId: null, imageColor: null,
  };
}
function character(data = emptyData()): LibraryCharacter {
  return {
    id: ID, ownerPlayerId: "owner", creatorPlayerId: "creator", name: "探索者", status: "alive", tags: [], template: { type: "general" }, visibility: "everyone",
    isDraft: true, data, revision: 1, createdAt: "2026-12-14T00:00:00.000Z", updatedAt: "2026-12-14T00:00:00.000Z", lastUsedAt: null,
  };
}
const skill = (name: string, value: number, extra: Partial<Skill> = {}): Skill => ({
  id: "22222222-2222-4222-8222-222222222222", key: null, name, category: "exploration", specialty: null,
  baseValue: value, baseValueAdjustment: 0, occupationPoints: 0, interestPoints: 0, growthPoints: 0, otherPoints: 0, growthChecked: false, isCustom: true, ...extra,
});


function filled(): LibraryCharacter {
  const data = emptyData();
  const set = { str: 10, con: 12, pow: 14, dex: 13, app: 9, siz: 15, int: 16, edu: 18 } as const;
  for (const [key, value] of Object.entries(set)) data.abilities[key as keyof typeof set].base = value;
  data.derived.san.current = 70;
  data.skills = [skill("目星", 65), skill("聞き耳", 25, { id: "listen" })];
  return character(data);
}
const snapshotOf = (c: LibraryCharacter): BoardCharacterSnapshot => ({
  abilities: c.data.abilities, derived: c.data.derived, skills: c.data.skills, nativeLanguageName: "日本語",
  inventory: [], weapons: [], scars: [], insanityRecords: [], status: "alive",
});

describe("チャットパレット", () => {
  it("技能・正気度・幸運・能力値×5 を、そのまま振れる1行ずつにする", () => {
    const c = filled();
    const lines = chatPalette(snapshotOf(c));
    const commands = lines.map((l) => l.command);
    expect(commands).toContain("CCB<=70 【正気度判定】");
    expect(commands).toContain("CCB<=65 【目星】");
    expect(commands).toContain("CCB<=25 【聞き耳】");
    expect(commands).toContain("CCB<=70 【幸運】");
    expect(commands).toContain("CCB<=50 【STR × 5】");
    expect(commands.every((x) => !x.includes("{"))).toBe(true);
    expect(lines.find((l) => l.label === "目星")?.command).toBe("CCB<=65 【目星】");
  });
  it("盤面で変えた値（SAN・技能）を使う", () => {
    const c = filled();
    const snap = snapshotOf(c);
    const board = { ...snap, derived: { ...snap.derived, san: { ...snap.derived.san, current: 52 } }, skills: [skill("目星", 80)] };
    const commands = chatPalette(board).map((l) => l.command);
    expect(commands).toContain("CCB<=52 【正気度判定】");
    expect(commands).toContain("CCB<=80 【目星】");
    expect(commands.some((x) => x.includes("聞き耳"))).toBe(false);
  });
  it("名前で絞り込める（カタカナとひらがなは区別しない）", () => {
    const c = filled();
    const lines = chatPalette(snapshotOf(c));
    expect(filterPalette(lines, "めぼし").length).toBe(0);
    expect(filterPalette(lines, "目星").map((l) => l.label)).toEqual(["目星"]);
    expect(filterPalette(lines, "str").map((l) => l.label)).toEqual(["STR × 5"]);
    expect(filterPalette(lines, "").length).toBe(lines.length);
  });
});

describe("即振りと★", () => {
  it("初期値を補正してからポイントを足し、母国語と専門を表示する", () => {
    const board = snapshotOf(filled());
    board.nativeLanguageName = "英語";
    board.skills = [
      skill("母国語", 70, { key: "nativeLanguage", baseValueAdjustment: -5 }),
      skill("運転", 20, {id: "driving", specialty: "自動車", baseValueAdjustment: -30, growthPoints: 8 }),
    ];
    const lines = chatPalette(board, true);
    expect(lines.map(l => l.command)).toEqual(expect.arrayContaining(["SCCB<=65 【母国語（英語）】", "SCCB<=8 【運転（自動車）】"]));
    expect(lines.every(l => l.command.startsWith("S"))).toBe(true);
    expect(board.skills[0]!.specialty).toBeNull();
  });

  it.each([1, 999, 1000, 1_000_000_000])("SAN %i の即振り・パレットで同じ式を送り、BCDiceで成否が付く", async current => {
    const board = snapshotOf(filled());
    board.derived.san.current = current;
    for (const secret of [false, true]) {
      const command = `${secret ? "S" : ""}CCB<=${current} 【正気度判定】`;
      expect(sanCheck(current, secret)).toBe(command);
      expect(chatPalette(board, secret).find(l => l.id === "san")?.command).toBe(command);
      expect(diceInput(command)).toEqual({ expression: command });
      const { detail } = expand(command, []);
      const result = await evaluate(detail, secret, async () => {});
      expect(result.dice).toHaveLength(1);
      expect(result.outcome).not.toBe("");
    }
  });

  it("SAN未設定なら即振りもパレットも出さない", () => {
    const board = snapshotOf(filled());
    board.derived.san.current = null;
    expect(sanCheck(null, false)).toBeNull();
    expect(chatPalette(board).some(l => l.id === "san")).toBe(false);
  });

  it.each([-1_000_000_000, -5, 0])("SAN %i では公開・秘匿ともに1D100の出目だけを返す", async current => {
    const board = snapshotOf(filled());
    board.derived.san.current = current;
    for (const secret of [false, true]) {
      const command = `${secret ? "S" : ""}1D100 【正気度判定・出目のみ】`;
      expect(sanCheck(current, secret)).toBe(command);
      expect(chatPalette(board, secret).find(l => l.id === "san")).toMatchObject({
        command, label: "正気度判定・出目のみ", target: "1D100",
      });
      expect(diceInput(command)).toEqual({ expression: command });
      const { detail } = expand(command, []);
      const result = await evaluate(detail, secret, async () => {});
      expect(result.dice).toHaveLength(1);
      expect(result.outcome).toBe("");
    }
  });

  it("★は名前や数値の変更で外れず、消えた技能を復元しない", () => {
    const board = snapshotOf(filled());
    const stars = readFavorites('["skill:listen","luck","skill:removed"]');
    const quick = () => favoritesFirst(chatPalette(board), stars).filter(l => l.id.startsWith("skill:") || l.id === "san" || l.id === "luck");
    expect(quick().map(l => l.label)).toEqual(["幸運","聞き耳","正気度判定","目星"]);
    board.skills[1]!.growthPoints = 10;
    expect(quick()[1]?.target).toBe("35");
    board.skills.pop();
    expect(quick().map(l => l.label)).toEqual(["幸運","正気度判定","目星"]);
  });

  it("保存先は本人・キャラで分け（部屋はまたぐ）、壊れた設定は無視する", () => {
    const key = favoriteKey("p","c");
    for (const other of [favoriteKey("q","c"),favoriteKey("p","d")]) expect(other).not.toBe(key);
    for (const raw of [null, "broken", "{}", "[1]"]) expect(readFavorites(raw).size).toBe(0);
  });

  it("部屋ごとに覚えていた★を、同じ本人・キャラの分だけまとめて引きつぐ", () => {
    const old = (room: string, player: string, character: string) => "trpgtools.board.favorites." + JSON.stringify([room, player, character]);
    const store: Record<string, string> = {
      [old("r1","p","c")]: '["luck","skill:listen"]',
      [old("r2","p","c")]: '["skill:spot","luck"]',
      [old("r3","p","d")]: '["skill:hide"]',
      [old("r4","q","c")]: '["skill:hide"]',
      [old("r5","p","c")]: "broken",
      [favoriteKey("p","c")]: '["san"]',
      "trpgtools.board.diceSound": "off",
    };
    const { stars, legacy } = legacyFavorites(Object.keys(store), k => store[k] ?? null, "p", "c");
    expect([...stars].sort()).toEqual(["luck","skill:listen","skill:spot"]);
    expect(legacy.sort()).toEqual([old("r1","p","c"), old("r2","p","c"), old("r5","p","c")].sort());
  });

  it("パレットの行は書きかけを消さず、式を前に置いて書きかけを後ろに残す", () => {
    expect(insertPaletteLine("", "CCB<=60 【目星】")).toBe("CCB<=60 【目星】");
    expect(insertPaletteLine("  \n", "CCB<=60 【目星】")).toBe("CCB<=60 【目星】");
    expect(insertPaletteLine("目星で調べます", "CCB<=60 【目星】")).toBe("CCB<=60 【目星】 目星で調べます");
    // 先に入れた行は差しかえ、そのあとの書きかけは残す
    expect(insertPaletteLine("CCB<=60 【目星】 机の下を見る", "CCB<=25 【聞き耳】")).toBe("CCB<=25 【聞き耳】 机の下を見る");
    expect(insertPaletteLine("SCCB<=60 【目星】", "SCCB<=25 【聞き耳】")).toBe("SCCB<=25 【聞き耳】");
    // 式でないものは差しかえない
    expect(insertPaletteLine("あれは 【何】 だ", "CCB<=60 【目星】")).toBe("CCB<=60 【目星】 あれは 【何】 だ");
    expect(insertPaletteLine("一行目\n二行目", "1D100 【正気度判定・出目のみ】")).toBe("1D100 【正気度判定・出目のみ】 一行目\n二行目");
    for (const text of ["目星で調べます", "CCB<=60 【目星】 机の下を見る"]) {
      const out = insertPaletteLine(text, "CCB<=25 【聞き耳】");
      expect(diceInput(out)).toEqual({ expression: out });
    }
  });
});

it("追加行は秘匿駒のダイスだけにSを補い、本文や表示名を混ぜない",()=>{
  const additionalPalette=["1D6","S1D6","Ｓ１Ｄ６","こんにちは",":SAN-1d6","S 1D6"].map(expression=>({name:"同じ名前",expression}));
  const c={id:ID,additionalPalette,libraryVisibility:"everyone",secretPresentation:"name-and-portrait"} as BoardCharacter;
  expect(additionalPaletteLines(c).map(l=>l.command)).toEqual(additionalPalette.map(e=>e.expression));
  const expected=["S1D6","S1D6","Ｓ１Ｄ６","こんにちは",":SAN-1d6","S 1D6"];
  expect(additionalPaletteLines({...c,secretPresentation:"anonymous"}).map(l=>l.command)).toEqual(expected);
  expect(additionalPaletteLines({...c,libraryVisibility:"creator"}).map(l=>l.command)).toEqual(expected);
});

it("追加行の★は行の中身で覚え、消す・並べ替える・別の部屋の駒でも同じ行についていく",()=>{
  const rows=[{name:"こぶし",expression:"1D3+1D4"},{name:"",expression:"CCB<=50"},{name:"けり",expression:"1D6"}];
  const c={id:"piece-a",additionalPalette:rows,libraryVisibility:"everyone",secretPresentation:"name-and-portrait"} as BoardCharacter;
  const stars=new Set([additionalPaletteLines(c)[2].id]);
  // 1行目を消しても、並べ替えても、★は「けり」の行のまま
  const removed={...c,additionalPalette:rows.slice(1)} as BoardCharacter;
  expect(favoritesFirst(additionalPaletteLines(removed),stars).map(l=>l.label)).toEqual(["けり","CCB<=50"]);
  const reversed={...c,additionalPalette:[...rows].reverse()} as BoardCharacter;
  expect(additionalPaletteLines(reversed).filter(l=>stars.has(l.id)).map(l=>l.label)).toEqual(["けり"]);
  // 別の部屋の駒（id が違う）でも同じ中身なら同じ★
  const other={...c,id:"piece-b"} as BoardCharacter;
  expect(additionalPaletteLines(other).filter(l=>stars.has(l.id)).map(l=>l.label)).toEqual(["けり"]);
  // 名前か式が変わった行は別の行
  const edited={...c,additionalPalette:[{name:"けり",expression:"1D6+1D4"}]} as BoardCharacter;
  expect(additionalPaletteLines(edited).some(l=>stars.has(l.id))).toBe(false);
});

it("行の番号で覚えていた★は、その駒の今の行に読み替え、ほかの駒の分は残す",()=>{
  const rows=[{name:"こぶし",expression:"1D3+1D4"},{name:"けり",expression:"1D6"}];
  const c={id:"piece-a",additionalPalette:rows,libraryVisibility:"everyone",secretPresentation:"name-and-portrait"} as BoardCharacter;
  const stars=new Set(["skill:x","extra:piece-a:1","extra:piece-a:5","extra:piece-b:0"]);
  expect(migrateExtraStars(stars,c)).toBe(true);
  expect([...stars].sort()).toEqual(["extra:piece-b:0","skill:x",additionalPaletteLines(c)[1].id].sort());
  expect(migrateExtraStars(stars,c)).toBe(false);
});

it("名前も式も同じ追加行は、何番目の同じ行かで分ける",()=>{
  const row={name:"",expression:"おはよう"};
  const c={id:"piece-a",additionalPalette:[row,{name:"けり",expression:"1D6"},row],libraryVisibility:"everyone",secretPresentation:"name-and-portrait"} as BoardCharacter;
  const ids=additionalPaletteLines(c).map(l=>l.id);
  expect(new Set(ids).size).toBe(3);
  // 間の行を消しても、同じ行どうしの順は変わらないので★はそのまま
  expect(additionalPaletteLines({...c,additionalPalette:[row,row]} as BoardCharacter).map(l=>l.id)).toEqual([ids[0],ids[2]]);
});
