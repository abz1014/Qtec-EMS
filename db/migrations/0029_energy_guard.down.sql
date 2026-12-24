-- 0029_energy_guard.down.sql : restores the two energy job procedures as migration 0003 made them.
-- ems:pause-jobs  (apply-migrations pauses TimescaleDB jobs and waits for running workers before this file)
CREATE OR REPLACE PROCEDURE ems_energy_recent_job(job_id integer, config jsonb)
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM ems_compute_energy(now() - INTERVAL '2 hours', now());
END $$;

CREATE OR REPLACE PROCEDURE ems_energy_backfill_job(job_id integer, config jsonb)
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM ems_compute_energy(now() - INTERVAL '8 days', now());
END $$;

-- the guard. Held jumps are simply dropped here; the next run over their range books them again as before 0029.
-- Documented data loss: the entered Max kW, CT and line voltage settings and the limit history. The reviews
-- (energy_guard_review) are records and stay; after a new "up" they apply again.
SELECT pg_advisory_xact_lock(297650028545);

DROP TRIGGER ems_energy_guard_device ON device;
DROP TRIGGER ems_energy_guard_device_setting ON app.device_setting;
DROP TRIGGER ems_energy_guard_site_setting ON app.site_setting;
DROP FUNCTION ems_energy_guard_on_device();
DROP FUNCTION ems_energy_guard_on_device_setting();
DROP FUNCTION ems_energy_guard_on_site_setting();
DROP FUNCTION ems_energy_guard_record(text);
DROP FUNCTION ems_energy_review(integer, timestamptz, text, timestamptz, text, text);

CREATE OR REPLACE FUNCTION ems_compute_energy_tag(p_tag integer, p_from timestamptz, p_to timestamptz)
RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  v_from timestamptz := time_bucket('1 minute', p_from);
  v_n    integer;
  v_on   boolean;
  v_eff  timestamptz;
  v_r    record;
