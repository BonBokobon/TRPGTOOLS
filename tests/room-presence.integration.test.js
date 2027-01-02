import { buildSync } from "esbuild";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { applyMigrations } from "./helpers/migrations";

// 接続の一覧（getWebSockets）は、閉じた直後の接続も返すことがある。置き換えの接続では再現しないので、本物の RoomHub と WebSocket で確かめる。
const origin = "https://app.example.test";
let mf, roomId, kp, pl;
const json = async (path, token, method = "GET", body, headers = {}) => {
  const response = await mf.dispatchFetch(origin + path, { method, headers: { Origin: origin, "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  expect(response.ok, `${method} ${path} ${response.status}`).toBe(true);
  return (await response.json()).data;
};
async function connect(token) {
  const { ticket } = await json(`/api/rooms/${roomId}/socket-ticket`, token, "POST");
  const { webSocket: socket } = await mf.dispatchFetch(`${origin}/api/rooms/${roomId}/socket?ticket=${encodeURIComponent(ticket)}`, { headers: { Origin: origin, Upgrade: "websocket" } });
  const seen = { socket, people: [], updates: 0 };
  socket.addEventListener("message", ({ data }) => { const message = JSON.parse(data); if (message.type === "room:presence") { seen.people = message.playerIds; seen.updates += 1; } });
  socket.accept();
  return seen;
}
const people = (tab, ...ids) => vi.waitFor(() => expect([...tab.people].sort()).toEqual([...ids].sort()), { timeout: 3000, interval: 25 });

beforeAll(async () => {
  const script = buildSync({ entryPoints: ["src/worker/index.ts"], bundle: true, write: false, format: "esm", target: "es2022", outdir: "dist",
    external: ["node:*", "cloudflare:*"], conditions: ["workerd", "worker", "browser"] }).outputFiles[0].text;
  mf = new Miniflare({ modules: true, script, compatibilityDate: "2025-01-01", compatibilityFlags: ["nodejs_compat"],
    bindings: { APP_ORIGIN: origin, SESSION_SECRET: "presence-session", BOOTSTRAP_SECRET: "presence-bootstrap" },
    d1Databases: { DB: "presence" }, r2Buckets: { ASSETS: "presence" }, durableObjects: { ROOM_HUB: { className: "RoomHub", useSQLite: true } } });
  await applyMigrations(await mf.getD1Database("DB"));
  const boot = await json("/api/bootstrap", null, "POST", { roomName: "卓", displayName: "KP" }, { "x-bootstrap-secret": "presence-bootstrap" });
  roomId = boot.identity.roomId;
  kp = { token: boot.sessionToken, id: boot.identity.player.id };
  const { url, invite } = await json(`/api/rooms/${roomId}/invites`, kp.token, "POST", { role: "player", displayName: "PL" });
  const { sessionToken } = await json("/api/invites/consume", null, "POST", { token: new URLSearchParams(new URL(url).hash.slice(1)).get("invite") });
  pl = { token: sessionToken, id: invite.playerId };
}, 30_000);
afterAll(() => mf?.dispose());

it("盤面のページを閉じた人を、残った人の接続人数から外す", async () => {
  const host = await connect(kp.token), first = await connect(pl.token), second = await connect(pl.token);
  await people(host, kp.id, pl.id);
  const before = host.updates;
  first.socket.close(1000, "");
  await vi.waitFor(() => expect(host.updates).toBeGreaterThan(before));
  // 同じ人がほかのタブで開いていれば、まだ数える。
  await people(host, kp.id, pl.id);
  second.socket.close(1000, "");
  await people(host, kp.id);
  host.socket.close(1000, "");
}, 15_000);

it("部屋を抜けた人を、残った人の接続人数から外す", async () => {
  const host = await connect(kp.token);
  await connect(pl.token);
  await people(host, kp.id, pl.id);
  await json(`/api/rooms/${roomId}/leave`, pl.token, "POST");
  await people(host, kp.id);
  host.socket.close(1000, "");
}, 15_000);
