-- 0003_aggregates.up.sql : canonical SQL Server schema, part 3: 1-minute aggregates, interval
-- energy and the hourly/daily rollups. Mirrors db/migrations 0002 + 0003 (PostgreSQL).
--
-- sample_1h / sample_1d / energy_1h / energy_1d are TABLES here (PostgreSQL has continuous
-- aggregates). Option 2 fills them by range-replace copy from PostgreSQL; option 3 refreshes
-- them with T-SQL procedures. Daily buckets are Asia/Karachi days stored as their UTC start
-- (19:00 UTC of the previous calendar day); hourly buckets are plain UTC hours.
--
-- energy_1m status: 0 ok, 1 gap, 2 reset (delta NULL), 3 rollover.
-- Rollup sums use decimal(38,0): a day sums up to 1440 values of decimal(20,0).

CREATE TABLE dbo.sample_1m (
  bucket   datetime2(6) NOT NULL,
  tag_id   int          NOT NULL,
  [avg]    float(53)    NULL,
  [min]    float(53)    NULL,
  [max]    float(53)    NULL,
  n_good   int          NOT NULL,
  n_total  int          NOT NULL,
  quality  smallint     NOT NULL,
  CONSTRAINT pk_sample_1m PRIMARY KEY CLUSTERED (tag_id, bucket) WITH (DATA_COMPRESSION = PAGE),
  CONSTRAINT fk_sample_1m_tag FOREIGN KEY (tag_id) REFERENCES dbo.tag (id),
  CONSTRAINT sample_1m_quality_check CHECK (quality IN (0, 2, 3, 4)),
  CONSTRAINT sample_1m_counts_check CHECK (n_good >= 0 AND n_good <= n_total),
  -- PostgreSQL: (n_good = 0) = (avg IS NULL)
  CONSTRAINT sample_1m_avg_null_check CHECK (
    (n_good = 0 AND [avg] IS NULL) OR (n_good <> 0 AND [avg] IS NOT NULL)),
  -- PostgreSQL: (avg IS NULL) = (min IS NULL) AND (avg IS NULL) = (max IS NULL)
  CONSTRAINT sample_1m_minmax_null_check CHECK (
    ([avg] IS NULL AND [min] IS NULL AND [max] IS NULL)
    OR ([avg] IS NOT NULL AND [min] IS NOT NULL AND [max] IS NOT NULL))
);
GO

CREATE TABLE dbo.sample_1h (
  bucket     datetime2(6) NOT NULL,
  tag_id     int          NOT NULL,
  [avg]      float(53)    NULL,                -- sum(avg * n_good) / NULLIF(sum(n_good), 0)
  [min]      float(53)    NULL,
  [max]      float(53)    NULL,
  n_good     bigint       NOT NULL,
  n_total    bigint       NOT NULL,
  n_minutes  bigint       NOT NULL,
  CONSTRAINT pk_sample_1h PRIMARY KEY CLUSTERED (tag_id, bucket) WITH (DATA_COMPRESSION = PAGE)
);
GO

CREATE TABLE dbo.sample_1d (
  bucket     datetime2(6) NOT NULL,            -- start of the Asia/Karachi day, in UTC
  tag_id     int          NOT NULL,
  [avg]      float(53)    NULL,
  [min]      float(53)    NULL,
  [max]      float(53)    NULL,
  n_good     bigint       NOT NULL,
  n_total    bigint       NOT NULL,
  n_minutes  bigint       NOT NULL,
  CONSTRAINT pk_sample_1d PRIMARY KEY CLUSTERED (tag_id, bucket) WITH (DATA_COMPRESSION = PAGE)
);
GO

CREATE TABLE dbo.energy_1m (
  bucket        datetime2(6)   NOT NULL,       -- minute slot of the interval's first reading
  tag_id        int            NOT NULL,
  delta         decimal(20, 0) NULL,           -- NULL for status 2
  span_minutes  int            NOT NULL,       -- minutes covered by the interval (>= 1)
  status        smallint       NOT NULL,       -- 0 ok, 1 gap, 2 reset, 3 rollover
  prev_value    decimal(20, 0) NULL,
  cur_value     decimal(20, 0) NULL,
  prev_time     datetime2(6)   NULL,
  cur_time      datetime2(6)   NULL,
  CONSTRAINT pk_energy_1m PRIMARY KEY CLUSTERED (tag_id, bucket) WITH (DATA_COMPRESSION = PAGE),
  CONSTRAINT fk_energy_1m_tag FOREIGN KEY (tag_id) REFERENCES dbo.tag (id),
  CONSTRAINT energy_1m_status_check CHECK (status IN (0, 1, 2, 3)),
  CONSTRAINT energy_1m_reset_null_delta CHECK (status <> 2 OR delta IS NULL),
  CONSTRAINT energy_1m_delta_present CHECK (status = 2 OR delta IS NOT NULL)
);
GO

CREATE TABLE dbo.energy_1h (
  bucket    datetime2(6)   NOT NULL,
  tag_id    int            NOT NULL,
  energy    decimal(38, 0) NULL,               -- sum(delta) over status 0, 1, 3; NULL if none
  n_ok      bigint         NOT NULL,
  n_gap     bigint         NOT NULL,
  n_reset   bigint         NOT NULL,
  minutes   bigint         NOT NULL,
  CONSTRAINT pk_energy_1h PRIMARY KEY CLUSTERED (tag_id, bucket) WITH (DATA_COMPRESSION = PAGE)
);
GO

CREATE TABLE dbo.energy_1d (
  bucket    datetime2(6)   NOT NULL,           -- start of the Asia/Karachi day, in UTC
  tag_id    int            NOT NULL,
  energy    decimal(38, 0) NULL,
  n_ok      bigint         NOT NULL,
  n_gap     bigint         NOT NULL,
  n_reset   bigint         NOT NULL,
  minutes   bigint         NOT NULL,
  CONSTRAINT pk_energy_1d PRIMARY KEY CLUSTERED (tag_id, bucket) WITH (DATA_COMPRESSION = PAGE)
);
GO
