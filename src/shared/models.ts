import type { PaletteEntry } from "./board-palette";
/** Domain contracts shared by the Worker and browser UI. All timestamps are ISO-8601 UTC strings. */
export type Id = string;
export type ISODateTime = string;
export type PlayerRole = "kp" | "pl";
export type CharacterStatus = "alive" | "dead" | "retired" | "missing";
export type Visibility = "everyone" | "spoiler" | "creator";
export type RoomRole = "kp" | "player" | "spectator";

export interface Player {
  id: Id; displayName: string; isKp: boolean; createdAt: ISODateTime; updatedAt: ISODateTime;
}
export interface Invite {
  id: Id; playerId: Id; tokenHash: string;
  version: number; revokedAt: ISODateTime | null; expiresAt: ISODateTime | null;
  createdAt: ISODateTime; updatedAt: ISODateTime;
}
export interface RoomInvite {
  id: Id; displayName: string; version: number; createdAt: ISODateTime;
  status: "active" | "expired" | "revoked";
}
export type AbilityKey = "str" | "con" | "pow" | "dex" | "app" | "siz" | "int" | "edu";
export interface TemporaryAbilityChange { id: Id; label: string; amount: number; }
export interface AbilityValue { base: number | null; increase: number; temporaryChanges: TemporaryAbilityChange[]; }
export type AbilityScores = Record<AbilityKey, AbilityValue>;
export interface DerivedNumber { automatic: number | null; modifier: number; legacyPendingValue: number | null; }
export interface DamageBonus { automatic: string; modifier: string; legacyOverride: string | null; }
export interface DerivedResource { current: number | null; max: DerivedNumber; }
export interface CoC6Derived {
  hp: DerivedResource; mp: DerivedResource; san: DerivedResource;
  idea: DerivedNumber; luck: DerivedNumber; knowledge: DerivedNumber; damageBonus: DamageBonus;
}
export type SkillCategory = "combat" | "exploration" | "action" | "social" | "knowledge";
export interface Skill {
  id: Id; key: string | null; name: string; category: SkillCategory; specialty: string | null;
  baseValue: number; baseValueAdjustment: number; occupationPoints: number; interestPoints: number; growthPoints: number;
  otherPoints: number; growthChecked: boolean; isCustom: boolean;
}
export type OccupationPointsFormula =
  | { type: "edu20" }
  | { type: "ability10Edu10"; ability: Exclude<AbilityKey, "edu"> }
  | { type: "manual"; value: number };
export interface InventoryItem { id: Id; name: string; quantity: number; memo: string; }
export interface Weapon {
  id: Id; name: string; skill: string; damage: string; range: string; attacksPerRound: string;
  durability: { current: number | null; max: number | null };
  ammunition: { current: number | null; max: number | null };
  malfunctionNumber: string; memo: string;
}
export interface RealEstate { id: Id; name: string; address: string; memo: string; }
export interface Spell { id: Id; name: string; rulebookPage: string; cost: string; range: string; rounds: string; effect: string; }
export interface MythosEncounter { id: Id; scenario: string; creature: string; }
export interface MythosItem { id: Id; name: string; type: "spellbook" | "artifact"; memo: string; }
export interface ScarRecord { id: Id; description: string; createdAt: string | null; memo: string; }
export interface InsanityRecord {
  id: Id; type: string; description: string; startedAt: string | null; endedAt: string | null; memo: string;
}
export interface CharacterFreeField { id: Id; label: string; value: string; }
export type CharacterFieldKey =
  | "furigana" | "occupation" | "age" | "gender" | "height" | "weight" | "origin"
  | "hairColor" | "eyeColor" | "skinColor" | "birthday" | "personality" | "abilities"
  | "derived" | "skills" | "inventory" | "weapons" | "assets" | "income" | "cash"
  | "realEstate" | "appearance" | "familyAndFriends" | "backstory" | "spells"
  | "mythosEncounters" | "mythosItems" | "scars" | "insanityRecords" | "memo";
export interface CharacterDisplaySettings { hiddenFields: CharacterFieldKey[]; hiddenFreeFieldIds: Id[]; }
export interface LibraryCharacterData {
  furigana: string; occupation: string; age: number | null; gender: string;
  height: string; weight: string; origin: string; hairColor: string; eyeColor: string;
  skinColor: string; birthday: string | null; personality: string;
  abilities: AbilityScores; derived: CoC6Derived; skills: Skill[];
  nativeLanguageName: string;
  occupationPointsFormula: OccupationPointsFormula;
  inventory: InventoryItem[]; weapons: Weapon[];
  assets: string; income: string; cash: string; realEstate: RealEstate[];
  appearance: string; familyAndFriends: string; backstory: string;
  spells: Spell[]; mythosEncounters: MythosEncounter[]; mythosItems: MythosItem[];
  scars: ScarRecord[]; insanityRecords: InsanityRecord[];
  freeFields: CharacterFreeField[]; displaySettings: CharacterDisplaySettings;
  memo: string; portraitAssetId: Id | null; imageColor: string | null;
}
export type CharacterTemplate =
  | { type: "general" }
  | { type: "tosuzu"; grade: 1 | 2 | 3 | null; class: "A" | "B" | "C" | "D" | "E" | null };
