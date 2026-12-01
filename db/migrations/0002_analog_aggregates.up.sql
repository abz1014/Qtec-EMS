-- 0002_analog_aggregates.up.sql : Phase 3 analog aggregates (TimescaleDB).
-- No BEGIN/COMMIT here: the applier wraps the file in a transaction.
--
-- sample_1m  : 1-minute analog aggregate written by the collector (hypertable).
-- sample_1h  : continuous aggregate over sample_1m, hourly buckets.
-- sample_1d  : continuous aggregate over sample_1m, daily buckets (Asia/Karachi).
-- Hourly/daily averages are weighted by n_good so minutes with more good
-- samples count more; they are NULL when no good sample exists in the bucket.
--
-- quality here is the worst/representative quality of the minute:
-- 0 good, 2 comm_fail, 3 bad_value, 4 config_error (1 stale is never stored).

CREATE TABLE sample_1m (
  bucket   timestamptz      NOT NULL,
  tag_id   integer          NOT NULL REFERENCES tag(id),
  avg      double precision,
  min      double precision,
  max      double precision,
  n_good   integer          NOT NULL,
  n_total  integer          NOT NULL,
  quality  smallint         NOT NULL,
  PRIMARY KEY (tag_id, bucket),
  CONSTRAINT sample_1m_quality_check CHECK (quality IN (0,2,3,4)),
  CONSTRAINT sample_1m_counts_check CHECK (n_good >= 0 AND n_good <= n_total),
  CONSTRAINT sample_1m_avg_null_check CHECK ((n_good = 0) = (avg IS NULL)),
  CONSTRAINT sample_1m_minmax_null_check CHECK ((avg IS NULL) = (min IS NULL) AND (avg IS NULL) = (max IS NULL))
);
SELECT create_hypertable('sample_1m', by_range('bucket', INTERVAL '7 days'));

CREATE MATERIALIZED VIEW sample_1h
WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
SELECT time_bucket('1 hour', bucket) AS bucket,
       tag_id,
       sum(avg * n_good) / NULLIF(sum(n_good), 0) AS avg,
       min(min)          AS min,
       max(max)          AS max,
       sum(n_good)       AS n_good,
       sum(n_total)      AS n_total,
       count(*)          AS n_minutes
FROM sample_1m
GROUP BY 1, 2
WITH NO DATA;

CREATE MATERIALIZED VIEW sample_1d
WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
SELECT time_bucket('1 day', bucket, 'Asia/Karachi') AS bucket,
       tag_id,
       sum(avg * n_good) / NULLIF(sum(n_good), 0) AS avg,
       min(min)          AS min,
       max(max)          AS max,
       sum(n_good)       AS n_good,
       sum(n_total)      AS n_total,
       count(*)          AS n_minutes
FROM sample_1m
GROUP BY 1, 2
WITH NO DATA;

SELECT add_continuous_aggregate_policy('sample_1h',
  start_offset => INTERVAL '35 days', end_offset => INTERVAL '1 hour',
  schedule_interval => INTERVAL '15 minutes');
SELECT add_continuous_aggregate_policy('sample_1d',
  start_offset => INTERVAL '35 days', end_offset => INTERVAL '1 hour',
  schedule_interval => INTERVAL '1 hour');

-- Columnstore after 7 days.
ALTER TABLE sample SET (timescaledb.enable_columnstore = true,
  timescaledb.segmentby = 'tag_id', timescaledb.orderby = 'time DESC');
ALTER TABLE sample_1m SET (timescaledb.enable_columnstore = true,
  timescaledb.segmentby = 'tag_id', timescaledb.orderby = 'bucket DESC');
CALL add_columnstore_policy('sample', after => INTERVAL '7 days');
CALL add_columnstore_policy('sample_1m', after => INTERVAL '7 days');

-- Retention: raw samples 90 days, 1-minute aggregates 730 days.
SELECT add_retention_policy('sample', INTERVAL '90 days');
SELECT add_retention_policy('sample_1m', INTERVAL '730 days');
