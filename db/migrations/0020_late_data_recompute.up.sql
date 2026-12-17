-- 0020_late_data_recompute.up.sql : readings that arrive late are turned into energy (plan item C-9, gap DB-H6).
-- PostgreSQL only; SQL Server stays frozen at version 15. Owner answers of 2026-12-17 are built in.
--
-- Before: ems_energy_recent_job (every 5 min) recomputes the last 2 hours and ems_energy_backfill_job (daily) the last
-- 8 days. A counter reading for an older day was stored but never became energy_1m; the hourly/daily rollups of
-- anything older than the 35-day policy window were never refreshed either. Manual recipe only.
--
-- Now: a statement-level trigger on counter_reading and sample_1m notes (tag, first time, last time) of every insert
-- that carries late rows into ems_late_range. ems_late_data_job (every 15 min) recounts ONLY the late meter
-- (ems_compute_energy_tag, the calculation of ems_compute_energy restricted to one tag) and refreshes its hourly and
-- daily rollups. Everything built from that meter (area and site totals, balance, cost, MDI) is read from those rollups
-- at query time, so it follows without a rewrite. Other meters are never recounted, so their history is not rewritten
-- by later settings changes (owner answers 54, 65).
--
-- Late means (owner answers 46, 47, 48, 55, 76, 77):
--   * older than the columnstore compression window of the table minus one day (counter_reading: capped at 7 days,
--     the reach of the daily 8-day job minus a day; no compression policy: 6 days), floor 1 day;
--   * newer than the minute-data retention (sample_1m retention policy, drop_after); no retention policy: no limit.
--   Bad-quality and empty counter readings are not noted (answer 57).
--
-- A run processes at most 100 meter-days (config {"max_days": n}); the rest stays queued and resumes where it stopped
-- (answer 64). Notes are deleted only after their recount and refresh finished, so a failed or interrupted run tries
-- the same gap again (answer 58). Every recount is logged in ems_recount_log with the energy before and after
-- (answer 51; the admin notification part waits for billing periods F-4 and production days F-1).
--
-- The queue (ems_late_range) and the log (ems_recount_log) are their own tables and the down file leaves them in
-- place: waiting notes survive a rollback (answer 66). Late rows that arrived while this migration was not applied
-- are never noted.
--
-- Answer 56: an on-time reading after more than 35 days of silence upserts an energy_1m row far older than the
-- refresh policies look back, so it never reached energy_1h/1d. The job now also refreshes the rollups for old
-- ranges whose rows changed (only invalidated parts are rebuilt).
--
-- ONE BODY for the energy calculation. ems_compute_energy_tag(p_tag, p_from, p_to) holds the calculation of
-- migration 0006 unchanged, with an optional tag filter (p_tag NULL = every tag). The two-argument
-- ems_compute_energy(p_from, p_to) is now a one-line call of it with NULL, so its results, signature, grants and
-- locking are as before and there is a single copy. Any later change to the calculation replaces the body of
-- ems_compute_energy_tag (gap spread, C-2, does so in 0021) and the two-argument function follows by itself.
-- The test TestComputeEnergyTagEqualsAllTags compares the two entry points.

CREATE TABLE IF NOT EXISTS ems_late_range (
  id          bigserial PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('counter', 'sample')),
  tag_id      integer NOT NULL,                 -- no FK: a note must never block an insert
  t_from      timestamptz NOT NULL,             -- oldest late row of the insert statement
  t_to        timestamptz NOT NULL,             -- newest late row of the insert statement
  noted_at    timestamptz NOT NULL DEFAULT now(),
  resume_from timestamptz,                      -- set by the job: the recount of this range continues here
  CHECK (t_from <= t_to)
);
COMMENT ON TABLE ems_late_range IS
'Late-data work list (C-9). One row per tag and insert statement for late counter_reading and sample_1m rows. ems_late_data_job consumes and deletes the rows (a range too long for one run is re-queued with resume_from). Kept by the down migration.';

CREATE TABLE IF NOT EXISTS ems_recount_log (
  id            bigserial PRIMARY KEY,
  counted_at    timestamptz NOT NULL DEFAULT now(),
  tag_id        integer NOT NULL,
  device_id     text,
  unit          text,
  t_from        timestamptz NOT NULL,           -- recounted period [t_from, t_to)
  t_to          timestamptz NOT NULL,
  energy_before numeric,                        -- sum of status 0,1,3 energy_1m delta in the period, tag unit
  energy_after  numeric,
  energy_change numeric,                        -- after - before, tag unit
  kwh_change    numeric                         -- energy_change in kWh (NULL for units that are not Wh, kWh, MWh)
);
CREATE INDEX IF NOT EXISTS ems_recount_log_time_idx ON ems_recount_log (counted_at);
COMMENT ON TABLE ems_recount_log IS
'One row per recount of a meter by the late-data job or ems_recompute_energy_range with a tag (C-9, answer 51): meter, period, energy before and after. Kept by the down migration.';

