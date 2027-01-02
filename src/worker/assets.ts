import { authenticate, type Env } from "./auth";

export const MAX_BYTES = 10_000_000;
const MAX_MULTIPART_BYTES = MAX_BYTES + 1024 * 1024;
const PLAYER_QUOTA_BYTES = 1_000_000_000;
const ASSET_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_LONG_EDGE = 8192;
const MAX_TOTAL_PIXELS = 40_000_000;

type AssetType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";
type Dimensions = { width: number; height: number };

const json = <T>(data: T, status = 200) => Response.json({ ok: true, data }, { status });
const fail = (status: number, code: string, message: string) =>
  Response.json({ ok: false, error: { code, message } }, { status });

function decodeAssetId(raw: string): string | null {
  let decoded: string;
  try { decoded = decodeURIComponent(raw); }
  catch { return null; }
  return ASSET_ID_PATTERN.test(decoded) ? decoded : null;
}

function detectType(bytes: Uint8Array): AssetType | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e &&
      bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a &&
      bytes[6] === 0x1a && bytes[7] === 0x0a) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
      String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP") return "image/webp";
  if (bytes.length >= 6) {
    const signature = String.fromCharCode(...bytes.subarray(0, 6));
    if (signature === "GIF87a" || signature === "GIF89a") return "image/gif";
  }
  return null;
}

function readDimensions(bytes: Uint8Array, type: AssetType): Dimensions | null {
  const u16 = (offset: number) => (bytes[offset] << 8) | bytes[offset + 1];
  const u16le = (offset: number) => bytes[offset] | (bytes[offset + 1] << 8);
  const u24le = (offset: number) => bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
  const u32be = (offset: number) => bytes[offset] * 0x1000000 + (bytes[offset + 1] << 16) +
    (bytes[offset + 2] << 8) + bytes[offset + 3];
  if (type === "image/png" && bytes.length >= 24) {
    return { width: u32be(16), height: u32be(20) };
  }
  if (type === "image/gif" && bytes.length >= 10) {
    return { width: bytes[6] | (bytes[7] << 8), height: bytes[8] | (bytes[9] << 8) };
  }
  if (type === "image/webp" && bytes.length >= 30) {
    const chunk = String.fromCharCode(...bytes.subarray(12, 16));
    if (chunk === "VP8X") return { width: u24le(24) + 1, height: u24le(27) + 1 };
    if (chunk === "VP8L" && bytes[20] === 0x2f && bytes.length >= 25) {
      const b1 = bytes[22], b2 = bytes[23], b3 = bytes[24];
      return {
        width: 1 + (((b1 & 0x3f) << 8) | bytes[21]),
        height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)),
      };
    }
    if (chunk === "VP8 " && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      return { width: u16le(26) & 0x3fff, height: u16le(28) & 0x3fff };
    }
  }
  if (type === "image/jpeg") {
    let offset = 2;
    while (offset + 4 < bytes.length) {
      if (bytes[offset] !== 0xff) { offset += 1; continue; }
      while (bytes[offset] === 0xff) offset += 1;
      const marker = bytes[offset++];
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.length) return null;
      const length = u16(offset);
      if (length < 2 || offset + length > bytes.length) return null;
      const isSof = [0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker);
      if (isSof && length >= 7) return { height: u16(offset + 3), width: u16(offset + 5) };
      offset += length;
    }
  }
  return null;
}

function dimensionsAreSafe(dimensions: Dimensions | null): boolean {
  if (!dimensions || !Number.isSafeInteger(dimensions.width) || !Number.isSafeInteger(dimensions.height) ||
      dimensions.width <= 0 || dimensions.height <= 0) return false;
  return Math.max(dimensions.width, dimensions.height) <= MAX_LONG_EDGE &&
    dimensions.width * dimensions.height <= MAX_TOTAL_PIXELS;
}

export async function readBoundedBody(request: Request | Response, limit = MAX_MULTIPART_BYTES): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  return body;
}

