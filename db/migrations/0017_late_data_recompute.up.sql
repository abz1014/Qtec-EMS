-- 0017_late_data_recompute.up.sql : readings that arrive more than a few days late are turned into
-- energy (plan item C-9, gap DB-H6).
--
-- Before: ems_energy_recent_job (every 5 min) recomputes the last 2 hours and ems_energy_backfill_job
-- (daily) the last 8 days. A counter reading or a 1-minute analog row that arrives for an older day was
-- stored but never became energy_1m, and the hourly/daily rollups of ranges older than the 35-day policy
-- window were never refreshed. The only fix was a manual call of ems_compute_energy plus two refreshes.
--
-- Now: a statement-level trigger on counter_reading and sample_1m notes (tag, first time, last time) of
-- every insert that carries rows older than the safe margin into ems_late_range. A job (every 15 min)
-- takes the noted ranges, recomputes energy_1m for them with ems_compute_energy (unchanged, so the gap,
-- reset, rollover and glitch rules stay exactly as they are) and refreshes the rollups for those days.
-- Recomputing is idempotent (ems_compute_energy deletes and rebuilds the rows it owns), so a repeated
-- or interrupted run changes nothing. Rows that are not older than the margin are never noted, so
-- on-time data takes the same path as before.
--
-- Margins: counter rows older than 6 days (the daily 8-day job already covers anything younger, with
-- a day of slack); analog rows older than 30 days (the 35-day rollup policies cover anything younger).

CREATE TABLE ems_late_range (
  id       bigserial PRIMARY KEY,
  kind     text NOT NULL CHECK (kind IN ('counter', 'sample')),
  tag_id   integer NOT NULL,                 -- no FK: a note must never block an insert
  t_from   timestamptz NOT NULL,             -- oldest late row of the insert statement
  t_to     timestamptz NOT NULL,             -- newest late row of the insert statement
  noted_at timestamptz NOT NULL DEFAULT now(),
  CHECK (t_from <= t_to)
);
COMMENT ON TABLE ems_late_range IS
'Late-data work list (C-9). One row per tag and insert statement for counter_reading rows older than 6 days and sample_1m rows older than 30 days. ems_late_data_job consumes and deletes the rows; an empty table means nothing is waiting.';

-- SECURITY DEFINER so the collector login needs no right on ems_late_range.
CREATE FUNCTION ems_note_late_counter() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO public.ems_late_range (kind, tag_id, t_from, t_to)
  SELECT 'counter', n.tag_id, min(n.time), max(n.time)
    FROM new_rows n
   WHERE n.time < now() - INTERVAL '6 days'
   GROUP BY n.tag_id;
  RETURN NULL;
END $$;

CREATE FUNCTION ems_note_late_sample() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO public.ems_late_range (kind, tag_id, t_from, t_to)
  SELECT 'sample', n.tag_id, min(n.bucket), max(n.bucket)
    FROM new_rows n
   WHERE n.bucket < now() - INTERVAL '30 days'
   GROUP BY n.tag_id;
  RETURN NULL;
END $$;

CREATE TRIGGER ems_note_late_counter AFTER INSERT ON counter_reading
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION ems_note_late_counter();
CREATE TRIGGER ems_note_late_sample AFTER INSERT ON sample_1m
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION ems_note_late_sample();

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

-- Admin command and building block of the job: recompute energy_1m for [p_from, p_to) in pieces of
-- at most one day (each piece commits, so the shared run lock is held only briefly) and refresh
-- energy_1h and energy_1d for that range. Must be CALLed outside an explicit transaction block.
-- The range is used as given; an interval that runs from the last reading inside the range to the
-- next reading after it belongs to the caller's range (the job extends its ranges for that).
--   CALL ems_recompute_energy_range('2026-11-01+05', '2026-11-08+05');
CREATE PROCEDURE ems_recompute_energy_range(p_from timestamptz, p_to timestamptz)
LANGUAGE plpgsql AS $$
DECLARE
  d timestamptz := time_bucket('1 minute', p_from);
