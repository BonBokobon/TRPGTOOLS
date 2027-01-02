# API contract (M0)

This contract is the UI/backend boundary. JSON uses camelCase and ISO-8601 UTC timestamps. All endpoints return `ApiResponse<T>`.

## Identity and room membership
Not implemented yet: `GET /api/rooms/:roomId`, `POST /api/rooms/:roomId/board-characters` and `sync-preview` / `sync`. Board characters are currently added through realtime commands.

- A `Player` is the durable identity and owns the character library across rooms.
- A personal `Invite` belongs to a Player only. It has no room foreign key.
- `room_players` independently records which players belong to which rooms and their room-specific role.

- `GET /api/rooms` returns visible rooms as `{id,name,role,kpName,updatedAt}[]` in descending update order. A personal session is scoped to one room.
- `POST /api/rooms` accepts `{name}` (trimmed, 1–40, same rules as display names). Google login is required. The creator becomes KP only here. At most ten active owned rooms. Errors include GOOGLE_REQUIRED and ROOM_LIMIT_REACHED.
- `POST /api/rooms/:roomId/enter` returns `{id,name,role}` or 404 ROOM_NOT_FOUND. Use `GET /api/session?roomId=…` for that room's identity and roomName, and pass the same query to other-rooms. A valid session with no access receives 403 on room resources.

## Authentication and invites
- Initial KP/room bootstrap is protected by a singleton D1 lock; concurrent first-time requests cannot create multiple initial rooms.
- Invite reissue/revoke is restricted to a KP managing an invitee who is a member of that KP's room. If the invitee is in several rooms, reissue returns `404 NOT_FOUND`, but revoke still works so that a leaked link can be closed.
- `POST /api/invites/consume` — `{ token: string; roomId?: string }` → `{ sessionToken; identity }`. Personal login selects the sole active membership, or returns null roomId and role when none is active.
- `GET /api/session` → `AccountIdentity`; `PATCH /api/me` — `{ displayName }` → `Player`.
- `PATCH /api/me` changes only the authenticated player's display name across all memberships. Trim whitespace, require 1–40 UTF-16 code units and reject embedded ASCII controls, DEL and Unicode line/paragraph separators with `400 INVALID_INPUT`. Ignore any supplied player ID. The server keeps the player ID, invite, room revisions and historical speaker names unchanged.
- After the write, each joined RoomHub refreshes its own participant list from D1 and sends `room:presence` with `participants`. Clients use their own player ID to refresh the session display name and speaker option. Tab access and selection remain keyed by ID. If delivery fails, the write stands and the next snapshot restores the current name.
- `GET /api/rooms/:roomId/invites` returns one row per invitation for current PL members of the authenticated KP's room. Each row contains only `id`, `displayName`, `createdAt`, `version` and `status` (active, revoked or expired). No token, token hash, URL or Google identity is returned. Send {roomId,expectedVersion} on rotation or revocation. A second room permanently retires personal links and their sessions.
- The board creates invitations without an expiry and shows the new URL only on issuance. New invitations create new players. To retain the same player, use reissue on the corresponding row. Google login remains available after reissue or revocation.
- `POST /api/rooms/:roomId/invites` accepts `{displayName,role:"player"}` for a new player.
- `POST /api/invites/:inviteId/reissue` rotates the token/version and clears expiry; `POST /api/invites/:inviteId/revoke` invalidates outstanding sessions for that invite.
- For reissue and revoke the board sends `{ expectedVersion: number, roomId?: string }`. A stale version returns `409 INVITE_CHANGED` without modifying the invite or closing connections. Legacy requests without a version still work.
- New and reissued invite URLs use `APP_ORIGIN/#invite=<token>&api=<encoded API origin>`. The API origin comes from the issuing request URL and includes any non-default port. Both values stay in the fragment. Read the token with `URLSearchParams` and POST only the token and optional room ID to the consume endpoint.
- The board, character library and image library use the API hint to prefill the login form. An unfamiliar origin opens the settings and shows a warning. Joining still requires an explicit action. Older links without the hint continue to use the existing login defaults.

