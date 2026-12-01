-- 0005_config_revision.down.sql : reverse of 0005_config_revision.up.sql.
-- Drops the revision history only; config_changed events stay in event.
DROP TABLE IF EXISTS config_revision;
