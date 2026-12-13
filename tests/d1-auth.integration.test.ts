import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Miniflare } from "miniflare";
import { handleAuth, type Env } from "../src/worker/auth";
import worker from "../src/worker/index";
import { RoomHub } from "../src/worker/room-hub";
import { handleAssets } from "../src/worker/assets";

vi.mock("../src/worker/oxipng", () => ({
  optimizePng: async () => new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,1]),
}));

function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let quote: "'" | '"' | "`" | "]" | null = null;
  let lineComment = false;
  let blockComment = false;
  let triggerBody = false;
  let triggerBeginDepth = 0;

  for (let i = 0; i < sql.length; i += 1) {
    const char = sql[i];
    const next = sql[i + 1];

    if (lineComment) {
      if (char === "\n") { lineComment = false; current += char; }
      continue;
    }
    if (blockComment) {
      if (char === "*" && next === "/") { blockComment = false; i += 1; }
      continue;
    }
    if (quote) {
      current += char;
      if ((quote === "]" && char === "]") || (quote !== "]" && char === quote)) {
        if (next === quote && quote !== "]") { current += next; i += 1; }
        else quote = null;
      }
      continue;
    }
    if (char === "-" && next === "-") { lineComment = true; i += 1; continue; }
    if (char === "/" && next === "*") { blockComment = true; i += 1; continue; }
    if (char === "'" || char === '"' || char === "`") { quote = char; current += char; continue; }
    if (char === "[") { quote = "]"; current += char; continue; }

    current += char;
    const wordMatch = sql.slice(i).match(/^[A-Za-z_]+/);
    if (wordMatch) {
      const word = wordMatch[0].toUpperCase();
      if (!triggerBody && /\bCREATE\s+(TEMP\s+|TEMPORARY\s+)?TRIGGER\b/i.test(current)) {
        triggerBody = true;
      }
      if (triggerBody && word === "BEGIN") triggerBeginDepth += 1;
      if (triggerBody && word === "END") triggerBeginDepth -= 1;
      i += wordMatch[0].length - 1;
      current += wordMatch[0].slice(1);
      continue;
    }
    if (char === ";" && (!triggerBody || triggerBeginDepth <= 0)) {
      const statement = current.trim();
      if (statement) statements.push(statement);
      current = "";
      triggerBody = false;
      triggerBeginDepth = 0;
    }
  }
  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

