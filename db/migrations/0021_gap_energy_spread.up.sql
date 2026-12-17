-- 0021_gap_energy_spread.up.sql : gap energy is spread evenly over the gap minutes (plan item C-2, gap DB-H1, OD-03).
-- PostgreSQL only; SQL Server stays frozen at version 15 and keeps today's single-row gap. This number may be
-- renumbered again at merge if another migration lands first (migrations only move forward, so they land in number order).
-- It replaces ems_compute_energy_tag (the one body made by 0020); ems_compute_energy is untouched.
--
-- Owner decision OD-03 (2026-12-14): gap energy is the counter after minus the counter before, spread evenly over
-- the gap minutes, each minute going to its own tariff period, and labelled estimated.
--
-- Before: a gap (counter readings missing for 2 or more minute slots) became ONE energy_1m row in the slot of the
-- last good reading (status 1, span_minutes = N, delta = the whole difference). The hourly and daily rollups, and so
-- every cost and energy screen, put all of it in that one hour.
-- Now:    the N minutes of the gap each get their own status 1 row (span_minutes = 1). Row k (0 .. N-1) of a gap
-- of D counter units gets  div((k+1)*D, N) - div(k*D, N), so the rows are whole counter units that add up to exactly
-- D and differ by at most 1. Row 0 sits in the same slot as the old single row. The rollups need no change:
-- they sum status 0,1,3 energy and count status 1 rows, so n_gap is now the number of estimated minutes and an hour
-- or day with n_gap > 0 contains estimated energy ("labelled estimated": status 1 IS the estimated mark).
--
-- Owner answers of 2026-12-17 (172, 178, 173, 203):
--   * gap length = last good reading to the next good reading (times, not slots):
--       up to and including 24 h ....... spread evenly;
--       over 24 h, up to and including 7 days ... spread (the screens and reports add a visible warning);
--       over 7 days ........ NOT spread: the energy goes into no minute, hour or day bucket. It is stored in table
--                            energy_unallocated (option "b": a separate table, so every existing bucket sum and rollup is
--                            untouched) and only the period-total readers (ems_energy_unallocated) see it.
--   * a gap in which the counter did not move (difference 0) is a measured zero (plant off): ONE status 0 row (owner, 2026-12-18)
--       (its minutes count as measured coverage; ems_energy credits them to every hour, day or month they cover), whatever its length;
--   * a gap whose counter wrapped (status 3 rollover) or went backwards (status 2 reset) is not spread and keeps
--     today's behaviour (reset: no energy; no review queue here, plan item C-1 owns that);
--   * history is not rewritten: only intervals whose end reading is at or after ems_gap_spread_setting.effective_from
--     (set to the time of this migration) are spread. The daily 8-day job therefore leaves older gaps as they are.
--     Recalculating the current and previous billing period needs billing periods (plan item F-4) and is not built.
--   * enabled = false gives exactly today's single-row behaviour from the next run. Rows that were already spread are
--     collapsed back into the single row whenever a run covers the gap, including a run whose window starts inside the
--     gap: every run deletes the rows that lie strictly inside the span of a row it writes (see "stale spread rows").
CREATE TABLE ems_gap_spread_setting (
  singleton      boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled        boolean NOT NULL DEFAULT true,
  effective_from timestamptz NOT NULL DEFAULT now()
);
INSERT INTO ems_gap_spread_setting DEFAULT VALUES;
COMMENT ON TABLE ems_gap_spread_setting IS
'One row. enabled = false: gaps stay one row in the slot of the last good reading (the behaviour before 0021). effective_from: only gaps whose end reading is at or after it are spread; older history is left as it is until the owner decides to recompute it (C-2, OD-03).';

