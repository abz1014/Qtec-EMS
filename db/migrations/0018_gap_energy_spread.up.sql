-- 0018_gap_energy_spread.up.sql : gap energy is spread evenly over the gap minutes (plan item C-2, gap DB-H1, OD-03).
-- PostgreSQL only; SQL Server stays frozen at version 15 and keeps today's single-row gap. This number may be
-- renumbered again at merge if another migration lands first (migrations only move forward, so they land in number order).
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
-- NOT decided by OD-03, so today's behaviour is kept (and listed for the owner):
--   * a gap whose counter wrapped (status 3 rollover) or went backwards (status 2 reset) is not spread;
--   * there is no maximum gap length;
--   * history is not rewritten: only intervals whose end reading is at or after ems_gap_spread_setting.effective_from
--     (set to the time of this migration) are spread. The daily 8-day job therefore leaves older gaps as they are.
--     Moving effective_from back and re-running ems_compute_energy over a range recomputes that range.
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
'One row. enabled = false: gaps stay one row in the slot of the last good reading (the behaviour before 0018). effective_from: only gaps whose end reading is at or after it are spread; older history is left as it is until the owner decides to recompute it (C-2, OD-03).';

CREATE OR REPLACE FUNCTION ems_compute_energy(p_from timestamptz, p_to timestamptz)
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
  SELECT b.bucket, b.tag_id, b.delta, b.span_minutes, b.status, b.prev_value, b.cur_value, b.prev_time, b.cur_time
    FROM base b
   WHERE NOT (v_on AND b.status = 1 AND b.span_minutes > 1 AND b.cur_time >= v_eff)
  UNION ALL
  -- a plain gap: one row per gap minute, whole units that add up to the counter difference
  SELECT b.bucket + g.k * INTERVAL '1 minute', b.tag_id,
         div((g.k + 1) * b.delta, b.span_minutes) - div(g.k * b.delta, b.span_minutes),
         1, b.status, b.prev_value, b.cur_value, b.prev_time, b.cur_time
    FROM base b
   CROSS JOIN LATERAL generate_series(0, b.span_minutes - 1) AS g(k)
   WHERE v_on AND b.status = 1 AND b.span_minutes > 1 AND b.cur_time >= v_eff;

  -- drop every interval owned by this run (see header), for all tags
  DELETE FROM energy_1m e
   WHERE e.bucket >= v_from AND e.bucket < p_to AND e.cur_time < p_to;

  -- stale spread rows: a row written here that covers several minutes (a gap kept as one row because spreading is off,
  -- effective_from moved forward, or a rollover gap) must not leave rows from an earlier spread inside its span, or the
  -- gap would be counted twice. A run whose window starts inside the gap would otherwise keep them (they lie before
  -- v_from and are not owned by the delete above).
  -- One delete per such row, with the tag and the time range as parameters: TimescaleDB then excludes chunks and
  -- compressed batches of other tags and times, so only the few batches of that gap are decompressed. A single
  -- DELETE ... USING _ems_calc has no constant bounds, would decompress every compressed energy_1m row, and would hit
  -- timescaledb.max_tuples_decompressed_per_dml_transaction in every run. No row is multi-minute in a normal run, so
  -- nothing is deleted then.
  FOR v_r IN SELECT c.tag_id AS tag_id, c.bucket AS b0, c.bucket + c.span_minutes * INTERVAL '1 minute' AS b1
               FROM _ems_calc c WHERE c.span_minutes > 1 LOOP
    DELETE FROM energy_1m e
     WHERE e.tag_id = v_r.tag_id AND e.bucket > v_r.b0 AND e.bucket < v_r.b1;
  END LOOP;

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
