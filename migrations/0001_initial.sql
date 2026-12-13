PRAGMA foreign_keys = ON;

CREATE TABLE players (
  id TEXT PRIMARY KEY, display_name TEXT NOT NULL,
  is_kp INTEGER NOT NULL DEFAULT 0 CHECK (is_kp IN (0,1)),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE rooms (
  id TEXT PRIMARY KEY, name TEXT NOT NULL,
  created_by_player_id TEXT NOT NULL REFERENCES players(id),
  is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0,1)),
  revision INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE room_players (
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('kp','player','spectator')),
  joined_at TEXT NOT NULL, PRIMARY KEY (room_id, player_id)
);
-- An invite identifies a player, never a room. Membership is managed separately in room_players.
CREATE TABLE invites (
  id TEXT PRIMARY KEY, player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE, version INTEGER NOT NULL DEFAULT 1,
  revoked_at TEXT, expires_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX invites_player_idx ON invites(player_id);
CREATE TABLE library_characters (
  id TEXT PRIMARY KEY, owner_player_id TEXT NOT NULL REFERENCES players(id),
  creator_player_id TEXT NOT NULL REFERENCES players(id), name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'alive' CHECK (status IN ('alive','dead','retired','missing')),
  tags_json TEXT NOT NULL DEFAULT '[]',
  visibility TEXT NOT NULL DEFAULT 'everyone' CHECK (visibility IN ('everyone','creator')),
  data_json TEXT NOT NULL DEFAULT '{}', is_draft INTEGER NOT NULL DEFAULT 1 CHECK (is_draft IN (0,1)),
  revision INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_used_at TEXT
);
CREATE INDEX library_characters_owner_idx ON library_characters(owner_player_id);
CREATE INDEX library_characters_visibility_idx ON library_characters(visibility);
CREATE TABLE board_characters (
  id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  library_character_id TEXT NOT NULL REFERENCES library_characters(id), name TEXT NOT NULL, snapshot_json TEXT NOT NULL,
  portrait_asset_id TEXT, display_name_override TEXT,
  secret_presentation TEXT NOT NULL DEFAULT 'name-and-portrait'
    CHECK (secret_presentation IN ('name-and-portrait','anonymous')),
  library_visibility TEXT NOT NULL DEFAULT 'everyone' CHECK (library_visibility IN ('everyone','creator')),
  creator_player_id TEXT NOT NULL REFERENCES players(id),
  library_revision INTEGER NOT NULL, board_revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(room_id, library_character_id)
);
CREATE INDEX board_characters_library_idx ON board_characters(library_character_id);
CREATE TABLE room_variables (
  id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  name TEXT NOT NULL, expression TEXT NOT NULL,
  updated_by_player_id TEXT NOT NULL REFERENCES players(id), updated_at TEXT NOT NULL,
  UNIQUE(room_id, name)
);
CREATE TABLE logs (
  id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL, type TEXT NOT NULL CHECK (type IN ('chat','dice','status','system')),
  player_id TEXT REFERENCES players(id), board_character_id TEXT REFERENCES board_characters(id),
  content TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'everyone' CHECK (visibility IN ('everyone','kp','players')),
  visible_to_player_ids_json TEXT NOT NULL DEFAULT '[]', payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL, UNIQUE(room_id, sequence)
);
CREATE INDEX logs_room_sequence_idx ON logs(room_id, sequence);
CREATE TABLE history (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('libraryCharacter','boardCharacter','player','room')),
  entity_id TEXT NOT NULL, actor_player_id TEXT NOT NULL REFERENCES players(id),
  action TEXT NOT NULL CHECK (action IN ('create','update','delete','transfer','sync')),
  before_json TEXT, after_json TEXT, created_at TEXT NOT NULL
);
CREATE INDEX history_entity_idx ON history(entity_type, entity_id, created_at);
-- Durable participation history is separate from current room membership.
CREATE TABLE participation_history (
  id TEXT PRIMARY KEY, player_id TEXT NOT NULL REFERENCES players(id),
  room_id TEXT NOT NULL REFERENCES rooms(id), scenario_name TEXT,
  joined_at TEXT NOT NULL, left_at TEXT
);
CREATE INDEX participation_player_idx ON participation_history(player_id, joined_at);
