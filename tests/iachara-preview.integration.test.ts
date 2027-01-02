import { viewHtml } from "./iachara-view.fixture";
import { characterMessage } from "../src/ui/characters/logic";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Miniflare } from "miniflare";
import type { Env } from "../src/worker/auth";
import worker from "../src/worker/index";
import { applyMigrations } from "./helpers/migrations";

const BASE = "https://api.example.test";
const ORIGIN = "https://app.example.test";
const VIEW_URL = "https://iachara.com/view/123456";
const SHEET_HTML = `
<!-- private-html-marker -->
<html><head><title>Preview Test</title></head><body>
<h1>テスト探索者</h1>
<table>
<tr><th>筋力</th><td>10</td><th>体力</th><td>11</td><th>精神力</th><td>12</td><th>敏捷</th><td>13</td></tr>
<tr><th>外見</th><td>14</td><th>体格</th><td>15</td><th>知性</th><td>16</td><th>教育</th><td>17</td></tr>
</table>
<table>
<tr><th>SAN</th><td>55/99</td><th>耐久力</th><td>13/13</td><th>MP</th><td>12/12</td></tr>
<tr><th>DB</th><td>+1D4</td><th>アイデア</th><td>80</td><th>幸運</th><td>60</td><th>知識</th><td>85</td></tr>
</table>
<table>
<tr><th>技能</th><th>初期</th><th>職業</th><th>興味</th><th>成長</th><th>他</th><th>合計</th></tr>
<tr><td>目星</td><td>25</td><td>20</td><td>10</td><td></td><td></td><td>55</td></tr>
<tr><td>他の言語〈英語〉</td><td>1</td><td>40</td><td></td><td>2</td><td>3</td><td>46</td></tr>
</table>
<table><tr><th>職業</th><td>探偵</td><th>年齢</th><td>25</td><th>性別</th><td>男性</td></tr></table>
</body></html>`;

