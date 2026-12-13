import type { LibraryCharacter, LibraryCharacterData } from "../shared/models";
import { authenticate, type Env } from "./auth";

const ok = <T>(data: T, status = 200) => Response.json({ ok: true, data }, { status });
const fail = (status: number, code: string, message: string) =>
  Response.json({ ok: false, error: { code, message } }, { status });

interface CharacterRow {
  id: string; owner_player_id: string; creator_player_id: string; name: string;
  status: LibraryCharacter["status"]; tags_json: string; visibility: LibraryCharacter["visibility"];
  data_json: string; is_draft: number; revision: number; created_at: string;
  updated_at: string; last_used_at: string | null;
}
function toLibraryCharacter(row: CharacterRow): LibraryCharacter {
  return {
    id: row.id, ownerPlayerId: row.owner_player_id, creatorPlayerId: row.creator_player_id,
    name: row.name, status: row.status, tags: JSON.parse(row.tags_json) as string[],
    visibility: row.visibility, data: JSON.parse(row.data_json) as LibraryCharacterData,
    isDraft: row.is_draft === 1, revision: row.revision, createdAt: row.created_at,
    updatedAt: row.updated_at, lastUsedAt: row.last_used_at,
  };
}
const CHARACTER_COLUMNS = `id, owner_player_id, creator_player_id, name, status,
  tags_json, visibility, data_json, is_draft, revision, created_at, updated_at, last_used_at`;

/** Character-library reads plus the narrow portrait update used by task 0-5. */
export async function handleCharacters(request: Request, env: Env): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  const collection = path === "/api/characters";
  const item = path.match(/^\/api\/characters\/([^/]+)$/);
  if (!collection && !item) return null;
  if (collection && request.method !== "GET") return null;
  if (item && request.method !== "GET" && request.method !== "PATCH") return null;

  const auth = await authenticate(request, env);
  if (!auth) return fail(401, "UNAUTHENTICATED", "Session expired.");

  if (collection) {
    const rows = await env.DB.prepare(
      `SELECT ${CHARACTER_COLUMNS} FROM library_characters
       WHERE visibility='everyone' OR creator_player_id=?
       ORDER BY updated_at DESC, id ASC`
    ).bind(auth.player.id).all<CharacterRow>();
    return ok((rows.results ?? []).map(toLibraryCharacter));
  }

  const characterId = decodeURIComponent(item![1]);
  if (request.method === "GET") {
    const row = await env.DB.prepare(
      `SELECT ${CHARACTER_COLUMNS} FROM library_characters
       WHERE id=? AND (visibility='everyone' OR creator_player_id=?)`
    ).bind(characterId, auth.player.id).first<CharacterRow>();
    return row ? ok(toLibraryCharacter(row)) : fail(404, "CHARACTER_NOT_FOUND", "Character not found.");
  }

  const body = await request.json().catch(() => null) as { portraitAssetId?: unknown } | null;
  if (!body || !Object.prototype.hasOwnProperty.call(body, "portraitAssetId") ||
      !(body.portraitAssetId === null ||
        (typeof body.portraitAssetId === "string" && body.portraitAssetId.length > 0 && body.portraitAssetId.length <= 100))) {
    return fail(400, "INVALID_INPUT", "portraitAssetId must be an asset ID or null.");
  }

  const existing = await env.DB.prepare(
    "SELECT id, visibility, creator_player_id FROM library_characters WHERE id=?"
  ).bind(characterId).first<{ id: string; visibility: "everyone" | "creator"; creator_player_id: string }>();
  if (!existing || (existing.visibility === "creator" && existing.creator_player_id !== auth.player.id)) {
    return fail(404, "CHARACTER_NOT_FOUND", "Character not found.");
  }

  const assetId = body.portraitAssetId;
  if (assetId !== null) {
    const asset = await env.DB.prepare(
      "SELECT id FROM player_assets WHERE id=? AND owner_player_id=?"
    ).bind(assetId, auth.player.id).first<{ id: string }>();
    if (!asset) return fail(404, "ASSET_NOT_FOUND", "Image not found in your image library.");
  }

  const updatedAt = new Date().toISOString();
  try {
    const updated = await env.DB.prepare(
      `UPDATE library_characters
       SET data_json=json_set(data_json, '$.portraitAssetId', ?), revision=revision+1, updated_at=?
       WHERE id=? AND (visibility='everyone' OR creator_player_id=?)
         AND (? IS NULL OR EXISTS (SELECT 1 FROM player_assets WHERE id=? AND owner_player_id=?))
       RETURNING id, data_json, revision, updated_at`
    ).bind(assetId, updatedAt, characterId, auth.player.id, assetId, assetId, auth.player.id)
      .first<{ id: string; data_json: string; revision: number; updated_at: string }>();
    if (!updated) return fail(409, "CHARACTER_UPDATE_CONFLICT", "Character or image changed. Reload and try again.");
    const data = JSON.parse(updated.data_json) as { portraitAssetId?: string | null };
    return ok({ id: updated.id, portraitAssetId: data.portraitAssetId ?? null, revision: updated.revision, updatedAt: updated.updated_at });
  } catch (error) {
    if (error instanceof Error && /PORTRAIT_ASSET_NOT_FOUND/.test(error.message)) {
      return fail(409, "ASSET_NOT_FOUND", "Image is no longer available in your library.");
    }
    throw error;
  }
}
