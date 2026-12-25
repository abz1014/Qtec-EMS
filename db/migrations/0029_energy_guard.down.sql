-- 0029_energy_guard.down.sql : restores the two energy job procedures as migration 0003 made them, the late-data job
-- of 0020, the calculation of 0021 and the grants.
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

-- the guard. Documented data loss: the list of held jumps, the limit history and the entered Max kW, CT and line voltage
-- settings. The reviews (energy_guard_review) are records and stay, protected as before.
-- WARNING: a jump that is held, or was reviewed as "meter replaced", is booked as energy by the next run over its range
-- (the calculation before 0029 has no guard), and stays booked after a new "up": readings from before an "up" are never
-- judged. So export the list first: \copy (SELECT * FROM energy_held) TO 'energy_held.csv' CSV HEADER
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

CREATE OR REPLACE PROCEDURE ems_late_data_job(job_id integer, config jsonb)
LANGUAGE plpgsql AS $$
DECLARE
  v_ids    bigint[];
  v_left   integer := coalesce((config ->> 'max_days')::integer, 100);
  w        record;
  d        timestamptz;
  v_stop   timestamptz;
  v_days   integer;
  v_before numeric;
  v_after  numeric;
  v_a      timestamptz[];
  v_b      timestamptz[];
  i        integer;
  v_keep   timestamptz;
  v_ret    interval;
  v_pol    interval;
