# Claude handoff: image library picker integration

## Scope

Implement only the player-facing image-library selection/upload UI. The Worker and shared optimization logic are in PR #13. Do not modify backend files owned by the GPT task unless coordinated first.

## Shared browser optimizer

Import:

```ts
import { optimizePngForUpload } from "../shared/image-optimizer";
```

Before sending an image to `POST /api/assets`, pass the selected File through the helper:

```ts
const optimizedFile = await optimizePngForUpload(file, (state) => {
  // Reflect "optimizing", "complete", or "failed" in the UI.
});
```

- The helper returns the original file when it is already within 10,000,000 bytes.
- Oversized PNG files are optimized with OxiPNG in the browser.
- Non-PNG files above 10 MB are rejected with a user-readable error.
- PNGs above the 25 MiB optimization input limit are rejected with a resize instruction.
- Dimensions are checked before and after optimization: maximum edge 8192 px and 40 megapixels total.
- Optimization has a 120-second timeout by default.
- If optimization fails, times out, or the output remains above 10 MB, do not send the file. Show the error and offer a resize/retry path.

Then upload only the returned File using `multipart/form-data` field name `image`. Do not manually set the multipart Content-Type header; the browser must supply its boundary.

## API contract

- `GET /api/assets`: list the authenticated player's image metadata.
- `POST /api/assets`: upload one optimized image.
- `GET /api/assets/:id/content`: retrieve an image when the viewer has access.
- `DELETE /api/assets/:id`: delete an unreferenced image. A referenced image returns `409 ASSET_IN_USE`.
- Do not call a client-facing `/references` endpoint. It has been removed from the contract.
- The character's `portraitAssetId` is canonical. Server-side D1 triggers maintain `asset_references` automatically when character data or board portrait IDs change.
- Never treat asset ownership as transferred when another player's image is assigned to a character.

## UI states to expose

1. Selecting a file.
2. Optimizing (show a clear busy state; avoid implying a percentage because the optimizer does not report percent completion).
3. Ready to upload.
4. Optimization failed or timed out, with a resize/retry instruction.
5. Uploading.
6. Upload rejected by the Worker (size, dimensions, quota, or format), with the returned message shown clearly.

## Build integration caveat

The current `build:pages` script copies static `index.html` and `qa.html`; it does not bundle TypeScript or npm dependencies. The shared helper imports the OxiPNG WASM package, so it must be included through the application's bundler/build step. Do not try to load the TypeScript file directly as a browser script. Coordinate any build-tool or Pages-output changes before modifying the current smoke-test build.

## Acceptance

- An oversized PNG is optimized before the network request.
- A non-PNG over 10 MB is rejected before the network request.
- The UI visibly reports optimization in progress and failure/timeout.
- A still-oversized optimized PNG is not uploaded.
- The server remains authoritative and rejects oversized or invalid files.
- The image picker can list, select, preview, and reuse a player's assets across rooms.
- No UI code bypasses canonical `portraitAssetId` updates or tries to write `asset_references` directly.
