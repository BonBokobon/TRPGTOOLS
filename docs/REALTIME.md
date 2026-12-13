# Realtime protocol

Each room is routed to one SQLite-backed Durable Object by deterministic name (`idFromName(roomId)`). The Worker validates the signed session, room membership and invite version before creating a one-time socket ticket.

## Browser connection lifecycle
1. Call `POST /api/rooms/:roomId/socket-ticket` with `Authorization: Bearer <sessionToken>`.
2. Connect using the returned ticket: `GET /api/rooms/:roomId/socket?ticket=<short-lived-ticket>`.
3. The ticket expires after 30 seconds, is bound to room/player/role/invite version, and is consumed once. Never put a long-lived session token in a URL.
4. The server immediately sends a recipient-filtered `room:snapshot`.
5. Send `room:command` with a unique commandId and the last observed expectedRevision.
6. Accepted changes are serialized by the room Durable Object, persisted, and broadcast as recipient-filtered `room:event`.
7. On reconnect, the current persisted snapshot is sent again. A stale command receives `REVISION_CONFLICT` and a fresh snapshot.

## Initial event kinds
- `log:append` — sender identity is added by the server; a client-supplied `playerId` is rejected.
- `board-character:upsert` / `board-character:remove` — clients send a character reference; canonical sheet data, creator and visibility are resolved from D1.
- `room:patch` — KP only.
- `room-variable:upsert` / `room-variable:remove` — currently permitted to any room member pending the SPEC decision on edit authority.

## Privacy and validation
- Events are discriminated and runtime-validated; payloads are limited to 64 KiB.
- Creator-only library characters are resolved from D1. Their sheet snapshot is sent only to the creator. Other participants receive either a name/portrait-only presentation or an anonymous placeholder according to `secretPresentation`.
- Logs are filtered per recipient: `everyone`, `kp`, or `players` with `visibleToPlayerIds`.
- Invite revoke/reissue increments the invite version, invalidates outstanding tickets, and closes the player's active sockets in every room.
- The Worker allows CORS only from the configured `APP_ORIGIN`; WebSocket upgrades also validate the `Origin` header.

Spectators are read-only. The DO keeps the latest 5,000 log entries in its room snapshot; canonical log archival/search is a later D1-backed task. Command IDs are deduplicated for the latest 500 accepted commands.

The realtime snapshot is still transport state, not the canonical store for board-character changes or logs. Board-character data is read from D1 on upsert; persistence of board-side mutations and canonical log archival remain follow-up integration work.
