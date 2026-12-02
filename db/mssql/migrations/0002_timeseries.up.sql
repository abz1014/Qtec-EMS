-- 0002_timeseries.up.sql : canonical SQL Server schema, part 2: sample, counter_reading, event.
-- Mirrors db/migrations/0001_init (PostgreSQL hypertables).
--
-- Quality codes (smallint), used by sample.quality and counter_reading.quality:
--   0 good, 2 comm_fail, 3 bad_value, 4 config_error (value is NULL for 2/3/4).
--   1 stale exists ONLY in the collector's live cache; it is never stored, so the CHECKs exclude it.
--
-- Physical design: clustered rowstore primary key (tag_id, time) with PAGE compression
-- (the equivalent of the columnstore policy, see docs/db-contract.md).
-- dbo.sample is filled only from option 3 (collector writes SQL Server directly).

CREATE TABLE dbo.sample (
  [time]   datetime2(6) NOT NULL,
  tag_id   int          NOT NULL,
  value    float(53)    NULL,                -- NULL when quality is not good
  quality  smallint     NOT NULL,
  CONSTRAINT pk_sample PRIMARY KEY CLUSTERED (tag_id, [time]) WITH (DATA_COMPRESSION = PAGE),
  CONSTRAINT fk_sample_tag FOREIGN KEY (tag_id) REFERENCES dbo.tag (id),
  CONSTRAINT sample_quality_check CHECK (quality IN (0, 2, 3, 4))
);
GO

CREATE TABLE dbo.counter_reading (
  [time]   datetime2(6)   NOT NULL,
  tag_id   int            NOT NULL,
  value    decimal(20, 0) NULL,              -- raw integer, e.g. Wh; NULL when quality is not good
  quality  smallint       NOT NULL,
  CONSTRAINT pk_counter_reading PRIMARY KEY CLUSTERED (tag_id, [time]) WITH (DATA_COMPRESSION = PAGE),
  CONSTRAINT fk_counter_reading_tag FOREIGN KEY (tag_id) REFERENCES dbo.tag (id),
  CONSTRAINT counter_reading_quality_check CHECK (quality IN (0, 2, 3, 4))
);
GO

-- id is the lowercase canonical uuid text. BIN2 makes the character classes below
-- code-point based, so uppercase hex is rejected and (time, id) order equals PostgreSQL's.
CREATE TABLE dbo.event (
  id         char(36)      COLLATE Latin1_General_100_BIN2 NOT NULL,
  [time]     datetime2(6)  NOT NULL,
  device_id  varchar(64)   COLLATE Latin1_General_100_BIN2 NULL,      -- NULL for service-level events
  kind       varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,  -- 'comm_fail', 'comm_restored', 'counter_reset', ...
  detail     nvarchar(max) NOT NULL CONSTRAINT df_event_detail DEFAULT (N'{}'),
  CONSTRAINT pk_event PRIMARY KEY CLUSTERED (id, [time]) WITH (DATA_COMPRESSION = PAGE),
  CONSTRAINT fk_event_device FOREIGN KEY (device_id) REFERENCES dbo.device (id),
  CONSTRAINT ck_event_id_format CHECK (id LIKE
    '[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'),
  CONSTRAINT ck_event_detail_json CHECK (ISJSON(detail) = 1)
);
GO

CREATE INDEX event_device_time_idx ON dbo.event (device_id, [time] DESC) WITH (DATA_COMPRESSION = PAGE);
GO

-- (time, id) is the keyset cursor of the event stream (sync and API).
CREATE INDEX event_time_id_idx ON dbo.event ([time], id) WITH (DATA_COMPRESSION = PAGE);
GO
