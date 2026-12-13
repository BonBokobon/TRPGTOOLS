/** M-2: PATCH /api/characters/:id の応答形式と拒否条件を、HTTP の応答そのもので確認する。 */
import { Miniflare } from "miniflare";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../src/worker/auth";
import worker from "../src/worker/index";
import { applyMigrations } from "./helpers/migrations";

const BASE = "https://api.example.test";
const LIBRARY_CHARACTER_KEYS = [
  "createdAt", "creatorPlayerId", "data", "id", "isDraft", "lastUsedAt", "name",
  "ownerPlayerId", "revision", "status", "tags", "updatedAt", "visibility",
];
const DATA = {
  occupation: "探偵", age: 31, gender: "", memo: "消えてはいけないメモ",
  skills: [{ name: "目星", value: 70 }], inventory: [], portraitAssetId: null,
};

describe("character portrait PATCH response", () => {
  let miniflare: Miniflare;
  let env: Env;
  let kpId: string;
  let kpToken: string;
  let plToken: string;

  const call = async (path: string, token: string | null, init: RequestInit = {}) => {
    const response = await worker.fetch(new Request(BASE + path, {
      ...init, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...init.headers as Record<string, string> },
    }), env, {} as ExecutionContext);
    return { status: response.status, body: await response.json() as any };
  };
  const patch = (id: string, token: string, body: string) =>
    call(`/api/characters/${id}`, token, { method: "PATCH", headers: { "content-type": "application/json" }, body });
  const set = (id: string, token: string, portraitAssetId: string | null) =>
    patch(id, token, JSON.stringify({ portraitAssetId }));
  const upload = async (token: string) => {
    const form = new FormData();
    form.set("image", new File([new Uint8Array(
      [0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1],
    )], "p.png", { type: "image/png" }));
    return (await call("/api/assets", token, { method: "POST", body: form })).body.data.id as string;
  };
  const row = (id: string) => env.DB.prepare("SELECT * FROM library_characters WHERE id=?").bind(id).first();

  beforeEach(async () => {
    miniflare = new Miniflare({
      modules: true, script: "export default { fetch() { return new Response('ok'); } };",
      d1Databases: { DB: "characters-patch-test" }, r2Buckets: { ASSETS: "characters-patch-assets" },
    });
    const DB = await miniflare.getD1Database("DB");
    await applyMigrations(DB as unknown as D1Database);
    env = {
      DB: DB as unknown as D1Database, ASSETS: await miniflare.getR2Bucket("ASSETS") as unknown as R2Bucket,
      APP_ORIGIN: "https://app.example.test", SESSION_SECRET: "patch-secret", BOOTSTRAP_SECRET: "boot",
      ROOM_HUB: {} as DurableObjectNamespace,
    };
    const boot = (await call("/api/bootstrap", null, {
      method: "POST", headers: { "x-bootstrap-secret": "boot" }, body: JSON.stringify({ roomName: "r", displayName: "KP" }),
    })).body.data;
    kpToken = boot.sessionToken; kpId = boot.identity.player.id;
    const invite = (await call(`/api/rooms/${boot.identity.roomId}/invites`, kpToken, {
      method: "POST", body: JSON.stringify({ displayName: "PL", role: "player" }),
    })).body.data;
    plToken = (await call("/api/invites/consume", null, {
      method: "POST", body: JSON.stringify({ token: decodeURIComponent(invite.url.split("#invite=")[1]) }),
    })).body.data.sessionToken;

    for (const [id, visibility] of [["public", "everyone"], ["secret", "creator"]]) {
      await env.DB.prepare(
        `INSERT INTO library_characters(id,owner_player_id,creator_player_id,name,status,tags_json,visibility,data_json,is_draft,revision,created_at,updated_at,last_used_at)
         VALUES(?,?,?,'名前','missing','["常連"]',?,?,0,5,'2026-01-01T00:00:00.000Z','2026-01-02T00:00:00.000Z','2026-01-03T00:00:00.000Z')`,
      ).bind(id, kpId, kpId, visibility, JSON.stringify(DATA)).run();
    }
  });
  afterEach(async () => { await miniflare.dispose(); });

  it("returns exactly a LibraryCharacter, keeping every other field and bumping the revision", async () => {
    const before = (await call("/api/characters/public", kpToken)).body.data;
    const assetId = await upload(kpToken);

    const first = await set("public", kpToken, assetId);
    expect(first.status).toBe(200);
    expect(Object.keys(first.body.data).sort()).toEqual(LIBRARY_CHARACTER_KEYS);
    expect(first.body.data).toEqual({
      ...before, revision: 6, updatedAt: expect.any(String), data: { ...DATA, portraitAssetId: assetId },
    });
    expect(first.body.data.updatedAt).not.toBe(before.updatedAt);
    expect((await call("/api/characters/public", kpToken)).body.data).toEqual(first.body.data);

    const second = await set("public", kpToken, null);
    expect(Object.keys(second.body.data).sort()).toEqual(LIBRARY_CHARACTER_KEYS);
    expect(second.body.data).toEqual({ ...before, revision: 7, updatedAt: expect.any(String) });
  });

  it.each([
    ["not JSON", "{"], ["no field", "{}"], ["null body", "null"], ["a number", '{"portraitAssetId":1}'],
    ["an array", '{"portraitAssetId":["a"]}'], ["an empty string", '{"portraitAssetId":""}'],
    ["101 characters", JSON.stringify({ portraitAssetId: "a".repeat(101) })],
  ])("rejects a body with %s as 400 and changes nothing", async (_label, body) => {
    const before = await row("public");
    const response = await patch("public", kpToken, body);
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    expect(await row("public")).toEqual(before);
  });

  it("returns 404 for another player's creator-only character, even with an own image or null", async () => {
    const before = await row("secret");
    for (const assetId of [await upload(plToken), null]) {
      const response = await set("secret", plToken, assetId);
      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({ error: { code: "CHARACTER_NOT_FOUND" } });
    }
    expect(await row("secret")).toEqual(before);
  });
});
