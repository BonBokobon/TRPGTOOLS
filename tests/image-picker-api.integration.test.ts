import { applyRoomEvent, cardView, fromSnapshot } from "../src/ui/board/state";
import { RoomHub } from "../src/worker/room-hub";
/** 画面が使う通信・状態のコードを、実際の Worker + D1 + R2（Miniflare）につないで確認する。 */
import { Miniflare } from "miniflare";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { consumeInvite, createApi } from "../src/ui/images/api";
import { createLock } from "../src/ui/images/lock";
import { createPortrait } from "../src/ui/images/portrait";
import type { Env } from "../src/worker/auth";
import worker from "../src/worker/index";
import { applyMigrations } from "./helpers/migrations";

const BASE = "https://api.example.test";
const png = (name: string) => new File([new Uint8Array(
  [0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1],
)], name, { type: "image/png" });

describe("image picker against the real Worker", () => {
  let miniflare: Miniflare;
  let env: Env;
  let characterId: string;
  let kpId: string, roomId: string;
  let kpToken: string;

  const call = async (path: string, init: RequestInit) =>
    (await (await worker.fetch(new Request(BASE + path, init), env, {} as ExecutionContext)).json() as { data: any }).data;
  const invite = async (name: string, role: "player" | "spectator" = "player") => {
    const data = await call(`/api/rooms/${roomId}/invites`, {
      method: "POST", headers: { authorization: `Bearer ${kpToken}`, "content-type": "application/json" },
      body: JSON.stringify({ displayName: name, role }),
    });
    return { url: data.url as string, token: new URLSearchParams(new URL(data.url).hash.slice(1)).get("invite")!, playerId: data.invite.playerId as string };
  };
  const references = async () => (await env.DB.prepare(
    "SELECT asset_id FROM asset_references WHERE target_type='library_character' AND target_id=?",
  ).bind(characterId).all<{ asset_id: string }>()).results.map((row) => row.asset_id);
  const setup = (token = kpToken) => {
    const api = createApi(BASE, token);
    const lock = createLock();
    const portrait = createPortrait(api, lock, () => {});
    return { api, lock, portrait };
  };

  beforeEach(async () => {
    miniflare = new Miniflare({
      modules: true, script: "export default { fetch() { return new Response('ok'); } };",
      d1Databases: { DB: "picker-test" }, r2Buckets: { ASSETS: "picker-test-assets" },
    });
    const DB = await miniflare.getD1Database("DB");
    await applyMigrations(DB as unknown as D1Database);
    env = {
      DB: DB as unknown as D1Database, ASSETS: await miniflare.getR2Bucket("ASSETS") as unknown as R2Bucket,
      APP_ORIGIN: "https://app.example.test", SESSION_SECRET: "test-session-secret", BOOTSTRAP_SECRET: "boot",
      ROOM_HUB: {} as DurableObjectNamespace,
    };
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
      worker.fetch(new Request(url, init), env, {} as ExecutionContext));
    const boot = await call("/api/bootstrap", {
      method: "POST", headers: { "x-bootstrap-secret": "boot" }, body: JSON.stringify({ roomName: "卓", displayName: "KP" }),
    });
    kpToken = boot.sessionToken; roomId = boot.identity.roomId; kpId = boot.identity.player.id;
    characterId = crypto.randomUUID();
    const at = new Date().toISOString();
    await env.DB.prepare(
      "INSERT INTO library_characters(id,owner_player_id,creator_player_id,name,created_at,updated_at) VALUES(?,?,?,?,?,?)",
    ).bind(characterId, kpId, kpId, "探索者", at, at).run();
  });
  afterEach(async () => { vi.unstubAllGlobals(); await miniflare.dispose(); });

  it("招待リンクを丸ごと貼ってもコードと同じPLで入室でき、別の送信先や壊れたリンクは送信しない", async () => {
    vi.stubGlobal("location", new URL(env.APP_ORIGIN));
    const pl = await invite("検証用PL");
    const expected = { identity: { roomId, player: { id: pl.playerId } } };
    await expect(consumeInvite(BASE, pl.token)).resolves.toMatchObject(expected);
    await expect(consumeInvite(BASE, " " + pl.url + " ", roomId)).resolves.toMatchObject(expected);
    const spy = vi.spyOn(globalThis, "fetch");
    try {
      await expect(consumeInvite("https://other.example", pl.url)).rejects.toMatchObject({code:"INVITE_API_MISMATCH"});
      for (const bad of [pl.url.replace(env.APP_ORIGIN, "https://other.example"), pl.url + "&invite=x", env.APP_ORIGIN + "/#invite="]) {
        await expect(consumeInvite(BASE, bad)).rejects.toMatchObject({code:"INVALID_TOKEN"});
      }
      expect(spy).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); }
  });

  it("shares only live scene assets, protects history, and rejects invalid composite patches",async()=>{
    const owner=setup().api;
    const bg=await owner.upload(png("bg.png"));
    const invitee=await invite("PL");
    const pl=await consumeInvite(BASE,invitee.token);
    const viewer=setup(pl.sessionToken).api;
    const map=await viewer.upload(png("map.png"));
    const spectator=await invite("watch");
    await env.DB.prepare("UPDATE room_players SET role='spectator' WHERE player_id=?").bind(spectator.playerId).run();
    const observer=setup((await consumeInvite(BASE,spectator.token)).sessionToken).api;
    const messages:any[]=[];
    const socket=(playerId:string,role:string)=>({
      deserializeAttachment:()=>({v:2,roomId,playerId,role,inviteId:null}),
      send:(raw:string)=>messages.push(JSON.parse(raw))
    }) as unknown as WebSocket;
    const kp=socket(kpId,"kp"),player=socket(invitee.playerId,"player"),watch=socket(spectator.playerId,"spectator");
    const state={storage:{get:async()=>[],put:async()=>undefined},getWebSockets:()=>[kp]} as unknown as DurableObjectState;
    const hub=new RoomHub(state,env);
    const send=async(actor:WebSocket,expectedRevision:number,patch:object)=>{
      messages.length=0;
      await hub.webSocketMessage(actor,JSON.stringify({type:"room:command",commandId:crypto.randomUUID(),expectedRevision,event:{kind:"room:patch",patch}}));
      return messages[0];
    };
    await env.DB.prepare("UPDATE rooms SET scene_json=? WHERE id=?").bind(JSON.stringify({backgroundAssetId:bg.id,secret:"old"}),roomId).run();
    await expect(viewer.content(bg.id)).rejects.toMatchObject({code:"ASSET_NOT_FOUND"});
    expect(await send(player,2,{name:"old"})).toMatchObject({code:"REVISION_CONFLICT"});
    expect(messages[1].state.scene).toEqual({name:"",mapAssetId:null,foregroundAssetId:null,backgroundAssetId:null});
    expect(await send(watch,0,{name:"test"})).toMatchObject({code:"FORBIDDEN"});
    for(const invalid of [{},{bgm:"x"},{name:"x".repeat(101)},{name:"bad",mapAssetId:bg.id},{mapAssetId:"missing"}])
      expect(await send(player,0,invalid)).toMatchObject({code:"INVALID_SCENE"});
    expect(await send(kp,0,{name:"  夜  ",backgroundAssetId:bg.id})).toMatchObject({revision:1,event:{patch:{name:"夜"}}});
    expect(await send(player,1,{mapAssetId:map.id})).toMatchObject({revision:2});
    expect((await owner.content(map.id)).size).toBeGreaterThan(0);
    expect((await observer.content(bg.id)).size).toBeGreaterThan(0);
    expect((await viewer.content(bg.id)).size).toBeGreaterThan(0);
    await expect(owner.remove(bg.id)).rejects.toMatchObject({code:"ASSET_IN_USE"});
    expect(await send(player,2,{backgroundAssetId:null})).toMatchObject({revision:3});
    await expect(viewer.content(bg.id)).rejects.toMatchObject({code:"ASSET_NOT_FOUND"});
    await expect(owner.remove(bg.id)).rejects.toMatchObject({code:"ASSET_IN_USE"});
    for(let rev=3;rev<8;rev++)expect(await send(player,rev,{name:String(rev)})).toMatchObject({revision:rev+1});
    for(let rev=8;rev<13;rev++)expect(await send(kp,rev,{name:String(rev)})).toMatchObject({revision:rev+1});
    await owner.remove(bg.id);
  });
  it("lists only the player's own images and refuses another player's image", async () => {
    const other = await consumeInvite(BASE, (await invite("PL")).token);
    const mine = await setup().api.upload(png("mine.png"));
    const theirs = await setup(other.sessionToken).api.upload(png("theirs.png"));
    expect((await setup().api.list()).map((asset) => asset.id)).toEqual([mine.id]);
    expect((await setup(other.sessionToken).api.list()).map((asset) => asset.id)).toEqual([theirs.id]);

    const { portrait } = setup();
    await portrait.load(characterId);
    expect(await portrait.save(theirs.id)).toBe(false);
    expect(portrait.state).toMatchObject({ assetId: null, failed: true });
    expect(await references()).toEqual([]);
  });

  it("sets and unsets the portrait, leaving asset_references to the server", async () => {
    const { api, portrait } = setup();
    const asset = await api.upload(png("a.png"));
    await portrait.load(characterId);
    expect(portrait.state).toMatchObject({ characterId, characterName: "探索者", known: true, assetId: null });
    expect(await portrait.save(asset.id)).toBe(true);
    expect(portrait.state).toMatchObject({ known: true, assetId: asset.id, failed: false });
    expect(await references()).toEqual([asset.id]);
    // 画面を開き直しても、GET で現在の立ち絵が取れる。
    const reopened = setup().portrait;
    await reopened.load(characterId);
    expect(reopened.state).toMatchObject({ known: true, assetId: asset.id });
    await expect(api.remove(asset.id)).rejects.toMatchObject({ code: "ASSET_IN_USE" });
    expect(await portrait.save(null)).toBe(true);
    expect(portrait.state).toMatchObject({ known: true, assetId: null });
    expect(await references()).toEqual([]);
    await api.remove(asset.id);
  });

  it.each([
    ["everyone", "name-and-portrait"],
    ["creator", "name-and-portrait"],
    ["creator", "anonymous"],
  ])("keeps a committed portrait swap and its board notification across a later edit (%s / %s)", async (visibility, presentation) => {
    const { api } = setup();
    const guest = await invite("PL");
    const viewer = setup((await consumeInvite(BASE, guest.token)).sessionToken).api;
    const first = await api.upload(png("before.png"));
    const second = await api.upload(png("after.png"));
    await env.DB.prepare("UPDATE library_characters SET visibility=? WHERE id=?").bind(visibility, characterId).run();
    const original = await api.setPortrait(characterId, first.id, 1);
    const anonymous = presentation === "anonymous";
    const boardId = crypto.randomUUID();
    const messages: Array<{ revision: number; event: unknown }> = [];
    const socket = (playerId: string, role: string) => ({
      deserializeAttachment: () => ({ v: 2, roomId, playerId, role, inviteId: null }),
      send: (raw: string) => { if (role === "player") messages.push(JSON.parse(raw)); },
    }) as unknown as WebSocket;
    const kp = socket(kpId, "kp"), pl = socket(guest.playerId, "player");
    const hub = new RoomHub({
      getWebSockets: () => [kp, pl], storage: { get: async () => undefined, put: async () => {} },
    } as unknown as DurableObjectState, env);
    env.ROOM_HUB = {
      idFromName: (id: string) => id,
      get: (id: string) => ({ fetch: (url: string, init: RequestInit) => {
        if (id !== roomId) throw Error("unexpected room");
        return hub.fetch(new Request(url, init));
      } }),
    } as unknown as DurableObjectNamespace;
    await hub.webSocketMessage(kp, JSON.stringify({
      type: "room:command", commandId: "place", expectedRevision: 0,
      event: { kind: "board-character:upsert", character: {
        id: boardId, roomId, libraryCharacterId: characterId, revision: original.revision,
        secretPresentation: presentation, displayNameOverride: null,
      } },
    }));
    const snapshot = async () => {
      const room = await hub["getRoom"](roomId);
      return fromSnapshot(await hub["snapshot"](room, guest.playerId, "player"), room.revision);
    };
    const before = await snapshot();
    const concealed = { id: boardId, secret: true, displayName: "？？？" };
    if (anonymous) expect(before.characters[0]).toEqual(concealed);
    else expect(before.characters[0]).toMatchObject({ portraitAssetId: first.id });
    messages.length = 0;

    // The second client reads the committed version, then edits only the memo (no resync of its own).
    const db = env.DB;
    env.DB = new Proxy(db, {
      get(target, key) {
        if (key === "batch") return async (statements: D1PreparedStatement[]) => {
          const result = await db.batch(statements);
          env.DB = db;
          const editor = visibility === "everyone" ? viewer : setup().api;
          const current = await editor.character(characterId);
          await editor.patchCharacter(characterId, current.revision, { data: { memo: "後続の編集" } });
          return result;
        };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const saved = await api.setPortrait(characterId, second.id, original.revision);
    expect(saved).toMatchObject({ revision: original.revision + 1, data: { portraitAssetId: second.id, memo: "" } });
    expect(await api.character(characterId)).toMatchObject({
      revision: saved.revision + 1, data: { portraitAssetId: second.id, memo: "後続の編集" },
    });
    await expect(api.setPortrait(characterId, first.id, saved.revision))
      .rejects.toMatchObject({ code: "CHARACTER_REVISION_CONFLICT" });
    expect(messages).toHaveLength(1);
    const signal = messages[0]!;
    expect(signal.event).toEqual({ kind: "room.sync-required", type: "character.updated",
      roomId, roomRevision: before.revision + 1, eventId: expect.any(String) });
    expect(applyRoomEvent(before, signal.event, signal.revision)).toEqual({ kind: "resync" });
    const after = await snapshot();
    expect(after.revision).toBe(signal.revision);
    const owner = await hub["snapshot"](await hub["getRoom"](roomId), kpId, "kp");
    expect(owner.boardCharacters[boardId]).toMatchObject({ portraitAssetId: second.id, boardRevision: 2 });
    if (anonymous) expect(after.characters[0]).toEqual(concealed);
    else if (visibility === "creator") expect(after.characters[0]).toEqual({
      id: boardId, secret: true, displayName: "探索者", imageColor: null, portraitAssetId: second.id,
    });
    expect(cardView(after.characters[0]!, { playerId: guest.playerId, role: "player" }, () => undefined))
      .toMatchObject({ portraitAssetId: anonymous ? null : second.id, secretArt: anonymous });
    await expect(viewer.content(first.id)).rejects.toMatchObject({ code: "ASSET_NOT_FOUND" });
    if (anonymous) await expect(viewer.content(second.id)).rejects.toMatchObject({ code: "ASSET_NOT_FOUND" });
    else expect((await viewer.content(second.id)).size).toBeGreaterThan(0);
    await api.remove(first.id);
  });

  it("shows another player's portrait without listing it, and hides creator-only characters", async () => {
    const asset = await setup().api.upload(png("kp.png"));
    const kp = setup().portrait;
    await kp.load(characterId);
    await kp.save(asset.id);
    const pl = setup((await consumeInvite(BASE, (await invite("PL")).token)).sessionToken);
    await pl.portrait.load(characterId);
    expect(pl.portrait.state).toMatchObject({ known: true, assetId: asset.id });
    expect((await pl.api.content(asset.id)).size).toBeGreaterThan(0);
    const rawImage=await worker.fetch(new Request(BASE+"/api/assets/"+asset.id+"/content",{headers:{authorization:"Bearer "+kpToken}}),env,{} as ExecutionContext);
    expect(rawImage.status).toBe(200);
    expect(rawImage.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await pl.api.list()).toEqual([]);

    await env.DB.prepare("UPDATE library_characters SET visibility='creator' WHERE id=?").bind(characterId).run();
    await pl.portrait.load(characterId);
    expect(pl.portrait.state).toMatchObject({ characterId: null, assetId: null, failed: true });
    await expect(pl.api.content(asset.id)).rejects.toMatchObject({ code: "ASSET_NOT_FOUND" });
  });

  it("does not silently overwrite a portrait changed after the editor was loaded", async () => {
    const { api, portrait } = setup();
    const first = await api.upload(png("first.png"));
    const second = await api.upload(png("second.png"));
    await portrait.load(characterId);
    const staleRevision = portrait.state.revision;
    expect(staleRevision).toBe(1);

    const latest = await api.character(characterId);
    await api.setPortrait(characterId, first.id, latest.revision);

    expect(await portrait.save(second.id)).toBe(false);
    expect(portrait.state).toMatchObject({ assetId: null, revision: staleRevision, failed: true });
    expect(portrait.state.message).toContain("読み直してから保存してください");

    const refreshed = setup().portrait;
    await refreshed.load(characterId);
    expect(refreshed.state).toMatchObject({ assetId: first.id, revision: 2, failed: false });
  });

  it("does not detach images referenced by visible or owner-created characters", async () => {
    const asset = await setup().api.upload(png("visible.png"));
    const { api } = setup();
    await api.setPortrait(characterId, asset.id, (await api.character(characterId)).revision);
    const response = await worker.fetch(new Request(BASE + "/api/assets/" + asset.id + "/references", {
      method: "DELETE", headers: { authorization: "Bearer " + kpToken },
    }), env, {} as ExecutionContext);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: "ASSET_REFERENCE_NOT_FOUND" } });
    const current = await api.character(characterId);
    expect(current.data.portraitAssetId).toBe(asset.id);
  });

  it("detaches portrait references from creator-only characters including board tombstones", async () => {
    const asset = await setup().api.upload(png("private.png"));
    const plInvite = await invite("PL");
    const libraryId = crypto.randomUUID();
    const boardId = crypto.randomUUID();
    const at = new Date().toISOString();
    await env.DB.prepare(
      "INSERT INTO library_characters(id,owner_player_id,creator_player_id,name,visibility,data_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
    ).bind(libraryId, plInvite.playerId, plInvite.playerId, "秘匿キャラ", "creator", JSON.stringify({ portraitAssetId: asset.id }), at, at).run();
    await env.DB.prepare(
      "INSERT INTO board_characters(id,room_id,library_character_id,name,snapshot_json,portrait_asset_id,secret_presentation,library_visibility,creator_player_id,library_revision,board_revision,created_at,updated_at,is_removed) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1)",
    ).bind(boardId, roomId, libraryId, "秘匿キャラ", "{}", asset.id, "anonymous", "creator", plInvite.playerId, 1, 1, at, at).run();

    const before = await env.DB.prepare("SELECT revision FROM rooms WHERE id=?").bind(roomId).first<{ revision: number }>();
    const response = await worker.fetch(new Request(BASE + "/api/assets/" + asset.id + "/references", {
      method: "DELETE", headers: { authorization: "Bearer " + kpToken },
    }), env, {} as ExecutionContext);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, data: { detached: true } });

    const library = await env.DB.prepare("SELECT json_extract(data_json,'$.portraitAssetId') AS portrait FROM library_characters WHERE id=?")
      .bind(libraryId).first<{ portrait: string | null }>();
    const board = await env.DB.prepare("SELECT portrait_asset_id,is_removed,board_revision FROM board_characters WHERE id=?")
      .bind(boardId).first<{ portrait_asset_id: string | null; is_removed: number; board_revision: number }>();
    const after = await env.DB.prepare("SELECT revision FROM rooms WHERE id=?").bind(roomId).first<{ revision: number }>();
    expect(library?.portrait).toBeNull();
    expect(board).toEqual({ portrait_asset_id: null, is_removed: 1, board_revision: 2 });
    expect(after?.revision).toBe((before?.revision ?? 0) + 1);
  });

  it("rolls back all detach writes when a target revision changes before the D1 batch", async () => {
    const asset = await setup().api.upload(png("conflict.png"));
    const plInvite = await invite("PL");
    const libraryId = crypto.randomUUID();
    const boardId = crypto.randomUUID();
    const at = new Date().toISOString();
    await env.DB.prepare(
      "INSERT INTO library_characters(id,owner_player_id,creator_player_id,name,visibility,data_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
    ).bind(libraryId, plInvite.playerId, plInvite.playerId, "競合キャラ", "creator", JSON.stringify({ portraitAssetId: asset.id }), at, at).run();
    await env.DB.prepare(
      "INSERT INTO board_characters(id,room_id,library_character_id,name,snapshot_json,portrait_asset_id,secret_presentation,library_visibility,creator_player_id,library_revision,board_revision,created_at,updated_at,is_removed) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,0)",
    ).bind(boardId, roomId, libraryId, "競合キャラ", "{}", asset.id, "anonymous", "creator", plInvite.playerId, 1, 1, at, at).run();
    const beforeRoom = await env.DB.prepare("SELECT revision FROM rooms WHERE id=?").bind(roomId).first<{ revision: number }>();
    const originalDb = env.DB;
    let injected = false;
    env.DB = new Proxy(originalDb as unknown as object, {
      get(target, property) {
        if (property === "batch") return async (statements: D1PreparedStatement[]) => {
          if (!injected) {
            injected = true;
            await originalDb.prepare("UPDATE library_characters SET revision=revision+1 WHERE id=?")
              .bind(libraryId).run();
          }
          return originalDb.batch(statements);
        };
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as unknown as D1Database;

    const response = await worker.fetch(new Request(BASE + "/api/assets/" + asset.id + "/references", {
      method: "DELETE", headers: { authorization: "Bearer " + kpToken },
    }), env, {} as ExecutionContext);
    expect(injected).toBe(true);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "CHARACTER_REVISION_CONFLICT" } });

    const library = await originalDb.prepare("SELECT revision,json_extract(data_json,'$.portraitAssetId') AS portrait FROM library_characters WHERE id=?")
      .bind(libraryId).first<{ revision: number; portrait: string | null }>();
    const board = await originalDb.prepare("SELECT portrait_asset_id,board_revision FROM board_characters WHERE id=?")
      .bind(boardId).first<{ portrait_asset_id: string | null; board_revision: number }>();
    const afterRoom = await originalDb.prepare("SELECT revision FROM rooms WHERE id=?").bind(roomId).first<{ revision: number }>();
    const reference = await originalDb.prepare("SELECT asset_id FROM asset_references WHERE asset_id=?")
      .bind(asset.id).first<{ asset_id: string }>();
    expect(library).toEqual({ revision: 2, portrait: asset.id });
    expect(board).toEqual({ portrait_asset_id: asset.id, board_revision: 1 });
    expect(afterRoom?.revision).toBe(beforeRoom?.revision ?? 0);
    expect(reference?.asset_id).toBe(asset.id);
  });

  it("warns based on the character creator's asset ownership and only on visibility transition", async () => {
    const asset = await setup().api.upload(png("owned-by-kp.png"));
    const plInvite = await invite("PL");
    const pl = await consumeInvite(BASE, plInvite.token);
    const libraryId = crypto.randomUUID();
    const at = new Date().toISOString();
    await env.DB.prepare(
      "INSERT INTO library_characters(id,owner_player_id,creator_player_id,name,visibility,data_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
    ).bind(libraryId, plInvite.playerId, plInvite.playerId, "PL作成キャラ", "everyone", JSON.stringify({ portraitAssetId: asset.id }), at, at).run();

    const switchResponse = await worker.fetch(new Request(BASE + "/api/characters/" + libraryId, {
      method: "PATCH",
      headers: { authorization: "Bearer " + kpToken, "content-type": "application/json" },
      body: JSON.stringify({ revision: 1, patch: { visibility: "creator" } }),
    }), env, {} as ExecutionContext);
    expect(switchResponse.status).toBe(200);
    expect(await switchResponse.json()).toMatchObject({
      data: { id: libraryId, visibility: "creator" },
      meta: { visibilityUpdate: { visibility: "creator", warning: "FOREIGN_ASSET_WILL_BE_HIDDEN" } },
    });

    const ordinaryPatch = await worker.fetch(new Request(BASE + "/api/characters/" + libraryId, {
      method: "PATCH",
      headers: { authorization: "Bearer " + pl.sessionToken, "content-type": "application/json" },
      body: JSON.stringify({ revision: 2, patch: { name: "PL作成キャラ・更新" } }),
    }), env, {} as ExecutionContext);
    expect(ordinaryPatch.status).toBe(200);
    const ordinaryBody = await ordinaryPatch.json() as { meta?: unknown };
    expect(ordinaryBody.meta).toBeUndefined();
  });

  it("denies spectator image upload and deletion", async () => {
    const spectatorInvite = await invite("観戦者", "player");
    await env.DB.prepare("UPDATE room_players SET role='spectator' WHERE room_id=? AND player_id=?")
      .bind(roomId, spectatorInvite.playerId).run();
    const spectator = await consumeInvite(BASE, spectatorInvite.token);
    const spectatorApi = setup(spectator.sessionToken).api;
    await expect(spectatorApi.upload(png("blocked.png"))).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(spectatorApi.remove(crypto.randomUUID())).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("keeps the previous portrait when saving fails", async () => {
    const { api, portrait } = setup();
    const first = await api.upload(png("first.png"));
    const second = await api.upload(png("second.png"));
    await portrait.load(characterId);
    await portrait.save(first.id);
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));
    expect(await portrait.save(second.id)).toBe(false);
    expect(portrait.state).toMatchObject({ assetId: first.id, failed: true, phase: "idle" });
    expect(portrait.state.message).toContain("表示は変更していません");
  });

  it("sends one request on double submit and blocks deletion while saving", async () => {
    const { api, lock, portrait } = setup();
    const asset = await api.upload(png("a.png"));
    await portrait.load(characterId);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let patches = 0;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") { patches += 1; await gate; }
      return worker.fetch(new Request(url, init), env, {} as ExecutionContext);
    });
    const saving = portrait.save(asset.id);
    expect(await portrait.save(asset.id)).toBe(false);
    let deleted = false;
    expect(await lock.run(async () => { deleted = true; })).toBe(false);
    release();
    expect(await saving).toBe(true);
    expect({ patches, deleted }).toEqual({ patches: 1, deleted: false });
  });

  it("asks for a room only when the player belongs to more than one", async () => {
    const pl = await invite("PL");
    await expect(consumeInvite(BASE, pl.token)).resolves.toMatchObject({ identity: { roomId } });
    const at = new Date().toISOString();
    await env.DB.prepare("INSERT INTO rooms(id,name,created_by_player_id,created_at,updated_at) VALUES('room-2','2',?,?,?)")
      .bind(kpId, at, at).run();
    await env.DB.prepare("INSERT INTO room_players(room_id,player_id,role,joined_at) VALUES('room-2',?,'player',?)")
      .bind(pl.playerId, at).run();
    await expect(consumeInvite(BASE, pl.token)).rejects.toMatchObject({ code: "ROOM_REQUIRED" });
    await expect(consumeInvite(BASE, pl.token, "room-2")).resolves.toMatchObject({ identity: { roomId: "room-2" } });
  });

  it("reuses one uploaded image from another room on another character", async () => {
    const pl = await invite("PL");
    const at = new Date().toISOString();
    await env.DB.prepare("INSERT INTO rooms(id,name,created_by_player_id,created_at,updated_at) VALUES('room-2','2',?,?,?)")
      .bind(kpId, at, at).run();
    await env.DB.prepare("INSERT INTO room_players(room_id,player_id,role,joined_at) VALUES('room-2',?,'player',?)")
      .bind(pl.playerId, at).run();
    await env.DB.prepare("INSERT INTO library_characters(id,owner_player_id,creator_player_id,name,created_at,updated_at) VALUES('44444444-4444-4444-8444-444444444444',?,?,'二人目',?,?)")
      .bind(pl.playerId, pl.playerId, at, at).run();

    const first = setup((await consumeInvite(BASE, pl.token, roomId)).sessionToken);
    const asset = await first.api.upload(png("shared.png"));
    await first.portrait.load(characterId);
    expect(await first.portrait.save(asset.id)).toBe(true);

    const second = setup((await consumeInvite(BASE, pl.token, "room-2")).sessionToken);
    expect((await second.api.session()).roomId).toBe("room-2");
    expect((await second.api.list()).map((item) => item.id)).toEqual([asset.id]);
    await second.portrait.load("44444444-4444-4444-8444-444444444444");
    expect(await second.portrait.save(asset.id)).toBe(true);
    expect(second.portrait.state.assetId).toBe(asset.id);
    const rows = await env.DB.prepare("SELECT target_id FROM asset_references WHERE asset_id=? ORDER BY target_id")
      .bind(asset.id).all<{ target_id: string }>();
    expect(rows.results.map((row) => row.target_id)).toEqual([characterId, "44444444-4444-4444-8444-444444444444"].sort());
  });

  it("rejects malformed asset IDs on content and delete routes", async () => {
    const malformedPaths = [
      { method: "GET", path: "/api/assets/not-a-uuid/content" },
      { method: "DELETE", path: "/api/assets/not-a-uuid" },
      { method: "GET", path: "/api/assets/%E0%A4%A/content" },
      { method: "DELETE", path: "/api/assets/%E0%A4%A" },
    ] as const;

    for (const item of malformedPaths) {
      const response = await worker.fetch(new Request(BASE + item.path, {
        method: item.method,
        headers: { authorization: "Bearer " + kpToken },
      }), env, {} as ExecutionContext);
      expect(response.status, item.path).toBe(400);
      expect(await response.json(), item.path).toMatchObject({ error: { code: "INVALID_INPUT" } });
    }

    const missingId = "55555555-5555-4555-8555-555555555555";
    const missingContent = await worker.fetch(new Request(BASE + "/api/assets/" + missingId + "/content", {
      headers: { authorization: "Bearer " + kpToken },
    }), env, {} as ExecutionContext);
    const missingDelete = await worker.fetch(new Request(BASE + "/api/assets/" + missingId, {
      method: "DELETE", headers: { authorization: "Bearer " + kpToken },
    }), env, {} as ExecutionContext);
    expect(missingContent.status).toBe(404);
    expect(missingDelete.status).toBe(404);
  });

  it("reports an expired or forged session", async () => {
    const expired = vi.fn();
    await expect(createApi(BASE, "v1.bad.token", expired).list()).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    expect(expired).toHaveBeenCalledOnce();
  });
});
