# Realtime protocol

Each room is routed to one SQLite-backed Durable Object by deterministic name (`idFromName(roomId)`). The Worker validates the signed session and room membership before passing the upgrade request and trusted identity headers to the object.

## Connection lifecycle
1. Connect to `GET /api/rooms/:roomId/socket` with `Authorization: Bearer <sessionToken>`.
2. The server immediately sends `room:snapshot`.
3. Send `room:command` with a unique commandId and the last observed expectedRevision.
4. Accepted changes are serialized by the room Durable Object, persisted, and broadcast as `room:event`.
5. On reconnect, the current persisted snapshot is sent again. A stale command receives `REVISION_CONFLICT` and a fresh snapshot.

## Initial event kinds
- `log:append`
- `board-character:upsert` / `board-character:remove`
- `room:patch` (KP only)
- `room-variable:upsert` / `room-variable:remove` (KP only)

Spectators are read-only. Payloads are limited to 64 KiB. The DO keeps the latest 5,000 log entries in its room snapshot; canonical log archival/search is a later D1-backed task. Command IDs are deduplicated for the latest 500 accepted commands.

The room snapshot is currently the realtime transport state, not a substitute for the normalized D1 records. UI/backend integration must map accepted events to the corresponding domain API writes before relying on long-term canonical character/log storage.
