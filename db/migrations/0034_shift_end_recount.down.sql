-- 0034_shift_end_recount.down.sql : removes the shift-end recount (plan item F-7, answer 49). The queue ems_shift_late
-- is kept with its rows (answer 66) and counted after the next up.
-- ems:pause-jobs  (apply-migrations pauses TimescaleDB jobs and waits for running workers before this file)
SELECT delete_job(job_id) FROM timescaledb_information.jobs WHERE proc_name = 'ems_shift_recount_job';
DROP TRIGGER IF EXISTS ems_note_shift_late ON counter_reading;
DROP FUNCTION IF EXISTS ems_note_shift_late();
DROP PROCEDURE IF EXISTS ems_shift_recount_job(integer, jsonb);
DROP PROCEDURE IF EXISTS ems_shift_recount(timestamptz, interval, integer);
DROP FUNCTION IF EXISTS ems_last_shift_end(text, timestamptz);
DROP FUNCTION IF EXISTS ems_wall_instant(timestamp, text);
