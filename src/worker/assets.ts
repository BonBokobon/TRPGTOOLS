import { authenticate, type Env } from "./auth";

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

type AssetType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

const json = <T>(data: T, status = 200) =>
  Response.json({ ok: true, data }, { status });
const fail = (status: number, code: string, message: string) =>
  Response.json({ ok: false, error: { code, message } }, { status });

function detectType(bytes: Uint8Array): AssetType | null {
  if (bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 12 &&
      String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
      String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP") return "image/webp";
  if (bytes.length >= 6) {
    const signature = String.fromCharCode(...bytes.subarray(0, 6));
    if (signature === "GIF87a" || signature === "GIF89a") return "image/gif";
  }
  return null;
}

function safeFilename(value: string): string {
  const name = value.split(/[\\/]/).pop()?.replace(/[\u0000-\u001f]/g, "").trim() ?? "";
  return (name || "image").slice(0, 180);
}

async function authorised(request: Request, env: Env) {
  const auth = await authenticate(request, env);
  return auth;
}

export async function handleAssets(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  if (path === "/api/assets" && method === "GET") {
    const auth = await authorised(request, env);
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
    const auth = await authorised(request, env);
    if (!auth) return fail(401, "UNAUTHENTICATED", "Session expired.");
    const declaredLength = Number(request.headers.get("content-length") ?? 0);
    if (declaredLength > MAX_UPLOAD_BYTES + 1024 * 1024) {
      return fail(413, "UPLOAD_TOO_LARGE", "Upload exceeds the 25 MB processing limit.");
    }
    if (!request.headers.get("content-type")?.toLowerCase().startsWith("multipart/form-data")) {
      return fail(415, "UNSUPPORTED_MEDIA_TYPE", "Use multipart/form-data with an image field.");
    }
    const form = await request.formData().catch(() => null);
    const file = form?.get("image");
    if (!(file instanceof File)) return fail(400, "IMAGE_REQUIRED", "An image file is required.");
    if (file.size === 0) return fail(400, "EMPTY_FILE", "The image file is empty.");
    if (file.size > MAX_UPLOAD_BYTES) {
      return fail(413, "UPLOAD_TOO_LARGE", "Upload exceeds the 25 MB processing limit.");
    }

    const original = new Uint8Array(await file.arrayBuffer());
    let bytes = original;
    let contentType = detectType(original);
    if (!contentType) return fail(415, "UNSUPPORTED_IMAGE", "Only PNG, JPEG, WebP and GIF images are supported.");
    let optimized = false;

    if (original.byteLength > MAX_BYTES) {
      if (contentType !== "image/png") {
        return fail(413, "IMAGE_TOO_LARGE", "The image exceeds 10 MB. Only PNG images can be optimized with OxiPNG.");
      }
      try {
        const { optimizePng } = await import("./oxipng");
        bytes = await optimizePng(original);
        optimized = bytes.byteLength < original.byteLength;
      } catch (error) {
        console.error("[assets] OxiPNG optimization failed", error);
        return fail(422, "PNG_OPTIMIZATION_FAILED", "PNG optimization failed. The image was not uploaded.");
      }
      if (bytes.byteLength > MAX_BYTES) {
        return fail(413, "IMAGE_TOO_LARGE", "The image still exceeds 10 MB after OxiPNG optimization.");
      }
    }

    const id = crypto.randomUUID();
    const key = `players/${auth.player.id}/assets/${id}`;
    const createdAt = new Date().toISOString();
    const filename = safeFilename(file.name);
    await env.ASSETS.put(key, bytes, {
      httpMetadata: { contentType },
      customMetadata: { ownerPlayerId: auth.player.id, assetId: id },
    });
    try {
      await env.DB.prepare(
        "INSERT INTO player_assets(id, owner_player_id, object_key, filename, content_type, size_bytes, original_size_bytes, optimized, created_at) VALUES(?,?,?,?,?,?,?,?,?)"
      ).bind(id, auth.player.id, key, filename, contentType, bytes.byteLength, original.byteLength, optimized ? 1 : 0, createdAt).run();
    } catch (error) {
      await env.ASSETS.delete(key);
      throw error;
    }
    return json({
      id, filename, contentType, sizeBytes: bytes.byteLength,
      originalSizeBytes: original.byteLength, optimized, createdAt,
    }, 201);
  }

  const contentMatch = path.match(/^\/api\/assets\/([^/]+)\/content$/);
  if (contentMatch && method === "GET") {
    const auth = await authorised(request, env);
    if (!auth) return fail(401, "UNAUTHENTICATED", "Session expired.");
    const row = await env.DB.prepare(
      "SELECT pa.object_key, pa.filename, pa.content_type, pa.size_bytes FROM player_assets pa WHERE pa.id=? AND (pa.owner_player_id=? OR EXISTS (SELECT 1 FROM asset_references ar JOIN board_characters bc ON ar.target_type='board_character' AND ar.target_id=bc.id JOIN room_players rp ON rp.room_id=bc.room_id WHERE ar.asset_id=pa.id AND bc.room_id=? AND rp.player_id=? AND (bc.library_visibility='everyone' OR bc.creator_player_id=?)))"
    ).bind(contentMatch[1], auth.player.id, auth.claims.roomId, auth.player.id, auth.player.id).first<{ object_key: string; filename: string; content_type: AssetType; size_bytes: number }>();
    if (!row) return fail(404, "ASSET_NOT_FOUND", "Image not found.");
    const object = await env.ASSETS.get(row.object_key);
    if (!object) return fail(404, "ASSET_NOT_FOUND", "Image data is missing.");
    const headers = new Headers();
    headers.set("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(row.filename ?? "image")}`);
    headers.set("Content-Type", row.content_type);
    headers.set("Content-Length", String(row.size_bytes));
    headers.set("Cache-Control", "private, max-age=3600");
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(object.body, { headers });
  }

  const referenceMatch = path.match(/^\/api\/assets\/([^/]+)\/references$/);
  if (referenceMatch && (method === "POST" || method === "DELETE")) {
    const auth = await authorised(request, env);
    if (!auth) return fail(401, "UNAUTHENTICATED", "Session expired.");
    const assetId = referenceMatch[1];
    const body = await request.json().catch(() => null) as { targetType?: string; targetId?: string } | null;
    if (!body?.targetId || !["library_character", "board_character"].includes(body.targetType ?? "")) {
      return fail(400, "INVALID_REFERENCE", "targetType and targetId are required.");
    }
    const asset = await env.DB.prepare(
      "SELECT id FROM player_assets WHERE id=? AND owner_player_id=?"
    ).bind(assetId, auth.player.id).first();
    if (!asset) return fail(404, "ASSET_NOT_FOUND", "Image not found.");

    let targetExists: unknown = null;
    if (body.targetType === "library_character") {
      targetExists = await env.DB.prepare(
        "SELECT id FROM library_characters WHERE id=? AND owner_player_id=?"
      ).bind(body.targetId, auth.player.id).first();
    } else {
      targetExists = await env.DB.prepare(
        "SELECT bc.id FROM board_characters bc JOIN library_characters lc ON lc.id=bc.library_character_id JOIN room_players rp ON rp.room_id=bc.room_id WHERE bc.id=? AND lc.owner_player_id=? AND rp.player_id=? AND bc.room_id=?"
      ).bind(body.targetId, auth.player.id, auth.player.id, auth.claims.roomId).first();
    }
    if (!targetExists) return fail(404, "REFERENCE_TARGET_NOT_FOUND", "The target does not exist or is not accessible.");

    if (method === "POST") {
      await env.DB.prepare(
        "INSERT OR IGNORE INTO asset_references(asset_id, owner_player_id, target_type, target_id, created_at) VALUES(?,?,?,?,?)"
      ).bind(assetId, auth.player.id, body.targetType, body.targetId, new Date().toISOString()).run();
      return json({ assetId, targetType: body.targetType, targetId: body.targetId });
    }
    await env.DB.prepare(
      "DELETE FROM asset_references WHERE asset_id=? AND owner_player_id=? AND target_type=? AND target_id=?"
    ).bind(assetId, auth.player.id, body.targetType, body.targetId).run();
    return json({ assetId, targetType: body.targetType, targetId: body.targetId });
  }

  const assetMatch = path.match(/^\/api\/assets\/([^/]+)$/);
  if (assetMatch && method === "DELETE") {
    const auth = await authorised(request, env);
    if (!auth) return fail(401, "UNAUTHENTICATED", "Session expired.");
    const assetId = assetMatch[1];
    const row = await env.DB.prepare(
      "SELECT object_key FROM player_assets WHERE id=? AND owner_player_id=?"
    ).bind(assetId, auth.player.id).first<{ object_key: string }>();
    if (!row) return fail(404, "ASSET_NOT_FOUND", "Image not found.");
    const deleted = await env.DB.prepare(
      "DELETE FROM player_assets WHERE id=? AND owner_player_id=? AND NOT EXISTS (SELECT 1 FROM asset_references WHERE asset_id=?) RETURNING object_key"
    ).bind(assetId, auth.player.id, assetId).first<{ object_key: string }>();
    if (!deleted) {
      const stillExists = await env.DB.prepare("SELECT id FROM player_assets WHERE id=? AND owner_player_id=?")
        .bind(assetId, auth.player.id).first();
      if (!stillExists) return fail(404, "ASSET_NOT_FOUND", "Image not found.");
      return fail(409, "ASSET_IN_USE", "This image is still referenced and cannot be deleted.");
    }
    await env.ASSETS.delete(deleted.object_key);
    return json({ id: assetId, deleted: true });
  }

  return null;
}