export interface LibraryCharacter {
  id: Id; ownerPlayerId: Id; creatorPlayerId: Id; name: string; status: CharacterStatus;
  tags: string[]; template: CharacterTemplate; visibility: Visibility; isDraft: boolean; data: LibraryCharacterData;
  revision: number; createdAt: ISODateTime; updatedAt: ISODateTime; lastUsedAt: ISODateTime | null;
}
export interface BoardCharacterSnapshot {
  abilities: AbilityScores; derived: CoC6Derived; skills: Skill[]; nativeLanguageName: string; inventory: InventoryItem[];
  weapons: Weapon[]; scars: ScarRecord[]; insanityRecords: InsanityRecord[]; status: CharacterStatus;
}
export interface BoardCharacter {
  additionalPalette?: PaletteEntry[];
  statusSettings?: BoardCharacterStatusSettings;
  id: Id; roomId: Id; libraryCharacterId: Id; name: string; occupation: string;
  snapshot: BoardCharacterSnapshot; portraitAssetId: Id | null; imageColor: string | null; displayNameOverride: string | null;
  secretPresentation: "name-and-portrait" | "anonymous";
  libraryVisibility: Visibility; creatorPlayerId: Id;
  libraryRevision: number; boardRevision: number; createdAt: ISODateTime; updatedAt: ISODateTime;
  syncSummary?: { libraryRevision:number; categories:Record<SyncCategory,{changed:boolean;bothChanged:boolean}> };
}
export interface BoardValuesPatch {
  currentValues?: Partial<Record<"hp" | "mp" | "san", number | null>>;
  status?: CharacterStatus;
  skills?: { id: Id; growthChecked: boolean }[];
  inventory?: { id: Id; quantity: number }[];
  weapons?: { id: Id; ammunitionCurrent?: number | null; durabilityCurrent?: number | null }[];
}
export type SyncCategory = "currentValues" | "skills" | "inventory" | "status";
export interface Room {
  id: Id; name: string; createdByPlayerId: Id; isArchived: boolean;
  createdAt: ISODateTime; updatedAt: ISODateTime; revision: number;
}
export interface RoomPlayer { roomId: Id; playerId: Id; role: RoomRole; joinedAt: ISODateTime; }
export interface RoomVariable {
  sortOrder?: number;
  id: Id; roomId: Id; name: string; expression: string; updatedByPlayerId: Id; updatedAt: ISODateTime;
}
export interface Log {
  chatTabId?: Id | null;
  id: Id; roomId: Id; sequence: number; type: "chat" | "dice" | "status" | "system";
  playerId: Id | null; boardCharacterId: Id | null; content: string;
  visibility: "everyone" | "kp" | "players"; visibleToPlayerIds: Id[];
  payload: Record<string, unknown>; createdAt: ISODateTime; speakerDisplayName: string; isAnonymous: boolean;
}
export interface History {
  id: Id; entityType: "libraryCharacter" | "boardCharacter" | "player" | "room";
  entityId: Id; actorPlayerId: Id; action: "create" | "update" | "delete" | "transfer" | "sync";
  before: Record<string, unknown> | null; after: Record<string, unknown> | null; createdAt: ISODateTime;
}
export interface ParticipationHistory {
  id: Id; playerId: Id; roomId: Id; scenarioName: string | null;
  joinedAt: ISODateTime; leftAt: ISODateTime | null;
}
export interface ApiFieldError { path: string; code: string; message: string; itemId?: string; }
export interface ApiError { code: string; message: string; fields?: ApiFieldError[]; }
export type ApiResponse<T> = { ok: true; data: T; meta?: { visibilityUpdate?: { visibility: "creator"; warning?: "FOREIGN_ASSET_WILL_BE_HIDDEN" } } } | { ok: false; error: ApiError };
export interface SessionIdentity { roomName?:string; viaGoogle?: boolean; canLinkGoogle?:boolean; /** キャラと画像を変えられない（観戦中）。 */ viewOnly?:boolean; player: Player; roomId: Id; role: RoomRole; }
export interface SyncPreview {
  sourceRevision: number; targetRevision: number;
  categories: Record<SyncCategory, { changed: boolean; before: unknown; after: unknown }>;
}

export type BuiltinStatusId = "hp" | "mp" | "san";
export interface BoardAdditionalStatus {
  id: Id;
  label: string;
  currentValue: number;
  maxValue: number | null;
}
export interface BoardCharacterStatusSettings {
  maxOverrides: Partial<Record<BuiltinStatusId, number>>;
  additionalStatuses: BoardAdditionalStatus[];
  displayedStatusIds: Id[];
}

export interface PrivateRoomNotes {
  revision: number;
  memo: string;
  steps: { s: string; d: boolean }[];
}

/** PATCH only. The ID of the last write is never included in a notes response. */
export interface PrivateNotesWrite extends PrivateRoomNotes {
  saveId?: string;
  previousSaveId?: string;
}

/** Identity outside a board. Only enter a board after selecting a room. */
export type AccountIdentity = Omit<SessionIdentity,"roomId"|"role"> & {roomId:Id|null;role:RoomRole|null};
