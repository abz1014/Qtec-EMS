-- 0033_shift_end_recount.up.sql : late data of a shift is counted about 5 minutes after the shift ends
-- (plan item F-7, owner answer 49 of 2026-12-17). PostgreSQL only; SQL Server stays frozen at version 15.
--
-- Why the 15-minute late-data job is not enough: it only notes readings older than the compression window minus a day
-- (about 6 days), and ems_energy_recent_job only looks 2 hours back. A reading that arrives 2 hours to 6 days late was
-- counted only by the daily 8-day job, up to a day after the shift. That job and the 15-minute job stay as they are.
--
-- No new calculation: a trigger notes those readings in ems_shift_late and ems_shift_recount_job recounts the noted
-- meters the way ems_late_data_job does: ems_compute_energy_tag (0029, with its calculation lock), a rejected reading
-- is skipped, the window ends on a whole minute, then the rollups are refreshed and the recount is logged in
-- ems_recount_log. Only the meter with late data is recounted (answer 54).
--
-- Noted here: good, non-empty counter readings that are more than 90 minutes old when they arrive (the 5-minute job
-- reaches 2 hours back, so anything younger is already counted) and not old enough for ems_late_range.
--
-- Shift ends come from the dated calendar app.production_calendar_rule (0023) in the site's time zone, with the same
-- rules as packages/contracts/src/productionCalendar.ts. A shift counts as ended 5 minutes after its end (answer 49).
-- Notes with a reading before the last ended shift end are taken on the next run of the job (every minute), so a
-- finished shift is corrected as soon as its late readings arrive (owner answer 6 of 2026-12-25). Readings of the
-- running shift wait for its end. There is no run state: a handled note is deleted, so nothing is counted twice.
-- One run recounts at most 100 meter-days (answers 46 and 47, job config {"max_days": n}); the oldest notes go first
-- and the rest continues in the next run. Only a window longer than the whole limit is cut and goes on from
-- resume_from.
--
-- The queue ems_shift_late is kept by the down file, like ems_late_range (answer 66).

CREATE TABLE IF NOT EXISTS ems_shift_late (
  id       bigserial PRIMARY KEY,
  tag_id   integer NOT NULL,                 -- no FK: a note must never block an insert
  t_from   timestamptz NOT NULL,             -- oldest late row of the insert statement
  t_to     timestamptz NOT NULL,             -- newest late row of the insert statement
  noted_at timestamptz NOT NULL DEFAULT now(),
  resume_from timestamptz,                    -- set by the job: the recount of this window continues here
  CHECK (t_from <= t_to)
);
COMMENT ON TABLE ems_shift_late IS
'Counter readings that arrived 90 minutes to about 6 days late, waiting to be recounted once their shift has ended (F-7, answers 49 and 2026-12-25 no. 6). One row per meter tag and insert statement; deleted after the recount. Kept by the down migration.';

-- SECURITY DEFINER so the collector login needs no right on ems_shift_late.
CREATE FUNCTION ems_note_shift_late() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_after interval;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM new_rows n WHERE n.time < now() - INTERVAL '90 minutes') THEN
    RETURN NULL;                                   -- the usual case: nothing is late, no catalog look-up
  END IF;
  v_after := ems_late_after('counter_reading', INTERVAL '7 days');   -- older than this: ems_late_range has it
  INSERT INTO public.ems_shift_late (tag_id, t_from, t_to)
  SELECT n.tag_id, min(n.time), max(n.time)
    FROM new_rows n
   WHERE n.quality = 0 AND n.value IS NOT NULL
     AND n.time < now() - INTERVAL '90 minutes'
     AND n.time >= now() - v_after
   GROUP BY n.tag_id;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION ems_note_shift_late() FROM PUBLIC;   -- a trigger needs no right to fire

CREATE TRIGGER ems_note_shift_late AFTER INSERT ON counter_reading
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION ems_note_shift_late();

-- The instant at which the wall clock of p_tz shows p_wall. A time skipped by a clock change moves forward by the gap;
-- a repeated one gives the first (PostgreSQL alone would give the second).
CREATE FUNCTION ems_wall_instant(p_wall timestamp, p_tz text) RETURNS timestamptz
LANGUAGE sql STABLE AS $$
  SELECT min(t)
    FROM (VALUES (p_wall AT TIME ZONE p_tz),
                 ((p_wall AT TIME ZONE p_tz) - INTERVAL '1 hour'),
                 ((p_wall AT TIME ZONE p_tz) - INTERVAL '30 minutes')) v(t)
   WHERE t = p_wall AT TIME ZONE p_tz OR t AT TIME ZONE p_tz = p_wall
$$;

-- The last shift end of a site at or before p_at. A production day with label L starts at the day start of the rule in
-- force on L; its shifts that would start at or after the next day's start are dropped (the day before a calendar
-- change is shorter or longer than 24 h). Every start of a day or shift is also the end of the shift before it.
-- A stored rule with an unusable shift time would stop the recount of every site: that site then gets the default
-- shifts, with a warning in the database log.
CREATE FUNCTION ems_last_shift_end(p_site text, p_at timestamptz) RETURNS timestamptz
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_tz    text;
  v_label date;
  v_day   text;
  v_next  text;
  v_shift jsonb;
  v_end   timestamptz;
  v_best  timestamptz;
  v_default boolean;
