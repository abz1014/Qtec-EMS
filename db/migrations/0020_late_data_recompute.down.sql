-- 0020_late_data_recompute.down.sql : reverse of 0020_late_data_recompute.up.sql.
-- ems:pause-jobs  (apply-migrations pauses TimescaleDB jobs and waits for running workers before this file)
-- Drops the late-data job, the triggers, the functions and the procedures. The tables ems_late_range (the queue of
-- waiting late readings) and ems_recount_log are NOT dropped: waiting notes survive a rollback and are picked up
-- again when 0020 is applied again (CREATE TABLE IF NOT EXISTS). While 0020 is not applied nothing notes new late
-- readings, and late readings that arrive in that time are never picked up. Energy data is not touched.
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
