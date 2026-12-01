-- 0003_interval_energy.up.sql : interval energy computed from raw cumulative counters.
--
-- counter_reading stays raw and uncorrected. energy_1m is DERIVED data: one row per
-- (tag, minute slot) describing the interval that STARTS at that slot's last good
-- reading and ends at the next good reading. Nothing is ever interpolated or spread:
--   status 0 ok       consecutive minute slots, delta = cur - prev
--   status 1 gap      slots missing in between; the whole delta sits on the first
--                     bucket and span_minutes says how many minutes it covers
--   status 2 reset    counter went backwards (no rollover modulus): delta is NULL,
--                     the interval is flagged and contributes no energy (no spike)
--   status 3 rollover counter wrapped at tag.meta->>'rollover_modulus' (a drop of
--                     more than half the modulus): delta = cur + modulus - prev
-- Hourly/daily rollups (continuous aggregates) sum delta over status 0,1,3 only.

CREATE TABLE energy_1m (
  bucket       timestamptz NOT NULL,           -- minute slot of the interval's first reading
  tag_id       integer NOT NULL REFERENCES tag(id),
  delta        numeric(20,0),                  -- NULL for status 2
  span_minutes integer NOT NULL,               -- minutes covered by the interval (>= 1)
  status       smallint NOT NULL,              -- 0 ok, 1 gap, 2 reset, 3 rollover
  prev_value   numeric(20,0),
  cur_value    numeric(20,0),
  prev_time    timestamptz,
  cur_time     timestamptz,
  PRIMARY KEY (tag_id, bucket),
  CONSTRAINT energy_1m_status_check CHECK (status IN (0,1,2,3)),
  CONSTRAINT energy_1m_reset_null_delta CHECK (status <> 2 OR delta IS NULL),
  CONSTRAINT energy_1m_delta_present CHECK (status = 2 OR delta IS NOT NULL)
);
SELECT create_hypertable('energy_1m', by_range('bucket', INTERVAL '7 days'));

-- Recompute interval energy for readings in [p_from, p_to). Returns rows upserted.
-- p_from is floored to the minute so no slot is ever split. Per tag the last good
-- reading before the window seeds the first interval (its row is keyed by the seed's
-- slot, which may lie before p_from). Idempotent and deterministic: rows whose bucket
-- lies in [floor(p_from), last in-window slot) are deleted first, so intervals that no
-- longer exist (e.g. a gap later filled by back-inserted readings) disappear, then
-- everything is upserted.
CREATE FUNCTION ems_compute_energy(p_from timestamptz, p_to timestamptz)
RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  v_from timestamptz := time_bucket('1 minute', p_from);
  v_n    integer;
BEGIN
  IF p_to <= v_from THEN
    RETURN 0;
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS _ems_win (
    tag_id integer, slot timestamptz, time timestamptz, value numeric(20,0)
  ) ON COMMIT DELETE ROWS;
  CREATE TEMP TABLE IF NOT EXISTS _ems_calc (
    bucket timestamptz, tag_id integer, delta numeric(20,0), span_minutes integer,
    status smallint, prev_value numeric(20,0), cur_value numeric(20,0),
    prev_time timestamptz, cur_time timestamptz
  ) ON COMMIT DELETE ROWS;
  TRUNCATE _ems_win, _ems_calc;

  -- last good reading per tag per minute slot inside the window
  INSERT INTO _ems_win
  SELECT DISTINCT ON (r.tag_id, time_bucket('1 minute', r.time))
         r.tag_id, time_bucket('1 minute', r.time), r.time, r.value
    FROM counter_reading r
    JOIN tag t ON t.id = r.tag_id AND t.is_counter
   WHERE r.quality = 0 AND r.value IS NOT NULL
     AND r.time >= v_from AND r.time < p_to
   ORDER BY r.tag_id, time_bucket('1 minute', r.time), r.time DESC;

  INSERT INTO _ems_calc
  WITH seed AS (
    SELECT s.tag_id, time_bucket('1 minute', s.time) AS slot, s.time, s.value
      FROM (SELECT DISTINCT tag_id FROM _ems_win) w
      CROSS JOIN LATERAL (
        SELECT r.tag_id, r.time, r.value
          FROM counter_reading r
         WHERE r.tag_id = w.tag_id AND r.quality = 0 AND r.value IS NOT NULL
           AND r.time < v_from
         ORDER BY r.time DESC LIMIT 1) s
  ), allr AS (
    SELECT * FROM seed
    UNION ALL
    SELECT * FROM _ems_win
  ), paired AS (
    SELECT tag_id,
           lag(slot)  OVER w AS p_slot,  slot  AS c_slot,
           lag(time)  OVER w AS p_time,  time  AS c_time,
           lag(value) OVER w AS p_val,   value AS c_val
      FROM allr
    WINDOW w AS (PARTITION BY tag_id ORDER BY slot)
  )
  SELECT p.p_slot, p.tag_id,
         CASE WHEN p.c_val >= p.p_val THEN p.c_val - p.p_val
              WHEN m.modulus IS NOT NULL AND (p.p_val - p.c_val) > m.modulus / 2
                   THEN p.c_val + m.modulus - p.p_val
              ELSE NULL END,
         (extract(epoch FROM (p.c_slot - p.p_slot)) / 60)::integer,
         CASE WHEN p.c_val >= p.p_val THEN CASE WHEN p.c_slot - p.p_slot = INTERVAL '1 minute' THEN 0 ELSE 1 END
              WHEN m.modulus IS NOT NULL AND (p.p_val - p.c_val) > m.modulus / 2 THEN 3
              ELSE 2 END::smallint,
         p.p_val, p.c_val, p.p_time, p.c_time
    FROM paired p
    JOIN tag t ON t.id = p.tag_id
    CROSS JOIN LATERAL (SELECT (t.meta->>'rollover_modulus')::numeric AS modulus) m
   WHERE p.p_slot IS NOT NULL;

  -- drop intervals that the recomputation no longer produces
  DELETE FROM energy_1m e
   USING (SELECT tag_id, max(slot) AS last_slot FROM _ems_win GROUP BY tag_id) w
   WHERE e.tag_id = w.tag_id AND e.bucket >= v_from AND e.bucket < w.last_slot;

  INSERT INTO energy_1m (bucket, tag_id, delta, span_minutes, status,
                         prev_value, cur_value, prev_time, cur_time)
  SELECT bucket, tag_id, delta, span_minutes, status, prev_value, cur_value, prev_time, cur_time
    FROM _ems_calc
  ON CONFLICT (tag_id, bucket) DO UPDATE SET
    delta = EXCLUDED.delta, span_minutes = EXCLUDED.span_minutes, status = EXCLUDED.status,
    prev_value = EXCLUDED.prev_value, cur_value = EXCLUDED.cur_value,
    prev_time = EXCLUDED.prev_time, cur_time = EXCLUDED.cur_time;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;