BEGIN
  SELECT s.timezone INTO v_tz FROM site s WHERE s.id = p_site;
  BEGIN
    PERFORM p_at AT TIME ZONE v_tz;
  EXCEPTION WHEN invalid_parameter_value THEN
    v_tz := 'Asia/Karachi';                        -- the API's fall-back for an unknown zone name
  END;
  FOR v_try IN 1 .. 2 LOOP
    v_default := v_try = 2;
    v_best := NULL;
    BEGIN
      FOR i IN REVERSE 2 .. 0 LOOP
        v_label := (p_at AT TIME ZONE v_tz)::date - i;
        SELECT r.day_start, r.shifts INTO v_day, v_shift
          FROM app.production_calendar_rule r
         WHERE NOT v_default AND r.site_id = p_site AND (r.effective_from IS NULL OR r.effective_from <= v_label)
         ORDER BY r.effective_from DESC NULLS LAST LIMIT 1;
        IF NOT FOUND THEN                              -- the built-in default: 06:00, 14:00, 22:00
          v_day := '06:00';
          v_shift := '[{"start":"06:00"},{"start":"14:00"},{"start":"22:00"}]';
        END IF;
        IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_shift) x WHERE x ->> 'start' IS NULL) THEN
          RAISE data_exception USING MESSAGE = 'a shift has no start time';
        END IF;
        SELECT r.day_start INTO v_next
          FROM app.production_calendar_rule r
         WHERE NOT v_default AND r.site_id = p_site AND (r.effective_from IS NULL OR r.effective_from <= v_label + 1)
         ORDER BY r.effective_from DESC NULLS LAST LIMIT 1;
        v_end := ems_wall_instant((v_label + 1) + coalesce(v_next, '06:00')::time, v_tz);
        SELECT greatest(v_best, max(b.t)) INTO v_best
          FROM (SELECT ems_wall_instant(v_label + v_day::time
                         + make_interval(mins => (((extract(epoch FROM (x ->> 'start')::time - v_day::time)::integer / 60)
                                                   + 1440) % 1440)), v_tz) AS t
                  FROM jsonb_array_elements(v_shift) x) b
         WHERE b.t < v_end AND b.t <= p_at;
      END LOOP;
      RETURN v_best;
    EXCEPTION WHEN data_exception THEN
      RAISE WARNING 'site %: its shift calendar cannot be read (%); the default shifts are used', p_site, SQLERRM;
    END;
  END LOOP;
  RETURN v_best;
END $$;

-- A unit correction is refused while a recount of the counter is waiting (0030 looks at ems_late_range only): the
-- held list must be up to date. The check of 0030 stays as it is, under a new name; this one adds the queue above.
-- A later change to the rules of the check replaces ems_check_counter_unit_0030 (0034 does), never this wrapper.
ALTER FUNCTION ems_check_counter_unit(integer, numeric) RENAME TO ems_check_counter_unit_0030;
CREATE FUNCTION ems_check_counter_unit(p_tag integer, p_factor numeric DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM ems_shift_late q WHERE q.tag_id = p_tag) THEN
    RAISE EXCEPTION 'A recount of this counter is waiting. Nothing was changed; it is counted once the shift of the late readings has ended. Try again about 10 minutes after that shift ends.'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  PERFORM ems_check_counter_unit_0030(p_tag, p_factor);
END $$;
REVOKE ALL ON FUNCTION ems_check_counter_unit(integer, numeric) FROM PUBLIC;

-- Recounts the noted meters whose late readings lie before the last shift end of their site (p_delay or more before
-- p_at). Per meter the same steps as ems_late_data_job; each day commits, so the other energy jobs are never held for
-- long. The rollups are refreshed once at the end and the notes are deleted only after that (answer 58): a run that
-- fails half way is repeated by the next one. Must be CALLed outside an explicit transaction block.
CREATE PROCEDURE ems_shift_recount(p_at timestamptz, p_delay interval DEFAULT INTERVAL '5 minutes',
                                   p_max_days integer DEFAULT 100)
