-- 0029_energy_guard.down.sql : restores the two energy job procedures as migration 0003 made them.
-- ems:pause-jobs  (apply-migrations pauses TimescaleDB jobs and waits for running workers before this file)
CREATE OR REPLACE PROCEDURE ems_energy_recent_job(job_id integer, config jsonb)
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM ems_compute_energy(now() - INTERVAL '2 hours', now());
END $$;

CREATE OR REPLACE PROCEDURE ems_energy_backfill_job(job_id integer, config jsonb)
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM ems_compute_energy(now() - INTERVAL '8 days', now());
END $$;
