-- 0002_analog_aggregates.down.sql : reverse of 0002_analog_aggregates.up.sql.
-- ems:pause-jobs  (apply-migrations pauses TimescaleDB jobs and waits for running workers before this file)
-- The timescaledb extension is intentionally left installed.
--
-- Retention, columnstore and continuous-aggregate refresh policies run as TimescaleDB
-- background jobs that can deadlock with the DROPs below or hit a just-deleted catalog
-- tuple ("tuple concurrently deleted"). See 0003_interval_energy.down.sql: the teardown
-- is one unit whose attempts are retried as sub-transactions, only for these errors.
DO $$
DECLARE
  attempt integer := 0;
  c regclass;
BEGIN
  LOOP
    attempt := attempt + 1;
    BEGIN
      PERFORM remove_retention_policy('sample', if_exists => true);
      PERFORM remove_retention_policy('sample_1m', if_exists => true);
      CALL remove_columnstore_policy('sample', if_exists => true);
      CALL remove_columnstore_policy('sample_1m', if_exists => true);
      PERFORM remove_continuous_aggregate_policy('sample_1h', if_not_exists => true);
      PERFORM remove_continuous_aggregate_policy('sample_1d', if_not_exists => true);

      DROP MATERIALIZED VIEW IF EXISTS sample_1d;
      DROP MATERIALIZED VIEW IF EXISTS sample_1h;

      -- Decompress any columnstore chunks of sample before disabling the columnstore.
      FOR c IN SELECT format('%I.%I', chunk_schema, chunk_name)::regclass
               FROM timescaledb_information.chunks
               WHERE hypertable_name = 'sample' AND is_compressed
      LOOP
        PERFORM decompress_chunk(c);
      END LOOP;
      ALTER TABLE sample SET (timescaledb.enable_columnstore = false);

      DROP TABLE IF EXISTS sample_1m;
      EXIT;
    EXCEPTION WHEN OTHERS THEN
      IF attempt >= 10 OR NOT (SQLSTATE IN ('40P01', '40001', '55P03')
                               OR (SQLSTATE = 'XX000' AND SQLERRM LIKE '%concurrently%')) THEN
        RAISE;
      END IF;
      RAISE NOTICE 'down 0002: attempt % hit a concurrent job (%), retrying', attempt, SQLERRM;
      PERFORM pg_sleep(0.3 * attempt);
    END;
  END LOOP;
END $$;
