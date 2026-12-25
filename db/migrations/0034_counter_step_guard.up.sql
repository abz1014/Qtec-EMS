-- 0034_counter_step_guard.up.sql : the Max kW guard (0029) never holds a jump of one register step (plan item C-1;
-- owner, provisional, item 10 of 25 December 2026). Without it a meter that counts in whole kWh on a small feeder has
-- every step held. PostgreSQL only (SQL Server is frozen). Changes functions only: no row is written. A jump that is
-- held already stays held as long as its two reading times stay the same; a late reading that changes one of them
-- makes it a new jump, judged with the allowance.

-- The unit check this file replaces is the one migration 0033 renamed; 0033's wrapper ems_check_counter_unit (it
-- refuses a correction while late readings of a shift wait) is left as it is. Without 0033 nothing is changed.
DO $$
BEGIN
  IF to_regprocedure('ems_check_counter_unit_0030(integer, numeric)') IS NULL THEN
    RAISE EXCEPTION '0034_counter_step_guard up: ems_check_counter_unit_0030 is missing, so migration 0033 (shift-end recount) is not applied. Nothing was changed.';
  END IF;
END $$;

-- One register step in the stored unit: tag.meta counter_factor (1 when absent; never less than 1 stored unit, rounded
-- up because stored values are whole numbers). Only a whole-number register has such a step: the collector writes the
-- register type in tag.meta 'type'. A float register, or a tag with no type, has no step (0).
-- db/scripts/energy_guard_precheck.sql holds the same expression: change energy_guard_precheck.sql too.
CREATE FUNCTION ems_counter_step(p_meta jsonb) RETURNS numeric
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
           WHEN p_meta ->> 'type' IN ('int16', 'uint16', 'int32', 'uint32', 'int64') THEN
             greatest(1, ceil(CASE WHEN p_meta ->> 'counter_factor' ~ '^[0-9]{1,12}([.][0-9]+)?$'
                                   THEN (p_meta ->> 'counter_factor')::numeric END))
           ELSE 0
         END
$$;

-- The guard's rule, in one place: is this jump held? p_delta and p_step are in the counter's stored unit p_unit,
-- p_seconds is the time between the two readings; a missing limit is 5000 kW x 1.5. Null (not held) for a unit that
-- is not an energy unit and for a reset (p_delta null).
CREATE FUNCTION ems_guard_holds(p_unit text, p_delta numeric, p_seconds numeric, p_max_kw numeric,
                                p_tolerance numeric, p_step numeric) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT p_delta > p_step
     AND ems_counter_to_kilo(p_unit, p_delta) * 3600
         > coalesce(p_max_kw, 5000) * coalesce(p_tolerance, 1.5) * greatest(p_seconds, 60)
$$;

CREATE OR REPLACE FUNCTION ems_compute_energy_tag(p_tag integer, p_from timestamptz, p_to timestamptz)
RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  v_from timestamptz := time_bucket('1 minute', p_from);
  v_n    integer;
  v_on   boolean;
  v_eff  timestamptz;
  v_geff timestamptz;
  v_r    record;
