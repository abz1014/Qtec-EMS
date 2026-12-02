-- 0006_sync.up.sql : schema `sync` for the PostgreSQL -> SQL Server replicator (plan 5.1, 5.2).
-- Generated layout (hand-reviewable): sync_state, stage tables, table types (TVP), procedures, grants,
-- rpt.data_freshness.
--
-- Security model: ems_sync_role gets EXECUTE on schema sync and on its table types and NOTHING else.
-- The procedures live in schema sync (owner dbo) and touch dbo tables (owner dbo), so ownership
-- chaining lets them write tables the caller cannot touch. Therefore no procedure here uses dynamic
-- SQL (it would break the chain). ems_report_role gets SELECT on schema rpt only.
--
-- Conventions of every writing procedure: SET XACT_ABORT ON + one explicit transaction, so any error
-- (CHECK, FK, PK, ...) rolls back everything the procedure did, including the sync_state advance.
-- Procedures return their counters as a one-row result set.
--
-- Stage tables are named sync.stg_<table> (not stage_<table>) because procedures sync.stage_<table>
-- share the object namespace.
--
-- Files are split on GO lines; each procedure is its own batch (CREATE PROCEDURE must be alone).

CREATE SCHEMA sync AUTHORIZATION dbo;
GO

-- Progress of every stream. Updated in the same transaction as the rows it describes.
-- [cursor] is opaque text produced by the source reader; watermark is the UTC time everything
-- before which is copied. last_error is the last failure text (NULL after the next success).
CREATE TABLE sync.sync_state (
  stream      varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  watermark   datetime2(6)  NULL,
  [cursor]    nvarchar(200) NULL,
  updated_at  datetime2(6)  NOT NULL CONSTRAINT df_sync_state_updated DEFAULT (SYSUTCDATETIME()),
  last_error  nvarchar(2000) NULL,
  CONSTRAINT pk_sync_state PRIMARY KEY CLUSTERED (stream)
);
GO

CREATE TYPE sync.tt_site AS TABLE (
  [id] varchar(64) COLLATE Latin1_General_100_BIN2 NOT NULL,
  [name] nvarchar(200) NOT NULL,
  [timezone] varchar(64) NOT NULL,
  [created_at] datetime2(6) NOT NULL,
  PRIMARY KEY ([id])
);
GO

CREATE TYPE sync.tt_device AS TABLE (
  [id] varchar(64) COLLATE Latin1_General_100_BIN2 NOT NULL,
  [site_id] varchar(64) COLLATE Latin1_General_100_BIN2 NOT NULL,
  [name] nvarchar(200) NOT NULL,
  [template] varchar(64) COLLATE Latin1_General_100_BIN2 NOT NULL,
  [unit_id] smallint NOT NULL,
  [connection] nvarchar(200) NOT NULL,
  [enabled] bit NOT NULL,
  [meta] nvarchar(max) NOT NULL,
  PRIMARY KEY ([id])
);
GO

CREATE TYPE sync.tt_tag AS TABLE (
  [id] int NOT NULL,
  [device_id] varchar(64) COLLATE Latin1_General_100_BIN2 NOT NULL,
  [key] varchar(64) COLLATE Latin1_General_100_BIN2 NOT NULL,
  [unit] varchar(32) COLLATE Latin1_General_100_BIN2 NULL,
  [is_counter] bit NOT NULL,
  [meta] nvarchar(max) NOT NULL,
  PRIMARY KEY ([id])
);
GO

CREATE TYPE sync.tt_config_revision AS TABLE (
  [id] bigint NOT NULL,
  [site_id] varchar(64) COLLATE Latin1_General_100_BIN2 NOT NULL,
  [sha256] char(64) COLLATE Latin1_General_100_BIN2 NOT NULL,
  [spec] nvarchar(max) NOT NULL,
  [first_applied_at] datetime2(6) NOT NULL,
  PRIMARY KEY ([id])
);
GO

CREATE TYPE sync.tt_counter_reading AS TABLE (
  [time] datetime2(6) NOT NULL,
  [tag_id] int NOT NULL,
  [value] decimal(20, 0) NULL,
  [quality] smallint NOT NULL,
  PRIMARY KEY ([tag_id], [time])
);
GO

CREATE TYPE sync.tt_sample_1m AS TABLE (
  [bucket] datetime2(6) NOT NULL,
  [tag_id] int NOT NULL,
  [avg] float(53) NULL,
  [min] float(53) NULL,
  [max] float(53) NULL,
  [n_good] int NOT NULL,
  [n_total] int NOT NULL,
  [quality] smallint NOT NULL,
  PRIMARY KEY ([tag_id], [bucket])
);
GO

CREATE TYPE sync.tt_event AS TABLE (
  [id] char(36) COLLATE Latin1_General_100_BIN2 NOT NULL,
  [time] datetime2(6) NOT NULL,
  [device_id] varchar(64) COLLATE Latin1_General_100_BIN2 NULL,
  [kind] varchar(64) COLLATE Latin1_General_100_BIN2 NOT NULL,
  [detail] nvarchar(max) NOT NULL,
  PRIMARY KEY ([id], [time])
);
GO

CREATE TYPE sync.tt_energy_1m AS TABLE (
  [bucket] datetime2(6) NOT NULL,
  [tag_id] int NOT NULL,
  [delta] decimal(20, 0) NULL,
  [span_minutes] int NOT NULL,
  [status] smallint NOT NULL,
  [prev_value] decimal(20, 0) NULL,
  [cur_value] decimal(20, 0) NULL,
  [prev_time] datetime2(6) NULL,
  [cur_time] datetime2(6) NULL,
  PRIMARY KEY ([tag_id], [bucket])
);
GO

CREATE TYPE sync.tt_sample_rollup AS TABLE (
  [bucket] datetime2(6) NOT NULL,
  [tag_id] int NOT NULL,
  [avg] float(53) NULL,
  [min] float(53) NULL,
  [max] float(53) NULL,
  [n_good] bigint NOT NULL,
  [n_total] bigint NOT NULL,
  [n_minutes] bigint NOT NULL,
  PRIMARY KEY ([tag_id], [bucket])
);
GO

CREATE TYPE sync.tt_energy_rollup AS TABLE (
  [bucket] datetime2(6) NOT NULL,
  [tag_id] int NOT NULL,
  [energy] decimal(38, 0) NULL,
  [n_ok] bigint NOT NULL,
  [n_gap] bigint NOT NULL,
  [n_reset] bigint NOT NULL,
  [minutes] bigint NOT NULL,
  PRIMARY KEY ([tag_id], [bucket])
);
GO