-- Reads one policy interval setting (jobs config key) for a hypertable; NULL when there is no such policy.
CREATE FUNCTION ems_policy_interval(p_proc text, p_hypertable text, p_key text) RETURNS interval
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT (j.config ->> p_key)::interval
    FROM timescaledb_information.jobs j
   WHERE j.proc_name = p_proc AND j.hypertable_name = p_hypertable
   LIMIT 1
$$;

-- Age after which a row of p_hypertable counts as late: compression window minus one day (cap p_cap), floor 1 day.
CREATE FUNCTION ems_late_after(p_hypertable text, p_cap interval) RETURNS interval
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT greatest(INTERVAL '1 day',
                  least(coalesce(ems_policy_interval('policy_compression', p_hypertable, 'compress_after') - INTERVAL '1 day',
                                 INTERVAL '6 days'),
                        coalesce(p_cap, INTERVAL '36500 days')))
$$;

-- How far back late data is accepted: the retention of the minute data (sample_1m); NULL = no limit.
CREATE FUNCTION ems_late_keep() RETURNS interval
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT ems_policy_interval('policy_retention', 'sample_1m', 'drop_after')
$$;

-- SECURITY DEFINER so the collector login needs no right on ems_late_range.
CREATE FUNCTION ems_note_late_counter() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_after interval;
  v_keep  interval;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM new_rows n WHERE n.time < now() - INTERVAL '1 day') THEN
    RETURN NULL;                                   -- the usual case: nothing is late, no catalog look-up
  END IF;
  v_after := ems_late_after('counter_reading', INTERVAL '7 days');
  v_keep  := ems_late_keep();
  INSERT INTO public.ems_late_range (kind, tag_id, t_from, t_to)
  SELECT 'counter', n.tag_id, min(n.time), max(n.time)
    FROM new_rows n
   WHERE n.quality = 0 AND n.value IS NOT NULL
     AND n.time < now() - v_after
     AND (v_keep IS NULL OR n.time >= now() - v_keep)
   GROUP BY n.tag_id;
  RETURN NULL;
END $$;

CREATE FUNCTION ems_note_late_sample() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_after interval;
  v_keep  interval;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM new_rows n WHERE n.bucket < now() - INTERVAL '1 day') THEN
    RETURN NULL;
  END IF;
  v_after := ems_late_after('sample_1m', NULL);
  v_keep  := ems_late_keep();
  INSERT INTO public.ems_late_range (kind, tag_id, t_from, t_to)
  SELECT 'sample', n.tag_id, min(n.bucket), max(n.bucket)
    FROM new_rows n
   WHERE n.bucket < now() - v_after
     AND (v_keep IS NULL OR n.bucket >= now() - v_keep)
   GROUP BY n.tag_id;
  RETURN NULL;
END $$;

CREATE TRIGGER ems_note_late_counter AFTER INSERT ON counter_reading
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION ems_note_late_counter();
CREATE TRIGGER ems_note_late_sample AFTER INSERT ON sample_1m
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION ems_note_late_sample();

-- The calculation of ems_compute_energy (migration 0006), optionally for ONE tag. Same rules, same ownership of rows
-- (bucket >= floor(p_from), bucket < p_to, cur_time < p_to). With a tag, every read and the delete are bounded by the
-- constant tag and the time limits, so on compressed history only that tag's batches of the range are opened.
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

-- The two-argument entry point (used by the 5-minute and the daily job): every tag, through the one body above.
CREATE OR REPLACE FUNCTION ems_compute_energy(p_from timestamptz, p_to timestamptz)
RETURNS integer
LANGUAGE plpgsql AS $$
BEGIN
  RETURN ems_compute_energy_tag(NULL, p_from, p_to);
END $$;

-- Interval energy of one tag in the buckets [p_from, p_to), the same statuses the rollups sum.
CREATE FUNCTION ems_energy_sum(p_tag integer, p_from timestamptz, p_to timestamptz) RETURNS numeric
LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(e.delta) FILTER (WHERE e.status IN (0, 1, 3)), 0)
    FROM energy_1m e
   WHERE e.tag_id = p_tag AND e.bucket >= p_from AND e.bucket < p_to
$$;

