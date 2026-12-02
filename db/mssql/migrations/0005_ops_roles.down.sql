-- 0005_ops_roles.down.sql
DECLARE @sql nvarchar(max) = N'';
SELECT @sql += N'ALTER ROLE ' + QUOTENAME(r.name) + N' DROP MEMBER ' + QUOTENAME(m.name) + N';'
  FROM sys.database_role_members rm
  JOIN sys.database_principals r ON r.principal_id = rm.role_principal_id
  JOIN sys.database_principals m ON m.principal_id = rm.member_principal_id
 WHERE r.name IN (N'ems_sync_role', N'ems_report_role');
EXEC (@sql);
GO
IF DATABASE_PRINCIPAL_ID(N'ems_sync_role') IS NOT NULL DROP ROLE ems_sync_role;
IF DATABASE_PRINCIPAL_ID(N'ems_report_role') IS NOT NULL DROP ROLE ems_report_role;
GO
DROP TABLE IF EXISTS ops.retention_policy;
DROP TABLE IF EXISTS ops.job_run;
GO
DROP SCHEMA IF EXISTS ops;
GO
