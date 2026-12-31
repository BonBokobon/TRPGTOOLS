import { dexOrder, initiativeDex, manualRows, orderKey, readOrder } from "../src/ui/board/initiative";
import { describe, expect, it } from "vitest";
import type { AbilityKey, AbilityScores, BoardCharacter, CoC6Derived, LibraryCharacter, Log } from "../src/shared/models";
import {
  ANONYMOUS_NAME, applyRoomEvent, barRatio, bringRows, latestSpeakerId, logSpeaker, cardView, fromSnapshot, logView, noOtherRooms, otherRoomsLabel, removalWarning,
  matchSpeakers, resolveSpeaker, roomErrorMessage, speakerCandidates, speakerKey, upsertEvent, type BoardState, type HiddenBoardCharacter, type Viewer,
} from "../src/ui/board/state";

const abilities = (values: Partial<Record<AbilityKey, number>>): AbilityScores => {
  const keys: AbilityKey[] = ["str", "con", "pow", "dex", "app", "siz", "int", "edu"];
  return Object.fromEntries(keys.map((k) => [k, { base: values[k] ?? 10, increase: 0, temporaryChanges: [] }])) as unknown as AbilityScores;
};
const number = () => ({ automatic: null, modifier: 0, legacyPendingValue: null });
const derived = (hp: number, mp: number, san: number): CoC6Derived => ({
  hp: { current: hp, max: number() }, mp: { current: mp, max: number() }, san: { current: san, max: number() },
  idea: number(), luck: number(), knowledge: number(), damageBonus: { automatic: "0", modifier: "", legacyOverride: null },
});
const board = (o: Partial<BoardCharacter> = {}): BoardCharacter => ({
  id: "bc-1", roomId: "room-1", occupation: "医師", libraryCharacterId: "lc-1", name: "東雲 晴",
  snapshot: { abilities: abilities({ con: 12, siz: 13, pow: 14 }), derived: derived(11, 14, 70), skills: [], nativeLanguageName: "日本語", inventory: [], weapons: [], scars: [], insanityRecords: [], status: "alive" },
  portraitAssetId: "asset-1", imageColor: "#3AA99F", displayNameOverride: null, secretPresentation: "name-and-portrait", libraryVisibility: "everyone",
  creatorPlayerId: "p-1", libraryRevision: 3, boardRevision: 1, createdAt: "2026-12-18T00:00:00Z", updatedAt: "2026-12-18T00:00:00Z", ...o,
});
const library = (o: Partial<LibraryCharacter> & { hp?: number } = {}): LibraryCharacter => {
  const { hp = 11, ...rest } = o;
  return {
    id: "lc-1", ownerPlayerId: "p-1", creatorPlayerId: "p-1", name: "東雲 晴", status: "alive", tags: [], template: "general",
    visibility: "everyone", isDraft: false, revision: 3, createdAt: "", updatedAt: "", lastUsedAt: null,
    data: { imageColor: "#3AA99F", derived: derived(hp, 14, 70) },
    ...rest,
  } as unknown as LibraryCharacter;
};
const log = (o: Partial<Log> = {}): Log => ({
  id: "log-1", roomId: "room-1", sequence: 1, type: "chat", playerId: "p-1", boardCharacterId: null, content: "こんにちは",
  visibility: "everyone", visibleToPlayerIds: [], payload: {}, createdAt: "2026-12-18T01:02:00Z", speakerDisplayName: "夏目", isAnonymous: false, ...o,
});
const state = (characters: BoardState["characters"], logs: Log[] = []): BoardState =>
  ({ roomId: "room-1", revision: 1, scene: {}, characters, variables: {}, logs, chatTabs: [], participants: [] });
const me: Viewer = { playerId: "p-1", role: "player" };
const other: Viewer = { playerId: "p-2", role: "player" };
const spectator: Viewer = { playerId: "p-3", role: "spectator" };
const lookup = (c: LibraryCharacter) => (id: string) => id === c.id ? c : undefined;