-- Rows of one run of energy_1m, waiting for sync.apply_energy_1m. No CHECK/FK on purpose: the target table's
-- constraints are enforced at apply time, inside the apply transaction.
CREATE TABLE sync.stg_energy_1m (
  run_id     varchar(64)  COLLATE Latin1_General_100_BIN2 NOT NULL,
  [bucket] datetime2(6) NOT NULL,
  [tag_id] int NOT NULL,
  [delta] decimal(20, 0) NULL,
  [span_minutes] int NOT NULL,
  [status] smallint NOT NULL,
  [prev_value] decimal(20, 0) NULL,
  [cur_value] decimal(20, 0) NULL,
  [prev_time] datetime2(6) NULL,
  [cur_time] datetime2(6) NULL,
  staged_at  datetime2(6) NOT NULL CONSTRAINT df_stg_energy_1m_staged DEFAULT (SYSUTCDATETIME()),
  CONSTRAINT pk_stg_energy_1m PRIMARY KEY CLUSTERED (run_id, [tag_id], [bucket]) WITH (DATA_COMPRESSION = PAGE)
);
GO

CREATE INDEX ix_stg_energy_1m_staged ON sync.stg_energy_1m (staged_at);
GO

-- Rows of one run of sample_1h, waiting for sync.apply_sample_1h. No CHECK/FK on purpose: the target table's
-- constraints are enforced at apply time, inside the apply transaction.
CREATE TABLE sync.stg_sample_1h (
  run_id     varchar(64)  COLLATE Latin1_General_100_BIN2 NOT NULL,
  [bucket] datetime2(6) NOT NULL,
  [tag_id] int NOT NULL,
  [avg] float(53) NULL,
  [min] float(53) NULL,
  [max] float(53) NULL,
  [n_good] bigint NOT NULL,
  [n_total] bigint NOT NULL,
  [n_minutes] bigint NOT NULL,
  staged_at  datetime2(6) NOT NULL CONSTRAINT df_stg_sample_1h_staged DEFAULT (SYSUTCDATETIME()),
  CONSTRAINT pk_stg_sample_1h PRIMARY KEY CLUSTERED (run_id, [tag_id], [bucket]) WITH (DATA_COMPRESSION = PAGE)
);
GO

CREATE INDEX ix_stg_sample_1h_staged ON sync.stg_sample_1h (staged_at);
GO

-- Rows of one run of sample_1d, waiting for sync.apply_sample_1d. No CHECK/FK on purpose: the target table's
-- constraints are enforced at apply time, inside the apply transaction.
CREATE TABLE sync.stg_sample_1d (
  run_id     varchar(64)  COLLATE Latin1_General_100_BIN2 NOT NULL,
  [bucket] datetime2(6) NOT NULL,
  [tag_id] int NOT NULL,
  [avg] float(53) NULL,
  [min] float(53) NULL,
  [max] float(53) NULL,
  [n_good] bigint NOT NULL,
  [n_total] bigint NOT NULL,
  [n_minutes] bigint NOT NULL,
  staged_at  datetime2(6) NOT NULL CONSTRAINT df_stg_sample_1d_staged DEFAULT (SYSUTCDATETIME()),
  CONSTRAINT pk_stg_sample_1d PRIMARY KEY CLUSTERED (run_id, [tag_id], [bucket]) WITH (DATA_COMPRESSION = PAGE)
);
GO

CREATE INDEX ix_stg_sample_1d_staged ON sync.stg_sample_1d (staged_at);
GO

-- Rows of one run of energy_1h, waiting for sync.apply_energy_1h. No CHECK/FK on purpose: the target table's
-- constraints are enforced at apply time, inside the apply transaction.
CREATE TABLE sync.stg_energy_1h (
  run_id     varchar(64)  COLLATE Latin1_General_100_BIN2 NOT NULL,
  [bucket] datetime2(6) NOT NULL,
  [tag_id] int NOT NULL,
  [energy] decimal(38, 0) NULL,
  [n_ok] bigint NOT NULL,
  [n_gap] bigint NOT NULL,
  [n_reset] bigint NOT NULL,
  [minutes] bigint NOT NULL,
  staged_at  datetime2(6) NOT NULL CONSTRAINT df_stg_energy_1h_staged DEFAULT (SYSUTCDATETIME()),
  CONSTRAINT pk_stg_energy_1h PRIMARY KEY CLUSTERED (run_id, [tag_id], [bucket]) WITH (DATA_COMPRESSION = PAGE)
);
GO

CREATE INDEX ix_stg_energy_1h_staged ON sync.stg_energy_1h (staged_at);
GO

-- Rows of one run of energy_1d, waiting for sync.apply_energy_1d. No CHECK/FK on purpose: the target table's
-- constraints are enforced at apply time, inside the apply transaction.
CREATE TABLE sync.stg_energy_1d (
  run_id     varchar(64)  COLLATE Latin1_General_100_BIN2 NOT NULL,
  [bucket] datetime2(6) NOT NULL,
  [tag_id] int NOT NULL,
  [energy] decimal(38, 0) NULL,
  [n_ok] bigint NOT NULL,
  [n_gap] bigint NOT NULL,
  [n_reset] bigint NOT NULL,
  [minutes] bigint NOT NULL,
  staged_at  datetime2(6) NOT NULL CONSTRAINT df_stg_energy_1d_staged DEFAULT (SYSUTCDATETIME()),
  CONSTRAINT pk_stg_energy_1d PRIMARY KEY CLUSTERED (run_id, [tag_id], [bucket]) WITH (DATA_COMPRESSION = PAGE)
);
GO

CREATE INDEX ix_stg_energy_1d_staged ON sync.stg_energy_1d (staged_at);
GO

CREATE PROCEDURE sync.get_state
  @stream varchar(64) = NULL
AS
BEGIN
  SET NOCOUNT ON;
  -- One row per stream (all streams when @stream is NULL). No row = the stream never ran.
  SELECT stream, watermark, [cursor], updated_at, last_error
    FROM sync.sync_state
   WHERE @stream IS NULL OR stream = @stream
   ORDER BY stream;
END;
GO

CREATE PROCEDURE sync.set_state
  @stream varchar(64),
  @watermark datetime2(6) = NULL,
  @cursor nvarchar(200) = NULL
AS
BEGIN
  SET NOCOUNT ON;
  -- Records a successful write: NULL @watermark keeps the old watermark, [cursor] is replaced
  -- (NULL clears it), last_error is cleared. Runs inside the caller's transaction.
  SET XACT_ABORT ON;
  IF EXISTS (SELECT 1 FROM sync.sync_state WITH (UPDLOCK, HOLDLOCK) WHERE stream = @stream)
    UPDATE sync.sync_state
       SET watermark = COALESCE(@watermark, watermark), [cursor] = @cursor,
           updated_at = SYSUTCDATETIME(), last_error = NULL
     WHERE stream = @stream;
  ELSE
    INSERT sync.sync_state (stream, watermark, [cursor], updated_at, last_error)
    VALUES (@stream, @watermark, @cursor, SYSUTCDATETIME(), NULL);
END;
GO

CREATE PROCEDURE sync.save_error
  @stream varchar(64),
  @message nvarchar(max)
AS
BEGIN
  SET NOCOUNT ON;
  -- Stores the last error text of a stream (truncated to 2000 characters). updated_at keeps meaning
  -- "last successful write", so it is not touched for an existing row.
  SET XACT_ABORT ON;
  BEGIN TRANSACTION;
  IF EXISTS (SELECT 1 FROM sync.sync_state WITH (UPDLOCK, HOLDLOCK) WHERE stream = @stream)
    UPDATE sync.sync_state SET last_error = LEFT(@message, 2000) WHERE stream = @stream;
  ELSE
    INSERT sync.sync_state (stream, watermark, [cursor], last_error)
    VALUES (@stream, NULL, NULL, LEFT(@message, 2000));
  COMMIT TRANSACTION;
