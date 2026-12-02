-- 0003_interval_energy.down.sql : reverse of 0003_interval_energy.up.sql.
-- ems:pause-jobs  (apply-migrations pauses TimescaleDB jobs and waits for running workers before this file)
-- counter_reading is restored to a plain (non-columnstore) hypertable; any
-- compressed chunks are decompressed first. The raw data is never touched.
--
-- TimescaleDB runs the jobs this migration removes (the two ems_energy_* user jobs,
-- the energy_1h/1d refresh policies, the columnstore policies) in background workers
-- that take locks in their own order. A running job can therefore deadlock with the
-- DROPs below, or trip over a catalog tuple that was just deleted ("tuple concurrently
-- deleted"). Both are transient: the whole teardown runs as one retried unit. Each
-- attempt is a sub-transaction that rolls back completely, so a retry starts clean, and
-- only these specific lock/concurrency errors are retried, anything else is raised.
-- The policies are removed explicitly (and the jobs deleted) before the objects they
-- act on are dropped, so DROP never has to delete a job a worker is working on.
DO $$
DECLARE
  attempt integer := 0;
  c regclass;
BEGIN
  LOOP
    attempt := attempt + 1;
    BEGIN
      CALL remove_columnstore_policy('energy_1m', if_exists => true);
      CALL remove_columnstore_policy('counter_reading', if_exists => true);
      PERFORM remove_continuous_aggregate_policy('energy_1h', if_not_exists => true);
      PERFORM remove_continuous_aggregate_policy('energy_1d', if_not_exists => true);
      PERFORM delete_job(job_id) FROM timescaledb_information.jobs
       WHERE proc_name IN ('ems_energy_recent_job', 'ems_energy_backfill_job');

      DROP MATERIALIZED VIEW IF EXISTS energy_1d;
      DROP MATERIALIZED VIEW IF EXISTS energy_1h;

      DROP PROCEDURE IF EXISTS ems_energy_recent_job(integer, jsonb);
      DROP PROCEDURE IF EXISTS ems_energy_backfill_job(integer, jsonb);
      DROP FUNCTION IF EXISTS ems_compute_energy(timestamptz, timestamptz);
      DROP TABLE IF EXISTS energy_1m;

      FOR c IN SELECT format('%I.%I', chunk_schema, chunk_name)::regclass
               FROM timescaledb_information.chunks
               WHERE hypertable_name = 'counter_reading' AND is_compressed
      LOOP
        PERFORM decompress_chunk(c, true);
      END LOOP;
      ALTER TABLE counter_reading SET (timescaledb.enable_columnstore = false);
      EXIT;
    EXCEPTION WHEN OTHERS THEN
      IF attempt >= 10 OR NOT (SQLSTATE IN ('40P01', '40001', '55P03')
                               OR (SQLSTATE = 'XX000' AND SQLERRM LIKE '%concurrently%')) THEN
        RAISE;
      END IF;
      RAISE NOTICE 'down 0003: attempt % hit a concurrent job (%), retrying', attempt, SQLERRM;
      PERFORM pg_sleep(0.3 * attempt);
    END;
  END LOOP;
END $$;
