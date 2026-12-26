-- 0036_meter_replacement.down.sql : reverse of 0036_meter_replacement.up.sql.
-- Documented data loss: every meter replacement link (the retirement dates and the tree are not touched).
DROP TABLE app.meter_replacement;
DROP FUNCTION app.meter_replacement_check();
