import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Miniflare } from "miniflare";
import type { Env } from "../src/worker/auth";
import worker from "../src/worker/index";
import type { LibraryCharacter, Skill } from "../src/shared/models";
import { applyMigrations } from "./helpers/migrations";

const BASE = "https://api.example.test";
const ORIGIN = "https://app.example.test";

describe("ToSuzu character template API", () => {
  let miniflare: Miniflare;
  let env: Env;
  let token: string;

  const request = (path: string, init: RequestInit = {}) => worker.fetch(new Request(BASE + path, {
    ...init,
    headers: {
      Origin: ORIGIN,
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
  }), env, {} as ExecutionContext);

  beforeEach(async () => {
    miniflare = new Miniflare({
      modules: true, script: "export default { fetch() { return new Response('ok'); } };",
      d1Databases: { DB: "characters-tosuzu-test" }, r2Buckets: { ASSETS: "characters-tosuzu-assets" },
    });
    const DB = await miniflare.getD1Database("DB");
    env = {
      DB: DB as unknown as D1Database,
      ASSETS: await miniflare.getR2Bucket("ASSETS") as unknown as R2Bucket,
      APP_ORIGIN: ORIGIN, SESSION_SECRET: "characters-tosuzu-session-secret",
      BOOTSTRAP_SECRET: "characters-tosuzu-bootstrap-secret", ROOM_HUB: {} as DurableObjectNamespace,
    };
    await applyMigrations(DB as unknown as D1Database);
    const response = await worker.fetch(new Request(BASE + "/api/bootstrap", {
      method: "POST",
      headers: { Origin: ORIGIN, "x-bootstrap-secret": env.BOOTSTRAP_SECRET, "content-type": "application/json" },
      body: JSON.stringify({ roomName: "戸鈴テスト", displayName: "KP" }),
    }), env, {} as ExecutionContext);
    token = ((await response.json()) as { data: { sessionToken: string } }).data.sessionToken;
  });

  afterEach(async () => { await miniflare.dispose(); });

  async function createToSuzu(): Promise<LibraryCharacter> {
    const response = await request("/api/characters", {
      method: "POST",
      body: JSON.stringify({ name: "戸鈴の探索者", template: { type: "tosuzu", grade: 2, class: "C" } }),
    });
    expect(response.status).toBe(201);
    return ((await response.json()) as { data: LibraryCharacter }).data;
  }

  it("creates a ToSuzu character atomically with template, tags, student occupation and fixed skills", async () => {
    const character = await createToSuzu();
    expect(character.template).toEqual({ type: "tosuzu", grade: 2, class: "C" });
    expect(character.lastUsedAt).toBeTruthy();
    expect(character.lastUsedAt).toBe(character.createdAt);
    expect(character.tags).toEqual(["戸鈴高校", "2年C組"]);
    expect(character.data.occupation).toBe("学生");
    expect(character.data.skills.filter((skill) => ["dodge", "hide", "stealth"].includes(skill.key ?? "")))
      .toHaveLength(3);
    for (const skill of character.data.skills.filter((item) => ["dodge", "hide", "stealth"].includes(item.key ?? ""))) {
      expect(skill).toMatchObject({ otherPoints: 15, isCustom: false });
    }
  });

  it("rejects an invalid grade or class", async () => {
    const response = await request("/api/characters", {
      method: "POST",
      body: JSON.stringify({ name: "不正な戸鈴", template: { type: "tosuzu", grade: 4, class: "Z" } }),
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
  });

  it("does not allow changing the server-managed template through PATCH", async () => {
    const character = await createToSuzu();
    const response = await request(`/api/characters/${character.id}`, {
      method: "PATCH",
      body: JSON.stringify({ revision: character.revision, patch: { template: { type: "general" } } }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "UNKNOWN_FIELD" } });
  });

  it("rejects changing the fixed occupation", async () => {
    const character = await createToSuzu();
    const response = await request(`/api/characters/${character.id}`, {
      method: "PATCH",
      body: JSON.stringify({ revision: character.revision, patch: { data: { occupation: "探偵" } } }),
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: { code: "TOSUZU_TEMPLATE_CONSTRAINT" } });
  });

  it("restores omitted fixed skill rows on PATCH", async () => {
    const character = await createToSuzu();
    const response = await request(`/api/characters/${character.id}`, {
      method: "PATCH",
      body: JSON.stringify({ revision: character.revision, patch: { data: { skills: [] } } }),
    });
    expect(response.status).toBe(200);
    const updated = ((await response.json()) as { data: LibraryCharacter }).data;
    expect(updated.data.skills.filter((skill) => ["dodge", "hide", "stealth"].includes(skill.key ?? "")))
      .toHaveLength(3);
    expect(updated.data.skills.filter((skill) => ["dodge", "hide", "stealth"].includes(skill.key ?? ""))
      .every((skill) => skill.otherPoints === 15)).toBe(true);
  });

  it("rejects changing the fixed +15 allocation", async () => {
    const character = await createToSuzu();
    const skills: Skill[] = character.data.skills.map((skill) =>
      skill.key === "dodge" ? { ...skill, otherPoints: 14 } : skill);
    const response = await request(`/api/characters/${character.id}`, {
      method: "PATCH",
      body: JSON.stringify({ revision: character.revision, patch: { data: { skills } } }),
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: { code: "TOSUZU_TEMPLATE_CONSTRAINT" } });
  });
});