END;
GO

CREATE PROCEDURE sync.upsert_meta_site
  @rows sync.tt_site READONLY
AS
BEGIN
  SET NOCOUNT ON;
  -- Upsert by explicit id; never deletes. Rows that are identical are not rewritten.
  SET XACT_ABORT ON;
  BEGIN TRANSACTION;
  UPDATE t SET [name] = s.[name], [timezone] = s.[timezone], [created_at] = s.[created_at]
    FROM dbo.site AS t
    JOIN @rows AS s ON s.[id] = t.[id]
   WHERE EXISTS (SELECT s.[name], s.[timezone], s.[created_at] EXCEPT SELECT t.[name], t.[timezone], t.[created_at]);
  INSERT dbo.site ([id], [name], [timezone], [created_at])
  SELECT s.[id], s.[name], s.[timezone], s.[created_at]
    FROM @rows AS s
   WHERE NOT EXISTS (SELECT 1 FROM dbo.site AS t WITH (UPDLOCK, HOLDLOCK) WHERE t.[id] = s.[id]);
  COMMIT TRANSACTION;
END;
GO

CREATE PROCEDURE sync.upsert_meta_device
  @rows sync.tt_device READONLY
AS
BEGIN
  SET NOCOUNT ON;
  -- Upsert by explicit id; never deletes. Rows that are identical are not rewritten.
  SET XACT_ABORT ON;
  BEGIN TRANSACTION;
  UPDATE t SET [site_id] = s.[site_id], [name] = s.[name], [template] = s.[template], [unit_id] = s.[unit_id], [connection] = s.[connection], [enabled] = s.[enabled], [meta] = s.[meta]
    FROM dbo.device AS t
    JOIN @rows AS s ON s.[id] = t.[id]
   WHERE EXISTS (SELECT s.[site_id], s.[name], s.[template], s.[unit_id], s.[connection], s.[enabled], s.[meta] EXCEPT SELECT t.[site_id], t.[name], t.[template], t.[unit_id], t.[connection], t.[enabled], t.[meta]);
  INSERT dbo.device ([id], [site_id], [name], [template], [unit_id], [connection], [enabled], [meta])
  SELECT s.[id], s.[site_id], s.[name], s.[template], s.[unit_id], s.[connection], s.[enabled], s.[meta]
    FROM @rows AS s
   WHERE NOT EXISTS (SELECT 1 FROM dbo.device AS t WITH (UPDLOCK, HOLDLOCK) WHERE t.[id] = s.[id]);
  COMMIT TRANSACTION;
END;
GO

CREATE PROCEDURE sync.upsert_meta_tag
  @rows sync.tt_tag READONLY
AS
BEGIN
  SET NOCOUNT ON;
  -- Upsert by explicit id; never deletes. Rows that are identical are not rewritten.
  SET XACT_ABORT ON;
  BEGIN TRANSACTION;
  UPDATE t SET [device_id] = s.[device_id], [key] = s.[key], [unit] = s.[unit], [is_counter] = s.[is_counter], [meta] = s.[meta]
    FROM dbo.tag AS t
    JOIN @rows AS s ON s.[id] = t.[id]
   WHERE EXISTS (SELECT s.[device_id], s.[key], s.[unit], s.[is_counter], s.[meta] EXCEPT SELECT t.[device_id], t.[key], t.[unit], t.[is_counter], t.[meta]);
  INSERT dbo.tag ([id], [device_id], [key], [unit], [is_counter], [meta])
  SELECT s.[id], s.[device_id], s.[key], s.[unit], s.[is_counter], s.[meta]
    FROM @rows AS s
   WHERE NOT EXISTS (SELECT 1 FROM dbo.tag AS t WITH (UPDLOCK, HOLDLOCK) WHERE t.[id] = s.[id]);
  COMMIT TRANSACTION;
END;
GO

CREATE PROCEDURE sync.upsert_meta_config_revision
  @rows sync.tt_config_revision READONLY
AS
BEGIN
  SET NOCOUNT ON;
  -- Insert-if-missing by explicit id; an existing revision is immutable and is never updated.
  SET XACT_ABORT ON;
  BEGIN TRANSACTION;
  INSERT dbo.config_revision ([id], [site_id], [sha256], [spec], [first_applied_at])
  SELECT s.[id], s.[site_id], s.[sha256], s.[spec], s.[first_applied_at]
    FROM @rows AS s
   WHERE NOT EXISTS (SELECT 1 FROM dbo.config_revision AS t WITH (UPDLOCK, HOLDLOCK) WHERE t.[id] = s.[id]);
  COMMIT TRANSACTION;
END;
GO

CREATE PROCEDURE sync.upsert_meta
  @sites sync.tt_site READONLY,
  @devices sync.tt_device READONLY,
  @tags sync.tt_tag READONLY,
  @config_revisions sync.tt_config_revision READONLY,
  @stream varchar(64) = N'meta'
AS
BEGIN
  SET NOCOUNT ON;
  -- The whole meta set in dependency order, ONE transaction (Target.ApplyMeta). Touches the
  -- state row of @stream (no watermark) unless @stream is NULL.
  SET XACT_ABORT ON;
  BEGIN TRANSACTION;
  EXEC sync.upsert_meta_site @rows = @sites;
  EXEC sync.upsert_meta_device @rows = @devices;
  EXEC sync.upsert_meta_tag @rows = @tags;
  EXEC sync.upsert_meta_config_revision @rows = @config_revisions;
  IF @stream IS NOT NULL EXEC sync.set_state @stream = @stream;
  COMMIT TRANSACTION;
END;
GO

CREATE PROCEDURE sync.append_counter_reading
  @rows sync.tt_counter_reading READONLY,
  @stream varchar(64) = NULL,
  @watermark datetime2(6) = NULL,
  @cursor nvarchar(200) = NULL
AS
BEGIN
  SET NOCOUNT ON;
  -- Insert-if-missing by primary key (no MERGE) and, in the SAME transaction, advance sync_state of
  -- @stream (skipped when @stream is NULL). Returns one row: inserted = rows actually inserted.
  SET XACT_ABORT ON;
  DECLARE @inserted int;
  BEGIN TRANSACTION;
  INSERT dbo.counter_reading ([time], [tag_id], [value], [quality])
  SELECT s.[time], s.[tag_id], s.[value], s.[quality]
    FROM @rows AS s
   WHERE NOT EXISTS (SELECT 1 FROM dbo.counter_reading AS t WITH (UPDLOCK, HOLDLOCK) WHERE t.[tag_id] = s.[tag_id] AND t.[time] = s.[time]);
  SET @inserted = @@ROWCOUNT;
  IF @stream IS NOT NULL EXEC sync.set_state @stream = @stream, @watermark = @watermark, @cursor = @cursor;
  COMMIT TRANSACTION;
  SELECT @inserted AS inserted;
