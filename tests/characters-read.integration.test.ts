import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Miniflare } from "miniflare";
import type { Env } from "../src/worker/auth";
import worker from "../src/worker/index";
import { applyMigrations } from "./helpers/migrations";

const BASE = "https://api.example.test";
const ORIGIN = "https://app.example.test";

describe("character read API", () => {
  let miniflare: Miniflare;
  let env: Env;
  let kpToken: string;
  let kpId: string;
  let roomId: string;
  let plToken: string;

  const request = (path: string, token?: string) => worker.fetch(new Request(BASE + path, {
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), Origin: ORIGIN },
  }), env, {} as ExecutionContext);

  beforeEach(async () => {
    miniflare = new Miniflare({
      modules: true, script: "export default { fetch() { return new Response('ok'); } };",
      d1Databases: { DB: "characters-read-test" }, r2Buckets: { ASSETS: "characters-read-assets" },
    });
    const DB = await miniflare.getD1Database("DB");
    env = {
      DB: DB as unknown as D1Database,
      ASSETS: await miniflare.getR2Bucket("ASSETS") as unknown as R2Bucket,
      APP_ORIGIN: ORIGIN, SESSION_SECRET: "character-read-session-secret",
      BOOTSTRAP_SECRET: "character-read-bootstrap-secret", ROOM_HUB: {} as DurableObjectNamespace,
    };
    await applyMigrations(DB as unknown as D1Database);
    const bootResponse = await worker.fetch(new Request(BASE + "/api/bootstrap", {
      method: "POST", headers: { Origin: ORIGIN, "x-bootstrap-secret": env.BOOTSTRAP_SECRET, "content-type": "application/json" },
      body: JSON.stringify({ roomName: "Read API", displayName: "KP" }),
    }), env, {} as ExecutionContext);
    const boot = (await bootResponse.json() as { data: { sessionToken: string; identity: { player: { id: string }; roomId: string } } }).data;
    kpToken = boot.sessionToken; kpId = boot.identity.player.id; roomId = boot.identity.roomId;

    const inviteResponse = await worker.fetch(new Request(BASE + `/api/rooms/${roomId}/invites`, {
      method: "POST", headers: { Origin: ORIGIN, authorization: `Bearer ${kpToken}`, "content-type": "application/json" },
      body: JSON.stringify({ displayName: "PL", role: "player" }),
    }), env, {} as ExecutionContext);
    const inviteUrl = ((await inviteResponse.json()) as { data: { url: string } }).data.url;
    const inviteToken = new URLSearchParams(new URL(inviteUrl).hash.slice(1)).get("invite")!;
    const consumeResponse = await worker.fetch(new Request(BASE + "/api/invites/consume", {
      method: "POST", headers: { Origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ token: inviteToken }),
    }), env, {} as ExecutionContext);
    plToken = ((await consumeResponse.json()) as { data: { sessionToken: string } }).data.sessionToken;

    const now = new Date().toISOString();
    await DB.prepare("INSERT INTO library_characters(id,owner_player_id,creator_player_id,name,visibility,data_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)")
      .bind("11111111-1111-4111-8111-111111111111", kpId, kpId, "公開キャラ", "everyone", JSON.stringify({ portraitAssetId: null }), now, now).run();
    await DB.prepare("INSERT INTO library_characters(id,owner_player_id,creator_player_id,name,visibility,data_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)")
      .bind("22222222-2222-4222-8222-222222222222", kpId, kpId, "秘匿キャラ", "creator", JSON.stringify({ portraitAssetId: null }), now, now).run();
  });

  afterEach(async () => { await miniflare.dispose(); });

  it("requires authentication", async () => {
    const response = await request("/api/characters");
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: "UNAUTHENTICATED" } });
  });

  it("lists visible characters and omits creator-only characters from other players", async () => {
    const response = await request("/api/characters", plToken);
    expect(response.status).toBe(200);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
    const body = await response.json() as { data: Array<{ id: string; name: string; data: { portraitAssetId: string | null } }> };
    expect(body.data.map((character) => character.id)).toEqual(["11111111-1111-4111-8111-111111111111"]);
    expect(body.data[0]).toMatchObject({ name: "公開キャラ", data: { portraitAssetId: null } });
  });

  it("returns CHARACTER_NOT_FOUND for missing and invisible characters", async () => {
    for (const path of ["/api/characters/22222222-2222-4222-8222-222222222222", "/api/characters/33333333-3333-4333-8333-333333333333"]) {
      const response = await request(path, plToken);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: "CHARACTER_NOT_FOUND" } });
    }
  });

  it("allows the creator to retrieve their creator-only character", async () => {
    const response = await request("/api/characters/22222222-2222-4222-8222-222222222222", kpToken);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { id: "22222222-2222-4222-8222-222222222222", name: "秘匿キャラ" } });
  });

  it("rejects cross-origin preflight and allows the configured origin", async () => {
    const allowed = await worker.fetch(new Request(BASE + "/api/characters", { method: "OPTIONS", headers: { Origin: ORIGIN } }), env, {} as ExecutionContext);
    const denied = await worker.fetch(new Request(BASE + "/api/characters", { method: "OPTIONS", headers: { Origin: "https://evil.example" } }), env, {} as ExecutionContext);
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
    expect(denied.status).toBe(403);
  });
});
