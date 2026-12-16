-- 0016_late_data_recompute.down.sql : reverse of 0016_late_data_recompute.up.sql.
-- ems:pause-jobs  (apply-migrations pauses TimescaleDB jobs and waits for running workers before this file)
-- Drops the late-data job, the helpers, the two triggers and the work list. Energy data is not touched.
-- Notes that are still waiting are lost, so after the down file the old limit applies again: ranges
-- older than 8 days need the manual ems_compute_energy plus refresh_continuous_aggregate calls.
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
      DROP PROCEDURE IF EXISTS ems_recompute_energy_range(timestamptz, timestamptz);
      DROP PROCEDURE IF EXISTS ems_refresh_late_cagg(text, timestamptz, timestamptz);
      DROP TABLE IF EXISTS ems_late_range;
      EXIT;
    EXCEPTION WHEN OTHERS THEN
      IF attempt >= 10 OR NOT (SQLSTATE IN ('40P01', '40001', '55P03')
                               OR (SQLSTATE = 'XX000' AND SQLERRM LIKE '%concurrently%')) THEN
        RAISE;
      END IF;
      RAISE NOTICE 'down 0016: attempt % hit a concurrent job (%), retrying', attempt, SQLERRM;
      PERFORM pg_sleep(0.3 * attempt);
    END;
  END LOOP;
END $$;
