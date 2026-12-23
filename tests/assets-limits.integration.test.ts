/** 画像まわりの回帰テスト（レビューで指摘された不足分）。挙動は変えず、現在の動作を固定する。 */
import { Miniflare } from "miniflare";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../src/worker/auth";
import worker from "../src/worker/index";
import { applyMigrations } from "./helpers/migrations";

const BASE = "https://api.example.test";
const be16 = (n: number) => [(n >> 8) & 255, n & 255];
const le16 = (n: number) => [n & 255, (n >> 8) & 255];
const le24 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255];
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
/** ヘッダーだけの画像。Worker は形式の署名と寸法しか読まない。 */
const HEADERS: Record<string, (w: number, h: number) => number[]> = {
  "image/png": (w, h) => [0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,13,...ascii("IHDR"),0,0,...be16(w),0,0,...be16(h)],
  "image/gif": (w, h) => [...ascii("GIF89a"),...le16(w),...le16(h)],
  "image/webp": (w, h) => [...ascii("RIFF"),22,0,0,0,...ascii("WEBPVP8X"),10,0,0,0,0,0,0,0,...le24(w - 1),...le24(h - 1)],
  "image/jpeg": (w, h) => [0xff,0xd8,0xff,0xc0,0,11,8,...be16(h),...be16(w),1,1,0x11,0,0xff,0xd9],
};

describe("image asset limits and delivery", () => {
  let miniflare: Miniflare;
  let env: Env;
  let kpId: string;
  let kpToken: string;
  let plToken: string;
  let roomId: string;

  const call = (path: string, token: string | null, init: RequestInit = {}) =>
    worker.fetch(new Request(BASE + path, {
      ...init, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...init.headers as Record<string, string> },
    }), env, {} as ExecutionContext);
  const upload = async (type: string, width: number, height: number) => {
    const form = new FormData();
    form.set("image", new File([new Uint8Array(HEADERS[type](width, height))], "image", { type }));
    const response = await call("/api/assets", kpToken, { method: "POST", body: form });
    return { status: response.status, body: await response.json() as any };
  };

  beforeEach(async () => {
    miniflare = new Miniflare({
      modules: true, script: "export default { fetch() { return new Response('ok'); } };",
      d1Databases: { DB: "assets-limits-test" }, r2Buckets: { ASSETS: "assets-limits" },
    });
    const DB = await miniflare.getD1Database("DB");
    await applyMigrations(DB as unknown as D1Database);
    env = {
      DB: DB as unknown as D1Database, ASSETS: await miniflare.getR2Bucket("ASSETS") as unknown as R2Bucket,
      APP_ORIGIN: "https://app.example.test", SESSION_SECRET: "limits-secret", BOOTSTRAP_SECRET: "boot",
      ROOM_HUB: {} as DurableObjectNamespace,
    };
    const boot = (await (await call("/api/bootstrap", null, {
      method: "POST", headers: { "x-bootstrap-secret": "boot" }, body: JSON.stringify({ roomName: "r", displayName: "KP" }),
    })).json() as any).data;
    kpToken = boot.sessionToken; kpId = boot.identity.player.id; roomId = boot.identity.roomId;
    const invite = (await (await call(`/api/rooms/${roomId}/invites`, kpToken, {
      method: "POST", body: JSON.stringify({ displayName: "PL", role: "player" }),
    })).json() as any).data;
    plToken = (await (await call("/api/invites/consume", null, {
      method: "POST", body: JSON.stringify({ token: new URLSearchParams(new URL(invite.url).hash.slice(1)).get("invite")! }),
    })).json() as any).data.sessionToken;
  });
  afterEach(async () => { await miniflare.dispose(); });

  it.each(Object.keys(HEADERS))("checks the edge and total pixel limits for %s", async (type) => {
    expect((await upload(type, 8000, 5000)).status).toBe(201); // ちょうど 40 MP
    for (const [width, height] of [[8193, 1], [1, 8193], [8000, 5001]]) {
      const rejected = await upload(type, width, height);
      expect(rejected.status).toBe(422);
      expect(rejected.body.error.code).toBe("IMAGE_DIMENSIONS_INVALID");
    }
  });

  it("enforces the quota in D1 even when the Worker pre-check is bypassed", async () => {
    const insert = (index: number, size: number) => env.DB.prepare(
      "INSERT INTO player_assets(id,owner_player_id,object_key,filename,content_type,size_bytes,original_size_bytes,optimized,created_at) VALUES(?,?,?,'seed.png','image/png',?,?,0,'2026-01-01T00:00:00.000Z')",
    ).bind(`seed-${index}`, kpId, `seed-${index}`, size, size);
    await env.DB.batch(Array.from({ length: 100 }, (_, index) => insert(index, 10_000_000)));
    await expect(insert(100, 1).run()).rejects.toThrow(/PLAYER_QUOTA_EXCEEDED/);
  });

  it("serves an everyone + anonymous portrait only while the library itself shows it", async () => {
    const assetId = (await upload("image/png", 1, 1)).body.data.id as string;
    const at = "2026-01-01T00:00:00.000Z";
    await env.DB.prepare(
      "INSERT INTO library_characters(id,owner_player_id,creator_player_id,name,visibility,data_json,created_at,updated_at) VALUES('c',?,?,'n','everyone',?,?,?)",
    ).bind(kpId, kpId, JSON.stringify({ portraitAssetId: assetId }), at, at).run();
    await env.DB.prepare(
      "INSERT INTO board_characters(id,room_id,library_character_id,name,snapshot_json,portrait_asset_id,secret_presentation,library_visibility,creator_player_id,library_revision,created_at,updated_at) VALUES('b',?,'c','n','{}',?,'anonymous','everyone',?,1,?,?)",
    ).bind(roomId, assetId, kpId, at, at).run();
    const content = async () => (await call(`/api/assets/${assetId}/content`, plToken)).status;

    expect(await content()).toBe(200); // 庫では公開
    await env.DB.prepare("UPDATE library_characters SET data_json='{}' WHERE id='c'").run();
    expect(await content()).toBe(404); // 盤面の anonymous だけでは配信しない
  });
});
