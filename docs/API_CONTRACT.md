# API contract (M0)

This contract is the UI/backend boundary. JSON uses camelCase and ISO-8601 UTC timestamps. All endpoints return `ApiResponse<T>`.

## Identity and room membership
- A `Player` is the durable identity and owns the character library across rooms.
- An `Invite` belongs to a Player only. It has no room foreign key.
- `room_players` independently records which players belong to which rooms and their room-specific role.
- `GET /api/rooms` lists rooms available to the authenticated player; `POST /api/rooms` creates a room (KP only).
- `GET /api/rooms/:roomId` requires membership in that room.

## Authentication and invites
- Initial KP/room bootstrap is protected by a singleton D1 lock; concurrent first-time requests cannot create multiple initial rooms.
- Invite reissue/revoke is restricted to a KP managing an invitee who is a member of that KP's room.
- `POST /api/invites/consume` — `{ token: string; roomId?: string }` → `{ sessionToken; identity }`. If roomId is omitted, the server may select the sole membership; when multiple memberships exist the client must select a room.
- `GET /api/session` → `SessionIdentity`; `PATCH /api/me` — `{ displayName }` → `Player`.
- `POST /api/rooms/:roomId/invites` — `{ displayName?: string; playerId?: string; role: "player" }` creates a new Player when playerId is omitted, or issues another invite to an existing Player when playerId is supplied. The room membership is inserted independently in `room_players`.
- `POST /api/invites/:inviteId/reissue` rotates the token/version and clears expiry; `POST /api/invites/:inviteId/revoke` invalidates outstanding sessions for that invite.
- Invite URLs carry the token in the URL fragment (`#invite=...`), not the query string. The browser reads the fragment and POSTs the token to the consume endpoint; fragments are not sent in HTTP requests or referrer headers.

## Library and board
- `LibraryCharacter.revision` is the monotonically increasing revision of the library source and is copied into `BoardCharacter.libraryRevision`.
- `GET|POST /api/characters` → `LibraryCharacter[]` / `LibraryCharacter`; `GET|PATCH|DELETE /api/characters/:id` → `LibraryCharacter`.
- `visibility` is `everyone` or `creator`. Board presentation of creator-only characters must be filtered per recipient; see realtime contract.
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