CREATE PROCEDURE ems_energy_recent_job(job_id integer, config jsonb)
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM ems_compute_energy(now() - INTERVAL '2 hours', now());
END $$;

CREATE PROCEDURE ems_energy_backfill_job(job_id integer, config jsonb)
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM ems_compute_energy(now() - INTERVAL '8 days', now());
END $$;

SELECT add_job('ems_energy_recent_job',   INTERVAL '5 minutes');
SELECT add_job('ems_energy_backfill_job', INTERVAL '1 day');

-- Hourly rollup (local hour boundaries equal UTC hours for +05:00, so no tz needed).
CREATE MATERIALIZED VIEW energy_1h
WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
SELECT time_bucket('1 hour', bucket) AS bucket,
       tag_id,
       sum(delta) FILTER (WHERE status IN (0,1,3)) AS energy,
       count(*) FILTER (WHERE status = 0) AS n_ok,
       count(*) FILTER (WHERE status = 1) AS n_gap,
       count(*) FILTER (WHERE status = 2) AS n_reset,
       sum(span_minutes) AS minutes
  FROM energy_1m
 GROUP BY 1, 2
WITH NO DATA;

SELECT add_continuous_aggregate_policy('energy_1h',
  start_offset => INTERVAL '35 days', end_offset => INTERVAL '1 hour',
  schedule_interval => INTERVAL '15 minutes');

-- Daily rollup on Pakistan local days.
CREATE MATERIALIZED VIEW energy_1d
WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
SELECT time_bucket('1 day', bucket, 'Asia/Karachi') AS bucket,
       tag_id,
       sum(delta) FILTER (WHERE status IN (0,1,3)) AS energy,
       count(*) FILTER (WHERE status = 0) AS n_ok,
       count(*) FILTER (WHERE status = 1) AS n_gap,
       count(*) FILTER (WHERE status = 2) AS n_reset,
       sum(span_minutes) AS minutes
  FROM energy_1m
 GROUP BY 1, 2
WITH NO DATA;

SELECT add_continuous_aggregate_policy('energy_1d',
  start_offset => INTERVAL '35 days', end_offset => INTERVAL '1 hour',
  schedule_interval => INTERVAL '1 hour');

-- Columnstore after 7 days; no retention (counters and derived energy are kept forever).
ALTER TABLE counter_reading SET (timescaledb.enable_columnstore = true,
  timescaledb.segmentby = 'tag_id', timescaledb.orderby = 'time DESC');
CALL add_columnstore_policy('counter_reading', after => INTERVAL '7 days');

ALTER TABLE energy_1m SET (timescaledb.enable_columnstore = true,
  timescaledb.segmentby = 'tag_id', timescaledb.orderby = 'bucket DESC');
CALL add_columnstore_policy('energy_1m', after => INTERVAL '7 days');
