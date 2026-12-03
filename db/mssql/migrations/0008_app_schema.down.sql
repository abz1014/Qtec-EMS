-- 0008_app_schema.down.sql : reverse of 0008_app_schema.up.sql. Drops the whole app schema
-- (users, sessions, hierarchy, library items: app data is lost) and the role ems_app_role.
DECLARE @sql nvarchar(max) = N'';
SELECT @sql += N'ALTER ROLE ' + QUOTENAME(r.name) + N' DROP MEMBER ' + QUOTENAME(m.name) + N';'
  FROM sys.database_role_members rm
  JOIN sys.database_principals r ON r.principal_id = rm.role_principal_id
  JOIN sys.database_principals m ON m.principal_id = rm.member_principal_id
 WHERE r.name = N'ems_app_role';
EXEC (@sql);
GO
IF DATABASE_PRINCIPAL_ID(N'ems_app_role') IS NOT NULL
BEGIN
  REVOKE SELECT ON OBJECT::dbo.site FROM ems_app_role;
  REVOKE SELECT ON OBJECT::dbo.device FROM ems_app_role;
  REVOKE SELECT ON OBJECT::dbo.tag FROM ems_app_role;
  REVOKE SELECT ON OBJECT::dbo.config_revision FROM ems_app_role;
  REVOKE SELECT ON OBJECT::dbo.sample FROM ems_app_role;
  REVOKE SELECT ON OBJECT::dbo.counter_reading FROM ems_app_role;
  REVOKE SELECT ON OBJECT::dbo.event FROM ems_app_role;
  REVOKE SELECT ON OBJECT::dbo.sample_1m FROM ems_app_role;
  REVOKE SELECT ON OBJECT::dbo.sample_1h FROM ems_app_role;
  REVOKE SELECT ON OBJECT::dbo.sample_1d FROM ems_app_role;
  REVOKE SELECT ON OBJECT::dbo.energy_1m FROM ems_app_role;
  REVOKE SELECT ON OBJECT::dbo.energy_1h FROM ems_app_role;
  REVOKE SELECT ON OBJECT::dbo.energy_1d FROM ems_app_role;
  REVOKE SELECT ON OBJECT::dbo.energy_daily_v FROM ems_app_role;
END
GO
DROP TABLE IF EXISTS app.site_setting;
DROP TABLE IF EXISTS app.library_item;
DROP TABLE IF EXISTS app.hierarchy_revision;
DROP TABLE IF EXISTS app.hierarchy_node;
DROP TABLE IF EXISTS app.audit_event;
DROP TABLE IF EXISTS app.user_session;
DROP TABLE IF EXISTS app.app_user;
GO
DROP SEQUENCE IF EXISTS app.hierarchy_revision_id_seq;
DROP SEQUENCE IF EXISTS app.audit_event_id_seq;
GO
-- schema-level grants vanish with the schema; the role can go once it owns nothing
IF DATABASE_PRINCIPAL_ID(N'ems_app_role') IS NOT NULL DROP ROLE ems_app_role;
GO
DROP SCHEMA IF EXISTS app;
GO