describe("D1-backed authentication integration", () => {
  let miniflare: Miniflare;
  let env: Env;
  let revokeCalls: Array<{ roomId: string; playerId: string; inviteId: string; authorized: boolean }>;
  let revokeStatuses: number[];
  let failRoomHubNotifications = false;
  let closedSockets: string[];

  beforeEach(async () => {
    miniflare = new Miniflare({
      modules: true,
      script: "export default { fetch() { return new Response('ok'); } };",
      d1Databases: { DB: "trpgtools-integration-test" },
      r2Buckets: { ASSETS: "trpgtools-assets-integration-test" },
    });

    const DB = await miniflare.getD1Database("DB");
    const ASSETS = await miniflare.getR2Bucket("ASSETS");
    const migrationsDirectory = resolve(process.cwd(), "migrations");
    const migrationFiles = readdirSync(migrationsDirectory)
      .filter((filename) => /^\d+.*\.sql$/.test(filename))
      .sort();
    for (const filename of migrationFiles) {
      const sql = readFileSync(resolve(migrationsDirectory, filename), "utf8");
      const statements = splitSqlStatements(sql).filter(
        (statement) => !/^PRAGMA\s+foreign_keys\s*=\s*ON\s*$/i.test(statement.trim()),
      );
      for (const statement of statements) {
        await DB.prepare(statement).run();
      }
    }

    revokeCalls = [];
    revokeStatuses = [];
    failRoomHubNotifications = false;
    closedSockets = [];
    const ROOM_HUB = {
      idFromName: (name: string) => name,
      get: (roomId: string) => ({
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          const body = await request.clone().json().catch(() => null) as { playerId?: string; inviteId?: string } | null;
          if (body?.playerId && body.inviteId) revokeCalls.push({
            roomId,
            playerId: body.playerId,
            inviteId: body.inviteId,
            authorized: request.headers.get("x-internal-secret") === env.SESSION_SECRET,
          });
          if (failRoomHubNotifications) {
            const response = new Response("temporarily unavailable", { status: 503 });
            revokeStatuses.push(response.status);
            return response;
          }
          const socket = {
            deserializeAttachment: () => ({ v: 2, roomId, playerId: body?.playerId, role: "player", inviteId: body?.inviteId }),
            close: (_code: number, _reason: string) => { if (body?.playerId) closedSockets.push(body.playerId); },
            send: (_message: string) => undefined,
          };
          const hub = new RoomHub({
            getWebSockets: () => [socket],
          } as unknown as DurableObjectState, { SESSION_SECRET: env.SESSION_SECRET } as never);
          const response = await hub.fetch(request);
          revokeStatuses.push(response.status);
          return response;
        },
      }),
    };

    env = {
      DB,
      ASSETS,
      APP_ORIGIN: "https://trpgtools.example.test",
      SESSION_SECRET: "integration-session-secret",
      BOOTSTRAP_SECRET: "integration-bootstrap-secret",
      ROOM_HUB,
    } as unknown as Env;
  });

  afterEach(async () => {
    await miniflare.dispose();
  });

  async function send(path: string, options: {
    method?: string;
    token?: string;
    bootstrap?: boolean;
    body?: unknown;
  } = {}): Promise<Response> {
    const headers = new Headers();
    if (options.token) headers.set("authorization", `Bearer ${options.token}`);
    if (options.bootstrap) headers.set("x-bootstrap-secret", env.BOOTSTRAP_SECRET);
    if (options.body !== undefined) headers.set("content-type", "application/json");
    const request = new Request(`https://api.example.test${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    const response = await handleAuth(request, env);
    if (!response) throw new Error(`No auth handler for ${path}`);
    return response;
  }

  async function bootstrap(): Promise<{ token: string; playerId: string; roomId: string }> {
    const response = await send("/api/bootstrap", {
      method: "POST",
      bootstrap: true,
      body: { roomName: "Integration Room", displayName: "KP" },
    });
    expect(response.status).toBe(201);
    const payload = await response.json() as {
      data: { sessionToken: string; identity: { player: { id: string }; roomId: string } };
    };
    return {
      token: payload.data.sessionToken,
      playerId: payload.data.identity.player.id,
      roomId: payload.data.identity.roomId,
    };
  }

  async function issueInvite(kpToken: string, roomId: string, displayName = "PL") {
    const response = await send(`/api/rooms/${roomId}/invites`, {
      method: "POST",
      token: kpToken,
      body: { displayName, role: "player" },
    });
    expect(response.status).toBe(201);
    const payload = await response.json() as {
      data: { invite: { id: string; playerId: string }; url: string };
    };
    const token = new URLSearchParams(new URL(payload.data.url).hash.slice(1)).get("invite");
    if (!token) throw new Error("Invite URL did not contain an invite token");
    return { ...payload.data, token };
  }


  it("routes health and bootstrap through the Worker entry point with CORS", async () => {
    const context = {} as ExecutionContext;
    const health = await worker.fetch(new Request("https://api.example.test/api/health", {
      headers: { Origin: env.APP_ORIGIN },
    }), env, context);
    expect(health.status).toBe(200);
    expect(health.headers.get("Access-Control-Allow-Origin")).toBe(env.APP_ORIGIN);
    expect(await health.json()).toMatchObject({ ok: true, data: { status: "ok" } });

    const bootstrapResponse = await worker.fetch(new Request("https://api.example.test/api/bootstrap", {
      method: "POST",
      headers: { Origin: env.APP_ORIGIN, "x-bootstrap-secret": env.BOOTSTRAP_SECRET, "content-type": "application/json" },
      body: JSON.stringify({ roomName: "Worker Entry Room", displayName: "Worker KP" }),
    }), env, context);
    expect(bootstrapResponse.status).toBe(201);
    expect(bootstrapResponse.headers.get("Access-Control-Allow-Origin")).toBe(env.APP_ORIGIN);
  });

  it("persists the first KP, room, membership and bootstrap lock in D1", async () => {
    const created = await bootstrap();

    const player = await env.DB.prepare("SELECT id, display_name, is_kp FROM players WHERE id=?")
      .bind(created.playerId).first<{ id: string; display_name: string; is_kp: number }>();
    const room = await env.DB.prepare("SELECT id, name FROM rooms WHERE id=?")
      .bind(created.roomId).first<{ id: string; name: string }>();
    const membership = await env.DB.prepare("SELECT role FROM room_players WHERE room_id=? AND player_id=?")
      .bind(created.roomId, created.playerId).first<{ role: string }>();
    const lock = await env.DB.prepare("SELECT player_id, room_id FROM bootstrap_state WHERE singleton=1")
      .first<{ player_id: string; room_id: string }>();

    expect(player).toMatchObject({ id: created.playerId, display_name: "KP", is_kp: 1 });
    expect(room).toMatchObject({ id: created.roomId, name: "Integration Room" });
    expect(membership?.role).toBe("kp");
    expect(lock).toMatchObject({ player_id: created.playerId, room_id: created.roomId });

    const duplicate = await send("/api/bootstrap", {
      method: "POST",
      bootstrap: true,
      body: { roomName: "Second Room", displayName: "Another KP" },
    });
    expect(duplicate.status).toBe(409);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM players").first<{ count: number }>())
      .toMatchObject({ count: 1 });
  });

  it("stores only an invite token hash and consumes the invite into a D1-backed session", async () => {
    const kp = await bootstrap();
    const invite = await issueInvite(kp.token, kp.roomId);

    const stored = await env.DB.prepare("SELECT token_hash FROM invites WHERE id=?")
      .bind(invite.invite.id).first<{ token_hash: string }>();
    expect(stored?.token_hash).toBeTruthy();
    expect(stored?.token_hash).not.toBe(invite.token);

    const consumed = await send("/api/invites/consume", {
      method: "POST",
      body: { token: invite.token },
    });
    expect(consumed.status).toBe(200);
    const payload = await consumed.json() as {
      data: { sessionToken: string; identity: { player: { id: string }; roomId: string; role: string } };
    };
    expect(payload.data.identity).toMatchObject({
      player: { id: invite.invite.playerId },
      roomId: kp.roomId,
      role: "player",
    });

    const session = await send("/api/session", { token: payload.data.sessionToken });
    expect(session.status).toBe(200);
    expect(await session.json()).toMatchObject({
      data: { player: { id: invite.invite.playerId, displayName: "PL" }, roomId: kp.roomId, role: "player" },
    });
  });


  it("allows only one concurrent first bootstrap", async () => {
    const attempt = () => send("/api/bootstrap", {
      method: "POST",
      bootstrap: true,
      body: { roomName: "Race Room", displayName: "Race KP" },
    });
    const responses = await Promise.all([attempt(), attempt()]);
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM bootstrap_state").first<{ count: number }>())
      .toMatchObject({ count: 1 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM players").first<{ count: number }>())
      .toMatchObject({ count: 1 });
  });

  it("rejects invite management against a different room", async () => {
    const kp = await bootstrap();
    const otherRoomId = crypto.randomUUID();
    const timestamp = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO rooms(id,name,created_by_player_id,created_at,updated_at) VALUES(?,?,?,?,?)")
        .bind(otherRoomId, "Other Room", kp.playerId, timestamp, timestamp),
      env.DB.prepare("INSERT INTO room_players(room_id,player_id,role,joined_at) VALUES(?,?,'kp',?)")
        .bind(otherRoomId, kp.playerId, timestamp),
    ]);
    const response = await send(`/api/rooms/${otherRoomId}/invites`, {
      method: "POST",
      token: kp.token,
      body: { displayName: "Unauthorized PL", role: "player" },
    });
    expect(response.status).toBe(403);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM invites").first<{ count: number }>())
      .toMatchObject({ count: 0 });
  });

  it("invalidates the previous invite token when reissued", async () => {
    const kp = await bootstrap();
    const invite = await issueInvite(kp.token, kp.roomId);
    const reissued = await send(`/api/invites/${invite.invite.id}/reissue`, {
      method: "POST",
      token: kp.token,
    });
    expect(reissued.status).toBe(200);
    const oldToken = await send("/api/invites/consume", { method: "POST", body: { token: invite.token } });
    expect(oldToken.status).toBe(401);
    const newUrl = new URL((await reissued.json() as { data: { url: string } }).data.url);
    const newToken = new URLSearchParams(newUrl.hash.slice(1)).get("invite");
    expect(newToken).toBeTruthy();
    const newInvite = await send("/api/invites/consume", { method: "POST", body: { token: newToken } });
    expect(newInvite.status).toBe(200);
  });

  it("rejects an expired invite", async () => {
    const kp = await bootstrap();
    const invite = await issueInvite(kp.token, kp.roomId);
    await env.DB.prepare("UPDATE invites SET expires_at=? WHERE id=?")
      .bind(new Date(Date.now() - 60_000).toISOString(), invite.invite.id).run();
    const response = await send("/api/invites/consume", {
      method: "POST",
      body: { token: invite.token },
    });
    expect(response.status).toBe(401);
  });

  it("keeps invite revocation successful when RoomHub notification returns non-2xx", async () => {
    const kp = await bootstrap();
    const invite = await issueInvite(kp.token, kp.roomId);
    failRoomHubNotifications = true;

    const revoked = await send(`/api/invites/${invite.invite.id}/revoke`, {
      method: "POST",
      token: kp.token,
    });

    expect(revoked.status).toBe(200);
    expect(revokeStatuses).toEqual([503]);
    const stored = await env.DB.prepare("SELECT revoked_at FROM invites WHERE id=?")
      .bind(invite.invite.id).first<{ revoked_at: string | null }>();
    expect(stored?.revoked_at).toBeTruthy();
  });

  it("rejects an invite and its already-issued session after revocation", async () => {
    const kp = await bootstrap();
    const invite = await issueInvite(kp.token, kp.roomId);
    const consumed = await send("/api/invites/consume", {
      method: "POST",
      body: { token: invite.token },
    });
    const consumedPayload = await consumed.json() as { data: { sessionToken: string } };

    const revoked = await send(`/api/invites/${invite.invite.id}/revoke`, {
      method: "POST",
      token: kp.token,
    });
    expect(revoked.status).toBe(200);
    expect(revokeCalls).toContainEqual({ roomId: kp.roomId, playerId: invite.invite.playerId, inviteId: invite.invite.id, authorized: true });
    expect(revokeStatuses).toEqual([204]);
    expect(closedSockets).toContain(invite.invite.playerId);

    const oldSession = await send("/api/session", { token: consumedPayload.data.sessionToken });
    expect(oldSession.status).toBe(401);

    const reusedInvite = await send("/api/invites/consume", {
      method: "POST",
      body: { token: invite.token },
    });
    expect(reusedInvite.status).toBe(401);
    expect(await env.DB.prepare("SELECT revoked_at, version FROM invites WHERE id=?")
      .bind(invite.invite.id).first<{ revoked_at: string | null; version: number }>())
      .toMatchObject({ version: 2 });
  });

  it("stores an authenticated PNG in the player-scoped R2 library and serves it privately", async () => {
    const kp = await bootstrap();
    const png = new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,1,2,3]);
    const form = new FormData();
    form.set("image", new File([png], "portrait.png", { type: "image/png" }));
    const upload = await handleAssets(new Request("https://api.example.test/api/assets", {
      method: "POST", headers: { authorization: `Bearer ${kp.token}` }, body: form,
    }), env);
    expect(upload?.status).toBe(201);
    const payload = await upload!.json() as { data: { id: string; sizeBytes: number; optimized: boolean } };
    expect(payload.data).toMatchObject({ sizeBytes: png.length, optimized: false });

    const listed = await handleAssets(new Request("https://api.example.test/api/assets", {
      headers: { authorization: `Bearer ${kp.token}` },
    }), env);
    expect(await listed!.json()).toMatchObject({ data: [ { id: payload.data.id, filename: "portrait.png" } ] });

    const content = await handleAssets(new Request(`https://api.example.test/api/assets/${payload.data.id}/content`, {
      headers: { authorization: `Bearer ${kp.token}` },
    }), env);
    expect(content?.status).toBe(200);
    expect(content?.headers.get("Content-Type")).toBe("image/png");
    expect(new Uint8Array(await content!.arrayBuffer())).toEqual(png);
  });

  it("rejects oversized non-PNG images and unsupported image signatures", async () => {
    const kp = await bootstrap();
    const oversized = new Uint8Array(10 * 1024 * 1024 + 1);
    oversized.set([0xff,0xd8,0xff]);
    const form = new FormData();
    form.set("image", new File([oversized], "large.jpg", { type: "image/jpeg" }));
    const tooLarge = await handleAssets(new Request("https://api.example.test/api/assets", {
      method: "POST", headers: { authorization: `Bearer ${kp.token}` }, body: form,
    }), env);
    expect(tooLarge?.status).toBe(413);
    expect(await tooLarge!.json()).toMatchObject({ error: { code: "IMAGE_TOO_LARGE" } });

    const invalid = new FormData();
    invalid.set("image", new File([new Uint8Array([1,2,3])], "fake.png", { type: "image/png" }));
    const unsupported = await handleAssets(new Request("https://api.example.test/api/assets", {
      method: "POST", headers: { authorization: `Bearer ${kp.token}` }, body: invalid,
    }), env);
    expect(unsupported?.status).toBe(415);
  });

  it("prevents deletion while an image is referenced and permits deletion after unlinking", async () => {
    const kp = await bootstrap();
    const timestamp = new Date().toISOString();
    const characterId = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO library_characters(id,owner_player_id,creator_player_id,name,created_at,updated_at) VALUES(?,?,?,?,?,?)"
    ).bind(characterId, kp.playerId, kp.playerId, "Asset Test", timestamp, timestamp).run();

    const form = new FormData();
    form.set("image", new File([new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])], "portrait.png"));
    const upload = await handleAssets(new Request("https://api.example.test/api/assets", {
      method: "POST", headers: { authorization: `Bearer ${kp.token}` }, body: form,
    }), env);
    const assetId = ((await upload!.json()) as { data: { id: string } }).data.id;

    const reference = (method: string) => handleAssets(new Request(`https://api.example.test/api/assets/${assetId}/references`, {
      method, headers: { authorization: `Bearer ${kp.token}`, "content-type": "application/json" },
      body: JSON.stringify({ targetType: "library_character", targetId: characterId }),
    }), env);
    expect((await reference("POST"))?.status).toBe(200);
    const blocked = await handleAssets(new Request(`https://api.example.test/api/assets/${assetId}`, {
      method: "DELETE", headers: { authorization: `Bearer ${kp.token}` },
    }), env);
    expect(blocked?.status).toBe(409);
    expect((await reference("DELETE"))?.status).toBe(200);
    const deleted = await handleAssets(new Request(`https://api.example.test/api/assets/${assetId}`, {
      method: "DELETE", headers: { authorization: `Bearer ${kp.token}` },
    }), env);
    expect(deleted?.status).toBe(200);
  });

  it("optimizes a PNG larger than 10 MiB with OxiPNG and stores it when the result fits", async () => {
    const kp = await bootstrap();
    const width = 1700;
    const height = 1600;
    const raw = Buffer.alloc(height * (width * 4 + 1));
    const { deflateSync } = await import("node:zlib");
    const compressed = deflateSync(raw, { level: 0 });

    const crc32 = (bytes: Uint8Array) => {
      let crc = 0xffffffff;
      for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
      }
      return (crc ^ 0xffffffff) >>> 0;
    };
    const chunk = (type: string, data: Uint8Array) => {
      const typeBytes = Buffer.from(type, "ascii");
      const body = Buffer.concat([typeBytes, Buffer.from(data)]);
      const length = Buffer.alloc(4);
      length.writeUInt32BE(data.length);
      const checksum = Buffer.alloc(4);
      checksum.writeUInt32BE(crc32(body));
      return Buffer.concat([length, body, checksum]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    const png = Buffer.concat([
      Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),
      chunk("IHDR", ihdr),
      chunk("IDAT", compressed),
      chunk("IEND", new Uint8Array()),
    ]);
    expect(png.byteLength).toBeGreaterThan(10 * 1024 * 1024);

    const form = new FormData();
    form.set("image", new File([png], "large.png", { type: "image/png" }));
    const upload = await handleAssets(new Request("https://api.example.test/api/assets", {
      method: "POST", headers: { authorization: `Bearer ${kp.token}` }, body: form,
    }), env);
    expect(upload?.status).toBe(201);
    const result = await upload!.json() as { data: { sizeBytes: number; originalSizeBytes: number; optimized: boolean } };
    expect(result.data.optimized).toBe(true);
    expect(result.data.originalSizeBytes).toBe(png.byteLength);
    expect(result.data.sizeBytes).toBeLessThanOrEqual(10 * 1024 * 1024);
  });

  it("serves an owner's image to room members when referenced by a visible board character", async () => {
    const kp = await bootstrap();
    const timestamp = new Date().toISOString();
    const characterId = crypto.randomUUID();
    const boardCharacterId = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO library_characters(id,owner_player_id,creator_player_id,name,created_at,updated_at) VALUES(?,?,?,?,?,?)"
    ).bind(characterId, kp.playerId, kp.playerId, "Shared Portrait", timestamp, timestamp).run();
    await env.DB.prepare(
      "INSERT INTO board_characters(id,room_id,library_character_id,name,snapshot_json,secret_presentation,library_visibility,creator_player_id,library_revision,created_at,updated_at) VALUES(?,?,?,?,?,'name-and-portrait','everyone',?,1,?,?)"
    ).bind(boardCharacterId, kp.roomId, characterId, "Shared Portrait", "{}", kp.playerId, timestamp, timestamp).run();

    const form = new FormData();
    form.set("image", new File([new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])], "shared.png"));
    const upload = await handleAssets(new Request("https://api.example.test/api/assets", {
      method: "POST", headers: { authorization: `Bearer ${kp.token}` }, body: form,
    }), env);
    const assetId = ((await upload!.json()) as { data: { id: string } }).data.id;

    const reference = await handleAssets(new Request(`https://api.example.test/api/assets/${assetId}/references`, {
      method: "POST",
      headers: { authorization: `Bearer ${kp.token}`, "content-type": "application/json" },
      body: JSON.stringify({ targetType: "board_character", targetId: boardCharacterId }),
    }), env);
    expect(reference?.status).toBe(200);

    const invite = await issueInvite(kp.token, kp.roomId);
    const consumed = await send("/api/invites/consume", { method: "POST", body: { token: invite.token } });
    const sessionToken = ((await consumed.json()) as { data: { sessionToken: string } }).data.sessionToken;
    const visible = await handleAssets(new Request(`https://api.example.test/api/assets/${assetId}/content`, {
      headers: { authorization: `Bearer ${sessionToken}` },
    }), env);
    expect(visible?.status).toBe(200);
  });

});