END;
GO

CREATE PROCEDURE sync.append_sample_1m
  @rows sync.tt_sample_1m READONLY,
  @stream varchar(64) = NULL,
  @watermark datetime2(6) = NULL,
  @cursor nvarchar(200) = NULL
AS
BEGIN
  SET NOCOUNT ON;
  -- Insert-if-missing by primary key (no MERGE) and, in the SAME transaction, advance sync_state of
  -- @stream (skipped when @stream is NULL). Returns one row: inserted = rows actually inserted.
  SET XACT_ABORT ON;
  DECLARE @inserted int;
  BEGIN TRANSACTION;
  INSERT dbo.sample_1m ([bucket], [tag_id], [avg], [min], [max], [n_good], [n_total], [quality])
  SELECT s.[bucket], s.[tag_id], s.[avg], s.[min], s.[max], s.[n_good], s.[n_total], s.[quality]
    FROM @rows AS s
   WHERE NOT EXISTS (SELECT 1 FROM dbo.sample_1m AS t WITH (UPDLOCK, HOLDLOCK) WHERE t.[tag_id] = s.[tag_id] AND t.[bucket] = s.[bucket]);
  SET @inserted = @@ROWCOUNT;
  IF @stream IS NOT NULL EXEC sync.set_state @stream = @stream, @watermark = @watermark, @cursor = @cursor;
  COMMIT TRANSACTION;
  SELECT @inserted AS inserted;
END;
GO

CREATE PROCEDURE sync.append_event
  @rows sync.tt_event READONLY,
  @stream varchar(64) = NULL,
  @watermark datetime2(6) = NULL,
  @cursor nvarchar(200) = NULL
AS
BEGIN
  SET NOCOUNT ON;
  -- Insert-if-missing by primary key (no MERGE) and, in the SAME transaction, advance sync_state of
  -- @stream (skipped when @stream is NULL). Returns one row: inserted = rows actually inserted.
  SET XACT_ABORT ON;
  DECLARE @inserted int;
  BEGIN TRANSACTION;
  INSERT dbo.event ([id], [time], [device_id], [kind], [detail])
  SELECT s.[id], s.[time], s.[device_id], s.[kind], s.[detail]
    FROM @rows AS s
   WHERE NOT EXISTS (SELECT 1 FROM dbo.event AS t WITH (UPDLOCK, HOLDLOCK) WHERE t.[id] = s.[id] AND t.[time] = s.[time]);
  SET @inserted = @@ROWCOUNT;
  IF @stream IS NOT NULL EXEC sync.set_state @stream = @stream, @watermark = @watermark, @cursor = @cursor;
  COMMIT TRANSACTION;
  SELECT @inserted AS inserted;
END;
GO

CREATE PROCEDURE sync.stage_energy_1m
  @run_id varchar(64),
  @rows sync.tt_energy_1m READONLY
AS
BEGIN
  SET NOCOUNT ON;
  -- Adds rows to the staging area of run @run_id (any number of calls; a repeated row is ignored).
  SET XACT_ABORT ON;
  BEGIN TRANSACTION;
  INSERT sync.stg_energy_1m (run_id, [bucket], [tag_id], [delta], [span_minutes], [status], [prev_value], [cur_value], [prev_time], [cur_time])
  SELECT @run_id, s.[bucket], s.[tag_id], s.[delta], s.[span_minutes], s.[status], s.[prev_value], s.[cur_value], s.[prev_time], s.[cur_time]
    FROM @rows AS s
   WHERE NOT EXISTS (SELECT 1 FROM sync.stg_energy_1m AS t WITH (UPDLOCK, HOLDLOCK) WHERE t.[run_id] = @run_id AND t.[tag_id] = s.[tag_id] AND t.[bucket] = s.[bucket]);
  COMMIT TRANSACTION;
END;
GO

CREATE PROCEDURE sync.apply_energy_1m
  @run_id varchar(64),
  @from datetime2(6),
  @to datetime2(6),
  @stream varchar(64) = NULL,
  @watermark datetime2(6) = NULL,
  @cursor nvarchar(200) = NULL,
  @staged_tags_only bit = 0
AS
BEGIN
  SET NOCOUNT ON;
  -- Range replace of [@from, @to) in ONE transaction: delete the range (only the tags present in the
  -- stage when @staged_tags_only = 1), insert the staged rows, clear the stage of @run_id, advance
  -- sync_state of @stream (skipped when NULL). Any error (CHECK, FK, ...) rolls back all of it, so the
  -- old range and the old state stay intact. Returns one row: deleted, inserted.
  SET XACT_ABORT ON;
  DECLARE @deleted int, @inserted int;
  IF @from >= @to THROW 50001, N'apply: empty range (@from >= @to)', 1;
  BEGIN TRANSACTION;
  IF EXISTS (SELECT 1 FROM sync.stg_energy_1m WHERE run_id = @run_id AND ([bucket] < @from OR [bucket] >= @to))
    THROW 50002, N'apply: stage holds rows outside [@from, @to)', 1;
  DELETE t
    FROM dbo.energy_1m AS t
   WHERE t.[bucket] >= @from AND t.[bucket] < @to
     AND (@staged_tags_only = 0 OR EXISTS (SELECT 1 FROM sync.stg_energy_1m AS g WHERE g.[run_id] = @run_id AND g.[tag_id] = t.[tag_id]));
  SET @deleted = @@ROWCOUNT;
  INSERT dbo.energy_1m ([bucket], [tag_id], [delta], [span_minutes], [status], [prev_value], [cur_value], [prev_time], [cur_time])
  SELECT g.[bucket], g.[tag_id], g.[delta], g.[span_minutes], g.[status], g.[prev_value], g.[cur_value], g.[prev_time], g.[cur_time]
    FROM sync.stg_energy_1m AS g
   WHERE g.[run_id] = @run_id;
  SET @inserted = @@ROWCOUNT;
  DELETE FROM sync.stg_energy_1m WHERE run_id = @run_id;
  IF @stream IS NOT NULL EXEC sync.set_state @stream = @stream, @watermark = @watermark, @cursor = @cursor;
  COMMIT TRANSACTION;
  SELECT @deleted AS deleted, @inserted AS inserted;
END;
GO

CREATE PROCEDURE sync.stage_sample_1h
  @run_id varchar(64),
  @rows sync.tt_sample_rollup READONLY
AS
BEGIN
  SET NOCOUNT ON;
  -- Adds rows to the staging area of run @run_id (any number of calls; a repeated row is ignored).
  SET XACT_ABORT ON;
  BEGIN TRANSACTION;
  INSERT sync.stg_sample_1h (run_id, [bucket], [tag_id], [avg], [min], [max], [n_good], [n_total], [n_minutes])
  SELECT @run_id, s.[bucket], s.[tag_id], s.[avg], s.[min], s.[max], s.[n_good], s.[n_total], s.[n_minutes]
    FROM @rows AS s
   WHERE NOT EXISTS (SELECT 1 FROM sync.stg_sample_1h AS t WITH (UPDLOCK, HOLDLOCK) WHERE t.[run_id] = @run_id AND t.[tag_id] = s.[tag_id] AND t.[bucket] = s.[bucket]);
  COMMIT TRANSACTION;
