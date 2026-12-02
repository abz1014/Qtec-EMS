-- bootstrap.sql : one-time server/database preparation for the Q-Tech EMS SQL Server schema.
-- Run by an administrator (sysadmin) with sqlcmd; passwords are sqlcmd variables, never stored here:
--
--   sqlcmd -S localhost\SQLEXPRESS -E -C -b -i bootstrap.sql ^
--          -v DbName=ems SyncPassword=<pw> ReportPassword=<pw>
--
-- Required variables:
--   DbName          database to create / prepare (one database per site)
--   SyncPassword    password of login ems_sync   (used by emsdb; Windows auth is preferred where possible)
--   ReportPassword  password of login ems_report (read-only report login; normally set by the DBA)
-- Passwords must satisfy the server password policy and must not contain a single quote.
--
-- Idempotent: re-running keeps the database, re-applies options only when they differ and
-- resets the two login passwords to the values given.
-- Database objects are created by db/mssql/migrations (apply-migrations.ps1 or the Go applier).
-- Role membership is completed by migration 0005 (roles) and by this script (users), whichever runs last.
:on error exit

USE [master];
GO

IF DB_ID(N'$(DbName)') IS NULL
  CREATE DATABASE [$(DbName)];
GO

-- READ_COMMITTED_SNAPSHOT: readers never block and never see half of a range replace.
-- Changing it needs exclusive access, so it is only issued when the option is off.
IF EXISTS (SELECT 1 FROM sys.databases WHERE name = N'$(DbName)' AND is_read_committed_snapshot_on = 0)
  ALTER DATABASE [$(DbName)] SET READ_COMMITTED_SNAPSHOT ON WITH ROLLBACK IMMEDIATE;
GO
IF EXISTS (SELECT 1 FROM sys.databases WHERE name = N'$(DbName)' AND snapshot_isolation_state = 0)
  ALTER DATABASE [$(DbName)] SET ALLOW_SNAPSHOT_ISOLATION ON;
GO
-- SIMPLE recovery: the hybrid replica can be rebuilt from PostgreSQL. Choose FULL for option 3.
IF EXISTS (SELECT 1 FROM sys.databases WHERE name = N'$(DbName)' AND recovery_model <> 3)
  ALTER DATABASE [$(DbName)] SET RECOVERY SIMPLE;
GO

IF SUSER_ID(N'ems_sync') IS NULL
  CREATE LOGIN [ems_sync] WITH PASSWORD = N'$(SyncPassword)', DEFAULT_DATABASE = [$(DbName)],
    CHECK_POLICY = ON, CHECK_EXPIRATION = OFF;
ELSE
  ALTER LOGIN [ems_sync] WITH PASSWORD = N'$(SyncPassword)';
GO
IF SUSER_ID(N'ems_report') IS NULL
  CREATE LOGIN [ems_report] WITH PASSWORD = N'$(ReportPassword)', DEFAULT_DATABASE = [$(DbName)],
    CHECK_POLICY = ON, CHECK_EXPIRATION = OFF;
ELSE
  ALTER LOGIN [ems_report] WITH PASSWORD = N'$(ReportPassword)';
GO

USE [$(DbName)];
GO

IF DATABASE_PRINCIPAL_ID(N'ems_sync') IS NULL
  CREATE USER [ems_sync] FOR LOGIN [ems_sync] WITH DEFAULT_SCHEMA = dbo;
IF DATABASE_PRINCIPAL_ID(N'ems_report') IS NULL
  CREATE USER [ems_report] FOR LOGIN [ems_report] WITH DEFAULT_SCHEMA = dbo;
GO

-- If the migrations ran first the roles exist already: join them now.
IF DATABASE_PRINCIPAL_ID(N'ems_sync_role') IS NOT NULL AND IS_ROLEMEMBER(N'ems_sync_role', N'ems_sync') = 0
  ALTER ROLE [ems_sync_role] ADD MEMBER [ems_sync];
IF DATABASE_PRINCIPAL_ID(N'ems_report_role') IS NOT NULL AND IS_ROLEMEMBER(N'ems_report_role', N'ems_report') = 0
  ALTER ROLE [ems_report_role] ADD MEMBER [ems_report];
GO