describe("いあきゃら preview API", () => {
  let miniflare: Miniflare;
  let env: Env;
  let token = "";
  let characterId = "";
  let roomId = "";
  let nonOwnerToken = "";
  let quickAction: ReturnType<typeof vi.fn>;

  const call = async (path: string, init: RequestInit = {}, withAuth = true) => {
    const response = await worker.fetch(new Request(BASE + path, {
      ...init,
      headers: {
        Origin: ORIGIN,
        ...(init.body instanceof FormData ? {} : { "content-type": "application/json" }),
        ...(withAuth && token ? { authorization: `Bearer ${token}` } : {}),
        ...(init.headers ?? {}),
      },
    }), env, {} as ExecutionContext);
    return { status: response.status, body: await response.json() as any };
  };

  beforeEach(async () => {
    miniflare = new Miniflare({
      modules: true,
      script: "export default { fetch() { return new Response('ok'); } };",
      d1Databases: { DB: "iachara-preview-test" },
      r2Buckets: { ASSETS: "iachara-preview-assets" },
    });
    const DB = await miniflare.getD1Database("DB");
    env = {
      DB: DB as unknown as D1Database,
      ASSETS: await miniflare.getR2Bucket("ASSETS") as unknown as R2Bucket,
      APP_ORIGIN: ORIGIN,
      SESSION_SECRET: "iachara-preview-session",
      BOOTSTRAP_SECRET: "iachara-preview-bootstrap",
      ROOM_HUB: {} as DurableObjectNamespace,
    };
    await applyMigrations(DB as unknown as D1Database);
    const boot = await call("/api/bootstrap", {
      method: "POST",
      headers: { "x-bootstrap-secret": env.BOOTSTRAP_SECRET },
      body: JSON.stringify({ roomName: "preview", displayName: "KP" }),
    });
    token = boot.body.data.sessionToken;
    roomId = boot.body.data.identity.roomId;
    const created = await call("/api/characters", {
      method: "POST",
      body: JSON.stringify({ name: "変更前の探索者" }),
    });
    characterId = created.body.data.id;
    const invite = await call(`/api/rooms/${roomId}/invites`, { method: "POST", body: JSON.stringify({ displayName: "PL", role: "player" }) });
    const consumed = await call("/api/invites/consume", { method: "POST", body: JSON.stringify({ token: new URLSearchParams(new URL(invite.body.data.url).hash.slice(1)).get("invite")! }) }, false);
    nonOwnerToken = consumed.body.data.sessionToken;
    quickAction = vi.fn().mockResolvedValue(Response.json({
      success: true, result: SHEET_HTML,
      meta: { finalUrl: VIEW_URL, status: 200 },
    }));
    env.BROWSER = { quickAction } as unknown as Env["BROWSER"];
  });

  afterEach(async () => { await miniflare.dispose(); });

  it("returns a parsed preview and does not mutate the character", async () => {
    const before = await call(`/api/characters/${characterId}`);
    const preview = await call(`/api/characters/${characterId}/iachara-preview`, {
      method: "POST",
      body: JSON.stringify({ url: VIEW_URL }),
    });
    expect(preview.status).toBe(200);
    expect(preview.body.data).toMatchObject({
      name: "テスト探索者",
      abilities: { str: 10, con: 11, pow: 12, dex: 13, app: 14, siz: 15, int: 16, edu: 17 },
      derived: { san: 55, hp: 13, mp: 12, damageBonus: "+1D4", idea: 80, luck: 60, knowledge: 85 },
      skills: [
        { name: "目星", base: 25, occupation: 20, interest: 10, growth: 0, other: 0, total: 55 },
        { name: "他の言語", specialty: "英語", base: 1, occupation: 40, interest: 0, growth: 2, other: 3, total: 46 },
      ],
    });
    expect(quickAction).toHaveBeenCalledTimes(1);
    expect(quickAction).toHaveBeenCalledWith("content", expect.objectContaining({
      url: VIEW_URL, waitForTimeout: 25000, actionTimeout: 60000,
    }));
    const after = await call(`/api/characters/${characterId}`);
    expect(after.body.data.revision).toBe(before.body.data.revision);
    expect(after.body.data.name).toBe(before.body.data.name);
    expect(after.body.data.data).toEqual(before.body.data.data);
  });

  it("rejects non-HTTPS, non-view, and foreign-host URLs before Browser Run", async () => {
    for (const url of ["http://iachara.com/view/123", "https://iachara.com/user/123", "https://evil.example/view/123"]) {
      const response = await call(`/api/characters/${characterId}/iachara-preview`, {
        method: "POST", body: JSON.stringify({ url }),
      });
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("IACHARA_URL_INVALID");
    }
    expect(quickAction).not.toHaveBeenCalled();
  });

  it("blocks a redirect outside the allowlisted host", async () => {
    quickAction.mockResolvedValueOnce(Response.json({
      success: true, result: SHEET_HTML,
      meta: { finalUrl: "https://evil.example/steal", redirectChain: [VIEW_URL, "https://evil.example/steal"], status: 200 },
    }));
    const response = await call(`/api/characters/${characterId}/iachara-preview`, {
      method: "POST", body: JSON.stringify({ url: VIEW_URL }),
    });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("IACHARA_REDIRECT_BLOCKED");
  });

  it("fails closed on an unrecognized page and never saves partial values", async () => {
    quickAction.mockResolvedValueOnce(Response.json({
      success: true, result: "<html><body><h1>Not a character sheet</h1></body></html>",
      meta: { finalUrl: VIEW_URL, status: 200 },
    }));
    const response = await call(`/api/characters/${characterId}/iachara-preview`, {
      method: "POST", body: JSON.stringify({ url: VIEW_URL }),
    });
    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe("IACHARA_PARSE_FAILED");
    const current = await call(`/api/characters/${characterId}`);
    expect(current.body.data.revision).toBe(1);
    expect(current.body.data.name).toBe("変更前の探索者");
  });

  it("returns the character preview with an explicit warning when portrait import is selected but absent", async () => {
    const response = await call(`/api/characters/${characterId}/iachara-preview`, {
      method: "POST", body: JSON.stringify({ url: VIEW_URL, includePortrait: true }),
    });
    expect(response.status).toBe(200);
    expect(response.body.data.portraitUrl).toBeNull();
    expect(response.body.data.warnings).toContain("portrait-unavailable");
    expect(response.body.data.warnings).not.toContain("portrait-not-imported");
    expect(JSON.stringify(response.body.data)).not.toContain("private-html-marker");
    expect(quickAction.mock.calls[0]).toStrictEqual(["content", {
      url: VIEW_URL, waitForTimeout: 25000, actionTimeout: 60000,
      allowRequestPattern: [
        "^https://(www\\.)?iachara\\.com/",
        "^https://apiv3\\.iachara\\.com/",
        "^https://identitytoolkit\\.googleapis\\.com/",
        "^https://securetoken\\.googleapis\\.com/",
      ],
    }]);
    expect(quickAction).toHaveBeenCalledTimes(1);
  });

  it("allows only exact HTTPS render hosts and keeps the preview separate from the character", async () => {
    quickAction.mockResolvedValueOnce(Response.json({
      success: true, result: viewHtml + '<img src="https://image.iaproject.app/test.png?token=x" alt="sample">',
      meta: { finalUrl: VIEW_URL, status: 200 },
    }));
    const before = await call(`/api/characters/${characterId}`);
    const response = await call(`/api/characters/${characterId}/iachara-preview`, {
      method: "POST", body: JSON.stringify({ url: VIEW_URL, includePortrait: true }),
    });
    expect(response.body.data).toMatchObject({name:"架空 & 試験", portraitUrl:null, warnings:["portrait-unavailable"]});
    expect(quickAction).toHaveBeenCalledTimes(1);
    const allowed = (url: string) => quickAction.mock.calls[0][1].allowRequestPattern
      .some((pattern: string) => new RegExp(pattern).test(url));
    for (const host of ["iachara.com","www.iachara.com","apiv3.iachara.com","identitytoolkit.googleapis.com","securetoken.googleapis.com"]) {
      expect(allowed("https://" + host + "/test")).toBe(true);
      for (const bad of ["http://" + host + "/", "https://" + host + ".evil.example/", "https://" + host + "@evil.example/"]) {
        expect(allowed(bad)).toBe(false);
      }
    }
    for (const host of ["image.iaproject.app","fonts.googleapis.com","other.iachara.com","analytics.google.com"]) {
      expect(allowed("https://" + host + "/")).toBe(false);
    }
    expect((await call(`/api/characters/${characterId}`)).body.data).toEqual(before.body.data);
  });

  it.each([
    ["<div>Loading...</div>", "IACHARA_LOADING", "読み込み"],
    ["<h1>非公開シートです</h1>", "IACHARA_PRIVATE", "非公開"],
    [viewHtml.replace("<main>", "<main><div>ビルド</div><div>MOV</div>"), "IACHARA_EDITION_7", "7版"],
    [viewHtml.replace('value="55"', 'value="56"'), "IACHARA_PARSE_FAILED", "項目"],
  ])("returns and logs just the failure class (case %#)", async (html, code, message) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      quickAction.mockResolvedValueOnce(Response.json({
        success:true, result:html, meta:{finalUrl:VIEW_URL,status:200},
      }));
      const result = await call(`/api/characters/${characterId}/iachara-preview`, {
        method:"POST", body:JSON.stringify({url:VIEW_URL}),
      });
      expect(result.status).toBe(422);
      expect(result.body.error.code).toBe(code);
      expect(characterMessage(code, "")).toContain(message);
      expect(warn.mock.calls).toEqual([[code]]);
      expect(quickAction).toHaveBeenCalledTimes(1);
      expect((await call(`/api/characters/${characterId}`)).body.data.revision).toBe(1);
    } finally { warn.mockRestore(); }
  });

  const characterUpload = (revision = 1, patch = { name: "取り込み後" }) => {
    const form = new FormData();
    form.append("character", JSON.stringify({ revision, patch }));
    const png = atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=");
    form.append("image", new File([Uint8Array.from(png, c => c.charCodeAt(0))], "portrait.png", { type: "image/png" }));
    return form;
  };

  it("registers one library image with the patch and keeps it on subsequent text-only imports", async () => {
    const path = `/api/characters/${characterId}`;
    const result = await call(path, { method: "PATCH", body: characterUpload() });
    expect(result.status, JSON.stringify(result.body.error)).toBe(200);
    const id = result.body.data.data.portraitAssetId;
    expect(id).toBeTruthy();
    expect(result.body.data).toMatchObject({ revision: 2, name: "取り込み後" });
    expect(await env.DB.prepare("SELECT id FROM player_assets").first("id")).toBe(id);
    const next = await call(path, { method: "PATCH", body: JSON.stringify({ revision: 2, patch: { name: "次" } }) });
    expect(next.body.data.data.portraitAssetId).toBe(id);
    expect((await call(path, { method: "PATCH", body: characterUpload() })).status).toBe(409);
    expect((await env.ASSETS.list()).objects).toHaveLength(1);
    expect(quickAction).not.toHaveBeenCalled();
  });

  it("discards the staged object when a concurrent edit wins after the initial revision check", async () => {
    const bucket = env.ASSETS;
    env.ASSETS = {
      async put(...args: Parameters<R2Bucket["put"]>) {
        const object = await bucket.put(...args);
        await env.DB.prepare("UPDATE library_characters SET revision=revision+1 WHERE id=?").bind(characterId).run();
        return object;
      },
      delete: (key: string) => bucket.delete(key),
    } as R2Bucket;
    const result = await call(`/api/characters/${characterId}`, { method: "PATCH", body: characterUpload() });
    expect(result.status).toBe(409);
    expect(await env.DB.prepare("SELECT id FROM player_assets").first()).toBeNull();
    expect((await bucket.list()).objects).toHaveLength(0);
  });

  it("rejects non-owners and rolls back the image and character together if the update fails", async () => {
    const path = `/api/characters/${characterId}`;
    expect((await call(path, { method: "PATCH", body: characterUpload(), headers: { authorization: `Bearer ${nonOwnerToken}` } })).status).toBe(404);
    await env.DB.prepare("CREATE TRIGGER blocked BEFORE UPDATE ON library_characters BEGIN SELECT RAISE(ABORT,'blocked'); END").run();
    expect((await call(path, { method: "PATCH", body: characterUpload() })).status).toBe(503);
    expect(await env.DB.prepare("SELECT COUNT(*) FROM player_assets").first("COUNT(*)")).toBe(0);
    expect((await env.ASSETS.list()).objects).toHaveLength(0);
    expect((await call(path)).body.data).toMatchObject({ revision: 1, name: "変更前の探索者" });
  });

  it("distinguishes CON (体力) from HP (耐久力), and excludes skill-table headers from basic information", async () => {
    const html = "<html><body><h1>順序テスト</h1>" +
      "<table><tr><th>技能</th><th>初期</th><th>職業</th><th>興味</th><th>成長</th><th>他</th><th>合計</th></tr>" +
      "<tr><td>目星</td><td>25</td><td>20</td><td>10</td><td></td><td></td><td>55</td></tr></table>" +
      "<table><tr><th>体力</th><td>11</td><th>耐久力</th><td>13/13</td><th>MP</th><td>12/12</td></tr>" +
      "<tr><th>筋力</th><td>10</td><th>精神力</th><td>12</td><th>敏捷</th><td>13</td></tr>" +
      "<tr><th>外見</th><td>14</td><th>体格</th><td>15</td><th>知性</th><td>16</td><th>教育</th><td>17</td></tr>" +
      "<tr><th>SAN</th><td>55/99</td><th>DB</th><td>+1D4</td><th>アイデア</th><td>80</td><th>幸運</th><td>60</td><th>知識</th><td>85</td></tr></table>" +
      "<table><tr><th>職業</th><td>探偵</td><th>年齢</th><td>25</td></tr></table></body></html>";
    quickAction.mockResolvedValueOnce(Response.json({ success: true, result: html, meta: { finalUrl: VIEW_URL, status: 200 } }));
    const response = await call(`/api/characters/${characterId}/iachara-preview`, { method: "POST", body: JSON.stringify({ url: VIEW_URL }) });
    expect(response.status).toBe(200);
    expect(response.body.data.abilities.con).toBe(11);
    expect(response.body.data.derived.hp).toBe(13);
    expect(response.body.data.info).toContainEqual(["職業", "探偵"]);
    expect(response.body.data.info).not.toContainEqual(["職業", "興味"]);
  });
  it("accepts an empty redirect chain when the final URL remains on the allowlisted host", async () => {
    quickAction.mockResolvedValueOnce(Response.json({
      success: true, result: SHEET_HTML,
      meta: { finalUrl: VIEW_URL, redirectChain: [], status: 200 },
    }));
    const response = await call(`/api/characters/${characterId}/iachara-preview`, {
      method: "POST", body: JSON.stringify({ url: VIEW_URL }),
    });
    expect(response.status).toBe(200);
    expect(response.body.data.name).toBe("テスト探索者");
  });

  it("rejects oversized request bodies before Browser Run", async () => {
    const response = await call(`/api/characters/${characterId}/iachara-preview`, {
      method: "POST", headers: { "content-length": "5000" }, body: JSON.stringify({ url: VIEW_URL }),
    });
    expect(response.status).toBe(413);
    expect(quickAction).not.toHaveBeenCalled();
  });
  it("rejects a non-owner and non-creator before Browser Run", async () => {
    const ownerToken = token;
    token = nonOwnerToken;
    const response = await call(`/api/characters/${characterId}/iachara-preview`, {
      method: "POST", body: JSON.stringify({ url: VIEW_URL }),
    });
    token = ownerToken;
    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe("CHARACTER_NOT_FOUND");
    expect(quickAction).not.toHaveBeenCalled();
  });

  it("returns 405 for non-POST requests to the preview route", async () => {
    const response = await call(`/api/characters/${characterId}/iachara-preview`, { method: "GET" });
    expect(response.status).toBe(405);
    expect(response.body.error.code).toBe("METHOD_NOT_ALLOWED");
    expect(quickAction).not.toHaveBeenCalled();
  });

  it("requires authentication", async () => {
    const response = await call(`/api/characters/${characterId}/iachara-preview`, {
      method: "POST", body: JSON.stringify({ url: VIEW_URL }),
    }, false);
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHENTICATED");
  });
});
