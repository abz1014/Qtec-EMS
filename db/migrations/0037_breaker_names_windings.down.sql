-- 0037_breaker_names_windings.down.sql : reverse of 0037_breaker_names_windings.up.sql.
-- Documented data loss: every entered breaker name and transformer winding (the nodes themselves stay). Stored
-- revision documents keep their copy.
ALTER TABLE app.hierarchy_node
  DROP COLUMN IF EXISTS breaker_name,
  DROP COLUMN IF EXISTS primary_winding,
  DROP COLUMN IF EXISTS secondary_winding;