## Library and board
- `LibraryCharacter.revision` is the monotonically increasing revision of the library source and is copied into `BoardCharacter.libraryRevision`.
- `GET /api/characters` → visible `LibraryCharacter[]`; `GET /api/characters/:id` → visible `LibraryCharacter`.
- Creator-only characters are omitted from another player's list and return `404 CHARACTER_NOT_FOUND` on individual retrieval.
- `GET|PATCH /api/characters/:id` returns the `LibraryCharacter` response contract. `DELETE /api/characters/:id` is not implemented yet (task 1-1).
- The 0-5 portrait-only PATCH takes `{ portraitAssetId: string | null }` (a non-empty string of at most 100 characters; other fields are currently ignored), checks character edit permission and requires a non-null asset ID to belong to the authenticated player. It increments `revision`. D1 triggers synchronize `asset_references`.
- PATCH errors: `400 INVALID_INPUT`, `401 UNAUTHENTICATED`, `404 CHARACTER_NOT_FOUND` (missing, or another player's creator-only character), `404 ASSET_NOT_FOUND` (not the player's asset), `409 CHARACTER_UPDATE_CONFLICT`, `409 ASSET_NOT_FOUND` (asset deleted during the update).
- `POST /api/characters` and full character CRUD are part of task 1-1; they are not implemented by the 0-5 portrait endpoint.
- `POST /api/rooms/:roomId/board-characters` — `{ libraryCharacterId }` → `BoardCharacter`.
- `POST /api/board-characters/:id/sync-preview` and `/sync` provide category-based manual synchronization.

## Logs and history
- Log visibility is `everyone`, `kp`, or `players`; `visibleToPlayerIds` is an array to support handouts addressed to multiple PLs.
- Participation history is stored in `participation_history` (player, room, optional scenario, joined/left timestamps).
- M0 excludes chat palettes, portrait expression variants, up to eight pinned status fields, scenes, and screen/marker panels. These remain post-M0 additions; do not overload LibraryCharacter or Room with speculative fields before their UI/API tasks are specified.

## Realtime
- D1 is canonical for room scene state, board characters, room variables, logs, and room revision. Durable Objects serialize accepted room commands and fan out events; their cached state is not the source of truth.
- Log sequence numbers, roomId, playerId, and createdAt are assigned or overwritten by the server. A non-null boardCharacterId must resolve to a board character in the same room and be visible to the sender.
- Browser WebSocket APIs cannot set arbitrary Authorization headers. The browser first calls `POST /api/rooms/:roomId/socket-ticket` with its Bearer session, then connects to `/api/rooms/:roomId/socket?ticket=...`. Tickets are short-lived, single-use, room/player/role-bound credentials. Long-lived session tokens must never be placed in URLs.
- Client command envelopes are validated against discriminated event schemas. The server attaches sender identity; clients cannot assert playerId.
- The server filters snapshots/events by recipient. Creator-only character data and private logs are never broadcast to unauthorized sockets.
- Invite revoke/reissue invalidates current sessions and causes active sockets to be closed after revalidation.

## Cross-origin requests
The Worker accepts browser API requests only from the configured `APP_ORIGIN`. It answers `OPTIONS` preflights and allows the `Authorization`, `Content-Type`, and `x-bootstrap-secret` headers. WebSocket handshakes additionally require an exact matching `Origin`.

Room-variable write authority is shared by all room participants, as decided in `SPEC.md`.

