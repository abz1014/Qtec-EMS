-- 0001_init.down.sql : reverse of 0001_init.up.sql (reverse dependency order).
-- The timescaledb extension is intentionally left installed.
DROP TABLE IF EXISTS event;
DROP TABLE IF EXISTS counter_reading;
DROP TABLE IF EXISTS sample;
DROP TABLE IF EXISTS tag;
DROP TABLE IF EXISTS device;
DROP TABLE IF EXISTS site;