describe("snapshot and events", () => {
  it("orders logs by sequence and keeps characters", () => {
    const s = fromSnapshot({ roomId: "room-1", revision: 4, scene: {}, boardCharacters: { "bc-1": board() }, variables: {}, logs: [log({ id: "b", sequence: 2 }), log({ id: "a", sequence: 1 })] }, 4);
    expect(s.logs.map((l) => l.id)).toEqual(["a", "b"]);
    expect(s.characters).toHaveLength(1);
  });
  it("applies log, upsert and remove events, and asks to resync on anything else", () => {
    let s = state([]);
    const r1 = applyRoomEvent(s, { kind: "log:append", log: log() }, 2);
    expect(r1.kind).toBe("applied");
    if (r1.kind === "applied") s = r1.state;
    // 同じログが2回届いても1件
    const r2 = applyRoomEvent(s, { kind: "log:append", log: log() }, 3);
    if (r2.kind === "applied") s = r2.state;
    expect(s.logs).toHaveLength(1);
    const r3 = applyRoomEvent(s, { kind: "board-character:upsert", character: board() }, 4);
    if (r3.kind === "applied") s = r3.state;
    expect(s.characters.map((c) => c.id)).toEqual(["bc-1"]);
    const r4 = applyRoomEvent(s, { kind: "board-character:remove", boardCharacterId: "bc-1" }, 5);
    if (r4.kind === "applied") s = r4.state;
    expect(s.characters).toEqual([]);
    expect(s.revision).toBe(5);
    expect(applyRoomEvent(s, { kind: "room.sync-required" }, 6).kind).toBe("resync");
  });
  it("does not show a server-written value log twice when it comes both in the snapshot and as an event (API_CONTRACT_M2 13.5)", () => {
    const serverLog = log({ id: "log-v1", type: "status", playerId: null, content: "HP : 11 → 9" });
    let s = state([], [serverLog]);
    const r = applyRoomEvent(s, { kind: "log:append", log: { ...serverLog } }, 2);
    if (r.kind === "applied") s = r.state;
    expect(s.logs.map((l) => l.id)).toEqual(["log-v1"]);
  });
});

describe("cardView", () => {
  it("shows name, portrait, current values with max, and the library image color", () => {
    const v = cardView(board(), other, lookup(library()));
    expect(v.name).toBe("東雲 晴");
    expect(v.portraitAssetId).toBe("asset-1");
    expect(v.values).toEqual([
      { id: "hp", label: "HP", current: 11, max: 13 }, { id: "mp", label: "MP", current: 14, max: 14 }, { id: "san", label: "SAN", current: 70, max: 99 },
    ]);
    expect(v.imageColor).toBe("#3AA99F");
    expect(v.removable).toBe(true); // everyone キャラは編集できる人なら外せる
  });
  it("hides creator-only characters of others and does not let them be removed", () => {
    const hidden: HiddenBoardCharacter = { id: "bc-2", secret: true, displayName: "黒崎", portraitAssetId: "asset-2" };
    const v = cardView(hidden, other, () => undefined);
    expect(v).toMatchObject({ name: "黒崎", secretArt: false, portraitAssetId: "asset-2", values: null, removable: false, libraryCharacterId: null });
  });
  it("shows the image color of others' creator-only characters, like their name and portrait (SPEC 3.11)", () => {
    const hidden: HiddenBoardCharacter = { id: "bc-2", secret: true, displayName: "黒崎", portraitAssetId: "asset-2", imageColor: "#3AA99F" };
    expect(cardView(hidden, other, () => undefined)).toMatchObject({ name: "黒崎", portraitAssetId: "asset-2", imageColor: "#3AA99F", values: null });
    expect(cardView({ ...hidden, imageColor: null }, other, () => undefined).imageColor).toBeNull();
    expect(cardView({ ...hidden, imageColor: "red" }, other, () => undefined).imageColor).toBeNull();
  });
  it("never shows a color for an anonymous character sent to others, even if one slipped in", () => {
    // 匿名の秘匿形には portraitAssetId が無い。サーバーは色を送らないが、混じっていても画面では出さない。
    const hidden = { id: "bc-3", secret: true, displayName: ANONYMOUS_NAME, imageColor: "#3AA99F" } as HiddenBoardCharacter;
    expect(cardView(hidden, other, () => undefined)).toMatchObject({ name: ANONYMOUS_NAME, secretArt: true, portraitAssetId: null, imageColor: null });
  });
  it("shows anonymous characters as ？？？ with the secret art to everyone but their creator", () => {
    const hidden: HiddenBoardCharacter = { id: "bc-3", secret: true, displayName: ANONYMOUS_NAME };
    expect(cardView(hidden, other, () => undefined)).toMatchObject({ name: ANONYMOUS_NAME, secretArt: true, portraitAssetId: null, values: null });
    // 万一、作成者以外に中身つきで届いても画面では伏せる。
    expect(cardView(board({ secretPresentation: "anonymous" }), other, lookup(library())))
      .toMatchObject({ name: ANONYMOUS_NAME, secretArt: true, portraitAssetId: null, values: null, imageColor: null, libraryCharacterId: null });
  });
  it("shows anonymous characters in full to their creator (閑の決定 2026-12-18)", () => {
    const own = cardView(board({ secretPresentation: "anonymous", libraryVisibility: "creator" }), me, lookup(library()));
    expect(own).toMatchObject({ name: "東雲 晴", secretArt: false, portraitAssetId: "asset-1", imageColor: "#3AA99F", removable: true, libraryCharacterId: "lc-1" });
    expect(own.values).not.toBeNull();
    expect(own.note).toContain("ほかの人には「？？？」");
  });
  it("does not let spectators remove anything", () => {
    expect(cardView(board(), spectator, lookup(library())).removable).toBe(false);
  });
  it("does not let others remove a creator-only character", () => {
    expect(cardView(board({ libraryVisibility: "creator" }), other, () => undefined).removable).toBe(false);
  });
});