BEGIN
  IF p_to <= v_from THEN
    RETURN 0;
  END IF;

  PERFORM pg_advisory_xact_lock(297650028545);

  SELECT s.enabled, s.effective_from INTO v_on, v_eff FROM ems_gap_spread_setting s LIMIT 1;
  v_on := coalesce(v_on, false);
  SELECT g.effective_from INTO v_geff FROM energy_guard_setting g LIMIT 1;

  CREATE TEMP TABLE IF NOT EXISTS _ems_win (
    tag_id integer, slot timestamptz, time timestamptz, value numeric(20,0)
  ) ON COMMIT DELETE ROWS;
  CREATE TEMP TABLE IF NOT EXISTS _ems_calc (
    bucket timestamptz, tag_id integer, delta numeric(20,0), span_minutes integer,
    status smallint, prev_value numeric(20,0), cur_value numeric(20,0),
    prev_time timestamptz, cur_time timestamptz,
    held boolean, jump_kwh numeric, limit_kw numeric, tolerance numeric, limit_source text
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
       AND NOT EXISTS (SELECT 1 FROM energy_guard_review v
                        WHERE v.decision = 'reject' AND v.tag_id = r.tag_id
                          AND v.rejected_time = r.time AND v.rejected_value = r.value)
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
       AND NOT EXISTS (SELECT 1 FROM energy_guard_review v
                        WHERE v.decision = 'reject' AND v.tag_id = r.tag_id
                          AND v.rejected_time = r.time AND v.rejected_value = r.value)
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
           AND NOT EXISTS (SELECT 1 FROM energy_guard_review v
                            WHERE v.decision = 'reject' AND v.tag_id = r.tag_id
                              AND v.rejected_time = r.time AND v.rejected_value = r.value)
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
    SELECT p.*, m.modulus, t.device_id, t.unit, t.meta,
           -- the most a jump of one minute may be at the lowest limit the meter ever had, in counter units
           coalesce(f.low, 7500) / 60 / ems_counter_to_kilo(t.unit, 1) AS low_units,
           (p.c_val < p.p_val
            AND m.modulus IS NOT NULL AND m.modulus > 0
            AND p.p_val < m.modulus AND p.c_val < m.modulus
            AND (p.p_val - p.c_val) > m.modulus / 2) AS is_rollover
      FROM paired p
      JOIN tag t ON t.id = p.tag_id
      CROSS JOIN LATERAL (
        SELECT CASE WHEN t.meta->>'rollover_modulus' ~ '^[0-9]{1,20}$'
                    THEN (t.meta->>'rollover_modulus')::numeric END AS modulus) m
      LEFT JOIN (SELECT g.device_id, min(g.max_kw * g.tolerance) AS low FROM energy_guard_limit g GROUP BY g.device_id) f
        ON f.device_id = t.device_id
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
         c.p_val AS prev_value, c.c_val AS cur_value, c.p_time AS prev_time, c.c_time AS cur_time,
         c.device_id, c.unit, c.low_units, c.meta
    FROM classified c
  ), judged AS (
  -- The guard (C-1, OD-01), before any spreading: a jump is held when it is more than Max kW x hours x tolerance, with
  -- the real time between the two readings and at least 1 minute. Both sides are multiplied by 3600 so that the
  -- comparison is exact. The limit is the one in force at the time of the end reading. The same number limits kvarh and
  -- kVAh counters (owner, 2026-12-24). Not judged: a jump of zero, a reset (no energy), a unit that is not an energy
  -- unit, an end reading before the guard started, a jump a reviewer accepted (same readings, same values), and a jump
  -- of no more than one register step (0034, ems_counter_step) that is not on the held list already. A listed jump is
  -- judged without the step allowance: it stays held as long as its two reading times stay the same; a late reading
  -- that changes one of them makes it a new jump, judged with the allowance.
  -- Only the few jumps above low_units are looked at, so that ordinary rows cost one comparison.
  SELECT b.bucket, b.tag_id, k.kilo AS jump_kwh, coalesce(l.max_kw, 5000) AS limit_kw,
         coalesce(l.tolerance, 1.5) AS tolerance, coalesce(l.source, 'default') AS limit_source
    FROM base b
   CROSS JOIN LATERAL (SELECT ems_counter_to_kilo(b.unit, b.delta) AS kilo) k
    LEFT JOIN LATERAL (
      SELECT g.max_kw, g.tolerance, g.source FROM energy_guard_limit g
       WHERE g.device_id = b.device_id AND g.effective_from <= b.cur_time
       ORDER BY g.effective_from DESC LIMIT 1) l ON true
   WHERE b.delta > b.low_units AND b.cur_time >= v_geff
     AND ems_guard_holds(b.unit, b.delta, extract(epoch FROM (b.cur_time - b.prev_time)), l.max_kw, l.tolerance,
           CASE WHEN EXISTS (SELECT 1 FROM energy_held h
                              WHERE h.tag_id = b.tag_id AND h.prev_time = b.prev_time AND h.cur_time = b.cur_time)
                THEN 0 ELSE ems_counter_step(b.meta) END)
     AND NOT EXISTS (SELECT 1 FROM energy_guard_review v
                      WHERE v.decision = 'accept' AND v.tag_id = b.tag_id
                        AND v.prev_time = b.prev_time AND v.cur_time = b.cur_time
                        AND v.prev_value = b.prev_value AND v.cur_value = b.cur_value)
  )
  -- every interval that is not a plain gap (and every gap when spreading is off or the gap ends before effective_from)
  -- A gap in which the counter did not move stays ONE row, now a measured zero (status 0, whatever its length).
  SELECT b.bucket, b.tag_id, b.delta, b.span_minutes,
         CASE WHEN v_on AND b.status = 1 AND b.span_minutes > 1 AND b.cur_time >= v_eff AND b.delta = 0
              THEN 0 ELSE b.status END::smallint,
         b.prev_value, b.cur_value, b.prev_time, b.cur_time,
         h.tag_id IS NOT NULL, h.jump_kwh, h.limit_kw, h.tolerance, h.limit_source
    FROM base b
    LEFT JOIN judged h ON h.tag_id = b.tag_id AND h.bucket = b.bucket
   WHERE h.tag_id IS NOT NULL OR NOT (v_on AND b.status = 1 AND b.span_minutes > 1 AND b.cur_time >= v_eff
              AND b.delta > 0 AND b.cur_time - b.prev_time <= INTERVAL '7 days')
  UNION ALL
  -- a plain gap of up to 7 days with energy: one row per gap minute, whole units that add up to the counter difference
  SELECT b.bucket + g.k * INTERVAL '1 minute', b.tag_id,
         div((g.k + 1) * b.delta, b.span_minutes) - div(g.k * b.delta, b.span_minutes),
         1, b.status,
         b.prev_value, b.cur_value, b.prev_time, b.cur_time,
         false, NULL, NULL, NULL, NULL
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
   WHERE NOT EXISTS (SELECT 1 FROM judged h WHERE h.tag_id = b.tag_id AND h.bucket = b.bucket) AND v_on AND b.status = 1 AND b.span_minutes > 1 AND b.cur_time >= v_eff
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
      OR EXISTS (SELECT 1 FROM _ems_calc c WHERE c.tag_id = u.tag_id AND c.prev_time = u.prev_time)
      OR (u.cur_time >= v_from AND u.prev_time < p_to AND (p_tag IS NULL OR u.tag_id = p_tag)
          AND EXISTS (SELECT 1 FROM energy_guard_review v
                       WHERE v.decision = 'reject' AND v.tag_id = u.tag_id
                         AND v.rejected_time IN (u.prev_time, u.cur_time)));
  INSERT INTO energy_unallocated (tag_id, prev_time, cur_time, prev_value, cur_value, delta, span_minutes)
  SELECT c.tag_id, c.prev_time, c.cur_time, c.prev_value, c.cur_value, c.delta, c.span_minutes
    FROM _ems_calc c
   WHERE NOT c.held AND v_on AND c.status = 1 AND c.span_minutes > 1 AND c.cur_time >= v_eff
     AND c.delta > 0 AND c.cur_time - c.prev_time > INTERVAL '7 days';

  -- measured-zero stretches: the list follows the rows (a row written here with status 0 over several minutes)
  DELETE FROM energy_zero_stretch z
   WHERE (z.prev_time >= v_from AND z.cur_time < p_to AND (p_tag IS NULL OR z.tag_id = p_tag))
      OR EXISTS (SELECT 1 FROM _ems_calc c WHERE c.tag_id = z.tag_id AND c.prev_time = z.prev_time)
      OR (z.cur_time >= v_from AND z.prev_time < p_to AND (p_tag IS NULL OR z.tag_id = p_tag)
          AND EXISTS (SELECT 1 FROM energy_guard_review v
                       WHERE v.decision = 'reject' AND v.tag_id = z.tag_id
                         AND v.rejected_time IN (z.prev_time, z.cur_time)));
  INSERT INTO energy_zero_stretch (tag_id, prev_time, cur_time, bucket, span_minutes)
  SELECT c.tag_id, c.prev_time, c.cur_time, c.bucket, c.span_minutes
    FROM _ems_calc c
   WHERE c.status = 0 AND c.span_minutes > 1;

  -- held jumps: kept in energy_held, in no minute, hour or day. Stale rows go the same way as above; a row that is
  -- held again keeps its held_at.
  DELETE FROM energy_held h
   WHERE ((h.prev_time >= v_from AND h.cur_time < p_to AND (p_tag IS NULL OR h.tag_id = p_tag))
          OR EXISTS (SELECT 1 FROM _ems_calc c WHERE c.tag_id = h.tag_id AND c.prev_time = h.prev_time)
          OR (h.cur_time >= v_from AND h.prev_time < p_to AND (p_tag IS NULL OR h.tag_id = p_tag)
          AND EXISTS (SELECT 1 FROM energy_guard_review v
                       WHERE v.decision = 'reject' AND v.tag_id = h.tag_id
                         AND v.rejected_time IN (h.prev_time, h.cur_time))))
     AND NOT EXISTS (SELECT 1 FROM _ems_calc c WHERE c.held AND c.tag_id = h.tag_id AND c.prev_time = h.prev_time);
  INSERT INTO energy_held AS h (tag_id, prev_time, cur_time, prev_value, cur_value, delta, span_minutes, status,
                                jump_kwh, limit_kw, tolerance, limit_source)
  SELECT c.tag_id, c.prev_time, c.cur_time, c.prev_value, c.cur_value, c.delta, c.span_minutes, c.status,
         c.jump_kwh, c.limit_kw, c.tolerance, c.limit_source
    FROM _ems_calc c
   WHERE c.held
  ON CONFLICT (tag_id, prev_time) DO UPDATE SET
    cur_time = EXCLUDED.cur_time, prev_value = EXCLUDED.prev_value, cur_value = EXCLUDED.cur_value,
    delta = EXCLUDED.delta, span_minutes = EXCLUDED.span_minutes, status = EXCLUDED.status,
    jump_kwh = EXCLUDED.jump_kwh, limit_kw = EXCLUDED.limit_kw, tolerance = EXCLUDED.tolerance,
    limit_source = EXCLUDED.limit_source
  WHERE (h.cur_time, h.prev_value, h.cur_value, h.delta, h.limit_kw, h.tolerance, h.limit_source)
        IS DISTINCT FROM (EXCLUDED.cur_time, EXCLUDED.prev_value, EXCLUDED.cur_value, EXCLUDED.delta,
                          EXCLUDED.limit_kw, EXCLUDED.tolerance, EXCLUDED.limit_source);

  FOR v_r IN SELECT c.tag_id AS tag_id, c.bucket AS b0, c.bucket + c.span_minutes * INTERVAL '1 minute' AS b1,
                    (v_on AND c.status = 1 AND c.cur_time >= v_eff AND c.delta > 0
                     AND c.cur_time - c.prev_time > INTERVAL '7 days') AS unalloc,
                    c.held
               FROM _ems_calc c WHERE c.span_minutes > 1 OR c.held LOOP
    -- an unallocated gap has no row at all (the first minute included); the others keep their first row
    IF v_r.held THEN
      -- a held interval has no row at all. Looked up first: the delete would open compressed batches even when
      -- there is nothing to delete, on every run for as long as the interval is in the window.
      IF EXISTS (SELECT 1 FROM energy_1m e WHERE e.tag_id = v_r.tag_id AND e.bucket >= v_r.b0 AND e.bucket < v_r.b1) THEN
        DELETE FROM energy_1m e WHERE e.tag_id = v_r.tag_id AND e.bucket >= v_r.b0 AND e.bucket < v_r.b1;
      END IF;
    ELSIF v_r.unalloc THEN
      DELETE FROM energy_1m e WHERE e.tag_id = v_r.tag_id AND e.bucket >= v_r.b0 AND e.bucket < v_r.b1;
    ELSE
      DELETE FROM energy_1m e WHERE e.tag_id = v_r.tag_id AND e.bucket > v_r.b0 AND e.bucket < v_r.b1;
    END IF;
  END LOOP;
  DELETE FROM _ems_calc c
   WHERE c.held OR (v_on AND c.status = 1 AND c.span_minutes > 1 AND c.cur_time >= v_eff
     AND c.delta > 0 AND c.cur_time - c.prev_time > INTERVAL '7 days');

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

