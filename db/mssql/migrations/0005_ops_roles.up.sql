-- 0005_ops_roles.up.sql : ops schema (job log, retention policy) and the database roles.
-- Roles are created here; the logins that join them come from db/mssql/scripts/bootstrap.sql.
-- Grants for ems_sync_role / ems_report_role arrive with the sync schema (0006_sync, task H2).

CREATE SCHEMA ops AUTHORIZATION dbo;
GO

-- One row per job run, written by the emsdb job runner.
CREATE TABLE ops.job_run (
  id           bigint        IDENTITY(1, 1) NOT NULL,
  job          varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  started_at   datetime2(6)  NOT NULL CONSTRAINT df_job_run_started DEFAULT (SYSUTCDATETIME()),
  finished_at  datetime2(6)  NULL,
  ok           bit           NULL,                -- NULL while running
  [rows]       bigint        NULL,
  error        nvarchar(max) NULL,
  CONSTRAINT pk_job_run PRIMARY KEY CLUSTERED (id) WITH (DATA_COMPRESSION = PAGE)
);
GO

CREATE INDEX ix_job_run_job_started ON ops.job_run (job, started_at DESC) WITH (DATA_COMPRESSION = PAGE);
GO

-- Retention in days per table. Tables without a row are kept forever (counter_reading,
-- energy_*, sample_1h, sample_1d, event, meta). Defaults mirror PostgreSQL 0002.
CREATE TABLE ops.retention_policy (
  table_name  varchar(128)  COLLATE Latin1_General_100_BIN2 NOT NULL,
  keep_days   int           NOT NULL,
  updated_at  datetime2(6)  NOT NULL CONSTRAINT df_retention_policy_updated DEFAULT (SYSUTCDATETIME()),
  CONSTRAINT pk_retention_policy PRIMARY KEY CLUSTERED (table_name),
  CONSTRAINT ck_retention_policy_days CHECK (keep_days > 0)
);
GO

INSERT INTO ops.retention_policy (table_name, keep_days) VALUES ('sample', 90), ('sample_1m', 730);
GO

IF DATABASE_PRINCIPAL_ID(N'ems_sync_role') IS NULL CREATE ROLE ems_sync_role AUTHORIZATION dbo;
IF DATABASE_PRINCIPAL_ID(N'ems_report_role') IS NULL CREATE ROLE ems_report_role AUTHORIZATION dbo;
GO

-- Add the users that bootstrap.sql created (if it ran first).
IF DATABASE_PRINCIPAL_ID(N'ems_sync') IS NOT NULL
   AND IS_ROLEMEMBER(N'ems_sync_role', N'ems_sync') = 0
  ALTER ROLE ems_sync_role ADD MEMBER ems_sync;
IF DATABASE_PRINCIPAL_ID(N'ems_report') IS NOT NULL
   AND IS_ROLEMEMBER(N'ems_report_role', N'ems_report') = 0
  ALTER ROLE ems_report_role ADD MEMBER ems_report;
GO
