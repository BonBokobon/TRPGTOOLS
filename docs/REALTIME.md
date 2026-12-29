# Realtime protocol

Each room is routed to one SQLite-backed Durable Object by deterministic name (`idFromName(roomId)`). The Worker validates the signed session, room membership and invite version before creating a one-time socket ticket.

## Browser connection lifecycle
1. Call `POST /api/rooms/:roomId/socket-ticket` with `Authorization: Bearer <sessionToken>`.
2. Connect using the returned ticket: `GET /api/rooms/:roomId/socket?ticket=<short-lived-ticket>`.
3. The ticket expires after 30 seconds, is bound to room/player/role/invite version, and is consumed once. Never put a long-lived session token in a URL.
4. The server immediately sends a recipient-filtered `room:snapshot`.
5. Send `room:command` with a unique commandId and the last observed expectedRevision.
6. Accepted changes are serialized by the room Durable Object, committed to canonical D1 tables, then broadcast as recipient-filtered `room:event`.
7. On reconnect, the snapshot is rebuilt from D1 and sent again. A stale command receives `REVISION_CONFLICT` and a fresh snapshot.

## Initial event kinds
- `log:append` — sender identity, roomId, sequence, and createdAt are server-owned. The server validates that a non-null boardCharacterId belongs to this room and is visible to the sender.
- `board-character:upsert` / `board-character:remove` — clients send a character reference; canonical sheet data, creator and visibility are resolved from D1.
- `board-character:set-palette` — replace the full board-only command list using `expectedBoardRevision` and `text`. See [M2 §17](API_CONTRACT_M2.md) for access, line errors and resync.
- `room:patch` — KP only.
- `room-variable:upsert` / `room-variable:remove` — KP only. Players and spectators receive the definitions but cannot modify them.

## Room variables (M3 3-3)

The main chat translates `/ var` into `room-variable:upsert` with `variable: { id, name, expression }` or `room-variable:remove` with `variableId`. Neither accepts a private tab destination. Keep the revision seen at confirmation and request a new decision after a conflict. A matching definition is a no-op.

The KP variable manager can also send `room-variable:remove-many` with `variableIds`, an array of 1 to 50 distinct IDs. The server checks the current KP membership and expected room revision, then verifies that every ID belongs to the current room. If any ID is missing, the server returns `ROOM_VARIABLE_NOT_FOUND` without deleting any rows. A successful batch emits one event with the same IDs, one main-chat log and one revision increment. The client excludes variables being removed from the dependency warning.

The KP sends `room-variable:reorder` with `variableIds` in the desired order. The list must contain every variable in the current room exactly once. The server broadcasts that order to all participants and persists it in `room_variables.sort_order` (migration 0020). Snapshots and upserts expose `sortOrder`. Additions go last. Reordering advances the room revision only if the order changes, without a chat log or a change to the definitions’ timestamps.

Each definition change and its main-chat system log are saved in one D1 batch with a single revision increment. The variable event includes the server-generated `systemLog` with local sequence placeholder 0. Snapshots include the persisted message in the ordinary log stream. Only the definition is displayed, never resolved character values.

The existing wire limits are 100 UTF-16 units for the name and 1,000 for the expression. See [dice rules §3](DICE_PROCESSING_SPEC.md) for the 30-grapheme label limit, 50 definitions per room and two-level reference limit. Validation errors use `VARIABLE_LABEL`, `VARIABLE_NAME_CONFLICT`, `VARIABLE_LIMIT`, `VARIABLE_VALUE`, `VARIABLE_CYCLE`, `VARIABLE_DEPTH` or `ROOM_VARIABLE_NOT_FOUND`.

## Privacy and validation
- Events are discriminated and runtime-validated; payloads are limited to 64 KiB.
- Creator-only library characters are resolved from D1. Their sheet snapshot is sent only to the creator. Other participants receive either a name/portrait-only presentation or an anonymous placeholder according to `secretPresentation`.
- Logs are filtered per recipient: `everyone`, `kp`, or `players` with `visibleToPlayerIds`.
- Invite revoke/reissue increments the invite version, invalidates outstanding tickets, and closes the player's active sockets in every room.
- The Worker allows CORS only from the configured `APP_ORIGIN`; WebSocket upgrades also validate the `Origin` header.

Spectators are read-only except for `board-character:set-palette` on a live board character they created in the Library. This does not grant permission to speak, roll dice or change board values. D1 is canonical for room scene state (`rooms.scene_json`), board characters, room variables, logs, and room revision. The DO serializes mutations and broadcasts events; it keeps only recent command IDs as deduplication metadata. Snapshots include the latest 5,000 logs, while the complete log history remains in D1. Removed board characters are retained as tombstones (`is_removed=1`) so historical log foreign keys remain valid; they are omitted from active board snapshots and can be reactivated if the same library character is brought back.

## Speaker name (#114)

Use optional `log:append.log.speakerName` or `dice:roll.speakerName` only with `boardCharacterId: null`. Trim the string. An omitted or blank value uses the player's current display name. Reject non-strings, more than 40 UTF-16 units or invalid characters under `playerName()` with `INVALID_INPUT` before writing or rolling. Names need not be unique. A typed name changes only the displayed label, never the authenticated actor, permissions or anonymity.

With a character, ignore this field completely and use the existing character name or anonymous label. Render only the stored `speakerDisplayName` across live events, snapshots, history and publication. The raw input field is never echoed.
