import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Miniflare } from "miniflare";
import type { Env } from "../src/worker/auth";
import worker from "../src/worker/index";
import { applyMigrations } from "./helpers/migrations";

// M2 2-1（契約 12.1・12.2、SPEC 3.11）: 他の部屋にいる数の秘匿条件と、イメージカラー変更時の revision・resync。
const BASE = "https://api.example.test";

describe("board image color and other-room count (contract 12)", () => {
  let miniflare: Miniflare;
  let env: Env;
  let kpToken: string;
  let kpId: string;
  let plToken: string;
  let roomId: string;
  let notified: Array<{ roomId: string; type: string; characterId?: string; roomRevisions?: Record<string, number> }>;

  const call = async (path: string, token: string, init: RequestInit = {}) => {
    const response = await worker.fetch(new Request(BASE + path, {
      ...init, headers: { authorization: `Bearer ${token}`, ...init.headers as Record<string, string> },
    }), env, {} as ExecutionContext);
    return { status: response.status, body: await response.json() as any };
  };
  const json = { "content-type": "application/json" };
  const now = () => new Date().toISOString();

  async function createRoom(name: string) {
    const id = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO rooms(id,name,created_by_player_id,revision,created_at,updated_at) VALUES(?,?,?,?,?,?)")
      .bind(id, name, kpId, 10, now(), now()).run();
    return id;
  }
  async function putOnBoard(room: string, libraryId: string, o: { visibility?: "everyone" | "creator"; presentation?: "name-and-portrait" | "anonymous"; removed?: boolean; creator?: string } = {}) {
    const id = crypto.randomUUID();
    const t = "2026-12-01T00:00:00.000Z";
    await env.DB.prepare("INSERT INTO board_characters(id,room_id,library_character_id,name,snapshot_json,portrait_asset_id,display_name_override,secret_presentation,library_visibility,creator_player_id,library_revision,board_revision,created_at,updated_at,is_removed) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind(id, room, libraryId, "盤面の名前", JSON.stringify({ board: "値" }), null, null, o.presentation ?? "name-and-portrait", o.visibility ?? "everyone", o.creator ?? kpId, 1, 5, t, t, o.removed ? 1 : 0).run();
    return id;
  }
  async function createCharacter(token: string, name: string, visibility: "everyone" | "creator" = "everyone") {
    const created = await call("/api/characters", token, { method: "POST", headers: json, body: JSON.stringify({ name, visibility }) });
    expect(created.status).toBe(201);
    return created.body.data as { id: string; revision: number };
  }
  const roomRevision = async (id: string) => (await env.DB.prepare("SELECT revision FROM rooms WHERE id=?").bind(id).first<{ revision: number }>())!.revision;
  const boardRow = async (id: string) => (await env.DB.prepare("SELECT board_revision,snapshot_json,library_visibility,updated_at FROM board_characters WHERE id=?").bind(id).first<{ board_revision: number; snapshot_json: string; library_visibility: string; updated_at: string }>())!;

  beforeEach(async () => {
    miniflare = new Miniflare({
      modules: true, script: "export default { fetch() { return new Response('ok'); } };",
      d1Databases: { DB: "image-color-other-rooms" }, r2Buckets: { ASSETS: "image-color-other-rooms-assets" },
    });
    const DB = await miniflare.getD1Database("DB");
    await applyMigrations(DB as unknown as D1Database);
    notified = [];
    // RoomHub への通知（publishCharacterChange）だけを記録する。
    const roomHub = {
      idFromName: (name: string) => name,
      get: (name: string) => ({
        fetch: async (_url: string, init: RequestInit) => {
          notified.push({ ...JSON.parse(String(init.body)), roomId: name });
          return new Response("ok");
        },
      }),
    } as unknown as DurableObjectNamespace;
    env = {
      DB: DB as unknown as D1Database, ASSETS: await miniflare.getR2Bucket("ASSETS") as unknown as R2Bucket,
      APP_ORIGIN: "https://app.example.test", SESSION_SECRET: "image-color-secret", BOOTSTRAP_SECRET: "boot", ROOM_HUB: roomHub,
    };
    const boot = await worker.fetch(new Request(BASE + "/api/bootstrap", {
      method: "POST", headers: { "x-bootstrap-secret": "boot", ...json }, body: JSON.stringify({ roomName: "現在の部屋", displayName: "KP" }),
    }), env, {} as ExecutionContext);
    const b = (await boot.json() as any).data;
    kpToken = b.sessionToken; kpId = b.identity.player.id; roomId = b.identity.roomId;
    const invite = await call(`/api/rooms/${roomId}/invites`, kpToken, { method: "POST", headers: json, body: JSON.stringify({ displayName: "PL", role: "player" }) });
    expect(invite.status).toBe(201);
    const consumed = await worker.fetch(new Request(BASE + "/api/invites/consume", {
      method: "POST", headers: json, body: JSON.stringify({ token: new URLSearchParams(new URL(invite.body.data.url).hash.slice(1)).get("invite")! }),
    }), env, {} as ExecutionContext);
    plToken = (await consumed.json() as any).data.sessionToken;
  });

  afterEach(async () => { await miniflare.dispose(); });

  describe("GET /api/characters/:id/other-rooms", () => {
    it("counts other rooms where an everyone character is shown with name and portrait, excluding the current room", async () => {
      const character = await createCharacter(kpToken, "公開キャラ");
      const [b, c, d, e, f] = [await createRoom("B"), await createRoom("C"), await createRoom("D"), await createRoom("E"), await createRoom("F")];
      await putOnBoard(roomId, character.id); // 現在の部屋は数えない
      await putOnBoard(b, character.id);
      await putOnBoard(c, character.id);
      await putOnBoard(d, character.id, { removed: true }); // 外した（tombstone）は数えない
      await putOnBoard(e, character.id, { presentation: "anonymous" }); // 匿名は数えない
      await putOnBoard(f, character.id, { visibility: "creator" }); // creator-only の行は数えない
      for (const token of [kpToken, plToken]) {
        const response = await call(`/api/characters/${character.id}/other-rooms`, token);
        expect(response.status).toBe(200);
        expect(response.body.data).toEqual({ count: 2 });
      }
    });

    it("returns 0 when the character is only in the current room or nowhere", async () => {
      const character = await createCharacter(kpToken, "ひとりきり");
      expect((await call(`/api/characters/${character.id}/other-rooms`, kpToken)).body.data).toEqual({ count: 0 });
      await putOnBoard(roomId, character.id);
      expect((await call(`/api/characters/${character.id}/other-rooms`, kpToken)).body.data).toEqual({ count: 0 });
    });

    it("returns count null even to the creator for a creator-only character, and 404 to anyone who cannot see it", async () => {
      const character = await createCharacter(kpToken, "秘匿キャラ", "creator");
      await putOnBoard(await createRoom("B"), character.id, { visibility: "creator" });
      const own = await call(`/api/characters/${character.id}/other-rooms`, kpToken);
      expect(own.status).toBe(200);
      expect(own.body.data).toEqual({ count: null });
      const other = await call(`/api/characters/${character.id}/other-rooms`, plToken);
      expect(other.status).toBe(404);
      expect(other.body.error.code).toBe("CHARACTER_NOT_FOUND");
      expect(JSON.stringify(other.body)).not.toContain("count");
    });

    it("returns 404 for a missing character and never returns room IDs or names", async () => {
      const missing = await call(`/api/characters/${crypto.randomUUID()}/other-rooms`, kpToken);
      expect(missing.status).toBe(404);
      expect(missing.body.error.code).toBe("CHARACTER_NOT_FOUND");
      const character = await createCharacter(kpToken, "公開キャラ");
      const b = await createRoom("秘密の部屋名");
      await putOnBoard(b, character.id);
      const response = await call(`/api/characters/${character.id}/other-rooms`, plToken);
      expect(Object.keys(response.body.data)).toEqual(["count"]);
      expect(JSON.stringify(response.body)).not.toContain(b);
      expect(JSON.stringify(response.body)).not.toContain("秘密の部屋名");
    });

    it("requires a session and only accepts GET", async () => {
      const character = await createCharacter(kpToken, "公開キャラ");
      const anonymous = await worker.fetch(new Request(`${BASE}/api/characters/${character.id}/other-rooms`), env, {} as ExecutionContext);
      expect(anonymous.status).toBe(401);
      const post = await worker.fetch(new Request(`${BASE}/api/characters/${character.id}/other-rooms`, { method: "POST", headers: { authorization: `Bearer ${kpToken}` } }), env, {} as ExecutionContext);
      expect(post.status).not.toBe(200);
    });
  });

  it("resyncs live rooms exactly once for name, occupation, clearing and combined updates", async () => {
    const c = await createCharacter(kpToken, "探索者");
    const second = await createRoom("別室"), removed = await createRoom("撤去済み");
    const live = [await putOnBoard(roomId, c.id), await putOnBoard(second, c.id)];
    const tomb = await putOnBoard(removed, c.id, {removed:true});
    const initial = await boardRow(tomb);
    const patch = (revision:number, patch:object) => call("/api/characters/"+c.id, kpToken, {
      method:"PATCH", headers:json, body:JSON.stringify({revision,patch}),
    });
    let revision = c.revision;
    for (const change of [{name:"新しい名前"}, {data:{occupation:"医師"}},
      {data:{occupation:""}}, {name:"改名",data:{occupation:"記者",imageColor:"#2255aa"}}]) {
      notified = [];
      const before = await Promise.all(live.map(boardRow));
      expect((await patch(revision++,change)).status).toBe(200);
      expect(notified.map(n=>n.roomId).sort()).toEqual([roomId,second].sort());
      for (const [i,id] of live.entries()) {
        const after = await boardRow(id);
        expect(after.board_revision).toBe(before[i].board_revision+1);
        expect(after.snapshot_json).toBe(before[i].snapshot_json);
        if (change.name) expect(await env.DB.prepare("SELECT name FROM board_characters WHERE id=?")
          .bind(id).first("name")).toBe(change.name);
      }
      expect(await boardRow(tomb)).toEqual(initial);
      expect(await roomRevision(removed)).toBe(10);
    }
    notified = [];
    expect((await patch(revision,{name:"改名",data:{occupation:"記者"}})).status).toBe(200);
    expect((await patch(c.revision,{name:"古い版"})).status).toBe(409);
    expect(notified).toEqual([]);
  });

  describe("PATCH imageColor", () => {
    it("bumps revisions and notifies only the rooms where the character is live, without touching board values", async () => {
      const character = await createCharacter(kpToken, "色の探索者");
      const b = await createRoom("B");
      const tombstoneRoom = await createRoom("外した部屋");
      const liveHere = await putOnBoard(roomId, character.id);
      const liveB = await putOnBoard(b, character.id);
      const tombstone = await putOnBoard(tombstoneRoom, character.id, { removed: true });
      const before = {
        here: await roomRevision(roomId), b: await roomRevision(b), tomb: await roomRevision(tombstoneRoom),
        liveHere: await boardRow(liveHere), liveB: await boardRow(liveB), tombstone: await boardRow(tombstone),
      };

      const patched = await call(`/api/characters/${character.id}`, kpToken, {
        method: "PATCH", headers: json, body: JSON.stringify({ revision: character.revision, patch: { data: { imageColor: "#3aa99f" } } }),
      });
      expect(patched.status).toBe(200);
      expect(patched.body.data.data.imageColor).toBe("#3AA99F");

      // 現存する盤面キャラの部屋だけ revision が進む。
      expect(await roomRevision(roomId)).toBe(before.here + 1);
      expect(await roomRevision(b)).toBe(before.b + 1);
      expect(await roomRevision(tombstoneRoom)).toBe(before.tomb);
      // board_revision も現存行だけ。snapshot（盤面値）は書き換えない。
      for (const [id, prev] of [[liveHere, before.liveHere], [liveB, before.liveB]] as const) {
        const row = await boardRow(id);
        expect(row.board_revision).toBe(prev.board_revision + 1);
        expect(row.snapshot_json).toBe(prev.snapshot_json);
      }
      expect(await boardRow(tombstone)).toEqual(before.tombstone);
      // 色は board_characters に複製しない（Library の現在値を JOIN で読む）。
      const columns = await env.DB.prepare("SELECT name FROM pragma_table_info('board_characters')").all<{ name: string }>();
      expect((columns.results ?? []).map((c) => c.name)).not.toContain("image_color");

      // RoomHub へ汎用の resync 通知。外した部屋には送らない。
      expect(notified.map((n) => n.roomId).sort()).toEqual([roomId, b].sort());
      for (const n of notified) {
        expect(n).toMatchObject({ type: "character.updated", characterId: character.id });
        expect(n.roomRevisions).toEqual({ [roomId]: before.here + 1, [b]: before.b + 1 });
      }
    });

    it("requests resync on Library resource changes without overwriting the board",async()=>{
      const c=await createCharacter(kpToken,"同期");
      const id=await putOnBoard(roomId,c.id);
      const before=await boardRow(id);
      notified=[];
      const result=await call("/api/characters/"+c.id,kpToken,{method:"PATCH",headers:json,
        body:JSON.stringify({revision:c.revision,patch:{data:{derived:{hp:{current:-4}}}}})});
      expect(result.status).toBe(200);
      expect(notified).toMatchObject([{roomId,type:"character.updated"}]);
      expect(await boardRow(id)).toEqual(before);
    });

    it("does nothing to rooms when only a memo changes", async () => {
      const character = await createCharacter(kpToken, "色の探索者");
      const live = await putOnBoard(roomId, character.id);
      const first = await call(`/api/characters/${character.id}`, kpToken, {
        method: "PATCH", headers: json, body: JSON.stringify({ revision: character.revision, patch: { data: { imageColor: "#3AA99F" } } }),
      });
      expect(first.status).toBe(200);
      notified = [];
      const revision = await roomRevision(roomId);
      const row = await boardRow(live);
      const second = await call(`/api/characters/${character.id}`, kpToken, {
        method: "PATCH", headers: json, body: JSON.stringify({ revision: first.body.data.revision, patch: { data: { memo: "メモだけ変える" } } }),
      });
      expect(second.status).toBe(200);
      expect(await roomRevision(roomId)).toBe(revision);
      expect((await boardRow(live)).board_revision).toBe(row.board_revision);
      expect(notified).toEqual([]);
    });

    it("still updates tombstone rows when visibility changes, as before (no side effect on restore)", async () => {
      const character = await createCharacter(kpToken, "見せ方の探索者");
      const tombstone = await putOnBoard(await createRoom("外した部屋"), character.id, { removed: true });
      const live = await putOnBoard(roomId, character.id);
      const patched = await call(`/api/characters/${character.id}`, kpToken, {
        method: "PATCH", headers: json, body: JSON.stringify({ revision: character.revision, patch: { visibility: "creator", data: { imageColor: "#3AA99F" } } }),
      });
      expect(patched.status).toBe(200);
      expect((await boardRow(tombstone)).library_visibility).toBe("creator");
      expect((await boardRow(live)).library_visibility).toBe("creator");
    });
  });

  it("keeps the PL out of creator-only data", async () => {
    // creator-only のキャラは作成者以外のキャラ庫に出ない（既存の権限制御を変えていないことの確認）。
    const character = await createCharacter(kpToken, "秘匿キャラ", "creator");
    const list = await call("/api/characters", plToken);
    expect(list.body.data.map((c: { id: string }) => c.id)).not.toContain(character.id);
  });
});