function safeFilename(value: string): string {
  const name = value.split(/[\\/]/).pop()?.replace(/[\u0000-\u001f]/g, "").trim() ?? "";
  return (name || "image").slice(0, 180);
}

export function checkedImageType(bytes: Uint8Array) {
  const type = detectType(bytes);
  return type && dimensionsAreSafe(readDimensions(bytes, type)) ? type : null;
}

export async function imageForm(request: Request) {
    const declaredLengthHeader = request.headers.get("content-length");
    if (declaredLengthHeader !== null) {
      const declaredLength = Number(declaredLengthHeader);
      if (!Number.isSafeInteger(declaredLength) || declaredLength < 0 || declaredLength > MAX_MULTIPART_BYTES) {
        return fail(413, "UPLOAD_TOO_LARGE", "Upload exceeds the 10 MB image processing limit.");
      }
    }
    if (!request.headers.get("content-type")?.toLowerCase().startsWith("multipart/form-data")) {
      return fail(415, "UNSUPPORTED_MEDIA_TYPE", "Use multipart/form-data with an image field.");
    }
    const body = await readBoundedBody(request);
    if (!body) return fail(413, "UPLOAD_TOO_LARGE", "Upload exceeds the 10 MB image processing limit.");
    const parsedRequest = new Request(request.url, {
      method: "POST",
      headers: request.headers,
      body: body as BodyInit,
    });
    const form = await parsedRequest.formData().catch(() => null);
    return form ?? fail(400, "IMAGE_REQUIRED", "Invalid form.");
}

