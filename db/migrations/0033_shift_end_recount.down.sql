-- 0033_shift_end_recount.down.sql : removes the shift-end recount (plan item F-7, answer 49). The queue ems_shift_late
-- is kept with its rows (answer 66) and counted after the next up.
-- ems:pause-jobs  (apply-migrations pauses TimescaleDB jobs and waits for running workers before this file)
SELECT delete_job(job_id) FROM timescaledb_information.jobs WHERE proc_name = 'ems_shift_recount_job';
DROP TRIGGER IF EXISTS ems_note_shift_late ON counter_reading;
DROP FUNCTION IF EXISTS ems_note_shift_late();
DROP PROCEDURE IF EXISTS ems_shift_recount_job(integer, jsonb);
DROP PROCEDURE IF EXISTS ems_shift_recount(timestamptz, interval, integer);
DROP FUNCTION IF EXISTS ems_last_shift_end(text, timestamptz);
-- the unit check of 0030 goes back to its own name
DROP FUNCTION IF EXISTS ems_check_counter_unit(integer, numeric);
ALTER FUNCTION ems_check_counter_unit_0030(integer, numeric) RENAME TO ems_check_counter_unit;
DROP FUNCTION IF EXISTS ems_wall_instant(timestamp, text);
