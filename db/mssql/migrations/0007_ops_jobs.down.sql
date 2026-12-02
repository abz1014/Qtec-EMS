-- 0007_ops_jobs.down.sql
DROP PROCEDURE IF EXISTS ops.size_check;
DROP PROCEDURE IF EXISTS ops.index_maintenance;
DROP PROCEDURE IF EXISTS ops.apply_retention;
DROP PROCEDURE IF EXISTS ops.job_finish;
DROP PROCEDURE IF EXISTS ops.job_start;
GO
IF DATABASE_PRINCIPAL_ID(N'ems_sync_role') IS NOT NULL REVOKE SELECT ON OBJECT::ops.job_run FROM ems_sync_role;
GO