describe("speaker name input", () => {
  const s = () => state([
    board(),
    board({ id: "bc-2", creatorPlayerId: "p-2", name: "他人のキャラ" }),
    board({ id: "bc-6", creatorPlayerId: "p-2", libraryVisibility: "creator", name: "他人の秘匿" }),
    { id: "bc-3", secret: true, displayName: ANONYMOUS_NAME },
    board({ id: "bc-4", secretPresentation: "anonymous", name: "自分の匿名" }),
    board({ id: "bc-5", name: "東雲 晴" }),
    board({ id: "bc-7", name: "ｱﾘｽ", displayNameOverride: "  ＡＬＩＣＥ  " }),
  ]);
  it("offers only my own characters, in board order, with anonymous ones by their real name", () => {
    expect(speakerCandidates(s(), me)).toEqual([
      { id: "bc-1", name: "東雲 晴", anonymous: false },
      { id: "bc-4", name: "自分の匿名", anonymous: true },
      { id: "bc-5", name: "東雲 晴", anonymous: false },
      { id: "bc-7", name: "ＡＬＩＣＥ", anonymous: false },
    ]);
  });
  it("treats full-width and half-width, and surrounding spaces, as the same", () => {
    expect(speakerKey("　ＡＬＩＣＥ ")).toBe("ALICE");
    expect(speakerKey("ｱﾘｽ")).toBe("アリス");
  });
  it("suggests my characters whose names contain the typed text, or all of them when empty", () => {
    const all = speakerCandidates(s(), me);
    expect(matchSpeakers(all, "").map(c => c.id)).toEqual(["bc-1", "bc-4", "bc-5", "bc-7"]);
    expect(matchSpeakers(all, " 晴").map(c => c.id)).toEqual(["bc-1", "bc-5"]);
    expect(matchSpeakers(all, "ali").map(c => c.id)).toEqual([]);
    expect(matchSpeakers(all, "LI").map(c => c.id)).toEqual(["bc-7"]);
    expect(matchSpeakers(all, "他人").map(c => c.id)).toEqual([]);
  });
  it("speaks as my character only on an exact name match, preferring the picked one", () => {
    const all = speakerCandidates(s(), me);
    expect(resolveSpeaker(all, "東雲 晴", null)).toBe("bc-1");
    expect(resolveSpeaker(all, "東雲 晴", "bc-5")).toBe("bc-5");
    expect(resolveSpeaker(all, "東雲 晴 ", "bc-4")).toBe("bc-1");
    expect(resolveSpeaker(all, "ALICE", null)).toBe("bc-7");
    expect(resolveSpeaker(all, "東雲", null)).toBeNull();
    expect(resolveSpeaker(all, "他人のキャラ", null)).toBeNull();
    expect(resolveSpeaker(all, "   ", "bc-1")).toBeNull();
  });
});

describe("removalWarning", () => {
  it("lists HP/MP/SAN that differ from the library", () => {
    expect(removalWarning(board(), lookup(library()))).toEqual([]);
    expect(removalWarning(board(), lookup(library({ hp: 13 })))).toEqual(["HP: キャラクター管理画面 13 → 盤面 11"]);
  });
});