-- Gaps over 7 days (172). One row per gap, keyed by the last good reading before it. The energy is the counter after
-- minus the counter before and is in no energy_1m row, so no energy_1h / energy_1d bucket contains it.
CREATE TABLE energy_unallocated (
  tag_id       integer NOT NULL REFERENCES tag(id),
  prev_time    timestamptz NOT NULL,
  cur_time     timestamptz NOT NULL,
  prev_value   numeric(20,0),
  cur_value    numeric(20,0),
  delta        numeric(20,0) NOT NULL CHECK (delta > 0),
  span_minutes integer NOT NULL,
  PRIMARY KEY (tag_id, prev_time)
);
CREATE INDEX energy_unallocated_cur_idx ON energy_unallocated (tag_id, cur_time);
COMMENT ON TABLE energy_unallocated IS
'Energy of gaps longer than 7 days (counter after minus counter before), kept out of every minute, hour and day bucket (C-2, owner answer 172). Read only by ems_energy_unallocated for the period totals; a gap counts in the period that holds its end reading.';

-- Unallocated energy per tag whose gap ends inside [p_from, p_to). A gap appears in exactly one of consecutive periods.
CREATE FUNCTION ems_energy_unallocated(p_tag_ids integer[], p_from timestamptz, p_to timestamptz)
RETURNS TABLE (tag_id integer, energy numeric)
LANGUAGE sql STABLE AS $$
  SELECT u.tag_id, sum(u.delta)
    FROM energy_unallocated u
   WHERE u.tag_id = ANY (p_tag_ids) AND u.cur_time >= p_from AND u.cur_time < p_to
   GROUP BY u.tag_id
$$;

