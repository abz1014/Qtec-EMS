-- 0006_energy_compute_hardening.up.sql : hardening of ems_compute_energy (audit findings).
--   1. Concurrent overlapping runs deadlocked (they upserted/deleted the same rows in
--      different orders). A transaction-level advisory lock now serialises all runs.
--      Lock key 297650028545 = 0x454D530001 ('EMS' << 16 | 1), reserved for this function.
--   2. A non-numeric tag.meta rollover_modulus aborted the whole run. The modulus is only
--      used when the text matches ^[0-9]{1,20}$; anything else counts as "no modulus".
--   3. Rollover (status 3) is only recognised when modulus > 0, both readings are below the
--      modulus and the drop exceeds modulus/2; every other backwards step is a reset
--      (status 2, NULL delta). A rollover delta can therefore never be negative.
--   4. Stale rows are removed for every tag, even one with no good reading left in the window.
--
-- BUCKET OWNERSHIP: a run over [p_from, p_to) with v_from = floor(p_from, 1 minute) owns every
-- energy_1m row (any tag) with  v_from <= bucket < p_to  AND  cur_time < p_to, i.e. intervals
-- that start inside the window and end inside it. Those rows are deleted and regenerated.
-- Not owned (never deleted): the seed row whose bucket lies before v_from (upserted when its
-- end reading is in the window), and the last in-window slot's row when its end reading lies
-- beyond p_to (belongs to a later run).
CREATE OR REPLACE FUNCTION ems_compute_energy(p_from timestamptz, p_to timestamptz)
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

  -- drop every interval owned by this run (see header), for all tags
  DELETE FROM energy_1m e
   WHERE e.bucket >= v_from AND e.bucket < p_to AND e.cur_time < p_to;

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