LANGUAGE plpgsql AS $$
DECLARE
  w        record;
  v_from   timestamptz;
  v_to     timestamptz;
  v_stop   timestamptz;
  d        timestamptz;
  v_days   integer;
  v_left   integer := p_max_days;
  v_before numeric;
  v_after  numeric;
  v_done   bigint[] := '{}';
  v_min    timestamptz;
  v_max    timestamptz;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ems_shift_late) THEN
    RETURN;                                        -- the usual case
  END IF;
  -- one run at a time (a manual CALL beside the job); released below, or when the session ends after an error
  IF NOT pg_try_advisory_lock(297650028547) THEN
    RETURN;
  END IF;
  -- a note of a removed meter tag can never be counted and would keep the queue from ever being empty
  DELETE FROM ems_shift_late l WHERE NOT EXISTS (SELECT 1 FROM tag t WHERE t.id = l.tag_id);
  COMMIT;
  FOR w IN
    WITH ends AS MATERIALIZED (
      SELECT s.id AS site_id, ems_last_shift_end(s.id, p_at - p_delay) AS shift_end FROM site s)
    SELECT l.tag_id, array_agg(l.id) AS ids, min(l.t_from) AS t_from, max(l.t_to) AS t_to,
           min(l.noted_at) AS noted_at, min(l.resume_from) AS resume_from,
           min(l.t_from) FILTER (WHERE l.resume_from IS NULL) AS fresh_from
      FROM ems_shift_late l
      JOIN tag t ON t.id = l.tag_id
      JOIN device d ON d.id = t.device_id
      JOIN ends e ON e.site_id = d.site_id
     WHERE l.t_from < e.shift_end
     GROUP BY l.tag_id
     ORDER BY min(l.noted_at), l.tag_id            -- oldest first: a meter left out by the limit is first next time
  LOOP
    EXIT WHEN v_left <= 0;
    -- the window of ems_late_data_job: from the good reading before the late rows (a rejected one is skipped) to the
    -- whole minute after the good reading that follows them
    v_from := coalesce((SELECT max(c.time) FROM counter_reading c
                         WHERE c.tag_id = w.tag_id AND c.quality = 0 AND c.value IS NOT NULL
                           AND c.time < time_bucket('1 minute', w.fresh_from)
                           AND NOT EXISTS (SELECT 1 FROM energy_guard_review v
                                            WHERE v.decision = 'reject' AND v.tag_id = c.tag_id
                                              AND v.rejected_time = c.time AND v.rejected_value = c.value)),
                       time_bucket('1 minute', w.fresh_from));
    v_from := time_bucket('1 minute', least(v_from, w.resume_from));   -- a cut window goes on; least ignores a NULL
    v_to := time_bucket('1 minute',
              coalesce((SELECT min(c.time) FROM counter_reading c
                         WHERE c.tag_id = w.tag_id AND c.quality = 0 AND c.value IS NOT NULL
                           AND c.time > w.t_to
                           AND NOT EXISTS (SELECT 1 FROM energy_guard_review v
                                            WHERE v.decision = 'reject' AND v.tag_id = c.tag_id
                                              AND v.rejected_time = c.time AND v.rejected_value = c.value)),
                       w.t_to)) + INTERVAL '1 minute';
    -- a meter that no longer fits waits whole, so its total is never left half counted between runs; it is the oldest
    -- and goes first next time. Only a window longer than the whole limit is cut.
    EXIT WHEN v_left < p_max_days AND ceil(extract(epoch FROM (v_to - v_from)) / 86400) > v_left;
    v_days := least(v_left, greatest(1, ceil(extract(epoch FROM (v_to - v_from)) / 86400)::integer));
    v_stop := least(v_to, v_from + v_days * INTERVAL '1 day');
    v_before := ems_energy_sum(w.tag_id, v_from, v_stop);
    d := v_from;
    WHILE d < v_stop LOOP
      PERFORM ems_compute_energy_tag(w.tag_id, d, least(d + INTERVAL '1 day', v_stop));
      d := d + INTERVAL '1 day';
      IF d < v_stop THEN
        COMMIT;
      END IF;
    END LOOP;
    v_after := ems_energy_sum(w.tag_id, v_from, v_stop);
    INSERT INTO ems_recount_log (tag_id, device_id, unit, t_from, t_to, energy_before, energy_after, energy_change, kwh_change)
    SELECT t.id, t.device_id, t.unit, v_from, v_stop, v_before, v_after, v_after - v_before,
           ems_counter_to_kwh(t.unit, v_after - v_before)
      FROM tag t WHERE t.id = w.tag_id;
    IF v_stop < v_to THEN
      INSERT INTO ems_shift_late (tag_id, t_from, t_to, noted_at, resume_from)
      VALUES (w.tag_id, w.t_from, w.t_to, w.noted_at, v_stop);
    END IF;
    COMMIT;
    v_done := v_done || w.ids;
    v_min := least(v_min, v_from);
    v_max := greatest(v_max, v_stop);
    v_left := v_left - v_days;
  END LOOP;
  IF v_min IS NOT NULL THEN
    COMMIT;
    CALL ems_refresh_late_cagg('energy_1h', v_min, v_max);
    CALL ems_refresh_late_cagg('energy_1d', v_min, v_max);
    DELETE FROM ems_shift_late WHERE id = ANY (v_done);
    COMMIT;
  END IF;
  PERFORM pg_advisory_unlock(297650028547);
END $$;

CREATE PROCEDURE ems_shift_recount_job(job_id integer, config jsonb)
LANGUAGE plpgsql AS $$
BEGIN
  CALL ems_shift_recount(now(), p_max_days => coalesce((config ->> 'max_days')::integer, 100));
END $$;

-- every minute: the shift ends come from the calendar, so the job looks; with nothing noted it does nothing
SELECT add_job('ems_shift_recount_job', INTERVAL '1 minute');
