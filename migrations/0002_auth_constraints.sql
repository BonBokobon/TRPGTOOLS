-- KP identities are not globally unique; future rooms may have different KPs.
DROP INDEX IF EXISTS players_single_kp_idx;
