import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Miniflare } from "miniflare";
import type { Env } from "../src/worker/auth";
import worker from "../src/worker/index";
import type { LibraryCharacter } from "../src/shared/models";
import { buildPatch, clone } from "../src/ui/characters/logic";
import { __test } from "../src/worker/iachara";
import { applyIacharaImport, importBlocker, importSkills } from "../src/ui/characters/iachara";
import { rowLabel, rowTotal, skillRows } from "../src/ui/characters/skills";
import { martialArtsHtml, viewHtml } from "./iachara-view.fixture";
import { applyMigrations } from "./helpers/migrations";

/** キャラ庫の画面が作る PATCH を、サーバーがそのまま受け付けることを確かめる。 */
const BASE = "https://api.example.test";
const id = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
describe("キャラ庫の画面が送る PATCH", () => {
  let miniflare: Miniflare; let env: Env; let token: string;
  const call = async (path: string, init: RequestInit = {}) => {
    const response = await worker.fetch(new Request(BASE + path, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...init.headers as Record<string, string> } }), env, {} as ExecutionContext);
    return { status: response.status, body: await response.json() as any };
  };
  const patch = (base: LibraryCharacter, work: LibraryCharacter) =>
    call(`/api/characters/${base.id}`, { method: "PATCH", body: JSON.stringify({ revision: base.revision, patch: buildPatch(base, work) }) });
  beforeEach(async () => {
    miniflare = new Miniflare({ modules: true, script: "export default { fetch() { return new Response('ok'); } };", d1Databases: { DB: "ui-patch" }, r2Buckets: { ASSETS: "ui-patch-assets" } });
    const DB = await miniflare.getD1Database("DB"); await applyMigrations(DB as unknown as D1Database);
    env = { DB: DB as unknown as D1Database, ASSETS: await miniflare.getR2Bucket("ASSETS") as unknown as R2Bucket, APP_ORIGIN: "https://app.example.test", SESSION_SECRET: "ui-secret", BOOTSTRAP_SECRET: "boot", ROOM_HUB: {} as DurableObjectNamespace };
    const boot = await call("/api/bootstrap", { method: "POST", headers: { "x-bootstrap-secret": "boot" }, body: JSON.stringify({ roomName: "test", displayName: "KP" }) });
    token = boot.body.data.sessionToken;
  });
  afterEach(async () => { await miniflare.dispose(); });

  it("いあきゃらの括弧違いの武道を別の追加技能として保存し、名前と合計を読み直せる", async () => {
    const sheet = __test.parseIacharaHtml(martialArtsHtml());
    const items = importSkills(sheet, false);
    const categories = new Map([[0, "combat"], [1, "combat"]] as const);
    expect(importBlocker(items, categories, false, false)).toBeNull();
    const created = (await call("/api/characters", { method: "POST", body: JSON.stringify({ name: "探索者" }) })).body.data as LibraryCharacter;
    const work = clone(created);
    applyIacharaImport(work, sheet, categories, false, () => crypto.randomUUID(), items);
    expect((await patch(created, work)).status).toBe(200);
    const reread = (await call(`/api/characters/${created.id}`)).body.data as LibraryCharacter;
    const custom = skillRows(reread.data, false, () => crypto.randomUUID()).filter(row => row.skill.isCustom);
    expect(custom.map(row => [rowLabel(row), rowTotal(row, reread.data)]))
      .toEqual([["武道（立ち技）", 55], ["武道（組み技）", 46]]);
  });

  it("こぶし（パンチ）を標準技能として読み直し、再保存できる", async () => {
    const sheet = __test.parseIacharaHtml(viewHtml.replace("目星", "こぶし（パンチ）")
      .replace('value="25"', 'value="50"').replace('value="55"', 'value="80"'));
    const created = (await call("/api/characters", { method: "POST", body: JSON.stringify({ name: "探索者" }) })).body.data as LibraryCharacter;
    const work = clone(created);
    applyIacharaImport(work, sheet, new Map(), false, () => crypto.randomUUID());
    expect((await patch(created, work)).status).toBe(200);
    const reread = (await call(`/api/characters/${created.id}`)).body.data as LibraryCharacter;
    const row = skillRows(reread.data, false, () => crypto.randomUUID()).find(r => r.skill.key === "fighting")!;
    expect(row.skill).toMatchObject({ key: "fighting", specialty: null, isCustom: false });
    expect([rowLabel(row).normalize("NFKC"), rowTotal(row, reread.data)]).toEqual(["こぶし(パンチ)", 80]);
    const edited = clone(reread);
    edited.name = "変更後";
    expect((await patch(reread, edited)).status).toBe(200);
  });

  it("全タブの項目を一度に保存でき、条件を満たすと下書きが外れ、崩すと戻る", async () => {
    const created = (await call("/api/characters", { method: "POST", body: JSON.stringify({ name: "探索者" }) })).body.data as LibraryCharacter;
    const work = clone(created);
    work.name = "新しい名前"; work.status = "missing"; work.tags = ["継続"];
    const d = work.data;
    Object.assign(d, { furigana: "しんしい", occupation: "探偵", age: 30, birthday: "4月1日", personality: "慎重", assets: "持ち家", income: "月20万", cash: "3万円",
      appearance: "背が高い", familyAndFriends: "妹", backstory: "元刑事", memo: "メモ" });
    for (const [key, value] of Object.entries({ str: 10, con: 12, pow: 13, dex: 14, app: 9, siz: 15, int: 16, edu: 17 }))
      d.abilities[key as keyof typeof d.abilities].base = value;
    d.abilities.str.increase = 1;
    d.abilities.con.temporaryChanges = [{ id: id(1), label: "負傷", amount: -2 }];
    d.derived.hp.max.modifier = 7; d.derived.idea.modifier = -10; d.derived.damageBonus.modifier = "1D4+{STR}/2";
    d.occupationPointsFormula = { type: "manual", value: 100 };
    d.skills = [{ id: id(2), key: null, name: "独自技能", category: "knowledge", specialty: null, baseValue: 1, baseValueAdjustment: 0, occupationPoints: 100, interestPoints: 160, growthPoints: 0, otherPoints: 0, growthChecked: false, isCustom: true }];
    d.inventory = [{ id: id(3), name: "懐中電灯", quantity: 1, memo: "" }];
    d.weapons = [{ id: id(4), name: "拳銃", skill: "拳銃", damage: "1D10", range: "15m", attacksPerRound: "2", durability: { current: 8, max: 8 }, ammunition: { current: 6, max: 6 }, malfunctionNumber: "00", memo: "" }];
    d.realEstate = [{ id: id(5), name: "家", address: "東京都千代田区1-1", memo: "" }];
    d.mythosItems = [{ id: id(6), name: "写本", type: "spellbook", memo: "" }];
    d.scars = [{ id: id(7), description: "左腕の傷", createdAt: null, memo: "" }];
    d.insanityRecords = [{ id: id(8), type: "一時的狂気", description: "恐怖症", startedAt: "1話", endedAt: null, memo: "" }];
    d.freeFields = [{ id: id(9), label: "好物", value: "カレー" }];
    d.spells = [{ id: id(10), name: "ナーク＝ティトの障壁の創造", rulebookPage: "基本p.250", cost: "MP可変・SAN1D4", range: "術者の周囲", rounds: "1ラウンド", effect: "障壁を作る" }];
    d.mythosEncounters = [{ id: id(11), scenario: "悪霊の家", creature: "ウォルター・コービット" }];
    d.displaySettings = { hiddenFields: ["backstory", "memo", "mythosEncounters"], hiddenFreeFieldIds: [id(9)] };

    const saved = await patch(created, work);
    expect(saved.status).toBe(200);
    const after = saved.body.data as LibraryCharacter;
    expect(after).toMatchObject({ name: "新しい名前", status: "missing", tags: ["継続"], isDraft: false, revision: 2 });
    expect(after.data.weapons[0].ammunition).toEqual({ current: 6, max: 6 });
    expect(after.data.derived.hp.max).toEqual({ automatic: 13, modifier: 7, legacyPendingValue: null });
    expect(after.data.derived.idea).toEqual({ automatic: 80, modifier: -10, legacyPendingValue: null });
    expect(after.data.derived.damageBonus).toEqual({ automatic: "+1D4", modifier: "1D4+{STR}/2", legacyOverride: null });
    expect(after.data.realEstate).toEqual([{ id: id(5), name: "家", address: "東京都千代田区1-1", memo: "" }]);
    const reread = (await call(`/api/characters/${created.id}`)).body.data as LibraryCharacter;
    expect(reread.data.realEstate[0].address).toBe("東京都千代田区1-1");
    expect(after.data.displaySettings.hiddenFreeFieldIds).toEqual([id(9)]);
    expect(reread.data.displaySettings.hiddenFields).toEqual(["backstory", "memo", "mythosEncounters"]);
    expect(reread.data.spells).toEqual(d.spells);
    expect(reread.data.mythosEncounters).toEqual(d.mythosEncounters);

    const undo = clone(after);
    undo.data.skills[0].interestPoints = 150;
    const reverted = await patch(after, undo);
    expect(reverted.status).toBe(200);
    expect(reverted.body.data).toMatchObject({ isDraft: true, revision: 3 });
  });

  it("呪文と遭遇記録を追加・編集・削除でき、ID と並び順を保つ。片方を直してももう片方や他の値は変わらない", async () => {
    const created = (await call("/api/characters", { method: "POST", body: JSON.stringify({ name: "探索者" }) })).body.data as LibraryCharacter;
    const spell = (n: number, name: string) => ({ id: id(n), name, rulebookPage: `p.${n}`, cost: "MP5・SAN1D6", range: "5m", rounds: "5分", effect: `${name}の効果` });
    const first = clone(created);
    first.data.memo = "残すメモ";
    first.data.spells = [spell(21, "一"), spell(22, "二"), spell(23, "三")];
    first.data.mythosEncounters = [{ id: id(31), scenario: "A", creature: "深きもの" }, { id: id(32), scenario: "B", creature: "ミ＝ゴ" }];
    const r1 = await patch(created, first);
    expect(r1.status).toBe(200);
    const after1 = r1.body.data as LibraryCharacter;
    expect(after1.data.spells.map((s) => s.id)).toEqual([id(21), id(22), id(23)]);
    expect(after1.data.mythosEncounters.map((e) => e.id)).toEqual([id(31), id(32)]);

    // 呪文だけを直す: 真ん中を消し、先頭を編集し、末尾に足す。PATCH は呪文の配列全体だけを持つ。
    const second = clone(after1);
    second.data.spells = [{ ...second.data.spells[0], cost: "MP10" }, second.data.spells[2], spell(24, "四")];
    const sentPatch = buildPatch(after1, second)!;
    expect(sentPatch.data).toEqual({ spells: second.data.spells });
    const r2 = await patch(after1, second);
    expect(r2.status).toBe(200);
    const reread = (await call(`/api/characters/${created.id}`)).body.data as LibraryCharacter;
    expect(reread.data.spells.map((s) => [s.id, s.name, s.cost])).toEqual([[id(21), "一", "MP10"], [id(23), "三", "MP5・SAN1D6"], [id(24), "四", "MP5・SAN1D6"]]);
    expect(reread.data.mythosEncounters).toEqual(first.data.mythosEncounters);
    expect(reread.data.memo).toBe("残すメモ");

    // 遭遇記録を全部消す（空の配列で置き換える）。呪文は変わらない。
    const third = clone(reread);
    third.data.mythosEncounters = [];
    expect(buildPatch(reread, third)!.data).toEqual({ mythosEncounters: [] });
    const r3 = await patch(reread, third);
    expect(r3.status).toBe(200);
    expect((r3.body.data as LibraryCharacter).data.mythosEncounters).toEqual([]);
    expect((r3.body.data as LibraryCharacter).data.spells).toEqual(reread.data.spells);
  });

  it("古い revision のまま保存すると 409 になり、内容は変わらない", async () => {
    const created = (await call("/api/characters", { method: "POST", body: JSON.stringify({ name: "探索者" }) })).body.data as LibraryCharacter;
    const first = clone(created); first.data.memo = "先";
    expect((await patch(created, first)).status).toBe(200);
    const second = clone(created); second.data.memo = "後";
    const conflict = await patch(created, second);
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe("CHARACTER_REVISION_CONFLICT");
    expect((await call(`/api/characters/${created.id}`)).body.data.data.memo).toBe("先");
  });
  it("前の版の手入力のダメージボーナスは、そのままなら残り、やめると外れ、補正値を入れると足し算になる", async () => {
    const created = (await call("/api/characters", { method: "POST", body: JSON.stringify({ name: "旧DB" }) })).body.data as LibraryCharacter;
    const old = { abilities: { str: { base: 13 }, siz: { base: 12 } }, derived: { damageBonus: { automatic: "+1D4", manualOverride: "+2D6" } } };
    await env.DB.prepare("UPDATE library_characters SET data_json = ? WHERE id = ?").bind(JSON.stringify(old), created.id).run();
    const legacy = (await call(`/api/characters/${created.id}`)).body.data as LibraryCharacter;
    expect(legacy.data.derived.damageBonus).toEqual({ automatic: "+1D4", modifier: "", legacyOverride: "+2D6" });

    const rename = clone(legacy); rename.name = "旧DB・改";
    const renamed = await patch(legacy, rename);
    expect(renamed.status).toBe(200);
    const kept = renamed.body.data as LibraryCharacter;
    expect(kept.data.derived.damageBonus.legacyOverride).toBe("+2D6");

    const drop = clone(kept); drop.data.derived.damageBonus.legacyOverride = null;
    const dropped = await patch(kept, drop);
    expect(dropped.status).toBe(200);
    const auto = dropped.body.data as LibraryCharacter;
    expect(auto.data.derived.damageBonus).toEqual({ automatic: "+1D4", modifier: "", legacyOverride: null });

    const add = clone(auto); add.data.derived.damageBonus.modifier = "({STR}-10)/2";
    const added = await patch(auto, add);
    expect(added.status).toBe(200);
    expect((added.body.data as LibraryCharacter).data.derived.damageBonus).toEqual({ automatic: "+1D4", modifier: "({STR}-10)/2", legacyOverride: null });
  });
});
