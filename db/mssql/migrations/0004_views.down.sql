-- 0004_views.down.sql
DROP VIEW IF EXISTS rpt.sample_daily;
DROP VIEW IF EXISTS rpt.sample_hourly;
DROP VIEW IF EXISTS rpt.energy_daily;
DROP VIEW IF EXISTS dbo.energy_daily_v;
GO
DROP SCHEMA IF EXISTS rpt;
GO