-- The one body of the energy calculation (migration 0020 made ems_compute_energy a one-line call of this function with
-- p_tag NULL, so replacing it here also changes the two-argument function and the late-data job, which counts one tag).
-- Measured-zero stretches (answer 178 and the owner's "one zero row" answer of 2026-12-18): a gap in which the counter did
-- not move is ONE energy_1m row (status 0, delta 0, span_minutes = the stretch) in the slot of the last good reading.
-- The hourly and daily rollups credit that row to the hour and the day of its first minute, so ems_energy spreads its
-- minutes over the hours, days or months it covers (see below). This small table lists the stretches so that look-up
-- is one index read per meter and never scans compressed history.
CREATE TABLE energy_zero_stretch (
  tag_id       integer NOT NULL REFERENCES tag(id),
  prev_time    timestamptz NOT NULL,
  cur_time     timestamptz NOT NULL,
  bucket       timestamptz NOT NULL,      -- slot of prev_time = bucket of the energy_1m row
  span_minutes integer NOT NULL CHECK (span_minutes > 1),
  PRIMARY KEY (tag_id, prev_time)
);
CREATE INDEX energy_zero_stretch_cur_idx ON energy_zero_stretch (tag_id, cur_time);
COMMENT ON TABLE energy_zero_stretch IS
'Gaps in which the counter did not move, stored as one measured-zero energy_1m row (C-2). Read only by ems_energy to count the stretch minutes in every hour, day or month it covers. Rebuilt by ems_compute_energy_tag with the rows.';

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

-- ems_compute_energy(p_from, p_to) stays the one-line call of ems_compute_energy_tag(NULL, ...) made by migration 0020.

-- ems_energy: the 0012 body plus the minutes of measured-zero stretches in every bucket they cover (same signature, result and grants).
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
  ), zs AS (
    -- measured-zero stretches that reach into the counted range [v_hf, p_to): the part of each stretch inside it
    SELECT z.tag_id, z.bucket AS zb, z.span_minutes AS n,
           greatest(z.bucket, v_hf) AS gs,
           least(z.bucket + z.span_minutes * INTERVAL '1 minute', p_to) AS ge
      FROM energy_zero_stretch z
     WHERE z.tag_id = ANY (p_tag_ids) AND z.bucket < p_to
       AND z.bucket + z.span_minutes * INTERVAL '1 minute' > v_hf
  ), zb AS (
    -- the grain buckets each stretch covers; b_end is the end of that bucket
    SELECT z.tag_id, z.zb, z.n, z.gs, z.ge, g.b,
           CASE p_grain
             WHEN 'hour'  THEN g.b + INTERVAL '1 hour'
             WHEN 'day'   THEN ((g.b AT TIME ZONE 'Asia/Karachi') + INTERVAL '1 day') AT TIME ZONE 'Asia/Karachi'
             ELSE ((g.b AT TIME ZONE 'Asia/Karachi') + INTERVAL '1 month') AT TIME ZONE 'Asia/Karachi'
           END AS b_end
      FROM zs z
     CROSS JOIN LATERAL (
       SELECT x AS b FROM generate_series(time_bucket('1 hour', z.gs), time_bucket('1 hour', z.ge - INTERVAL '1 minute'), INTERVAL '1 hour') x
        WHERE p_grain = 'hour'
       UNION ALL
       SELECT x AT TIME ZONE 'Asia/Karachi'
         FROM generate_series(date_trunc('day', z.gs AT TIME ZONE 'Asia/Karachi'),
                              date_trunc('day', (z.ge - INTERVAL '1 minute') AT TIME ZONE 'Asia/Karachi'), INTERVAL '1 day') x
        WHERE p_grain = 'day'
       UNION ALL
       SELECT x AT TIME ZONE 'Asia/Karachi'
         FROM generate_series(date_trunc('month', z.gs AT TIME ZONE 'Asia/Karachi'),
                              date_trunc('month', (z.ge - INTERVAL '1 minute') AT TIME ZONE 'Asia/Karachi'), INTERVAL '1 month') x
        WHERE p_grain = 'month'
     ) g
     WHERE z.ge > z.gs
  ), adj AS (
    -- minutes of the stretch in the bucket, minus what the rollup already credited to the bucket of its first minute
    SELECT q.tag_id, q.b AS bucket,
           sum(q.ov - q.cred)::bigint AS dm, sum(q.ov - q.credrow)::bigint AS dn
      FROM (
        SELECT z.tag_id, z.b,
               floor(extract(epoch FROM (least(z.ge, z.b_end) - greatest(z.gs, z.b))) / 60) AS ov,
               CASE WHEN z.zb >= v_hf AND z.zb >= z.b AND z.zb < z.b_end THEN z.n ELSE 0 END AS cred,
               CASE WHEN z.zb >= v_hf AND z.zb >= z.b AND z.zb < z.b_end THEN 1 ELSE 0 END AS credrow
          FROM zb z
      ) q
     GROUP BY q.tag_id, q.b
  ), merged AS (
    SELECT s.tag_id, s.bucket, s.energy, s.n_ok + coalesce(a.dn, 0) AS n_ok, s.n_gap, s.n_reset,
           s.minutes + coalesce(a.dm, 0) AS minutes
      FROM src s LEFT JOIN adj a ON a.tag_id = s.tag_id AND a.bucket = s.bucket
    UNION ALL
    SELECT a.tag_id, a.bucket, 0::numeric, a.dn, 0, 0, a.dm
      FROM adj a
     WHERE NOT EXISTS (SELECT 1 FROM src s WHERE s.tag_id = a.tag_id AND s.bucket = a.bucket)
  ), sized AS (
    SELECT s.*,
           CASE p_grain
             WHEN 'hour'  THEN s.bucket + INTERVAL '1 hour'
             WHEN 'day'   THEN ((s.bucket AT TIME ZONE 'Asia/Karachi') + INTERVAL '1 day') AT TIME ZONE 'Asia/Karachi'
             ELSE ((s.bucket AT TIME ZONE 'Asia/Karachi') + INTERVAL '1 month') AT TIME ZONE 'Asia/Karachi'
           END AS bucket_end
      FROM merged s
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
'Interval energy per tag and bucket over [p_from, p_to). p_grain is hour (energy_1h), day (Asia/Karachi days) or month (Asia/Karachi months); any other grain raises an exception. Day and month buckets are clipped to the window: whole days come from energy_1d, the partial first and last day from the energy_1h rows inside the window, so a bucket only counts in-window energy (hour is the finest grain and a window edge inside an hour is not split). A clipped bucket keeps the label of its full day or month start. complete is true only when the bucket has no reset, no gap and minutes covered equals expected_minutes (bucket length clipped to [p_from, p_to] and to now()). Buckets without any energy interval are not returned; an empty or inverted window returns no rows. A measured-zero stretch (one energy_1m row over several minutes, C-2) counts its minutes and ok intervals in every bucket it covers, not only in the bucket of its first minute.';
