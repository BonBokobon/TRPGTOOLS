-- The project currently has one KP identity for the initial room.
CREATE UNIQUE INDEX players_single_kp_idx ON players(is_kp) WHERE is_kp = 1;
