/** Domain contracts shared by the Worker and browser UI. All timestamps are ISO-8601 UTC strings. */
export type Id = string;
export type ISODateTime = string;
export type PlayerRole = "kp" | "pl";
export type CharacterStatus = "alive" | "dead" | "retired" | "missing";
export type Visibility = "room" | "creator";
export type RoomRole = "kp" | "player" | "spectator";

export interface Player {
  id: Id;
  displayName: string;
  isKp: boolean;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export interface Invite {
  id: Id;
  roomId: Id;
  playerId: Id;
  tokenHash: string; // SHA-256 hex digest only; raw token is never persisted.
  version: number; // Increment to revoke all previously issued links for this invite.
  revokedAt: ISODateTime | null;
  expiresAt: ISODateTime | null;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export interface Skill {
  id: Id;
  name: string;
  baseValue: number;
  occupationPoints: number;
  interestPoints: number;
  growthPoints: number;
  growthChecked: boolean;
  currentValue: number; // Derived: base + occupation + interest + growth.
}

export interface InventoryItem { id: Id; name: string; quantity: number; memo: string; }
export interface Weapon {
  id: Id; name: string; skill: string; damage: string; range: string;
  ammunition: string; malfunctionNumber: string; memo: string;
}
export interface ResourceValue { current: number; max: number; }
export interface CoC6Abilities {
  str: number | null; con: number | null; pow: number | null; dex: number | null;
  app: number | null; siz: number | null; int: number | null; edu: number | null;
}
export interface CoC6Derived {
  hp: ResourceValue; mp: ResourceValue; san: ResourceValue;
  idea: number | null; luck: number | null; knowledge: number | null;
  damageBonus: string;
}
export interface LibraryCharacterData {
  occupation: string;
  age: number | null;
  gender: string;
  abilities: CoC6Abilities;
  derived: CoC6Derived;
  skills: Skill[];
  inventory: InventoryItem[];
  weapons: Weapon[];
  assets: string;
  income: string;
  appearance: string;
  familyAndFriends: string;
  backstory: string;
  spells: string;
  mythosKnowledge: string;
  scars: string;
  insanityRecords: string;
  memo: string;
  portraitAssetId: Id | null;
}
export interface LibraryCharacter {
  id: Id;
  ownerPlayerId: Id;
  creatorPlayerId: Id;
  name: string;
  status: CharacterStatus;
  tags: string[];
  visibility: Visibility;
  data: LibraryCharacterData;
  isDraft: boolean;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
  lastUsedAt: ISODateTime | null;
}

export type SyncCategory = "currentValues" | "skills" | "inventory" | "status";
export interface BoardCharacter {
  id: Id;
  roomId: Id;
  libraryCharacterId: Id;
  /** Snapshot copied from the library; only sync categories are writable back. */
  snapshot: Pick<LibraryCharacterData, "derived" | "skills" | "inventory"> & { status: CharacterStatus };
  portraitAssetId: Id | null;
  displayNameOverride: string | null;
  /** Per-character secret presentation. */
  secretPresentation: "name-and-portrait" | "anonymous";
  libraryRevision: number;
  boardRevision: number;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export interface Room {
  id: Id;
  name: string;
  createdByPlayerId: Id;
  isArchived: boolean;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
  revision: number;
}
export interface RoomPlayer {
  roomId: Id; playerId: Id; role: RoomRole; joinedAt: ISODateTime;
}
export interface RoomVariable {
  id: Id; roomId: Id; name: string; expression: string;
  updatedByPlayerId: Id; updatedAt: ISODateTime;
}
export interface Log {
  id: Id; roomId: Id; sequence: number; type: "chat" | "dice" | "status" | "system";
  playerId: Id | null; boardCharacterId: Id | null; content: string;
  visibility: "room" | "kp" | "player"; visibleToPlayerId: Id | null;
  payload: Record<string, unknown>; createdAt: ISODateTime;
}
export interface History {
  id: Id; entityType: "libraryCharacter" | "boardCharacter" | "player" | "room";
  entityId: Id; actorPlayerId: Id; action: "create" | "update" | "delete" | "transfer" | "sync";
  /** JSON-compatible before/after snapshots; secrets/tokens must never be included. */
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  createdAt: ISODateTime;
}

/** Stable frontend-facing API envelope. */
export interface ApiError { code: string; message: string; }
export type ApiResponse<T> = { ok: true; data: T } | { ok: false; error: ApiError };
export interface SessionIdentity { player: Player; roomId: Id; role: RoomRole; }
export interface SyncPreview {
  sourceRevision: number; targetRevision: number;
  categories: Record<SyncCategory, { changed: boolean; before: unknown; after: unknown }>;
}
