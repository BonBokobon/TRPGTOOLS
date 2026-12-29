-- Preserve the former rowid order independently in each room.
ALTER TABLE room_variables ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;
WITH ranked AS (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY room_id ORDER BY rowid) AS position
  FROM room_variables
)
UPDATE room_variables SET sort_order = (SELECT position FROM ranked WHERE ranked.id = room_variables.id);
