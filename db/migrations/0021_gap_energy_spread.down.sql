-- 0021_gap_energy_spread.down.sql : collapses spread gaps back into one row per gap, restores the 0020 ems_compute_energy_tag
-- body (one row per gap) and drops the setting. Spread rows are status 1 with span_minutes = 1 (an ordinary gap row
-- always has span_minutes >= 2). Rows of one gap share (tag_id, prev_time, cur_time); the first one gets the sum and the
-- span, the others are deleted, so the gap total is unchanged. Rollups follow from the changed energy_1m rows.
-- One gap at a time, with the tag and the time range as parameters, so TimescaleDB only decompresses the batches of
-- that gap. Even so, collapsing a very large amount of compressed history in one transaction can reach
-- timescaledb.max_tuples_decompressed_per_dml_transaction (default 100000 tuples); that limit is an owner setting and
-- is not changed here. If the down file stops with "tuple decompression limit exceeded", raise it for the session.
-- ems:pause-jobs  (apply-migrations pauses TimescaleDB jobs and waits for running workers before this file, so the 5-minute job cannot write spread rows while they are collapsed)
DO $$
DECLARE
  v_g record;
BEGIN
  -- the same lock ems_compute_energy_tag takes: a run that is already going finishes first, a later one waits for this
  -- transaction, so no spread row is written between the collapse and the old function body coming back
  PERFORM pg_advisory_xact_lock(297650028545);
  FOR v_g IN
    SELECT tag_id, prev_time, cur_time, min(bucket) AS first_bucket, sum(delta) AS total,
           (extract(epoch FROM (time_bucket('1 minute', cur_time) - time_bucket('1 minute', prev_time))) / 60)::integer AS span
      FROM energy_1m
     WHERE status = 1 AND span_minutes = 1
     GROUP BY tag_id, prev_time, cur_time
  LOOP
    UPDATE energy_1m
       SET delta = v_g.total, span_minutes = v_g.span
     WHERE tag_id = v_g.tag_id AND bucket = v_g.first_bucket AND status = 1 AND span_minutes = 1;
    DELETE FROM energy_1m
     WHERE tag_id = v_g.tag_id AND bucket > v_g.first_bucket
       AND bucket < v_g.first_bucket + v_g.span * INTERVAL '1 minute'
       AND status = 1 AND span_minutes = 1;
  END LOOP;
END $$;

-- gaps over 7 days go back to the single row at the minute of the last good reading (the behaviour before 0021)
INSERT INTO energy_1m (bucket, tag_id, delta, span_minutes, status, prev_value, cur_value, prev_time, cur_time)
SELECT time_bucket('1 minute', u.prev_time), u.tag_id, u.delta, u.span_minutes, 1, u.prev_value, u.cur_value, u.prev_time, u.cur_time
  FROM energy_unallocated u
ON CONFLICT (tag_id, bucket) DO NOTHING;
DROP FUNCTION ems_energy_unallocated(integer[], timestamptz, timestamptz);
DROP TABLE energy_unallocated;
-- Measured zero rows of gaps with no energy (status 0, span 1) stay: they carry no energy and the old function
-- writes the single row when it next runs over the range.
DROP TABLE ems_gap_spread_setting;

-- restore the body of ems_compute_energy_tag exactly as migration 0020 left it (ems_compute_energy stays its one-line call)
CREATE OR REPLACE FUNCTION ems_compute_energy_tag(p_tag integer, p_from timestamptz, p_to timestamptz)
RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  v_from timestamptz := time_bucket('1 minute', p_from);
  v_n    integer;
BEGIN
  IF p_to <= v_from THEN
    RETURN 0;
  END IF;

  PERFORM pg_advisory_xact_lock(297650028545);

  CREATE TEMP TABLE IF NOT EXISTS _ems_win (
    tag_id integer, slot timestamptz, time timestamptz, value numeric(20,0)
  ) ON COMMIT DELETE ROWS;
  CREATE TEMP TABLE IF NOT EXISTS _ems_calc (
    bucket timestamptz, tag_id integer, delta numeric(20,0), span_minutes integer,
    status smallint, prev_value numeric(20,0), cur_value numeric(20,0),
    prev_time timestamptz, cur_time timestamptz
  ) ON COMMIT DELETE ROWS;
  TRUNCATE _ems_win, _ems_calc;

  IF p_tag IS NULL THEN
    INSERT INTO _ems_win
    SELECT DISTINCT ON (r.tag_id, time_bucket('1 minute', r.time))
           r.tag_id, time_bucket('1 minute', r.time), r.time, r.value
      FROM counter_reading r
      JOIN tag t ON t.id = r.tag_id AND t.is_counter
     WHERE r.quality = 0 AND r.value IS NOT NULL
       AND r.time >= v_from AND r.time < p_to
     ORDER BY r.tag_id, time_bucket('1 minute', r.time), r.time DESC;
  ELSE
    INSERT INTO _ems_win
    SELECT DISTINCT ON (r.tag_id, time_bucket('1 minute', r.time))
           r.tag_id, time_bucket('1 minute', r.time), r.time, r.value
      FROM counter_reading r
      JOIN tag t ON t.id = r.tag_id AND t.is_counter
     WHERE r.tag_id = p_tag
       AND r.quality = 0 AND r.value IS NOT NULL
       AND r.time >= v_from AND r.time < p_to
     ORDER BY r.tag_id, time_bucket('1 minute', r.time), r.time DESC;
  END IF;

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
  ), classified AS (
    SELECT p.*, m.modulus,
           (p.c_val < p.p_val
            AND m.modulus IS NOT NULL AND m.modulus > 0
            AND p.p_val < m.modulus AND p.c_val < m.modulus
            AND (p.p_val - p.c_val) > m.modulus / 2) AS is_rollover
      FROM paired p
      JOIN tag t ON t.id = p.tag_id
      CROSS JOIN LATERAL (
        SELECT CASE WHEN t.meta->>'rollover_modulus' ~ '^[0-9]{1,20}$'
                    THEN (t.meta->>'rollover_modulus')::numeric END AS modulus) m
     WHERE p.p_slot IS NOT NULL
  )
  SELECT c.p_slot, c.tag_id,
         CASE WHEN c.c_val >= c.p_val THEN c.c_val - c.p_val
              WHEN c.is_rollover THEN c.c_val + c.modulus - c.p_val
              ELSE NULL END,
         (extract(epoch FROM (c.c_slot - c.p_slot)) / 60)::integer,
         CASE WHEN c.c_val >= c.p_val THEN CASE WHEN c.c_slot - c.p_slot = INTERVAL '1 minute' THEN 0 ELSE 1 END
              WHEN c.is_rollover THEN 3
              ELSE 2 END::smallint,
         c.p_val, c.c_val, c.p_time, c.c_time
    FROM classified c;

  IF p_tag IS NULL THEN
    DELETE FROM energy_1m e
     WHERE e.bucket >= v_from AND e.bucket < p_to AND e.cur_time < p_to;
  ELSE
    DELETE FROM energy_1m e
     WHERE e.tag_id = p_tag AND e.bucket >= v_from AND e.bucket < p_to AND e.cur_time < p_to;
  END IF;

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