export async function prepareImage(env: Env, playerId: string, file: unknown) {
    if (!(file instanceof File)) return fail(400, "IMAGE_REQUIRED", "An image file is required.");
    if (file.size === 0) return fail(400, "EMPTY_FILE", "The image file is empty.");
    if (file.size > MAX_BYTES) {
      return fail(413, "IMAGE_TOO_LARGE", "Images must be optimized in the browser to 10 MB or less before upload.");
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const contentType = detectType(bytes);
    if (!contentType) return fail(415, "UNSUPPORTED_IMAGE", "Only PNG, JPEG, WebP and GIF images are supported.");
    if (!dimensionsAreSafe(readDimensions(bytes, contentType))) {
      return fail(422, "IMAGE_DIMENSIONS_INVALID", "Image dimensions are invalid or exceed 8192 px per side / 40 megapixels.");
    }

    const usage = await env.DB.prepare(
      "SELECT COALESCE(SUM(size_bytes),0) AS used_bytes FROM player_assets WHERE owner_player_id=?"
    ).bind(playerId).first<{ used_bytes: number }>();
    if (Number(usage?.used_bytes ?? 0) + bytes.byteLength > PLAYER_QUOTA_BYTES) {
      return fail(413, "PLAYER_QUOTA_EXCEEDED", "Your image library has reached its 1 GB storage quota.");
    }

    const id = crypto.randomUUID();
    const key = `players/${playerId}/assets/${id}`;
    const createdAt = new Date().toISOString();
    const filename = safeFilename(file.name);
    return { id, key, filename, contentType, bytes, createdAt, playerId };
}

export type PreparedImage = Exclude<Awaited<ReturnType<typeof prepareImage>>, Response>;

export async function putImage(env: Env, image: PreparedImage) {
    const { key, bytes, contentType, playerId, id } = image;
    await env.ASSETS.put(key, bytes, {
      httpMetadata: { contentType },
      customMetadata: { ownerPlayerId: playerId, assetId: id },
    });
}

export function insertImage(db: D1Database, image: PreparedImage, guard?: { characterId: string; revision: number }) {
  const { id, playerId, key, filename, contentType, bytes, createdAt } = image;
  const condition = guard ? ` WHERE EXISTS (SELECT 1 FROM library_characters WHERE id=? AND revision=?
    AND (owner_player_id=? OR creator_player_id=?) AND (visibility='everyone' OR creator_player_id=?))` : "";
  return db.prepare("INSERT INTO player_assets(id,owner_player_id,object_key,filename,content_type,size_bytes,original_size_bytes,optimized,created_at) SELECT ?,?,?,?,?,?,?,?,?" + condition)
    .bind(id, playerId, key, filename, contentType, bytes.byteLength, bytes.byteLength, 0, createdAt,
      ...(guard ? [guard.characterId, guard.revision, playerId, playerId, playerId] : []));
}

export async function handleAssets(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  if (path === "/api/assets" && method === "GET") {
    const auth = await authenticate(request, env);
    if (!auth) return fail(401, "UNAUTHENTICATED", "Session expired.");
    const rows = await env.DB.prepare(
      "SELECT id, filename, content_type, size_bytes, original_size_bytes, optimized, created_at FROM player_assets WHERE owner_player_id=? ORDER BY created_at DESC"
    ).bind(auth.player.id).all();
    return json((rows.results ?? []).map((row: Record<string, unknown>) => ({
      id: row.id, filename: row.filename, contentType: row.content_type,
      sizeBytes: row.size_bytes, originalSizeBytes: row.original_size_bytes,
      optimized: !!row.optimized, createdAt: row.created_at,
    })));
  }

  if (path === "/api/assets" && method === "POST") {
    const auth = await authenticate(request, env);
    if (!auth) return fail(401, "UNAUTHENTICATED", "Session expired.");
    if (auth.claims.role === "spectator") return fail(403, "FORBIDDEN", "Spectators cannot modify assets.");
    const form = await imageForm(request);
    if (form instanceof Response) return form;
    const image = await prepareImage(env, auth.player.id, form.get("image"));
    if (image instanceof Response) return image;
    const { id, key, filename, contentType, bytes, createdAt } = image;
    await putImage(env, image);
    try {
      await insertImage(env.DB, image).run();
    } catch (error) {
      try { await env.ASSETS.delete(key); }
      catch (cleanupError) { console.error("[assets] orphan R2 object after D1 insert failure", { key, error, cleanupError }); }
      if (error instanceof Error && /PLAYER_QUOTA_EXCEEDED/.test(error.message)) {
        return fail(413, "PLAYER_QUOTA_EXCEEDED", "Your image library has reached its 1 GB storage quota.");
      }
      throw error;
    }
    return json({
      id, filename, contentType, sizeBytes: bytes.byteLength,
      originalSizeBytes: bytes.byteLength, optimized: false, createdAt,
    }, 201);
  }

  const contentMatch = path.match(/^\/api\/assets\/([^/]+)\/content$/);
  if (contentMatch && method === "GET") {
    const auth = await authenticate(request, env);
    if (!auth) return fail(401, "UNAUTHENTICATED", "Session expired.");
    const assetId = decodeAssetId(contentMatch[1]);
    if (!assetId) return fail(400, "INVALID_INPUT", "Asset ID is invalid.");
    const scope=auth.claims.googleLinkId?null:auth.claims.roomId;
    const row = await env.DB.prepare(
      `SELECT pa.object_key, pa.filename, pa.content_type, pa.size_bytes
       FROM player_assets pa
       WHERE pa.id=? AND (
         pa.owner_player_id=?
         OR EXISTS (
           SELECT 1 FROM rooms r JOIN room_players rp ON rp.room_id=r.id
           JOIN asset_references ar ON ar.target_type='room' AND ar.target_id=r.id
           WHERE r.is_archived=0 AND rp.player_id=? AND (? IS NULL OR r.id=?) AND r.scene_validated=1
             AND ar.asset_id=pa.id AND ar.owner_player_id=pa.owner_player_id
             AND pa.id IN (json_extract(r.scene_json,'$.backgroundAssetId'),
               json_extract(r.scene_json,'$.foregroundAssetId'),json_extract(r.scene_json,'$.mapAssetId'))
         )
         OR EXISTS (
           SELECT 1 FROM board_characters bc
           JOIN room_players rp ON rp.room_id=bc.room_id
           JOIN rooms r ON r.id=bc.room_id AND r.is_archived=0
           WHERE rp.player_id=? AND (? IS NULL OR bc.room_id=?) AND bc.is_removed=0
             AND bc.portrait_asset_id=pa.id
             AND (
               bc.creator_player_id=?
               OR (bc.library_visibility='everyone' AND bc.secret_presentation='name-and-portrait')
               OR (bc.library_visibility='creator' AND bc.secret_presentation='name-and-portrait')
             )
         )
         OR EXISTS (
           SELECT 1 FROM library_characters lc
           WHERE json_extract(lc.data_json,'$.portraitAssetId')=pa.id
             AND (lc.visibility='everyone' OR lc.spoiler_guard=1 OR lc.creator_player_id=?)
         )
       )`
    ).bind(assetId, auth.player.id, auth.player.id, scope, scope, auth.player.id, scope, scope, auth.player.id, auth.player.id)
      .first<{ object_key: string; filename: string; content_type: AssetType; size_bytes: number }>();
    if (!row) return fail(404, "ASSET_NOT_FOUND", "Image not found.");
    const object = await env.ASSETS.get(row.object_key);
    if (!object) return fail(404, "ASSET_NOT_FOUND", "Image data is missing.");
    const headers = new Headers();
    headers.set("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(row.filename ?? "image")}`);
    headers.set("Content-Type", row.content_type);
    headers.set("Content-Length", String(row.size_bytes));
    headers.set("Cache-Control", "private, no-store");
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(object.body, { headers });
  }

  const assetMatch = path.match(/^\/api\/assets\/([^/]+)$/);
  if (assetMatch && method === "DELETE") {
    const auth = await authenticate(request, env);
    if (!auth) return fail(401, "UNAUTHENTICATED", "Session expired.");
    if (auth.claims.role === "spectator") return fail(403, "FORBIDDEN", "Spectators cannot modify assets.");
    const assetId = decodeAssetId(assetMatch[1]);
    if (!assetId) return fail(400, "INVALID_INPUT", "Asset ID is invalid.");
    const row = await env.DB.prepare(
      "SELECT object_key FROM player_assets WHERE id=? AND owner_player_id=?"
    ).bind(assetId, auth.player.id).first<{ object_key: string }>();
    if (!row) return fail(404, "ASSET_NOT_FOUND", "Image not found.");
    const deleted = await env.DB.prepare(
      `DELETE FROM player_assets
       WHERE id=? AND owner_player_id=?
         AND NOT EXISTS (SELECT 1 FROM asset_references WHERE asset_id=?)
         AND NOT EXISTS (SELECT 1 FROM board_characters WHERE portrait_asset_id=?)
         AND NOT EXISTS (SELECT 1 FROM library_characters WHERE json_extract(data_json,'$.portraitAssetId')=?)
       RETURNING object_key`
    ).bind(assetId, auth.player.id, assetId, assetId, assetId).first<{ object_key: string }>();
    if (!deleted) {
      const stillExists = await env.DB.prepare("SELECT id FROM player_assets WHERE id=? AND owner_player_id=?")
        .bind(assetId, auth.player.id).first();
      if (!stillExists) return fail(404, "ASSET_NOT_FOUND", "Image not found.");
      return fail(409, "ASSET_IN_USE", "This image is still referenced and cannot be deleted.");
    }
    try { await env.ASSETS.delete(deleted.object_key); }
    catch (error) {
      console.error("[assets] R2 deletion failed after D1 metadata deletion", { assetId, objectKey: deleted.object_key, error });
      return fail(503, "ASSET_STORAGE_CLEANUP_PENDING", "Image metadata was deleted, but R2 cleanup failed. An operator must reconcile the orphaned object.");
    }
    return json({ id: assetId, deleted: true });
  }

  return null;
}
