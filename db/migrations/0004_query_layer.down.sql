-- 0004_query_layer.down.sql : reverse of 0004_query_layer.up.sql.
DROP VIEW IF EXISTS energy_daily_v;
DROP FUNCTION IF EXISTS ems_energy(integer[], timestamptz, timestamptz, text);
DROP FUNCTION IF EXISTS ems_trend(integer, timestamptz, timestamptz, integer);
