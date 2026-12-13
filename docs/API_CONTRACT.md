# API contract (M0)

This contract is the UI/backend boundary. JSON uses camelCase and ISO-8601 UTC timestamps. All endpoints return `ApiResponse<T>` from `src/shared/models.ts`.

## Authentication and room
- `POST /api/invites/consume` — `{ token: string }` → `{ sessionToken: string; identity: SessionIdentity }`. Raw invite tokens are one-time exchange credentials and are never returned by read endpoints.
- `GET /api/session` → `SessionIdentity`
- `PATCH /api/me` — `{ displayName: string }` → `Player`
- `POST /api/rooms` — `{ name: string }` → `Room` (KP only)
- `GET /api/rooms/:roomId` → `Room`

## Invites (KP only)
- `POST /api/rooms/:roomId/invites` — `{ displayName: string; role: "player" }` → `{ invite: Invite; url: string }`. The URL is returned only at creation.
- `POST /api/invites/:inviteId/reissue` → `{ invite: Invite; url: string }`
- `POST /api/invites/:inviteId/revoke` → `Invite`

## Library and board
- `GET|POST /api/characters` → `LibraryCharacter[]` / `LibraryCharacter`
- `GET|PATCH|DELETE /api/characters/:id` → `LibraryCharacter`
- `POST /api/rooms/:roomId/board-characters` — `{ libraryCharacterId }` → `BoardCharacter`
- `POST /api/board-characters/:id/sync-preview` — `{ direction: "board-to-library" | "library-to-board" }` → `SyncPreview`
- `POST /api/board-characters/:id/sync` — `{ direction; categories: SyncCategory[]; expectedRevision: number }` → updated source/target records

## Realtime
WebSocket: `GET /api/rooms/:roomId/socket` (session required).
Client messages are discriminated JSON:
- `{ type: "room:subscribe" }`
- `{ type: "room:command"; commandId: string; expectedRevision: number; event: RoomEvent }`

Server messages:
- `{ type: "room:snapshot"; revision: number; state: RoomSnapshot }`
- `{ type: "room:event"; revision: number; commandId?: string; event: RoomEvent }`
- `{ type: "room:error"; code: string; message: string; commandId?: string }`
- `{ type: "room:presence"; playerIds: string[] }`

The Worker authenticates and authorizes before forwarding a socket upgrade to the room Durable Object. The DO serializes room mutations, rejects stale `expectedRevision` values with `REVISION_CONFLICT`, persists authoritative room state, and broadcasts accepted events. Clients must fetch a fresh snapshot after a revision conflict or reconnect.