BEGIN
  IF p_to <= v_from THEN
    RETURN 0;
  END IF;

  PERFORM pg_advisory_xact_lock(297650028545);

  SELECT s.enabled, s.effective_from INTO v_on, v_eff FROM ems_gap_spread_setting s LIMIT 1;
  v_on := coalesce(v_on, false);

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
  , base AS (
  SELECT c.p_slot AS bucket, c.tag_id AS tag_id,
         CASE WHEN c.c_val >= c.p_val THEN c.c_val - c.p_val
              WHEN c.is_rollover THEN c.c_val + c.modulus - c.p_val
              ELSE NULL END AS delta,
         (extract(epoch FROM (c.c_slot - c.p_slot)) / 60)::integer AS span_minutes,
         CASE WHEN c.c_val >= c.p_val THEN CASE WHEN c.c_slot - c.p_slot = INTERVAL '1 minute' THEN 0 ELSE 1 END
              WHEN c.is_rollover THEN 3
              ELSE 2 END::smallint AS status,
         c.p_val AS prev_value, c.c_val AS cur_value, c.p_time AS prev_time, c.c_time AS cur_time
    FROM classified c
  )
  -- every interval that is not a plain gap (and every gap when spreading is off or the gap ends before effective_from)
  -- A gap in which the counter did not move stays ONE row, now a measured zero (status 0, whatever its length).
  SELECT b.bucket, b.tag_id, b.delta, b.span_minutes,
         CASE WHEN v_on AND b.status = 1 AND b.span_minutes > 1 AND b.cur_time >= v_eff AND b.delta = 0
              THEN 0 ELSE b.status END::smallint,
         b.prev_value, b.cur_value, b.prev_time, b.cur_time
    FROM base b
   WHERE NOT (v_on AND b.status = 1 AND b.span_minutes > 1 AND b.cur_time >= v_eff
              AND b.delta > 0 AND b.cur_time - b.prev_time <= INTERVAL '7 days')
  UNION ALL
  -- a plain gap of up to 7 days with energy: one row per gap minute, whole units that add up to the counter difference
  SELECT b.bucket + g.k * INTERVAL '1 minute', b.tag_id,
         div((g.k + 1) * b.delta, b.span_minutes) - div(g.k * b.delta, b.span_minutes),
         1, b.status,
         b.prev_value, b.cur_value, b.prev_time, b.cur_time
    FROM base b
   -- A gap that is already stored (its first and its last minute are there, written from the same two readings, with the same values) is
   -- spread again only from the start of this run's rows on: the minutes before it are not owned by this run and are
   -- already right. Otherwise a run whose window starts inside the gap would write every minute of a gap of days again
   -- (every 5 minutes, until two hours of new readings exist). One look-up of two rows per gap by tag and minute.
   CROSS JOIN LATERAL (
     SELECT EXISTS (SELECT 1 FROM energy_1m e
                     WHERE e.tag_id = b.tag_id AND e.bucket = b.bucket AND e.status = 1 AND e.span_minutes = 1
                       AND e.prev_time = b.prev_time AND e.cur_time = b.cur_time
                       AND e.prev_value = b.prev_value AND e.cur_value = b.cur_value)
        AND EXISTS (SELECT 1 FROM energy_1m e
                     WHERE e.tag_id = b.tag_id AND e.bucket = b.bucket + (b.span_minutes - 1) * INTERVAL '1 minute'
                       AND e.status = 1 AND e.span_minutes = 1
                       AND e.prev_time = b.prev_time AND e.cur_time = b.cur_time
                       AND e.prev_value = b.prev_value AND e.cur_value = b.cur_value) AS stored) st
   CROSS JOIN LATERAL generate_series(
     CASE WHEN st.stored AND b.bucket < v_from
          THEN least(b.span_minutes, (extract(epoch FROM (v_from - b.bucket)) / 60)::integer) ELSE 0 END,
     b.span_minutes - 1) AS g(k)
   WHERE v_on AND b.status = 1 AND b.span_minutes > 1 AND b.cur_time >= v_eff
     AND b.delta > 0 AND b.cur_time - b.prev_time <= INTERVAL '7 days';

  -- drop every interval owned by this run (see header), for all tags or for the one tag
  IF p_tag IS NULL THEN
    DELETE FROM energy_1m e
     WHERE e.bucket >= v_from AND e.bucket < p_to AND e.cur_time < p_to;
  ELSE
    DELETE FROM energy_1m e
     WHERE e.tag_id = p_tag AND e.bucket >= v_from AND e.bucket < p_to AND e.cur_time < p_to;
  END IF;

  -- stale spread rows: a row written here that covers several minutes (a gap kept as one row because spreading is off,
  -- effective_from moved forward, or a rollover gap) must not leave rows from an earlier spread inside its span, or the
  -- gap would be counted twice. A run whose window starts inside the gap would otherwise keep them (they lie before
  -- v_from and are not owned by the delete above).
  -- One delete per such row, with the tag and the time range as parameters: TimescaleDB then excludes chunks and
  -- compressed batches of other tags and times, so only the few batches of that gap are decompressed. A single
  -- DELETE ... USING _ems_calc has no constant bounds, would decompress every compressed energy_1m row, and would hit
  -- timescaledb.max_tuples_decompressed_per_dml_transaction in every run. No row is multi-minute in a normal run, so
  -- nothing is deleted then.
  -- gaps over 7 days (_ems_calc holds them as single rows at this point): kept in energy_unallocated, in no bucket
  DELETE FROM energy_unallocated u
   WHERE (u.prev_time >= v_from AND u.cur_time < p_to AND (p_tag IS NULL OR u.tag_id = p_tag))
      OR EXISTS (SELECT 1 FROM _ems_calc c WHERE c.tag_id = u.tag_id AND c.prev_time = u.prev_time);
  INSERT INTO energy_unallocated (tag_id, prev_time, cur_time, prev_value, cur_value, delta, span_minutes)
  SELECT c.tag_id, c.prev_time, c.cur_time, c.prev_value, c.cur_value, c.delta, c.span_minutes
    FROM _ems_calc c
   WHERE v_on AND c.status = 1 AND c.span_minutes > 1 AND c.cur_time >= v_eff
     AND c.delta > 0 AND c.cur_time - c.prev_time > INTERVAL '7 days';

  -- measured-zero stretches: the list follows the rows (a row written here with status 0 over several minutes)
  DELETE FROM energy_zero_stretch z
   WHERE (z.prev_time >= v_from AND z.cur_time < p_to AND (p_tag IS NULL OR z.tag_id = p_tag))
      OR EXISTS (SELECT 1 FROM _ems_calc c WHERE c.tag_id = z.tag_id AND c.prev_time = z.prev_time);
  INSERT INTO energy_zero_stretch (tag_id, prev_time, cur_time, bucket, span_minutes)
  SELECT c.tag_id, c.prev_time, c.cur_time, c.bucket, c.span_minutes
    FROM _ems_calc c
   WHERE c.status = 0 AND c.span_minutes > 1;

  FOR v_r IN SELECT c.tag_id AS tag_id, c.bucket AS b0, c.bucket + c.span_minutes * INTERVAL '1 minute' AS b1,
                    (v_on AND c.status = 1 AND c.cur_time >= v_eff AND c.delta > 0
                     AND c.cur_time - c.prev_time > INTERVAL '7 days') AS unalloc
               FROM _ems_calc c WHERE c.span_minutes > 1 LOOP
    -- an unallocated gap has no row at all (the first minute included); the others keep their first row
    IF v_r.unalloc THEN
      DELETE FROM energy_1m e WHERE e.tag_id = v_r.tag_id AND e.bucket >= v_r.b0 AND e.bucket < v_r.b1;
    ELSE
      DELETE FROM energy_1m e WHERE e.tag_id = v_r.tag_id AND e.bucket > v_r.b0 AND e.bucket < v_r.b1;
    END IF;
  END LOOP;
  DELETE FROM _ems_calc c
   WHERE v_on AND c.status = 1 AND c.span_minutes > 1 AND c.cur_time >= v_eff
     AND c.delta > 0 AND c.cur_time - c.prev_time > INTERVAL '7 days';

  INSERT INTO energy_1m (bucket, tag_id, delta, span_minutes, status,
                         prev_value, cur_value, prev_time, cur_time)
  SELECT bucket, tag_id, delta, span_minutes, status, prev_value, cur_value, prev_time, cur_time
    FROM _ems_calc
  ON CONFLICT (tag_id, bucket) DO UPDATE SET
    delta = EXCLUDED.delta, span_minutes = EXCLUDED.span_minutes, status = EXCLUDED.status,
    prev_value = EXCLUDED.prev_value, cur_value = EXCLUDED.cur_value,
    prev_time = EXCLUDED.prev_time, cur_time = EXCLUDED.cur_time
  -- A row that is already as it should be is not written again. After an outage the reading before the gap stays the
  -- seed of every run for as long as the window reaches back past it (two hours of new readings), so a spread gap of
  -- days would otherwise be rewritten, minute by minute, by every 5-minute run. The result is the same rows; only the
  -- number of rows written (the value returned) is smaller.
  WHERE (energy_1m.delta, energy_1m.span_minutes, energy_1m.status, energy_1m.prev_value, energy_1m.cur_value,
         energy_1m.prev_time, energy_1m.cur_time)
        IS DISTINCT FROM (EXCLUDED.delta, EXCLUDED.span_minutes, EXCLUDED.status, EXCLUDED.prev_value,
                          EXCLUDED.cur_value, EXCLUDED.prev_time, EXCLUDED.cur_time);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;

DROP FUNCTION ems_counter_to_kilo(text, numeric);
REVOKE SELECT ON ems_late_range, ems_recount_log FROM ems_app_rw;
DROP VIEW energy_held_open;
DROP TABLE energy_held;
DROP TABLE energy_guard_limit;
DROP TABLE energy_guard_setting;

DELETE FROM app.device_setting WHERE key IN ('max_kw', 'ct_primary_a', 'line_voltage_v');
ALTER TABLE app.device_setting DROP CONSTRAINT device_setting_key_check;
ALTER TABLE app.device_setting ADD CONSTRAINT device_setting_key_check
  CHECK (key IN ('rated_current_a', 'nominal_voltage_v', 'rated_kva', 'wiring'));