END;
GO

CREATE PROCEDURE sync.apply_sample_1h
  @run_id varchar(64),
  @from datetime2(6),
  @to datetime2(6),
  @stream varchar(64) = NULL,
  @watermark datetime2(6) = NULL,
  @cursor nvarchar(200) = NULL,
  @staged_tags_only bit = 0
AS
BEGIN
  SET NOCOUNT ON;
  -- Range replace of [@from, @to) in ONE transaction: delete the range (only the tags present in the
  -- stage when @staged_tags_only = 1), insert the staged rows, clear the stage of @run_id, advance
  -- sync_state of @stream (skipped when NULL). Any error (CHECK, FK, ...) rolls back all of it, so the
  -- old range and the old state stay intact. Returns one row: deleted, inserted.
  SET XACT_ABORT ON;
  DECLARE @deleted int, @inserted int;
  IF @from >= @to THROW 50001, N'apply: empty range (@from >= @to)', 1;
  BEGIN TRANSACTION;
  IF EXISTS (SELECT 1 FROM sync.stg_sample_1h WHERE run_id = @run_id AND ([bucket] < @from OR [bucket] >= @to))
    THROW 50002, N'apply: stage holds rows outside [@from, @to)', 1;
  DELETE t
    FROM dbo.sample_1h AS t
   WHERE t.[bucket] >= @from AND t.[bucket] < @to
     AND (@staged_tags_only = 0 OR EXISTS (SELECT 1 FROM sync.stg_sample_1h AS g WHERE g.[run_id] = @run_id AND g.[tag_id] = t.[tag_id]));
  SET @deleted = @@ROWCOUNT;
  INSERT dbo.sample_1h ([bucket], [tag_id], [avg], [min], [max], [n_good], [n_total], [n_minutes])
  SELECT g.[bucket], g.[tag_id], g.[avg], g.[min], g.[max], g.[n_good], g.[n_total], g.[n_minutes]
    FROM sync.stg_sample_1h AS g
   WHERE g.[run_id] = @run_id;
  SET @inserted = @@ROWCOUNT;
  DELETE FROM sync.stg_sample_1h WHERE run_id = @run_id;
  IF @stream IS NOT NULL EXEC sync.set_state @stream = @stream, @watermark = @watermark, @cursor = @cursor;
  COMMIT TRANSACTION;
  SELECT @deleted AS deleted, @inserted AS inserted;
END;
GO

CREATE PROCEDURE sync.stage_sample_1d
  @run_id varchar(64),
  @rows sync.tt_sample_rollup READONLY
AS
BEGIN
  SET NOCOUNT ON;
  -- Adds rows to the staging area of run @run_id (any number of calls; a repeated row is ignored).
  SET XACT_ABORT ON;
  BEGIN TRANSACTION;
  INSERT sync.stg_sample_1d (run_id, [bucket], [tag_id], [avg], [min], [max], [n_good], [n_total], [n_minutes])
  SELECT @run_id, s.[bucket], s.[tag_id], s.[avg], s.[min], s.[max], s.[n_good], s.[n_total], s.[n_minutes]
    FROM @rows AS s
   WHERE NOT EXISTS (SELECT 1 FROM sync.stg_sample_1d AS t WITH (UPDLOCK, HOLDLOCK) WHERE t.[run_id] = @run_id AND t.[tag_id] = s.[tag_id] AND t.[bucket] = s.[bucket]);
  COMMIT TRANSACTION;
END;
GO

CREATE PROCEDURE sync.apply_sample_1d
  @run_id varchar(64),
  @from datetime2(6),
  @to datetime2(6),
  @stream varchar(64) = NULL,
  @watermark datetime2(6) = NULL,
  @cursor nvarchar(200) = NULL,
  @staged_tags_only bit = 0
AS
BEGIN
  SET NOCOUNT ON;
  -- Range replace of [@from, @to) in ONE transaction: delete the range (only the tags present in the
  -- stage when @staged_tags_only = 1), insert the staged rows, clear the stage of @run_id, advance
  -- sync_state of @stream (skipped when NULL). Any error (CHECK, FK, ...) rolls back all of it, so the
  -- old range and the old state stay intact. Returns one row: deleted, inserted.
  SET XACT_ABORT ON;
  DECLARE @deleted int, @inserted int;
  IF @from >= @to THROW 50001, N'apply: empty range (@from >= @to)', 1;
  BEGIN TRANSACTION;
  IF EXISTS (SELECT 1 FROM sync.stg_sample_1d WHERE run_id = @run_id AND ([bucket] < @from OR [bucket] >= @to))
    THROW 50002, N'apply: stage holds rows outside [@from, @to)', 1;
  DELETE t
    FROM dbo.sample_1d AS t
   WHERE t.[bucket] >= @from AND t.[bucket] < @to
     AND (@staged_tags_only = 0 OR EXISTS (SELECT 1 FROM sync.stg_sample_1d AS g WHERE g.[run_id] = @run_id AND g.[tag_id] = t.[tag_id]));
  SET @deleted = @@ROWCOUNT;
  INSERT dbo.sample_1d ([bucket], [tag_id], [avg], [min], [max], [n_good], [n_total], [n_minutes])
  SELECT g.[bucket], g.[tag_id], g.[avg], g.[min], g.[max], g.[n_good], g.[n_total], g.[n_minutes]
    FROM sync.stg_sample_1d AS g
   WHERE g.[run_id] = @run_id;
  SET @inserted = @@ROWCOUNT;
  DELETE FROM sync.stg_sample_1d WHERE run_id = @run_id;
  IF @stream IS NOT NULL EXEC sync.set_state @stream = @stream, @watermark = @watermark, @cursor = @cursor;
  COMMIT TRANSACTION;
  SELECT @deleted AS deleted, @inserted AS inserted;
END;
GO

CREATE PROCEDURE sync.stage_energy_1h
  @run_id varchar(64),
  @rows sync.tt_energy_rollup READONLY
AS
BEGIN
  SET NOCOUNT ON;
  -- Adds rows to the staging area of run @run_id (any number of calls; a repeated row is ignored).
  SET XACT_ABORT ON;
  BEGIN TRANSACTION;
  INSERT sync.stg_energy_1h (run_id, [bucket], [tag_id], [energy], [n_ok], [n_gap], [n_reset], [minutes])
  SELECT @run_id, s.[bucket], s.[tag_id], s.[energy], s.[n_ok], s.[n_gap], s.[n_reset], s.[minutes]
    FROM @rows AS s
   WHERE NOT EXISTS (SELECT 1 FROM sync.stg_energy_1h AS t WITH (UPDLOCK, HOLDLOCK) WHERE t.[run_id] = @run_id AND t.[tag_id] = s.[tag_id] AND t.[bucket] = s.[bucket]);
  COMMIT TRANSACTION;
END;
GO

CREATE PROCEDURE sync.apply_energy_1h
  @run_id varchar(64),
  @from datetime2(6),
  @to datetime2(6),
  @stream varchar(64) = NULL,
  @watermark datetime2(6) = NULL,
  @cursor nvarchar(200) = NULL,
  @staged_tags_only bit = 0
