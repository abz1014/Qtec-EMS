-- 0026_device_last_good.down.sql : reverse of 0026_device_last_good.up.sql.
-- Nothing is lost that the next up cannot rebuild from sample_1m (for the last 30 days).

DROP TABLE IF EXISTS device_last_good;
