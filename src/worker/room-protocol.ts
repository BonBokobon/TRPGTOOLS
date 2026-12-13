export type RoomEvent =
  | { kind: "log:append"; log: Record<string, unknown> }
  | { kind: "board-character:upsert"; character: Record<string, unknown> }
  | { kind: "board-character:remove"; boardCharacterId: string }
  | { kind: "room:patch"; patch: Record<string, unknown> }
  | { kind: "room-variable:upsert"; variable: Record<string, unknown> }
  | { kind: "room-variable:remove"; variableId: string };

export interface RoomSnapshot {
  roomId: string;
  revision: number;
  scene: Record<string, unknown>;
  boardCharacters: Record<string, Record<string, unknown>>;
  variables: Record<string, Record<string, unknown>>;
  logs: Record<string, unknown>[];
}
export interface StoredRoomState extends RoomSnapshot {
  recentCommandIds: string[];
}
export interface ClientCommand {
  type: "room:command";
  commandId: string;
  expectedRevision: number;
  event: RoomEvent;
}
export const MAX_MESSAGE_BYTES = 64 * 1024;
const forbiddenKeys = new Set(["__proto__", "prototype", "constructor"]);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function safeRecord(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && Object.keys(value).every(k => !forbiddenKeys.has(k));
}
export function parseCommand(raw: string): ClientCommand | null {
  if (new TextEncoder().encode(raw).byteLength > MAX_MESSAGE_BYTES) return null;
  try {
    const value = JSON.parse(raw) as any;
    if (value?.type !== "room:command" || typeof value.commandId !== "string" ||
        value.commandId.length < 1 || value.commandId.length > 100 ||
        !Number.isSafeInteger(value.expectedRevision) || value.expectedRevision < 0 ||
        !isRecord(value.event) || typeof value.event.kind !== "string") return null;
    const e = value.event;
    switch (e.kind) {
      case "log:append": if (!safeRecord(e.log)) return null; break;
      case "board-character:upsert": if (!safeRecord(e.character) || typeof e.character.id !== "string") return null; break;
      case "board-character:remove": if (typeof e.boardCharacterId !== "string") return null; break;
      case "room:patch": if (!safeRecord(e.patch)) return null; break;
      case "room-variable:upsert": if (!safeRecord(e.variable) || typeof e.variable.id !== "string") return null; break;
      case "room-variable:remove": if (typeof e.variableId !== "string") return null; break;
      default: return null;
    }
    return value as ClientCommand;
  } catch { return null; }
}
export function initialRoomState(roomId: string): StoredRoomState {
  return { roomId, revision: 0, scene: {}, boardCharacters: {}, variables: {}, logs: [], recentCommandIds: [] };
}
export function applyEvent(state: StoredRoomState, event: RoomEvent): StoredRoomState {
  const next: StoredRoomState = { ...state, scene: { ...state.scene }, boardCharacters: { ...state.boardCharacters }, variables: { ...state.variables }, logs: [...state.logs], recentCommandIds: [...state.recentCommandIds] };
  switch (event.kind) {
    case "log:append":
      next.logs.push(event.log);
      if (next.logs.length > 5000) next.logs.splice(0, next.logs.length - 5000);
      break;
    case "board-character:upsert":
      next.boardCharacters[String(event.character.id)] = event.character;
      break;
    case "board-character:remove":
      delete next.boardCharacters[event.boardCharacterId];
      break;
    case "room:patch":
      Object.assign(next.scene, event.patch);
      break;
    case "room-variable:upsert":
      next.variables[String(event.variable.id)] = event.variable;
      break;
    case "room-variable:remove":
      delete next.variables[event.variableId];
      break;
  }
  next.revision += 1;
  return next;
}
export function snapshotOf(state: StoredRoomState): RoomSnapshot {
  const { recentCommandIds: _ignored, ...snapshot } = state;
  return snapshot;
}