-- Refresh one rollup over [p_from, p_to), widened to whole buckets and cut at the same line the
-- refresh policies use (now() minus 1 hour, floored to a bucket), so a bucket that is still being
-- filled is never frozen. Only the invalidated parts of the window are rebuilt.
CREATE PROCEDURE ems_refresh_late_cagg(p_cagg text, p_from timestamptz, p_to timestamptz)
LANGUAGE plpgsql AS $$
DECLARE
  v_from timestamptz;
  v_end  timestamptz;
BEGIN
  IF p_cagg NOT IN ('energy_1h', 'energy_1d', 'sample_1h', 'sample_1d') THEN
    RAISE EXCEPTION 'ems_refresh_late_cagg: unknown rollup %', p_cagg
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF right(p_cagg, 2) = '1h' THEN
    v_from := time_bucket('1 hour', p_from);
    v_end  := least(time_bucket('1 hour', p_to - INTERVAL '1 microsecond') + INTERVAL '1 hour',
                    time_bucket('1 hour', now() - INTERVAL '1 hour'));
  ELSE
    v_from := time_bucket('1 day', p_from, 'Asia/Karachi');
    v_end  := least(time_bucket('1 day', p_to - INTERVAL '1 microsecond', 'Asia/Karachi') + INTERVAL '24 hours',
                    time_bucket('1 day', now() - INTERVAL '1 hour', 'Asia/Karachi'));
  END IF;
  IF v_end > v_from THEN
    CALL refresh_continuous_aggregate(p_cagg::regclass, v_from, v_end);
  END IF;
END $$;

-- Admin command. Recompute energy_1m for [p_from, p_to) in pieces of one day (each piece commits, so the shared
-- run lock is held only briefly) and refresh energy_1h and energy_1d for the range. Must be CALLed outside an
-- explicit transaction block.
--   p_tag given:  only that meter; the recount is logged in ems_recount_log.
--   p_tag NULL:   every meter, with today's settings (an explicit admin choice; not logged).
-- The range is used as given (start and end); an interval that runs from the last reading inside the range to the
-- next reading after it belongs to the caller's range.
--   CALL ems_recompute_energy_range('2026-11-01+05', '2026-11-08+05', 42);
CREATE PROCEDURE ems_recompute_energy_range(p_from timestamptz, p_to timestamptz, p_tag integer DEFAULT NULL)
LANGUAGE plpgsql AS $$
DECLARE
  d        timestamptz := time_bucket('1 minute', p_from);
  v_before numeric;
BEGIN
  IF p_tag IS NOT NULL THEN
    v_before := ems_energy_sum(p_tag, d, p_to);
  END IF;
  WHILE d < p_to LOOP
    IF p_tag IS NULL THEN
      PERFORM ems_compute_energy(d, least(d + INTERVAL '1 day', p_to));
    ELSE
      PERFORM ems_compute_energy_tag(p_tag, d, least(d + INTERVAL '1 day', p_to));
    END IF;
    COMMIT;
    d := d + INTERVAL '1 day';
  END LOOP;
  CALL ems_refresh_late_cagg('energy_1h', p_from, p_to);
  CALL ems_refresh_late_cagg('energy_1d', p_from, p_to);
  IF p_tag IS NOT NULL THEN
    INSERT INTO ems_recount_log (tag_id, device_id, unit, t_from, t_to, energy_before, energy_after, energy_change, kwh_change)
    SELECT t.id, t.device_id, t.unit, time_bucket('1 minute', p_from), p_to, v_before,
           ems_energy_sum(p_tag, time_bucket('1 minute', p_from), p_to),
           ems_energy_sum(p_tag, time_bucket('1 minute', p_from), p_to) - v_before,
           ems_counter_to_kwh(t.unit, ems_energy_sum(p_tag, time_bucket('1 minute', p_from), p_to) - v_before)
      FROM tag t WHERE t.id = p_tag;
  END IF;
END $$;

-- The job (config {"max_days": n}, default 100 meter-days per run).
--   counter notes, per meter: merged into windows; a window runs from the last good reading before the minute of the
--     oldest late row (or from resume_from) to one minute after the first good reading after the newest late row
--     (or one minute after the newest late row when none follows); recounted with ems_compute_energy_tag in pieces of one day; rollups refreshed; logged.
--   sample notes: only the hourly/daily analog rollups are refreshed (sample_1m is written by the collector as it is),
--     never for days older than the retention of sample_1m.
--   always: rollups of old ranges whose energy_1m rows changed are refreshed (answer 56).
CREATE PROCEDURE ems_late_data_job(job_id integer, config jsonb)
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

SELECT add_job('ems_late_data_job', INTERVAL '15 minutes');
