-- 0020_late_data_recompute.down.sql : reverse of 0020_late_data_recompute.up.sql.
-- ems:pause-jobs  (apply-migrations pauses TimescaleDB jobs and waits for running workers before this file)
-- Restores the 0006 body of ems_compute_energy (it was a call of ems_compute_energy_tag), then drops the late-data job, the triggers, the functions and the procedures. The tables ems_late_range (the queue of
-- waiting late readings) and ems_recount_log are NOT dropped: waiting notes survive a rollback and are picked up
-- again when 0020 is applied again (CREATE TABLE IF NOT EXISTS). While 0020 is not applied nothing notes new late
-- readings, and late readings that arrive in that time are never picked up. Energy data is not touched.
-- ems_compute_energy gets back its own body of migration 0006 (below).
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

DO $$
DECLARE
  attempt integer := 0;
BEGIN
  LOOP
    attempt := attempt + 1;
    BEGIN
      PERFORM delete_job(job_id) FROM timescaledb_information.jobs
       WHERE proc_name = 'ems_late_data_job';

      DROP TRIGGER IF EXISTS ems_note_late_counter ON counter_reading;
      DROP TRIGGER IF EXISTS ems_note_late_sample ON sample_1m;
      DROP FUNCTION IF EXISTS ems_note_late_counter();
      DROP FUNCTION IF EXISTS ems_note_late_sample();
      DROP PROCEDURE IF EXISTS ems_late_data_job(integer, jsonb);
      DROP PROCEDURE IF EXISTS ems_recompute_energy_range(timestamptz, timestamptz, integer);
      DROP PROCEDURE IF EXISTS ems_refresh_late_cagg(text, timestamptz, timestamptz);
      DROP FUNCTION IF EXISTS ems_energy_sum(integer, timestamptz, timestamptz);
      DROP FUNCTION IF EXISTS ems_compute_energy_tag(integer, timestamptz, timestamptz);
      DROP FUNCTION IF EXISTS ems_late_after(text, interval);
      DROP FUNCTION IF EXISTS ems_late_keep();
      DROP FUNCTION IF EXISTS ems_policy_interval(text, text, text);
      EXIT;
    EXCEPTION WHEN OTHERS THEN
      IF attempt >= 10 OR NOT (SQLSTATE IN ('40P01', '40001', '55P03')
                               OR (SQLSTATE = 'XX000' AND SQLERRM LIKE '%concurrently%')) THEN
        RAISE;
      END IF;
      RAISE NOTICE 'down 0020: attempt % hit a concurrent job (%), retrying', attempt, SQLERRM;
      PERFORM pg_sleep(0.3 * attempt);
    END;
  END LOOP;
END $$;