describe("bringRows and upsertEvent", () => {
  it("marks characters already on the board and lets only the creator choose presentation", () => {
    const mine = library();
    const shared = library({ id: "lc-2", creatorPlayerId: "p-2", ownerPlayerId: "p-2" });
    const theirsSecret = library({ id: "lc-3", creatorPlayerId: "p-2", visibility: "creator" });
    const rows = bringRows([mine, shared, theirsSecret], state([board()]), me, (id) => id === "lc-2" ? 2 : 5);
    expect(rows.map((r) => [r.character.id, r.onBoard, r.canChoosePresentation, r.otherRooms])).toEqual([
      ["lc-1", true, true, 5], ["lc-2", false, false, 2],
    ]);
  });
  it("never shows other rooms for creator-only characters", () => {
    const rows = bringRows([library({ visibility: "creator" })], state([]), me, () => 3);
    expect(rows[0].otherRooms).toBeNull();
    expect(bringRows([library()], state([]), me, noOtherRooms)[0].otherRooms).toBeNull();
    expect(otherRoomsLabel(2)).toBe("他の部屋にもいます（2部屋）");
    expect(otherRoomsLabel(0)).toBeNull();
  });
  it("sends the presentation only when one was chosen", () => {
    expect(upsertEvent(library(), "room-1", "anonymous", "bc-9").character).toMatchObject({ secretPresentation: "anonymous", revision: 3, libraryCharacterId: "lc-1" });
    expect(upsertEvent(library(), "room-1", null, "bc-9").character).not.toHaveProperty("secretPresentation");
  });
});

describe("logView", () => {
  it("shows ？？？ for anonymous speakers and marks limited logs", () => {
    expect(logView(log({ isAnonymous: true, speakerDisplayName: ANONYMOUS_NAME }), "Asia/Tokyo")).toMatchObject({ speaker: ANONYMOUS_NAME, time: "10:02", scope: null });
    expect(logView(log({ visibility: "kp" }), "Asia/Tokyo").scope).toBe("KPだけ");
    expect(logView(log({ visibility: "players" }), "Asia/Tokyo").scope).toBe("一部の人だけ");
    // 中身なしの「シークレットダイス」の行には札を付けない（#137）。
    expect(logView(log({ visibility: "players", content: "シークレットダイス", payload: { secretPlaceholder: true } }), "Asia/Tokyo").scope).toBeNull();
  });
  it("has Japanese messages for room errors", () => {
    expect(roomErrorMessage("FORBIDDEN")).toBe("この操作はできません。");
    expect(roomErrorMessage("SOMETHING_NEW")).toContain("もう一度");
  });
});

describe("status bars", () => {
  it("gives the bar length, clamped, and none when the max is unknown", () => {
    expect(barRatio({ current: 6, max: 12 })).toBe(0.5);
    expect(barRatio({ current: 120, max: 99 })).toBe(1);
    expect(barRatio({ current: -2, max: 10 })).toBe(0);
    expect(barRatio({ current: 6, max: null })).toBeNull();
  });
});

describe("logSpeaker", () => {
  const lib = library();
  it("uses the character's portrait and image color for the log icon", () => {
    const s = state([board()]);
    expect(logSpeaker(log({ boardCharacterId: "bc-1", speakerDisplayName: "東雲 晴" }), s, other, lookup(lib)))
      .toEqual({ secretArt: false, portraitAssetId: "asset-1", color: "#3AA99F", initial: "東" });
  });
  it("shows nothing that tells who wrote an anonymous log, even to the creator", () => {
    const s = state([board({ secretPresentation: "anonymous" })]);
    expect(logSpeaker(log({ boardCharacterId: "bc-1", isAnonymous: true, speakerDisplayName: ANONYMOUS_NAME }), s, me, lookup(lib)))
      .toEqual({ secretArt: true, portraitAssetId: null, color: null, initial: "？" });
  });
  it("falls back to the first letter for a player or a character no longer on the board", () => {
    expect(logSpeaker(log({ speakerDisplayName: "夏目" }), state([]), me, lookup(lib))).toEqual({ secretArt: false, portraitAssetId: null, color: null, initial: "夏" });
    expect(logSpeaker(log({ boardCharacterId: "bc-gone", speakerDisplayName: "黒崎 蓮" }), state([]), me, lookup(lib)).initial).toBe("黒");
  });
  it("brings forward the latest speaker, but nobody after an anonymous log", () => {
    expect(latestSpeakerId(state([board()], [log({ boardCharacterId: "bc-1" })]))).toBe("bc-1");
    expect(latestSpeakerId(state([board()], [log({ boardCharacterId: "bc-1", isAnonymous: true })]))).toBeNull();
    expect(latestSpeakerId(state([board()]))).toBeNull();
  });
});