AS
BEGIN
  SET NOCOUNT ON;
  -- Range replace of [@from, @to) in ONE transaction: delete the range (only the tags present in the
  -- stage when @staged_tags_only = 1), insert the staged rows, clear the stage of @run_id, advance
  -- sync_state of @stream (skipped when NULL). Any error (CHECK, FK, ...) rolls back all of it, so the
  -- old range and the old state stay intact. Returns one row: deleted, inserted.
  SET XACT_ABORT ON;
  DECLARE @deleted int, @inserted int;
  IF @from >= @to THROW 50001, N'apply: empty range (@from >= @to)', 1;
  BEGIN TRANSACTION;
  IF EXISTS (SELECT 1 FROM sync.stg_energy_1h WHERE run_id = @run_id AND ([bucket] < @from OR [bucket] >= @to))
    THROW 50002, N'apply: stage holds rows outside [@from, @to)', 1;
  DELETE t
    FROM dbo.energy_1h AS t
   WHERE t.[bucket] >= @from AND t.[bucket] < @to
     AND (@staged_tags_only = 0 OR EXISTS (SELECT 1 FROM sync.stg_energy_1h AS g WHERE g.[run_id] = @run_id AND g.[tag_id] = t.[tag_id]));
  SET @deleted = @@ROWCOUNT;
  INSERT dbo.energy_1h ([bucket], [tag_id], [energy], [n_ok], [n_gap], [n_reset], [minutes])
  SELECT g.[bucket], g.[tag_id], g.[energy], g.[n_ok], g.[n_gap], g.[n_reset], g.[minutes]
    FROM sync.stg_energy_1h AS g
   WHERE g.[run_id] = @run_id;
  SET @inserted = @@ROWCOUNT;
  DELETE FROM sync.stg_energy_1h WHERE run_id = @run_id;
  IF @stream IS NOT NULL EXEC sync.set_state @stream = @stream, @watermark = @watermark, @cursor = @cursor;
  COMMIT TRANSACTION;
  SELECT @deleted AS deleted, @inserted AS inserted;
END;
GO

CREATE PROCEDURE sync.stage_energy_1d
  @run_id varchar(64),
  @rows sync.tt_energy_rollup READONLY
AS
BEGIN
  SET NOCOUNT ON;
  -- Adds rows to the staging area of run @run_id (any number of calls; a repeated row is ignored).
  SET XACT_ABORT ON;
  BEGIN TRANSACTION;
  INSERT sync.stg_energy_1d (run_id, [bucket], [tag_id], [energy], [n_ok], [n_gap], [n_reset], [minutes])
  SELECT @run_id, s.[bucket], s.[tag_id], s.[energy], s.[n_ok], s.[n_gap], s.[n_reset], s.[minutes]
    FROM @rows AS s
   WHERE NOT EXISTS (SELECT 1 FROM sync.stg_energy_1d AS t WITH (UPDLOCK, HOLDLOCK) WHERE t.[run_id] = @run_id AND t.[tag_id] = s.[tag_id] AND t.[bucket] = s.[bucket]);
  COMMIT TRANSACTION;
END;
GO

CREATE PROCEDURE sync.apply_energy_1d
  @run_id varchar(64),
  @from datetime2(6),
  @to datetime2(6),
  @stream varchar(64) = NULL,
  @watermark datetime2(6) = NULL,
  @cursor nvarchar(200) = NULL,
  @staged_tags_only bit = 0
AS
BEGIN
  SET NOCOUNT ON;
  -- Range replace of [@from, @to) in ONE transaction: delete the range (only the tags present in the
  -- stage when @staged_tags_only = 1), insert the staged rows, clear the stage of @run_id, advance
  -- sync_state of @stream (skipped when NULL). Any error (CHECK, FK, ...) rolls back all of it, so the
  -- old range and the old state stay intact. Returns one row: deleted, inserted.
  SET XACT_ABORT ON;
  DECLARE @deleted int, @inserted int;
  IF @from >= @to THROW 50001, N'apply: empty range (@from >= @to)', 1;
  BEGIN TRANSACTION;
  IF EXISTS (SELECT 1 FROM sync.stg_energy_1d WHERE run_id = @run_id AND ([bucket] < @from OR [bucket] >= @to))
    THROW 50002, N'apply: stage holds rows outside [@from, @to)', 1;
  DELETE t
    FROM dbo.energy_1d AS t
   WHERE t.[bucket] >= @from AND t.[bucket] < @to
     AND (@staged_tags_only = 0 OR EXISTS (SELECT 1 FROM sync.stg_energy_1d AS g WHERE g.[run_id] = @run_id AND g.[tag_id] = t.[tag_id]));
  SET @deleted = @@ROWCOUNT;
  INSERT dbo.energy_1d ([bucket], [tag_id], [energy], [n_ok], [n_gap], [n_reset], [minutes])
  SELECT g.[bucket], g.[tag_id], g.[energy], g.[n_ok], g.[n_gap], g.[n_reset], g.[minutes]
    FROM sync.stg_energy_1d AS g
   WHERE g.[run_id] = @run_id;
  SET @inserted = @@ROWCOUNT;
  DELETE FROM sync.stg_energy_1d WHERE run_id = @run_id;
  IF @stream IS NOT NULL EXEC sync.set_state @stream = @stream, @watermark = @watermark, @cursor = @cursor;
  COMMIT TRANSACTION;
  SELECT @deleted AS deleted, @inserted AS inserted;
END;
GO

CREATE PROCEDURE sync.purge_stale_stage
  @older_than_minutes int
AS
BEGIN
  SET NOCOUNT ON;
  -- Removes staged rows older than @older_than_minutes (a crash between stage and apply).
  -- Returns one row: purged = rows removed.
  SET XACT_ABORT ON;
  DECLARE @cutoff datetime2(6) = DATEADD(minute, -@older_than_minutes, SYSUTCDATETIME()), @n bigint = 0;
  BEGIN TRANSACTION;
  DELETE FROM sync.stg_energy_1m WHERE staged_at < @cutoff;
  SET @n += @@ROWCOUNT;
  DELETE FROM sync.stg_sample_1h WHERE staged_at < @cutoff;
  SET @n += @@ROWCOUNT;
  DELETE FROM sync.stg_sample_1d WHERE staged_at < @cutoff;
  SET @n += @@ROWCOUNT;
  DELETE FROM sync.stg_energy_1h WHERE staged_at < @cutoff;
  SET @n += @@ROWCOUNT;
  DELETE FROM sync.stg_energy_1d WHERE staged_at < @cutoff;
  SET @n += @@ROWCOUNT;
  COMMIT TRANSACTION;
  SELECT @n AS purged;
END;
GO

CREATE PROCEDURE sync.fingerprint_sample_1m
  @from datetime2(6),
  @to datetime2(6),
  @tag_ids nvarchar(max) = NULL
