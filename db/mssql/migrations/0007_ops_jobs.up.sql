-- 0007_ops_jobs.up.sql : maintenance procs run by `emsdb jobs` (task H6). No SQL Agent needed.
--   ops.job_start / ops.job_finish   one ops.job_run row per run
--   ops.apply_retention              batched retention (DELETE TOP (4000) per policy row)
--   ops.index_maintenance            REORGANIZE + UPDATE STATISTICS of the time-series tables
--   ops.size_check                   data file bytes, for the 80 % size alarm
-- The maintenance procs run WITH EXECUTE AS OWNER (dbo): they build dynamic SQL, which breaks
-- ownership chaining, and ems_sync must not get DELETE/ALTER rights on the tables themselves.

-- Starts a run and returns its id. The caller must hold the job's application lock: any older
-- row of the same job that is still open belongs to a dead runner and is closed as failed.
CREATE PROCEDURE ops.job_start
  @job varchar(64)
AS
BEGIN
  SET NOCOUNT ON;
  UPDATE ops.job_run
     SET finished_at = SYSUTCDATETIME(), ok = 0, error = N'abandoned: the runner stopped before the job finished'
   WHERE job = @job AND ok IS NULL;
  INSERT INTO ops.job_run (job) VALUES (@job);
  SELECT CAST(SCOPE_IDENTITY() AS bigint) AS run_id;
END
GO

CREATE PROCEDURE ops.job_finish
  @run_id bigint,
  @ok     bit,
  @rows   bigint        = NULL,
  @error  nvarchar(max) = NULL
AS
BEGIN
  SET NOCOUNT ON;
  UPDATE ops.job_run
     SET finished_at = SYSUTCDATETIME(), ok = @ok, [rows] = @rows, error = @error
   WHERE id = @run_id;
  IF @@ROWCOUNT = 0
    THROW 50010, N'ops.job_finish: unknown run id', 1;
END
GO

-- Deletes rows older than keep_days for every row of ops.retention_policy. Each DELETE TOP (@batch_rows)
-- is its own short transaction. 4000 is the cap because SQL Server escalates to a table lock at about
-- 5000 locks held by one statement; the cap keeps a little head room for page and intent locks.
-- The time column is `bucket` (sample_1m, ...) or `time` (sample, ...). @now exists for tests.
-- Returns one row per policy table: table_name, rows_deleted, cutoff.
-- Must not run inside a caller transaction (locks would pile up until it ends).
CREATE PROCEDURE ops.apply_retention
  @batch_rows int          = 4000,
  @now        datetime2(6) = NULL
WITH EXECUTE AS OWNER
AS
BEGIN
  SET NOCOUNT ON;
  SET XACT_ABORT ON;
  SET LOCK_TIMEOUT 60000;

  IF @batch_rows IS NULL OR @batch_rows < 1 OR @batch_rows > 4000
    THROW 50001, N'ops.apply_retention: @batch_rows must be between 1 and 4000 (lock escalation starts near 5000 locks)', 1;
  IF @@TRANCOUNT > 0
    THROW 50003, N'ops.apply_retention: must not run inside a transaction', 1;
  SET @now = COALESCE(@now, SYSUTCDATETIME());

  DECLARE @plan TABLE (
    table_name varchar(128) NOT NULL PRIMARY KEY,
    col        sysname      NULL,
    cutoff     datetime2(6) NOT NULL
  );
  -- Resolve and validate every policy row first, so a bad row fails before anything is deleted.
  INSERT INTO @plan (table_name, col, cutoff)
  SELECT p.table_name,
         CASE WHEN COL_LENGTH(N'dbo.' + p.table_name, N'bucket') IS NOT NULL THEN N'bucket'
              WHEN COL_LENGTH(N'dbo.' + p.table_name, N'time')   IS NOT NULL THEN N'time' END,
         DATEADD(DAY, -p.keep_days, @now)
    FROM ops.retention_policy p
   WHERE OBJECT_ID(N'dbo.' + QUOTENAME(p.table_name), N'U') IS NOT NULL;
  IF EXISTS (SELECT 1 FROM ops.retention_policy p WHERE OBJECT_ID(N'dbo.' + QUOTENAME(p.table_name), N'U') IS NULL)
    THROW 50002, N'ops.apply_retention: a retention_policy row names a table that does not exist in dbo', 1;
  IF EXISTS (SELECT 1 FROM @plan WHERE col IS NULL)
    THROW 50002, N'ops.apply_retention: a retention_policy table has neither a bucket nor a time column', 1;

  DECLARE @result TABLE (table_name varchar(128) NOT NULL, rows_deleted bigint NOT NULL, cutoff datetime2(6) NOT NULL);
  DECLARE @t varchar(128), @col sysname, @cutoff datetime2(6), @sql nvarchar(max), @n int, @total bigint;

  DECLARE c CURSOR LOCAL FAST_FORWARD FOR SELECT table_name, col, cutoff FROM @plan ORDER BY table_name;
  OPEN c;
  FETCH NEXT FROM c INTO @t, @col, @cutoff;
  WHILE @@FETCH_STATUS = 0
  BEGIN
    SET @sql = N'DELETE TOP (@b) FROM dbo.' + QUOTENAME(@t) + N' WHERE ' + QUOTENAME(@col) + N' < @cut; SET @n = @@ROWCOUNT;';
    SET @total = 0;
    WHILE 1 = 1
    BEGIN
      SET @n = 0;
      EXEC sys.sp_executesql @sql, N'@b int, @cut datetime2(6), @n int OUTPUT',
           @b = @batch_rows, @cut = @cutoff, @n = @n OUTPUT;   -- autocommit: one short transaction per batch
      SET @total += @n;
      IF @n < @batch_rows BREAK;
    END;
    INSERT INTO @result VALUES (@t, @total, @cutoff);
    FETCH NEXT FROM c INTO @t, @col, @cutoff;
  END;
  CLOSE c;
  DEALLOCATE c;

  SELECT table_name, rows_deleted, cutoff FROM @result ORDER BY table_name;