## Player image library (M0 0-5)
- Assets belong to a Player, not a room. The same asset ID can be reused across rooms and characters.
- `GET /api/assets` lists only the authenticated player's image metadata. Image libraries are strictly player-private: players cannot list, select, or assign another player's assets.
- `POST /api/assets` accepts multipart/form-data with one `image` file. Supported formats are PNG, JPEG, WebP and GIF; the Worker detects the actual signature.
- Browser inputs up to 25 MiB are accepted for processing. Strip private metadata from PNG, JPEG, WebP and GIF on every upload. Preserve orientation, ICC, transparency and animation. For inputs strictly above 3,000,000 bytes, compress the sanitized PNG (OxiPNG), JPEG (jpegtran -copy all) or GIF (Gifsicle -O3 --lossy=40). Never recompress WebP.
- Send the sanitized original if compression does not reduce its size. Stored and transmitted image files must be at most 10,000,000 bytes. The server neither strips metadata nor optimizes uploads.
- Browser-only failures are not API responses. METADATA_UNREADABLE stops before upload without offering a retry. OUTPUT_TOO_LARGE rejects oversized output. Terminate both browser workers on cancellation or timeout (120 seconds).
- The Worker independently validates file size, signature, dimensions, and per-player quota; client-side checks are not trusted. Initial quota target is 1 GB per player; changing it requires coordinated updates to the Worker limit and D1 quota trigger. Dimension policy: longest side <= 8192 px and total pixels <= 40 megapixels, checked by the browser before/after processing all four formats and independently by the Worker.
- Upload handling checks Content-Length before multipart parsing when present, and enforces a body/file limit even when the header is absent or invalid.
- `portrait_asset_id` / `portraitAssetId` on the character is the source of truth. `asset_references` is a server-maintained derived index, updated atomically with character changes; clients do not directly register references.
- Character-library image delivery follows library visibility: everyone-visible characters' portraits are available to all permitted viewers; creator-only characters' portraits are creator-only.
- Board delivery follows board visibility and `secretPresentation`: creator + `name-and-portrait` exposes only name and portrait to other room members; `anonymous` hides the portrait from others. `everyone` + `anonymous` means public in the library but anonymous on the board. Spectators receive the same image visibility as PLs.
- Image deletion checks both the derived reference index and canonical character portrait IDs. A concurrent reference/delete race returns a conflict, not a server error.
- R2/D1 partial failures are logged and covered by an operational orphan-reconciliation note. Character deletion must clean up derived asset references in the same transaction; implementation is required when character deletion is introduced.
- R2 keys are generated by the server and never accepted from clients.

## Room invitations (0025)

A room invitation grants PL membership to one Google identity. It never authenticates the holder as another player.

- KP-only GET/POST /api/rooms/:roomId/room-invites lists invitations or creates one with {displayName}. Creation returns 201 {id,url} without a version; a new invitation always starts at version 1. List entries include id, displayName, version, createdAt, status (active, revoked, claimed), and claimedBy ({id,displayName} or null).
- POST to the same path with /:id/reissue or /:id/revoke and {expectedVersion}. Rotation returns the new URL. Stale versions or claimed invitations return 409 INVITE_CHANGED or INVITE_CLAIMED.
- POST /api/rooms/join with {token} after Google login. Returns {id,name,role}. Existing members keep their role without consuming an invitation. A missing or unusable invitation returns 404 INVITE_INVALID. Keep the login.

## Leaving, returning and deleting (0026)

- A valid Google or personal session without active membership has null roomId and role. The library and player profile remain available. Never infer room permissions from player.isKp.
- POST /api/rooms/:roomId/leave returns {left:true}. KP receives 409 KP_CANNOT_LEAVE. Membership and socket access stop. Retain notes, placements, tabs, participant order and history.
- GET /api/rooms includes former rooms using leftAt as updatedAt. POST enter restores only a voluntary departure under the previous role. Joining by a recognized room link also restores this membership without claiming the link. Opening a board URL or reading the session never restores it.
- Only the KP sees removable:true on hidden pieces of absent creators in a fresh snapshot. Server checks again on removal. A room close or departure closes sockets with 4003. Return to the directory and retain account login.
- DELETE /api/rooms/:roomId requires that room's KP via Google. Returns {deleteAfter}. GET /api/rooms/deleted lists {id,name,deleteAfter} for that KP. POST /api/rooms/:roomId/restore returns {id,name,role} before the 30-day deadline, 404 ROOM_NOT_FOUND for unavailable rooms or 409 ROOM_LIMIT_REACHED at capacity. Listing deleted rooms and restoration also require Google.
- Archived rooms are inaccessible even before purge. Expired rooms cannot be restored. Permanent cleanup retains account data and player-owned assets.
