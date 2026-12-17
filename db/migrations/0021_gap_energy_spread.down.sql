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

-- measured-zero stretches go back to the single status 1 row they were before 0021 (no energy), one bounded update each
DO $$
DECLARE
  v_z record;
BEGIN
  FOR v_z IN SELECT tag_id, bucket FROM energy_zero_stretch LOOP
    UPDATE energy_1m SET status = 1
     WHERE tag_id = v_z.tag_id AND bucket = v_z.bucket AND status = 0 AND span_minutes > 1;
  END LOOP;
END $$;
DROP TABLE energy_zero_stretch;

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

-- ems_energy back to its 0012 body
CREATE OR REPLACE FUNCTION ems_energy(
  p_tag_ids integer[],
  p_from    timestamptz,
  p_to      timestamptz,
  p_grain   text)
RETURNS TABLE (tag_id integer, ts timestamptz, energy numeric, n_ok bigint,
               n_gap bigint, n_reset bigint, minutes bigint,
               expected_minutes bigint, complete boolean)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  -- first and last whole-day boundaries inside the window, and the hour holding p_from
  v_fs timestamptz;
  v_fe timestamptz;
  v_hf timestamptz;
BEGIN
  IF p_grain NOT IN ('hour', 'day', 'month') THEN
    RAISE EXCEPTION 'ems_energy: unknown grain %, expected hour, day or month', p_grain
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_to <= p_from THEN
    RETURN;
  END IF;

  v_hf := time_bucket('1 hour', p_from);
  v_fe := time_bucket('1 day', p_to, 'Asia/Karachi');
  v_fs := time_bucket('1 day', p_from, 'Asia/Karachi');
  IF v_fs < p_from THEN
    v_fs := ((v_fs AT TIME ZONE 'Asia/Karachi') + INTERVAL '1 day') AT TIME ZONE 'Asia/Karachi';
  END IF;

  RETURN QUERY
  WITH dsrc AS (
    -- whole days inside the window
    SELECT e.tag_id, e.bucket, e.energy, e.n_ok, e.n_gap, e.n_reset, e.minutes
      FROM energy_1d e
     WHERE p_grain IN ('day', 'month') AND e.tag_id = ANY (p_tag_ids)
       AND e.bucket >= v_fs AND e.bucket < v_fe
    UNION ALL
    -- partial first day, then partial last day, from hourly rows (when the window sits inside one
    -- day, v_fs > v_fe and the second range starts at v_fs, so no hour is counted twice)
    SELECT h.tag_id, time_bucket('1 day', h.bucket, 'Asia/Karachi'),
           sum(h.energy), sum(h.n_ok), sum(h.n_gap), sum(h.n_reset), sum(h.minutes)
      FROM energy_1h h
     WHERE p_grain IN ('day', 'month') AND h.tag_id = ANY (p_tag_ids)
       AND h.bucket >= v_hf AND h.bucket < least(v_fs, p_to)
     GROUP BY h.tag_id, time_bucket('1 day', h.bucket, 'Asia/Karachi')
    UNION ALL
    SELECT h.tag_id, time_bucket('1 day', h.bucket, 'Asia/Karachi'),
           sum(h.energy), sum(h.n_ok), sum(h.n_gap), sum(h.n_reset), sum(h.minutes)
      FROM energy_1h h
     WHERE p_grain IN ('day', 'month') AND h.tag_id = ANY (p_tag_ids)
       AND h.bucket >= greatest(v_fe, v_fs, v_hf) AND h.bucket < p_to
     GROUP BY h.tag_id, time_bucket('1 day', h.bucket, 'Asia/Karachi')
  ), src AS (
    SELECT e.tag_id, e.bucket, e.energy, e.n_ok, e.n_gap, e.n_reset, e.minutes
      FROM energy_1h e
     WHERE p_grain = 'hour' AND e.tag_id = ANY (p_tag_ids)
       AND e.bucket >= v_hf AND e.bucket < p_to
    UNION ALL
    SELECT d.tag_id, d.bucket, d.energy, d.n_ok, d.n_gap, d.n_reset, d.minutes
      FROM dsrc d
     WHERE p_grain = 'day'
    UNION ALL
    SELECT d.tag_id,
           time_bucket('1 month', d.bucket, 'Asia/Karachi'),
           sum(d.energy), sum(d.n_ok)::bigint, sum(d.n_gap)::bigint,
           sum(d.n_reset)::bigint, sum(d.minutes)::bigint
      FROM dsrc d
     WHERE p_grain = 'month'
     GROUP BY d.tag_id, time_bucket('1 month', d.bucket, 'Asia/Karachi')
  ), sized AS (
    SELECT s.*,
           CASE p_grain
             WHEN 'hour'  THEN s.bucket + INTERVAL '1 hour'
             WHEN 'day'   THEN ((s.bucket AT TIME ZONE 'Asia/Karachi') + INTERVAL '1 day') AT TIME ZONE 'Asia/Karachi'
             ELSE ((s.bucket AT TIME ZONE 'Asia/Karachi') + INTERVAL '1 month') AT TIME ZONE 'Asia/Karachi'
           END AS bucket_end
      FROM src s
  ), expd AS (
    SELECT z.*,
           greatest(0, floor(extract(epoch FROM (
             least(z.bucket_end, p_to, now()) - greatest(z.bucket, p_from))) / 60))::bigint AS expected
      FROM sized z
  )
  SELECT x.tag_id, x.bucket, x.energy, x.n_ok::bigint, x.n_gap::bigint, x.n_reset::bigint,
         x.minutes::bigint, x.expected,
         (x.n_reset = 0 AND x.n_gap = 0 AND x.minutes = x.expected)
    FROM expd x
   ORDER BY x.tag_id, x.bucket;
END $$;

COMMENT ON FUNCTION ems_energy(integer[], timestamptz, timestamptz, text) IS
'Interval energy per tag and bucket over [p_from, p_to). p_grain is hour (energy_1h), day (Asia/Karachi days) or month (Asia/Karachi months); any other grain raises an exception. Day and month buckets are clipped to the window: whole days come from energy_1d, the partial first and last day from the energy_1h rows inside the window, so a bucket only counts in-window energy (hour is the finest grain and a window edge inside an hour is not split). A clipped bucket keeps the label of its full day or month start. complete is true only when the bucket has no reset, no gap and minutes covered equals expected_minutes (bucket length clipped to [p_from, p_to] and to now()). Buckets without any energy interval are not returned; an empty or inverted window returns no rows.';
