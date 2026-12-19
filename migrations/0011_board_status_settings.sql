ALTER TABLE board_characters ADD COLUMN status_settings_json TEXT NOT NULL
  DEFAULT '{"maxOverrides":{},"additionalStatuses":[],"displayedStatusIds":["hp","mp","san"]}';
