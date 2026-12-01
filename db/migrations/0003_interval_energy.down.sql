-- 0003_interval_energy.down.sql : reverse of 0003_interval_energy.up.sql.
-- counter_reading is restored to a plain (non-columnstore) hypertable; any
-- compressed chunks are decompressed first. The raw data is never touched.
CALL remove_columnstore_policy('energy_1m', if_exists => true);
CALL remove_columnstore_policy('counter_reading', if_exists => true);

SELECT delete_job(job_id) FROM timescaledb_information.jobs
 WHERE proc_name IN ('ems_energy_recent_job', 'ems_energy_backfill_job');

DROP MATERIALIZED VIEW IF EXISTS energy_1d;
DROP MATERIALIZED VIEW IF EXISTS energy_1h;

DROP PROCEDURE IF EXISTS ems_energy_recent_job(integer, jsonb);
DROP PROCEDURE IF EXISTS ems_energy_backfill_job(integer, jsonb);
DROP FUNCTION IF EXISTS ems_compute_energy(timestamptz, timestamptz);
DROP TABLE IF EXISTS energy_1m;

SELECT decompress_chunk(c, true) FROM show_chunks('counter_reading') c;
ALTER TABLE counter_reading SET (timescaledb.enable_columnstore = false);
