-- 0022_collector_heartbeat_enabled_at.down.sql : reverse of 0022_collector_heartbeat_enabled_at.up.sql.
-- Documented data loss: the collector heartbeat row and every device.enabled_at.

DROP TABLE IF EXISTS collector_heartbeat;
DROP TRIGGER IF EXISTS device_stamp_enabled_at ON device;
DROP FUNCTION IF EXISTS device_stamp_enabled_at();
ALTER TABLE device DROP COLUMN IF EXISTS enabled_at;