END
GO

-- REORGANIZE (online, interruptible, no escalation to a rebuild) and UPDATE STATISTICS for the
-- time-series tables that exist. Returns table_name, index_count.
CREATE PROCEDURE ops.index_maintenance
WITH EXECUTE AS OWNER
AS
BEGIN
  SET NOCOUNT ON;
  DECLARE @tables TABLE (table_name sysname NOT NULL PRIMARY KEY);
  INSERT INTO @tables VALUES (N'sample'), (N'counter_reading'), (N'event'),
    (N'sample_1m'), (N'sample_1h'), (N'sample_1d'), (N'energy_1m'), (N'energy_1h'), (N'energy_1d');

  DECLARE @result TABLE (table_name sysname NOT NULL, index_count int NOT NULL);
  DECLARE @t sysname, @sql nvarchar(max), @idx int;
  DECLARE c CURSOR LOCAL FAST_FORWARD FOR
    SELECT table_name FROM @tables WHERE OBJECT_ID(N'dbo.' + QUOTENAME(table_name), N'U') IS NOT NULL ORDER BY table_name;
  OPEN c;
  FETCH NEXT FROM c INTO @t;
  WHILE @@FETCH_STATUS = 0
  BEGIN
    SELECT @idx = COUNT(*) FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.' + QUOTENAME(@t)) AND index_id > 0;
    SET @sql = N'ALTER INDEX ALL ON dbo.' + QUOTENAME(@t) + N' REORGANIZE;';
    EXEC sys.sp_executesql @sql;
    SET @sql = N'UPDATE STATISTICS dbo.' + QUOTENAME(@t) + N';';
    EXEC sys.sp_executesql @sql;
    INSERT INTO @result VALUES (@t, @idx);
    FETCH NEXT FROM c INTO @t;
  END;
  CLOSE c;
  DEALLOCATE c;
  SELECT table_name, index_count FROM @result ORDER BY table_name;
END
GO

-- Size of this database's files, in bytes. The Express cap (10 GB) applies to the data files, so
-- data_file_bytes (allocated size) drives the alarm; data_used_bytes is the part holding pages.
CREATE PROCEDURE ops.size_check
WITH EXECUTE AS OWNER
AS
BEGIN
  SET NOCOUNT ON;
  SELECT
    CAST(COALESCE(SUM(CASE WHEN type = 0 THEN CAST(size AS bigint) END), 0) * 8192 AS bigint) AS data_file_bytes,
    CAST(COALESCE(SUM(CASE WHEN type = 0 THEN CAST(FILEPROPERTY(name, N'SpaceUsed') AS bigint) END), 0) * 8192 AS bigint) AS data_used_bytes,
    CAST(COALESCE(SUM(CASE WHEN type = 1 THEN CAST(size AS bigint) END), 0) * 8192 AS bigint) AS log_file_bytes
  FROM sys.database_files;
END
GO

-- emsdb runs the jobs as ems_sync (member of ems_sync_role).
GRANT EXECUTE ON OBJECT::ops.job_start        TO ems_sync_role;
GRANT EXECUTE ON OBJECT::ops.job_finish       TO ems_sync_role;
GRANT EXECUTE ON OBJECT::ops.apply_retention  TO ems_sync_role;
GRANT EXECUTE ON OBJECT::ops.index_maintenance TO ems_sync_role;
GRANT EXECUTE ON OBJECT::ops.size_check       TO ems_sync_role;
GRANT SELECT  ON OBJECT::ops.job_run          TO ems_sync_role;   -- `emsdb jobs list`
GO
