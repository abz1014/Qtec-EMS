-- 0002_analog_aggregates.down.sql : reverse of 0002_analog_aggregates.up.sql.
-- The timescaledb extension is intentionally left installed.

SELECT remove_retention_policy('sample', if_exists => true);
SELECT remove_retention_policy('sample_1m', if_exists => true);
CALL remove_columnstore_policy('sample', if_exists => true);
CALL remove_columnstore_policy('sample_1m', if_exists => true);
SELECT remove_continuous_aggregate_policy('sample_1h', if_not_exists => true);
SELECT remove_continuous_aggregate_policy('sample_1d', if_not_exists => true);

DROP MATERIALIZED VIEW IF EXISTS sample_1d;
DROP MATERIALIZED VIEW IF EXISTS sample_1h;

-- Decompress any columnstore chunks of sample before disabling the columnstore.
DO $$
DECLARE c regclass;
BEGIN
  FOR c IN SELECT format('%I.%I', chunk_schema, chunk_name)::regclass
           FROM timescaledb_information.chunks
           WHERE hypertable_name = 'sample' AND is_compressed
  LOOP
    PERFORM decompress_chunk(c);
  END LOOP;
END $$;
ALTER TABLE sample SET (timescaledb.enable_columnstore = false);

DROP TABLE IF EXISTS sample_1m;