BEGIN
  WHILE d < p_to LOOP
    -- A day of many meters in compressed chunks touches more rows than the default per-transaction
    -- limit (100000) allows. The limit is lifted for this piece only (is_local: it resets at the
    -- COMMIT below); it only decides whether the statement may run, never what it computes.
    PERFORM set_config('timescaledb.max_tuples_decompressed_per_dml_transaction', '0', true);
    PERFORM ems_compute_energy(d, least(d + INTERVAL '1 day', p_to));
    COMMIT;
    d := d + INTERVAL '1 day';
  END LOOP;
  CALL ems_refresh_late_cagg('energy_1h', p_from, p_to);
  CALL ems_refresh_late_cagg('energy_1d', p_from, p_to);
END $$;

-- The job. Takes the noted ranges that exist now (by id, so notes that commit later wait for the
-- next run), merges overlapping ones into windows, and deletes the notes only after the recompute
-- and the refresh finished; a failure leaves them for the next run.
--   counter window: from the last good reading before the MINUTE SLOT of the oldest late row of a
--     tag (a late row in the same slot as a stored one replaces that slot's value, so the interval
--     that starts in the previous slot changes too) to one minute after the first good reading after the newest late row (the
--     interval that ends there changes too), or now() when there is none.
--   sample window: the noted minutes; only the rollups are refreshed (sample_1m is written by the
--     collector as it is, nothing is recomputed).
CREATE PROCEDURE ems_late_data_job(job_id integer, config jsonb)
LANGUAGE plpgsql AS $$
DECLARE
  v_ids   bigint[];
  v_a     timestamptz[];
  v_b     timestamptz[];
  i       integer;
  v_keep  timestamptz;
BEGIN
  v_ids := ARRAY(SELECT id FROM ems_late_range ORDER BY id);
  IF coalesce(cardinality(v_ids), 0) = 0 THEN
    RETURN;
  END IF;

  SELECT array_agg(a ORDER BY a), array_agg(b ORDER BY a) INTO v_a, v_b FROM (
    SELECT min(t_start) AS a, max(t_end) AS b FROM (
      SELECT t_start, t_end,
             count(*) FILTER (WHERE brk) OVER (ORDER BY t_start, t_end) AS grp
        FROM (
          SELECT t_start, t_end,
                 t_start > max(t_end) OVER (ORDER BY t_start, t_end
                                            ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS brk
            FROM (
              SELECT coalesce((SELECT max(c.time) FROM counter_reading c
                                WHERE c.tag_id = l.tag_id AND c.quality = 0 AND c.value IS NOT NULL
                                  AND c.time < time_bucket('1 minute', l.t_from)),
                                  time_bucket('1 minute', l.t_from)) AS t_start,
                     greatest(coalesce((SELECT min(c.time) FROM counter_reading c
                                         WHERE c.tag_id = l.tag_id AND c.quality = 0 AND c.value IS NOT NULL
                                           AND c.time > l.t_to) + INTERVAL '1 minute', now()),
                              l.t_to + INTERVAL '1 minute') AS t_end
                FROM ems_late_range l
               WHERE l.id = ANY (v_ids) AND l.kind = 'counter'
            ) r
        ) x
    ) y GROUP BY grp
  ) w;

  FOR i IN 1 .. coalesce(cardinality(v_a), 0) LOOP
    CALL ems_recompute_energy_range(v_a[i], v_b[i]);
  END LOOP;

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

  -- Never refresh a rollup range that sample_1m retention (730 days) may already have cut: the
  -- refresh would rebuild the buckets from the few rows left and shrink the stored rollup. The
  -- limit is the first whole local day inside retention; older late rows are left alone.
  v_keep := time_bucket('1 day', now() - INTERVAL '730 days', 'Asia/Karachi') + INTERVAL '24 hours';
  FOR i IN 1 .. coalesce(cardinality(v_a), 0) LOOP
    v_a[i] := greatest(v_a[i], v_keep);
    IF v_b[i] > v_a[i] THEN
      CALL ems_refresh_late_cagg('sample_1h', v_a[i], v_b[i]);
      CALL ems_refresh_late_cagg('sample_1d', v_a[i], v_b[i]);
    END IF;
  END LOOP;

  DELETE FROM ems_late_range WHERE id = ANY (v_ids);
END $$;

SELECT add_job('ems_late_data_job', INTERVAL '15 minutes');