CREATE OR REPLACE FUNCTION ems_check_counter_unit_0030(p_tag integer, p_factor numeric DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_tag    record;
  v_new    numeric;              -- pending factor
  v_old    numeric;              -- saved factor
  v_unit   text;                 -- pending unit
  v_mod    numeric;              -- pending rollover size
  v_switch timestamptz;
  v_big    record;
  v_counted timestamptz;
  v_reset  boolean;              -- that jump would become a counter reset
  v_zone   text;                 -- the site's time zone, for the times in the messages
BEGIN
  SELECT t.id, t.device_id, t.meta INTO v_tag FROM tag t WHERE t.id = p_tag AND t.is_counter;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tag % is not a counter', p_tag USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT s.timezone INTO v_zone FROM device d JOIN site s ON s.id = d.site_id WHERE d.id = v_tag.device_id;
  IF EXISTS (SELECT 1 FROM ems_unit_correction c WHERE c.tag_id = p_tag AND c.completed_at IS NULL) THEN
    RAISE EXCEPTION 'an earlier correction of this counter is not finished; run the command again'
      USING ERRCODE = 'unique_violation';
  END IF;
  IF NOT v_tag.meta ? 'pending_unit' THEN
    RAISE EXCEPTION 'this counter is not held by the collector: there is nothing to correct'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  v_new := (v_tag.meta ->> 'pending_factor')::numeric;
  v_old := coalesce(v_tag.meta ->> 'counter_factor', '1')::numeric;
  IF v_new IS NULL OR v_new <= 0 OR v_old <= 0 THEN
    RAISE EXCEPTION 'the counter has no usable pending factor' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_factor IS NOT NULL AND abs(p_factor * v_old - v_new) > v_new * 0.000000001 THEN
    RAISE EXCEPTION 'the factor to correct by is % / %, not %', v_new, v_old, p_factor
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- a late reading or a review that the late-data job has not yet counted: the held list may not be up to date
  IF EXISTS (SELECT 1 FROM ems_late_range q WHERE q.kind = 'counter' AND q.tag_id = p_tag) THEN
    RAISE EXCEPTION 'A recount of this counter is waiting. Nothing was changed; try again in 15 minutes. After a long outage it can take a few hours.'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  v_switch := ems_unit_switch_time(p_tag, v_new / v_old);
  IF v_switch IS NOT NULL THEN
    RAISE EXCEPTION 'the stored values already jump by this factor at %: part of the history is in another unit, so it cannot all be multiplied. Nothing was changed. Call the developer.',
      to_char(v_switch AT TIME ZONE v_zone, 'YYYY-MM-DD HH24:MI:SS') USING ERRCODE = 'check_violation';
  END IF;

  -- values are numeric(20,0)
  SELECT r.time, r.value INTO v_big FROM counter_reading r
   WHERE r.tag_id = p_tag AND round(r.value * v_new / v_old) >= 1e20
   ORDER BY r.time LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'the reading at % (value %) is too large to be stored after multiplying. Nothing was changed. Call the developer.',
      to_char(v_big.time AT TIME ZONE v_zone, 'YYYY-MM-DD HH24:MI:SS'), v_big.value
      USING ERRCODE = 'numeric_value_out_of_range';
  END IF;

  -- "meter replaced" keeps a jump out of the totals only while the guard still holds it. The same function as
  -- ems_compute_energy_tag uses (ems_guard_holds), applied to the two readings as they will be. Every jump looked at
  -- here is on the held list, so it has no step allowance (step 0), as in ems_compute_energy_tag.
  v_unit := v_tag.meta ->> 'pending_unit';
  v_mod := CASE WHEN v_tag.meta ->> 'pending_rollover_modulus' ~ '^[0-9]{1,20}$'
                THEN (v_tag.meta ->> 'pending_rollover_modulus')::numeric END;
  SELECT h.prev_time, d.delta IS NULL INTO v_counted, v_reset
    FROM energy_held h
    JOIN energy_guard_review v ON v.tag_id = h.tag_id AND v.prev_time = h.prev_time AND v.cur_time = h.cur_time
                              AND v.prev_value = h.prev_value AND v.cur_value = h.cur_value
   CROSS JOIN LATERAL (
     SELECT round(h.prev_value * v_new / v_old) AS p, round(h.cur_value * v_new / v_old) AS c) n
   -- null: a counter reset (no energy, never held)
   CROSS JOIN LATERAL (
     SELECT CASE
              WHEN n.c >= n.p THEN n.c - n.p
              WHEN v_mod > 0 AND n.p < v_mod AND n.c < v_mod AND n.p - n.c > v_mod / 2 THEN n.c + v_mod - n.p
            END AS delta) d
    LEFT JOIN LATERAL (
      SELECT g.max_kw, g.tolerance FROM energy_guard_limit g
       WHERE g.device_id = v_tag.device_id AND g.effective_from <= h.cur_time
       ORDER BY g.effective_from DESC LIMIT 1) l ON true
   WHERE h.tag_id = p_tag AND v.decision = 'meter_replaced'
     AND NOT coalesce(
           h.cur_time >= (SELECT g.effective_from FROM energy_guard_setting g LIMIT 1)
           AND ems_guard_holds(v_unit, d.delta, extract(epoch FROM (h.cur_time - h.prev_time)), l.max_kw,
                               l.tolerance, 0), false)
   ORDER BY h.prev_time LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'the jump at % was reviewed as "meter replaced", but with the corrected values it %; this counter cannot be corrected by this command. Nothing was changed. Call the developer.',
      to_char(v_counted AT TIME ZONE v_zone, 'YYYY-MM-DD HH24:MI:SS'),
      CASE WHEN v_reset THEN 'would become a counter reset' ELSE 'is below the limit and would be counted' END
      USING ERRCODE = 'check_violation';
  END IF;
END $$;
