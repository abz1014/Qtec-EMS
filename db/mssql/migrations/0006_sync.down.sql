-- 0006_sync.down.sql : removes everything 0006_sync.up.sql created. Leaves the roles (0005) in place, so
-- 0005_ops_roles.down.sql (which strips role members and drops the roles) still works afterwards.
IF DATABASE_PRINCIPAL_ID(N'ems_report_role') IS NOT NULL
  REVOKE SELECT ON SCHEMA::rpt FROM ems_report_role;
IF DATABASE_PRINCIPAL_ID(N'ems_sync_role') IS NOT NULL
BEGIN
  REVOKE EXECUTE ON SCHEMA::sync FROM ems_sync_role;
  REVOKE EXECUTE ON TYPE::sync.tt_site FROM ems_sync_role;
  REVOKE EXECUTE ON TYPE::sync.tt_device FROM ems_sync_role;
  REVOKE EXECUTE ON TYPE::sync.tt_tag FROM ems_sync_role;
  REVOKE EXECUTE ON TYPE::sync.tt_config_revision FROM ems_sync_role;
  REVOKE EXECUTE ON TYPE::sync.tt_counter_reading FROM ems_sync_role;
  REVOKE EXECUTE ON TYPE::sync.tt_sample_1m FROM ems_sync_role;
  REVOKE EXECUTE ON TYPE::sync.tt_event FROM ems_sync_role;
  REVOKE EXECUTE ON TYPE::sync.tt_energy_1m FROM ems_sync_role;
  REVOKE EXECUTE ON TYPE::sync.tt_sample_rollup FROM ems_sync_role;
  REVOKE EXECUTE ON TYPE::sync.tt_energy_rollup FROM ems_sync_role;
END;
GO

DROP VIEW IF EXISTS rpt.data_freshness;
GO

DECLARE @sql nvarchar(max) = N'';
SELECT @sql += N'DROP PROCEDURE ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(name) + N';'
  FROM sys.procedures WHERE schema_id = SCHEMA_ID(N'sync');
EXEC (@sql);
GO

DROP TABLE IF EXISTS sync.stg_energy_1m;
DROP TABLE IF EXISTS sync.stg_sample_1h;
DROP TABLE IF EXISTS sync.stg_sample_1d;
DROP TABLE IF EXISTS sync.stg_energy_1h;
DROP TABLE IF EXISTS sync.stg_energy_1d;
DROP TABLE IF EXISTS sync.sync_state;
GO

DROP TYPE IF EXISTS sync.tt_site;
DROP TYPE IF EXISTS sync.tt_device;
DROP TYPE IF EXISTS sync.tt_tag;
DROP TYPE IF EXISTS sync.tt_config_revision;
DROP TYPE IF EXISTS sync.tt_counter_reading;
DROP TYPE IF EXISTS sync.tt_sample_1m;
DROP TYPE IF EXISTS sync.tt_event;
DROP TYPE IF EXISTS sync.tt_energy_1m;
DROP TYPE IF EXISTS sync.tt_sample_rollup;
DROP TYPE IF EXISTS sync.tt_energy_rollup;
GO

DROP SCHEMA IF EXISTS sync;
GO
