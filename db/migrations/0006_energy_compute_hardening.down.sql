-- 0006_energy_compute_hardening.down.sql : restores the 0003 ems_compute_energy body.
-- Recompute interval energy for readings in [p_from, p_to). Returns rows upserted.
-- p_from is floored to the minute so no slot is ever split. Per tag the last good
-- reading before the window seeds the first interval (its row is keyed by the seed's
-- slot, which may lie before p_from). Idempotent and deterministic: rows whose bucket
-- lies in [floor(p_from), last in-window slot) are deleted first, so intervals that no
-- longer exist (e.g. a gap later filled by back-inserted readings) disappear, then
-- everything is upserted.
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

  CREATE TEMP TABLE IF NOT EXISTS _ems_win (
    tag_id integer, slot timestamptz, time timestamptz, value numeric(20,0)
  ) ON COMMIT DELETE ROWS;
  CREATE TEMP TABLE IF NOT EXISTS _ems_calc (
    bucket timestamptz, tag_id integer, delta numeric(20,0), span_minutes integer,
    status smallint, prev_value numeric(20,0), cur_value numeric(20,0),
    prev_time timestamptz, cur_time timestamptz
  ) ON COMMIT DELETE ROWS;
  TRUNCATE _ems_win, _ems_calc;

  -- last good reading per tag per minute slot inside the window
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
  )
  SELECT p.p_slot, p.tag_id,
         CASE WHEN p.c_val >= p.p_val THEN p.c_val - p.p_val
              WHEN m.modulus IS NOT NULL AND (p.p_val - p.c_val) > m.modulus / 2
                   THEN p.c_val + m.modulus - p.p_val
              ELSE NULL END,
         (extract(epoch FROM (p.c_slot - p.p_slot)) / 60)::integer,
         CASE WHEN p.c_val >= p.p_val THEN CASE WHEN p.c_slot - p.p_slot = INTERVAL '1 minute' THEN 0 ELSE 1 END
              WHEN m.modulus IS NOT NULL AND (p.p_val - p.c_val) > m.modulus / 2 THEN 3
              ELSE 2 END::smallint,
         p.p_val, p.c_val, p.p_time, p.c_time
    FROM paired p
    JOIN tag t ON t.id = p.tag_id
    CROSS JOIN LATERAL (SELECT (t.meta->>'rollover_modulus')::numeric AS modulus) m
   WHERE p.p_slot IS NOT NULL;

  -- drop intervals that the recomputation no longer produces
  DELETE FROM energy_1m e
   USING (SELECT tag_id, max(slot) AS last_slot FROM _ems_win GROUP BY tag_id) w
   WHERE e.tag_id = w.tag_id AND e.bucket >= v_from AND e.bucket < w.last_slot;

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