AS
BEGIN
  SET NOCOUNT ON;
  -- Exact, engine-independent aggregates per (tag_id, Karachi day) over [@from, @to) of sample_1m.
  -- @tag_ids: JSON array of tag ids (for example N'[1,2]'); NULL = all tags.
  -- [day] is the UTC start of the Karachi day (contract rule 3). Floats are returned as float(53),
  -- sums as bigint/decimal(38,0), times as datetime2(6): the caller formats them identically on both engines.
  SELECT x.[tag_id],
         d.[day],
         COUNT_BIG(*) AS [n],
         SUM(CAST(x.[n_good] AS bigint)) AS [sum_n_good],
         SUM(CAST(x.[n_total] AS bigint)) AS [sum_n_total],
         SUM(CAST(x.[quality] AS bigint)) AS [sum_quality],
         MIN(x.[min]) AS [min_min],
         MAX(x.[max]) AS [max_max]
    FROM dbo.sample_1m AS x
   CROSS APPLY (SELECT DATEADD(hour, -5, CAST(CAST(DATEADD(hour, 5, x.[bucket]) AS date) AS datetime2(6))) AS [day]) AS d
   WHERE x.[bucket] >= @from AND x.[bucket] < @to
     AND (@tag_ids IS NULL OR x.[tag_id] IN (SELECT CAST(j.[value] AS int) FROM OPENJSON(@tag_ids) AS j))
   GROUP BY x.[tag_id], d.[day]
   ORDER BY x.[tag_id], d.[day];
END;
GO

CREATE PROCEDURE sync.fingerprint_counter_reading
  @from datetime2(6),
  @to datetime2(6),
  @tag_ids nvarchar(max) = NULL
AS
BEGIN
  SET NOCOUNT ON;
  -- Exact, engine-independent aggregates per (tag_id, Karachi day) over [@from, @to) of counter_reading.
  -- @tag_ids: JSON array of tag ids (for example N'[1,2]'); NULL = all tags.
  -- [day] is the UTC start of the Karachi day (contract rule 3). Floats are returned as float(53),
  -- sums as bigint/decimal(38,0), times as datetime2(6): the caller formats them identically on both engines.
  SELECT x.[tag_id],
         d.[day],
         COUNT_BIG(*) AS [n],
         SUM(x.[value]) AS [sum_value],
         SUM(CAST(x.[quality] AS bigint)) AS [sum_quality],
         MAX(x.[time]) AS [max_time]
    FROM dbo.counter_reading AS x
   CROSS APPLY (SELECT DATEADD(hour, -5, CAST(CAST(DATEADD(hour, 5, x.[time]) AS date) AS datetime2(6))) AS [day]) AS d
   WHERE x.[time] >= @from AND x.[time] < @to
     AND (@tag_ids IS NULL OR x.[tag_id] IN (SELECT CAST(j.[value] AS int) FROM OPENJSON(@tag_ids) AS j))
   GROUP BY x.[tag_id], d.[day]
   ORDER BY x.[tag_id], d.[day];
END;
GO

CREATE PROCEDURE sync.fingerprint_energy_1m
  @from datetime2(6),
  @to datetime2(6),
  @tag_ids nvarchar(max) = NULL
AS
BEGIN
  SET NOCOUNT ON;
  -- Exact, engine-independent aggregates per (tag_id, Karachi day) over [@from, @to) of energy_1m.
  -- @tag_ids: JSON array of tag ids (for example N'[1,2]'); NULL = all tags.
  -- [day] is the UTC start of the Karachi day (contract rule 3). Floats are returned as float(53),
  -- sums as bigint/decimal(38,0), times as datetime2(6): the caller formats them identically on both engines.
  SELECT x.[tag_id],
         d.[day],
         COUNT_BIG(*) AS [n],
         SUM(x.[delta]) AS [sum_delta],
         SUM(CAST(x.[status] AS bigint)) AS [sum_status],
         SUM(CAST(x.[span_minutes] AS bigint)) AS [sum_span_minutes],
         MAX(x.[cur_time]) AS [max_cur_time]
    FROM dbo.energy_1m AS x
   CROSS APPLY (SELECT DATEADD(hour, -5, CAST(CAST(DATEADD(hour, 5, x.[bucket]) AS date) AS datetime2(6))) AS [day]) AS d
   WHERE x.[bucket] >= @from AND x.[bucket] < @to
     AND (@tag_ids IS NULL OR x.[tag_id] IN (SELECT CAST(j.[value] AS int) FROM OPENJSON(@tag_ids) AS j))
   GROUP BY x.[tag_id], d.[day]
   ORDER BY x.[tag_id], d.[day];
END;
GO

CREATE PROCEDURE sync.fingerprint_event
  @from datetime2(6),
  @to datetime2(6)
AS
BEGIN
  SET NOCOUNT ON;
  -- Exact, engine-independent aggregates per Karachi day over [@from, @to) of event.
  -- [day] is the UTC start of the Karachi day (contract rule 3). Floats are returned as float(53),
  -- sums as bigint/decimal(38,0), times as datetime2(6): the caller formats them identically on both engines.
  SELECT CAST(0 AS int) AS [tag_id],
         d.[day],
         COUNT_BIG(*) AS [n],
         MAX(x.[time]) AS [max_time]
    FROM dbo.event AS x
   CROSS APPLY (SELECT DATEADD(hour, -5, CAST(CAST(DATEADD(hour, 5, x.[time]) AS date) AS datetime2(6))) AS [day]) AS d
   WHERE x.[time] >= @from AND x.[time] < @to
   GROUP BY d.[day]
   ORDER BY d.[day];
END;
GO

CREATE PROCEDURE sync.fingerprint_sample_1h
  @from datetime2(6),
  @to datetime2(6),
  @tag_ids nvarchar(max) = NULL
AS
BEGIN
  SET NOCOUNT ON;
  -- Exact, engine-independent aggregates per (tag_id, Karachi day) over [@from, @to) of sample_1h.
  -- @tag_ids: JSON array of tag ids (for example N'[1,2]'); NULL = all tags.
  -- [day] is the UTC start of the Karachi day (contract rule 3). Floats are returned as float(53),
  -- sums as bigint/decimal(38,0), times as datetime2(6): the caller formats them identically on both engines.
  SELECT x.[tag_id],
         d.[day],
         COUNT_BIG(*) AS [n],
         SUM(x.[n_good]) AS [sum_n_good],
         SUM(x.[n_total]) AS [sum_n_total],
         SUM(x.[n_minutes]) AS [sum_n_minutes],
         MIN(x.[min]) AS [min_min],
         MAX(x.[max]) AS [max_max]
    FROM dbo.sample_1h AS x
   CROSS APPLY (SELECT DATEADD(hour, -5, CAST(CAST(DATEADD(hour, 5, x.[bucket]) AS date) AS datetime2(6))) AS [day]) AS d
   WHERE x.[bucket] >= @from AND x.[bucket] < @to
     AND (@tag_ids IS NULL OR x.[tag_id] IN (SELECT CAST(j.[value] AS int) FROM OPENJSON(@tag_ids) AS j))
   GROUP BY x.[tag_id], d.[day]
   ORDER BY x.[tag_id], d.[day];
END;
GO

