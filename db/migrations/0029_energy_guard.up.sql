-- 0029_energy_guard.up.sql : (1) the energy jobs no longer fail on large sites (owner answers 98 and 198).
-- PostgreSQL only; SQL Server stays frozen at version 15.
-- ems:pause-jobs  (apply-migrations pauses TimescaleDB jobs and waits for running workers before this file)

-- TimescaleDB stops a transaction that decompresses more than 100000 rows. On compressed history the 8-day job (the
-- delete of its rows) and both jobs (the upsert of the interval that starts before their window) pass that at about
-- 100 to 150 meters, and the energy stays uncorrected. The limit is lifted for the job's own transaction only
-- (third argument of set_config: transaction-local); the server setting and every other session keep theirs. Each
-- procedure is one transaction (it does not commit part-way); if one ever does, the line must be repeated after each
-- commit. No number changes.
-- Not covered: the manual command ems_recompute_energy_range without a tag (see db/README.md).
CREATE OR REPLACE PROCEDURE ems_energy_recent_job(job_id integer, config jsonb)
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('timescaledb.max_tuples_decompressed_per_dml_transaction', '0', true);
  PERFORM ems_compute_energy(now() - INTERVAL '2 hours', now());
END $$;

CREATE OR REPLACE PROCEDURE ems_energy_backfill_job(job_id integer, config jsonb)
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('timescaledb.max_tuples_decompressed_per_dml_transaction', '0', true);
  PERFORM ems_compute_energy(now() - INTERVAL '8 days', now());
END $$;
