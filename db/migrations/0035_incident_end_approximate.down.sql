-- 0035_incident_end_approximate.down.sql : reverse of 0035_incident_end_approximate.up.sql.
-- Documented data loss: which incident end times were approximate. The times themselves stay.

ALTER TABLE app.incident DROP COLUMN IF EXISTS end_approximate;