it("外す前の警告は古い庫の値より受信済みの差分を優先し、庫を取得できなくても表示する", () => {
  const same = {changed:false,bothChanged:false};
  const c = board({syncSummary:{libraryRevision:4,categories:{
    currentValues:same,status:same,skills:{changed:true,bothChanged:true},inventory:{changed:true,bothChanged:false},
  }}});
  const warnings = ["技能・成長（両側で変更）","所持品・武器（未反映）"];
  expect(removalWarning(c,lookup(library({hp:99})))).toEqual(warnings);
  expect(removalWarning(c,()=>undefined)).toEqual(warnings);
  expect(removalWarning({id:c.id,secret:true,displayName:"？？？"},()=>undefined)).toEqual([]);
});

it("版が一致するときは未反映の分類ごとに具体値と印を1行にまとめる", () => {
  const same = {changed:false,bothChanged:false};
  const c = board({syncSummary:{libraryRevision:3,categories:{
    currentValues:{changed:true,bothChanged:true},status:{changed:true,bothChanged:false},skills:same,inventory:same,
  }}});
  const lib = library({hp:13,status:"missing"});
  lib.data.derived.san.current = 60;
  expect(removalWarning(c,lookup(lib))).toEqual([
    "現在値・補正値（両側で変更）　HP: キャラクター管理画面 13 → 盤面 11　SAN: キャラクター管理画面 60 → 盤面 70",
    "状態・傷跡・狂気（未反映）　状態: キャラクター管理画面 行方不明 → 盤面 生存",
  ]);
});

describe("盤面のイニシアティブ", () => {
  it("手動順を部屋・本人別に復元し、削除済みを除き追加分を末尾に置く", () => {
    expect(orderKey("a", "b")).not.toBe(orderKey("a", "c"));
    expect(orderKey("a", "b")).not.toBe(orderKey("d", "b"));
    const ids = readOrder('["b","gone","a"]')!;
    const rows = ["c", "a", "b", "d"].map(id => board({ id }));
    expect(manualRows(rows, ids).map(c => c.id)).toEqual(["b", "a", "c", "d"]);
    for (const invalid of [null, "invalid", "{}", "[]", '[1]', '["a","a"]']) expect(readOrder(invalid)).toBeNull();
  });

  it("本人に届いた非公開キャラのDEXは使い、秘匿形からは推測しない", () => {
    const mine = board({ id: "mine", libraryVisibility: "creator", secretPresentation: "anonymous" });
    mine.snapshot.abilities.dex.base = 18;
    const hidden: HiddenBoardCharacter = { id: "secret", secret: true, displayName: "？？？" };
    expect(dexOrder([hidden, board(), mine], me).map(c => c.id)).toEqual(["mine", "bc-1", "secret"]);
  });

  it("匿名や作成者限定の全データが届いても、他人のDEXを表示・比較しない", () => {
    const anonymous = board({ id: "anonymous", secretPresentation: "anonymous" });
    const restricted = board({ id: "private", libraryVisibility: "creator" });
    for (const character of [anonymous, restricted]) {
      character.snapshot.abilities.dex.base = 19;
      expect(initiativeDex(character, me)).toBe(19);
      for (const viewer of [other, spectator]) {
        expect(initiativeDex(character, viewer)).toBeNull();
        expect(dexOrder([character, board()], viewer)[0].id).toBe("bc-1");
      }
    }
  });

  it("盤面の増加・一時変更込みのDEX降順で表示し、元の配列は変えない", () => {
    const fast = board({ id: "fast" });
    fast.snapshot.abilities.dex = { base: 5, increase: 3, temporaryChanges: [{ id: "a", label: "加速", amount: 4 }] };
    const original = [board({ id: "slow" }), fast];
    expect(dexOrder(original, me).map(c => c.id)).toEqual(["fast", "slow"]);
    expect(original[0].id).toBe("slow");
  });

  it("同値は盤面への投入順を維持し、未設定と秘匿されたキャラを0以下の後ろに置く", () => {
    const unset = board({ id: "a" });
    unset.snapshot.abilities.dex.base = null;
    const hidden: HiddenBoardCharacter = { id: "b", secret: true, displayName: "？？？" };
    const zero = board({ id: "z" });
    zero.snapshot.abilities.dex.base = 0;
    const rows = [hidden, board({ id: "d" }), zero, unset, board({ id: "c" })];
    expect(dexOrder(rows, me).map(c => c.id)).toEqual(["d", "c", "z", "b", "a"]);
    expect(dexOrder([...rows].reverse(), me).map(c => c.id)).toEqual(["c", "d", "z", "a", "b"]);
  });
});