BEGIN
  v_ids := ARRAY(SELECT id FROM ems_late_range WHERE kind = 'counter' ORDER BY id);
  IF coalesce(cardinality(v_ids), 0) > 0 THEN
    DROP TABLE IF EXISTS _ems_late_work;
    CREATE TEMP TABLE _ems_late_work (
      tag_id integer, a timestamptz, p timestamptz, b timestamptz,
      tmin timestamptz, tmax timestamptz, ids bigint[], done boolean DEFAULT false);
    INSERT INTO _ems_late_work (tag_id, a, p, b, tmin, tmax, ids)
    SELECT tag_id, min(t_start), min(t_piece), max(t_end), min(t_from), max(t_to), array_agg(id)
      FROM (
        SELECT x.*, count(*) FILTER (WHERE brk) OVER (PARTITION BY tag_id ORDER BY t_piece, t_end) AS grp
          FROM (
            SELECT r.*, r.t_piece > max(r.t_end) OVER (PARTITION BY r.tag_id ORDER BY r.t_piece, r.t_end
                                                        ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS brk
              FROM (
                SELECT l.id, l.tag_id, l.t_from, l.t_to, s.t_start,
                       coalesce(l.resume_from, s.t_start) AS t_piece, e.t_end
                  FROM ems_late_range l
                  CROSS JOIN LATERAL (
                    SELECT coalesce((SELECT max(c.time) FROM counter_reading c
                                      WHERE c.tag_id = l.tag_id AND c.quality = 0 AND c.value IS NOT NULL
                                        AND c.time < time_bucket('1 minute', coalesce(l.resume_from, l.t_from))),
                                    time_bucket('1 minute', coalesce(l.resume_from, l.t_from))) AS t_start) s
                  CROSS JOIN LATERAL (
                    SELECT coalesce((SELECT min(c.time) FROM counter_reading c
                                      WHERE c.tag_id = l.tag_id AND c.quality = 0 AND c.value IS NOT NULL
                                        AND c.time > l.t_to) + INTERVAL '1 minute',
                                    l.t_to + INTERVAL '1 minute') AS t_end) e
                 WHERE l.id = ANY (v_ids)
              ) r
          ) x
      ) y
     GROUP BY tag_id, grp;

    LOOP
      EXIT WHEN v_left <= 0;
      SELECT * INTO w FROM _ems_late_work WHERE NOT done ORDER BY a, tag_id LIMIT 1;
      EXIT WHEN NOT FOUND;
      d      := time_bucket('1 minute', w.p);
      v_days := least(v_left, greatest(1, ceil(extract(epoch FROM (w.b - d)) / 86400)::integer));
      v_stop := least(w.b, d + v_days * INTERVAL '1 day');
      v_before := ems_energy_sum(w.tag_id, time_bucket('1 minute', w.a), v_stop);
      WHILE d < v_stop LOOP
        PERFORM ems_compute_energy_tag(w.tag_id, d, least(d + INTERVAL '1 day', v_stop));
        COMMIT;
        d := d + INTERVAL '1 day';
      END LOOP;
      COMMIT;
      CALL ems_refresh_late_cagg('energy_1h', w.a, v_stop);
      CALL ems_refresh_late_cagg('energy_1d', w.a, v_stop);
      v_after := ems_energy_sum(w.tag_id, time_bucket('1 minute', w.a), v_stop);
      INSERT INTO ems_recount_log (tag_id, device_id, unit, t_from, t_to, energy_before, energy_after, energy_change, kwh_change)
      SELECT t.id, t.device_id, t.unit, time_bucket('1 minute', w.a), v_stop, v_before, v_after, v_after - v_before,
             ems_counter_to_kwh(t.unit, v_after - v_before)
        FROM tag t WHERE t.id = w.tag_id;
      DELETE FROM ems_late_range WHERE id = ANY (w.ids);
      IF v_stop < w.b THEN
        INSERT INTO ems_late_range (kind, tag_id, t_from, t_to, resume_from)
        VALUES ('counter', w.tag_id, w.tmin, w.tmax, v_stop);
      END IF;
      UPDATE _ems_late_work SET done = true WHERE tag_id = w.tag_id AND a = w.a;
      v_left := v_left - v_days;
      COMMIT;
    END LOOP;
  END IF;

  -- analog rollups
  v_ids := ARRAY(SELECT id FROM ems_late_range WHERE kind = 'sample' ORDER BY id);
  IF coalesce(cardinality(v_ids), 0) > 0 THEN
    SELECT array_agg(a ORDER BY a), array_agg(b ORDER BY a) INTO v_a, v_b FROM (
      SELECT min(t_start) AS a, max(t_end) AS b FROM (
        SELECT t_start, t_end,
               count(*) FILTER (WHERE brk) OVER (ORDER BY t_start, t_end) AS grp
          FROM (
            SELECT t_start, t_end,
                   t_start > max(t_end) OVER (ORDER BY t_start, t_end
                                              ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS brk
              FROM (
                SELECT l.t_from AS t_start, l.t_to + INTERVAL '1 minute' AS t_end
                  FROM ems_late_range l
                 WHERE l.id = ANY (v_ids) AND l.kind = 'sample'
              ) r
          ) x
      ) y GROUP BY grp
    ) w;

    -- Never refresh a rollup range that the retention of sample_1m may already have cut: the refresh would
    -- rebuild the buckets from the few rows left and shrink the stored rollup. The limit is the first whole
    -- local day inside retention; no retention policy: no limit.
    v_ret := ems_late_keep();
    IF v_ret IS NOT NULL THEN
      v_keep := time_bucket('1 day', now() - v_ret, 'Asia/Karachi') + INTERVAL '24 hours';
    END IF;
    FOR i IN 1 .. coalesce(cardinality(v_a), 0) LOOP
      IF v_keep IS NOT NULL THEN
        v_a[i] := greatest(v_a[i], v_keep);
      END IF;
      IF v_b[i] > v_a[i] THEN
        CALL ems_refresh_late_cagg('sample_1h', v_a[i], v_b[i]);
        CALL ems_refresh_late_cagg('sample_1d', v_a[i], v_b[i]);
      END IF;
    END LOOP;
    DELETE FROM ems_late_range WHERE id = ANY (v_ids);
    COMMIT;
  END IF;

  -- Old ranges (past the refresh policy window) whose energy_1m rows changed: refresh what is invalidated.
  v_pol := coalesce(ems_policy_interval('policy_refresh_continuous_aggregate',
             (SELECT materialization_hypertable_name FROM timescaledb_information.continuous_aggregates
               WHERE view_name = 'energy_1h'), 'start_offset'), INTERVAL '35 days');
  CALL refresh_continuous_aggregate('energy_1h'::regclass, NULL, time_bucket('1 hour', now() - v_pol));
  CALL refresh_continuous_aggregate('energy_1d'::regclass, NULL, time_bucket('1 day', now() - v_pol, 'Asia/Karachi'));
END $$;

DROP FUNCTION ems_counter_to_kilo(text, numeric);
REVOKE SELECT ON ems_late_range, ems_recount_log FROM ems_app_rw;
REVOKE SELECT ON energy_zero_stretch, energy_unallocated FROM ems_app_rw;
DROP VIEW energy_held_open;
DROP TABLE energy_held;
DROP TABLE energy_guard_limit;
DROP TABLE energy_guard_setting;

DELETE FROM app.device_setting WHERE key IN ('max_kw', 'ct_primary_a', 'line_voltage_v');
ALTER TABLE app.device_setting DROP CONSTRAINT device_setting_key_check;
ALTER TABLE app.device_setting ADD CONSTRAINT device_setting_key_check
  CHECK (key IN ('rated_current_a', 'nominal_voltage_v', 'rated_kva', 'wiring'));