CREATE PROCEDURE sync.fingerprint_sample_1d
  @from datetime2(6),
  @to datetime2(6),
  @tag_ids nvarchar(max) = NULL
AS
BEGIN
  SET NOCOUNT ON;
  -- Exact, engine-independent aggregates per (tag_id, Karachi day) over [@from, @to) of sample_1d.
  -- @tag_ids: JSON array of tag ids (for example N'[1,2]'); NULL = all tags.
  -- [day] is the UTC start of the Karachi day (contract rule 3). Floats are returned as float(53),
  -- sums as bigint/decimal(38,0), times as datetime2(6): the caller formats them identically on both engines.
  SELECT x.[tag_id],
         d.[day],
         COUNT_BIG(*) AS [n],
         SUM(x.[n_good]) AS [sum_n_good],
         SUM(x.[n_total]) AS [sum_n_total],
         SUM(x.[n_minutes]) AS [sum_n_minutes],
         MIN(x.[min]) AS [min_min],
         MAX(x.[max]) AS [max_max]
    FROM dbo.sample_1d AS x
   CROSS APPLY (SELECT DATEADD(hour, -5, CAST(CAST(DATEADD(hour, 5, x.[bucket]) AS date) AS datetime2(6))) AS [day]) AS d
   WHERE x.[bucket] >= @from AND x.[bucket] < @to
     AND (@tag_ids IS NULL OR x.[tag_id] IN (SELECT CAST(j.[value] AS int) FROM OPENJSON(@tag_ids) AS j))
   GROUP BY x.[tag_id], d.[day]
   ORDER BY x.[tag_id], d.[day];
END;
GO

CREATE PROCEDURE sync.fingerprint_energy_1h
  @from datetime2(6),
  @to datetime2(6),
  @tag_ids nvarchar(max) = NULL
AS
BEGIN
  SET NOCOUNT ON;
  -- Exact, engine-independent aggregates per (tag_id, Karachi day) over [@from, @to) of energy_1h.
  -- @tag_ids: JSON array of tag ids (for example N'[1,2]'); NULL = all tags.
  -- [day] is the UTC start of the Karachi day (contract rule 3). Floats are returned as float(53),
  -- sums as bigint/decimal(38,0), times as datetime2(6): the caller formats them identically on both engines.
  SELECT x.[tag_id],
         d.[day],
         COUNT_BIG(*) AS [n],
         SUM(x.[energy]) AS [sum_energy],
         SUM(x.[n_ok]) AS [sum_n_ok],
         SUM(x.[n_gap]) AS [sum_n_gap],
         SUM(x.[n_reset]) AS [sum_n_reset],
         SUM(x.[minutes]) AS [sum_minutes]
    FROM dbo.energy_1h AS x
   CROSS APPLY (SELECT DATEADD(hour, -5, CAST(CAST(DATEADD(hour, 5, x.[bucket]) AS date) AS datetime2(6))) AS [day]) AS d
   WHERE x.[bucket] >= @from AND x.[bucket] < @to
     AND (@tag_ids IS NULL OR x.[tag_id] IN (SELECT CAST(j.[value] AS int) FROM OPENJSON(@tag_ids) AS j))
   GROUP BY x.[tag_id], d.[day]
   ORDER BY x.[tag_id], d.[day];
END;
GO

CREATE PROCEDURE sync.fingerprint_energy_1d
  @from datetime2(6),
  @to datetime2(6),
  @tag_ids nvarchar(max) = NULL
AS
BEGIN
  SET NOCOUNT ON;
  -- Exact, engine-independent aggregates per (tag_id, Karachi day) over [@from, @to) of energy_1d.
  -- @tag_ids: JSON array of tag ids (for example N'[1,2]'); NULL = all tags.
  -- [day] is the UTC start of the Karachi day (contract rule 3). Floats are returned as float(53),
  -- sums as bigint/decimal(38,0), times as datetime2(6): the caller formats them identically on both engines.
  SELECT x.[tag_id],
         d.[day],
         COUNT_BIG(*) AS [n],
         SUM(x.[energy]) AS [sum_energy],
         SUM(x.[n_ok]) AS [sum_n_ok],
         SUM(x.[n_gap]) AS [sum_n_gap],
         SUM(x.[n_reset]) AS [sum_n_reset],
         SUM(x.[minutes]) AS [sum_minutes]
    FROM dbo.energy_1d AS x
   CROSS APPLY (SELECT DATEADD(hour, -5, CAST(CAST(DATEADD(hour, 5, x.[bucket]) AS date) AS datetime2(6))) AS [day]) AS d
   WHERE x.[bucket] >= @from AND x.[bucket] < @to
     AND (@tag_ids IS NULL OR x.[tag_id] IN (SELECT CAST(j.[value] AS int) FROM OPENJSON(@tag_ids) AS j))
   GROUP BY x.[tag_id], d.[day]
   ORDER BY x.[tag_id], d.[day];
END;
GO

-- Freshness of the replica for report users: one row per stream. lag_seconds is the age of the
-- watermark (NULL for streams without one, e.g. meta); age_seconds is the time since the last successful
-- write; ok = 0 while the last attempt failed (the error text itself is not exposed to report users).
CREATE VIEW rpt.data_freshness AS
SELECT s.stream,
       s.watermark                                   AS watermark_utc,
       DATEADD(hour, 5, s.watermark)                 AS watermark_local,
       s.updated_at                                  AS updated_at_utc,
       DATEADD(hour, 5, s.updated_at)                AS updated_at_local,
       CASE WHEN s.watermark IS NULL THEN NULL
            ELSE DATEDIFF_BIG(second, s.watermark, SYSUTCDATETIME()) END AS lag_seconds,
       DATEDIFF_BIG(second, s.updated_at, SYSUTCDATETIME())              AS age_seconds,
       CAST(CASE WHEN s.last_error IS NULL THEN 1 ELSE 0 END AS bit)     AS ok
  FROM sync.sync_state AS s;
GO

-- Grants. EXECUTE on the schema covers the procedures; table types need their own EXECUTE grant.
GRANT EXECUTE ON SCHEMA::sync TO ems_sync_role;
GRANT EXECUTE ON TYPE::sync.tt_site TO ems_sync_role;
GRANT EXECUTE ON TYPE::sync.tt_device TO ems_sync_role;
GRANT EXECUTE ON TYPE::sync.tt_tag TO ems_sync_role;
GRANT EXECUTE ON TYPE::sync.tt_config_revision TO ems_sync_role;
GRANT EXECUTE ON TYPE::sync.tt_counter_reading TO ems_sync_role;
GRANT EXECUTE ON TYPE::sync.tt_sample_1m TO ems_sync_role;
GRANT EXECUTE ON TYPE::sync.tt_event TO ems_sync_role;
GRANT EXECUTE ON TYPE::sync.tt_energy_1m TO ems_sync_role;
GRANT EXECUTE ON TYPE::sync.tt_sample_rollup TO ems_sync_role;
GRANT EXECUTE ON TYPE::sync.tt_energy_rollup TO ems_sync_role;
GRANT SELECT ON SCHEMA::rpt TO ems_report_role;
GO
