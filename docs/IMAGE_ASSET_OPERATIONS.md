# Image asset operations and reconciliation

## Limits

- Maximum stored file size: 10,000,000 bytes.
- Supported formats: PNG, JPEG, WebP, GIF.
- Maximum dimension: 8192 px on either side and 40,000,000 total pixels.
- Initial per-player quota: 1,000,000,000 bytes (1 GB).
- Oversized PNG optimization runs in the browser. The Worker never runs OxiPNG.

## Failure handling

The Worker writes the R2 object before inserting D1 metadata. If the D1 insert fails, it attempts to delete the R2 object. If that cleanup also fails, the Worker logs `[assets] orphan R2 object after D1 insert failure` with the object key.

When an asset is deleted, D1 metadata is removed first and the R2 object is deleted second. If R2 deletion fails, the API returns `503 ASSET_STORAGE_CLEANUP_PENDING` and logs `[assets] R2 deletion failed after D1 metadata deletion` with the asset ID and object key.

Do not automatically retry an upload after an ambiguous response without first checking the player's library; a successful R2 write may have been followed by a failed D1 write or cleanup.

## Manual reconciliation

1. In Cloudflare Dashboard, open the `trpgtools-assets` R2 bucket and inspect the `players/<player-id>/assets/` prefix for the object key recorded in the Worker log.
2. Query D1 for the matching metadata row:

   ```sql
   SELECT id, owner_player_id, object_key, size_bytes, created_at
   FROM player_assets
   WHERE object_key = ?;
   ```

3. If the R2 object exists but no D1 row exists, it is an orphan from a failed metadata insert. Confirm the log and object metadata, then delete only that exact object in the R2 dashboard.
4. If the D1 row exists but the R2 object is missing, the library entry is broken. Confirm with the owner before removing the D1 row; preserve any canonical portrait assignment until it is repaired or cleared.
5. For a reference-index consistency check, compare canonical portrait IDs with `asset_references`:

   ```sql
   SELECT 'board_character' AS target_type, bc.id AS target_id, bc.portrait_asset_id AS asset_id
   FROM board_characters bc
   LEFT JOIN asset_references ar
     ON ar.target_type = 'board_character' AND ar.target_id = bc.id
     AND ar.asset_id = bc.portrait_asset_id
   WHERE bc.is_removed = 0 AND bc.portrait_asset_id IS NOT NULL AND ar.asset_id IS NULL
   UNION ALL
   SELECT 'library_character', lc.id, json_extract(lc.data_json, '$.portraitAssetId')
   FROM library_characters lc
   LEFT JOIN asset_references ar
     ON ar.target_type = 'library_character' AND ar.target_id = lc.id
     AND ar.asset_id = json_extract(lc.data_json, '$.portraitAssetId')
   WHERE json_extract(lc.data_json, '$.portraitAssetId') IS NOT NULL AND ar.asset_id IS NULL;
   ```

6. Record the asset ID, owner, object key, cause, and corrective action in the operational log.

## Deployment boundary

This document describes manual operations only. It does not authorize creating the R2 bucket, applying remote D1 migrations, or deploying the Worker. Those actions require separate approval.
