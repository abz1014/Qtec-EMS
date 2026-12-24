-- 0029_energy_guard.up.sql : (1) the energy jobs no longer fail on large sites (owner answers 98 and 198); (2) the Max kW guard (C-1);
-- (3) the late-data job (0020) skips rejected readings and ends its recount on a whole minute.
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

-- (2) the Max kW guard (plan item C-1, OD-01; owner answers Q5, Q6, I-1, I-2 and of 2026-12-24).
-- A jump of a kWh, kvarh or kVAh counter that is bigger than Max kW x hours between the two readings x tolerance is "held": it is in
-- no energy total and waits for a review. Raw readings are never changed or deleted.

SELECT pg_advisory_xact_lock(297650028545);   -- the lock of ems_compute_energy_tag: no run sees half of this change

-- an energy amount of a counter in kWh, kvarh or kVAh, whatever the unit's prefix; NULL for any other unit
CREATE FUNCTION ems_counter_to_kilo(p_unit text, p_value numeric) RETURNS numeric
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
           WHEN p_unit ~ '^(Wh|VAh|[Vv][Aa][Rr]h)$'   THEN p_value / 1000
           WHEN p_unit ~ '^k(Wh|VAh|[Vv][Aa][Rr]h)$'  THEN p_value
           WHEN p_unit ~ '^M(Wh|VAh|[Vv][Aa][Rr]h)$'  THEN p_value * 1000
         END
$$;

-- per meter: max_kw (entered), ct_primary_a and line_voltage_v (line to line; used to derive Max kW)
ALTER TABLE app.device_setting DROP CONSTRAINT device_setting_key_check;
ALTER TABLE app.device_setting ADD CONSTRAINT device_setting_key_check
  CHECK (key IN ('rated_current_a', 'nominal_voltage_v', 'rated_kva', 'wiring', 'max_kw', 'ct_primary_a', 'line_voltage_v'));

CREATE TABLE energy_guard_setting (
  singleton      boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  effective_from timestamptz NOT NULL DEFAULT now()
);
INSERT INTO energy_guard_setting DEFAULT VALUES;
COMMENT ON TABLE energy_guard_setting IS
'One row: the time the Max kW guard started (the time of migration 0029). An interval whose end reading is before it is never judged.';

CREATE TABLE energy_guard_limit (
  device_id      text NOT NULL REFERENCES device(id) ON DELETE CASCADE,
  effective_from timestamptz NOT NULL,
  max_kw         numeric NOT NULL CHECK (max_kw > 0),
  tolerance      numeric NOT NULL CHECK (tolerance > 0),
  source         text NOT NULL CHECK (source IN ('entered', 'derived', 'default')),
  PRIMARY KEY (device_id, effective_from)
);
COMMENT ON TABLE energy_guard_limit IS
'The limit of each meter over time (C-1). A jump is judged by the row in force at the time of its end reading, so a change counts from the moment it is saved. source: entered = max_kw; derived = sqrt(3) x line_voltage_v x ct_primary_a; default = 5000 kW. Written by triggers only.';

-- Writes the limit of one meter as the settings now say it. A meter's first row holds from the beginning.
-- Saves at the same time: every writer of energy_guard_limit first takes one lock of its own (held to the end of the
-- transaction), so the settings it reads next include every save committed before it, and the time it stamps (the clock
-- after the lock, never at or before the latest row) is in the order of saving. The settings triggers are deferred to
-- the commit, so the lock is held only for that moment and the time is the time of the commit, not of the start of the
-- transaction: a limit never starts before a reading that was already judged with the old one. No row of device is
-- locked, so the collector's config sync is not blocked by a save (it takes the lock only when it adds a new meter).
CREATE FUNCTION ems_energy_guard_record(p_device text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, app, pg_temp AS $$
DECLARE
  v_kw     numeric;
  v_ct     numeric;
  v_volt   numeric;
  v_tol    numeric;
  v_source text;
  v_site   text;
  v_last   public.energy_guard_limit%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(297650028546);
  SELECT d.site_id INTO v_site FROM public.device d WHERE d.id = p_device;
  IF NOT FOUND THEN
    RETURN;                                                      -- the meter is being deleted
  END IF;
  SELECT max((s.value ->> 'v')::numeric) FILTER (WHERE s.key = 'max_kw'),
         max((s.value ->> 'v')::numeric) FILTER (WHERE s.key = 'ct_primary_a'),
         max((s.value ->> 'v')::numeric) FILTER (WHERE s.key = 'line_voltage_v')
    INTO v_kw, v_ct, v_volt
    FROM app.device_setting s
   WHERE s.device_id = p_device AND s.key IN ('max_kw', 'ct_primary_a', 'line_voltage_v');
  IF v_kw IS NOT NULL THEN
    v_source := 'entered';
  ELSIF v_ct IS NOT NULL AND v_volt IS NOT NULL THEN
    v_kw := sqrt(3::numeric) * v_volt * v_ct / 1000;
    v_source := 'derived';
  ELSE
    v_kw := 5000;
    v_source := 'default';
  END IF;
  SELECT CASE WHEN jsonb_typeof(s.value -> 'v') = 'number' THEN (s.value ->> 'v')::numeric END INTO v_tol
    FROM app.site_setting s WHERE s.site_id = v_site AND s.key = 'energy_guard_tolerance';
  IF v_tol IS NULL OR v_tol <= 0 THEN
    v_tol := 1.5;
  END IF;
  SELECT * INTO v_last FROM public.energy_guard_limit g WHERE g.device_id = p_device ORDER BY g.effective_from DESC LIMIT 1;
  IF NOT FOUND THEN
    INSERT INTO public.energy_guard_limit (device_id, effective_from, max_kw, tolerance, source)
    VALUES (p_device, '-infinity', v_kw, v_tol, v_source);
  ELSIF (v_last.max_kw, v_last.tolerance, v_last.source) IS DISTINCT FROM (v_kw, v_tol, v_source) THEN
    INSERT INTO public.energy_guard_limit (device_id, effective_from, max_kw, tolerance, source)
    VALUES (p_device, greatest(clock_timestamp(), v_last.effective_from + INTERVAL '1 microsecond'), v_kw, v_tol, v_source);
  END IF;
END $$;
REVOKE ALL ON FUNCTION ems_energy_guard_record(text) FROM PUBLIC;

CREATE FUNCTION ems_energy_guard_on_device() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.ems_energy_guard_record(NEW.id);
  RETURN NULL;
END $$;

CREATE FUNCTION ems_energy_guard_on_device_setting() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.key IN ('max_kw', 'ct_primary_a', 'line_voltage_v') THEN
    PERFORM public.ems_energy_guard_record(OLD.device_id);
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.key IN ('max_kw', 'ct_primary_a', 'line_voltage_v') THEN
    PERFORM public.ems_energy_guard_record(NEW.device_id);
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION ems_energy_guard_on_site_setting() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_site text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.key <> 'energy_guard_tolerance' THEN RETURN NULL; END IF;
    v_site := OLD.site_id;
  ELSE
    IF NEW.key <> 'energy_guard_tolerance' THEN RETURN NULL; END IF;
    v_site := NEW.site_id;
  END IF;
  PERFORM pg_advisory_xact_lock(297650028546);   -- before the meters are listed: a meter added meanwhile is not missed
  PERFORM public.ems_energy_guard_record(d.id) FROM public.device d WHERE d.site_id = v_site;
  RETURN NULL;
END $$;

-- every meter that exists now gets its first row (from the beginning), with the tolerance already stored, if any
SELECT count(ems_energy_guard_record(id)) FROM device;

CREATE TRIGGER ems_energy_guard_device AFTER INSERT ON device
  FOR EACH ROW EXECUTE FUNCTION ems_energy_guard_on_device();
CREATE CONSTRAINT TRIGGER ems_energy_guard_device_setting AFTER INSERT OR UPDATE OR DELETE ON app.device_setting
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ems_energy_guard_on_device_setting();
CREATE CONSTRAINT TRIGGER ems_energy_guard_site_setting AFTER INSERT OR UPDATE OR DELETE ON app.site_setting
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ems_energy_guard_on_site_setting();

CREATE TABLE energy_held (
  tag_id       integer NOT NULL REFERENCES tag(id),
  prev_time    timestamptz NOT NULL,
  cur_time     timestamptz NOT NULL,
  prev_value   numeric(20,0) NOT NULL,
  cur_value    numeric(20,0) NOT NULL,
  delta        numeric(20,0) NOT NULL CHECK (delta > 0),   -- in the unit of the tag
  span_minutes integer NOT NULL,
  status       smallint NOT NULL,                          -- what the interval would have been: 0, 1 or 3
  jump_kwh     numeric NOT NULL,                           -- in kWh; kvarh or kVAh for reactive and apparent counters
  limit_kw     numeric NOT NULL,
  tolerance    numeric NOT NULL,
  limit_source text NOT NULL,
  held_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tag_id, prev_time)
);
CREATE INDEX energy_held_cur_idx ON energy_held (tag_id, cur_time);
COMMENT ON TABLE energy_held IS
'Counter jumps above Max kW x hours x tolerance (C-1). Their energy is in no energy_1m row, so their minutes count as missing. Rebuilt by ems_compute_energy_tag. The review list is the view energy_held_open.';

-- Reviews are records: never changed and never deleted, and kept by the down migration.
CREATE TABLE IF NOT EXISTS energy_guard_review (
  id             bigserial PRIMARY KEY,
  tag_id         integer NOT NULL,
  device_id      text NOT NULL,
  decision       text NOT NULL CHECK (decision IN ('accept', 'reject', 'meter_replaced')),
  prev_time      timestamptz NOT NULL,
  prev_value     numeric(20,0) NOT NULL,
  cur_time       timestamptz NOT NULL,
  cur_value      numeric(20,0) NOT NULL,
  jump_kwh       numeric NOT NULL,
  limit_kw       numeric NOT NULL,
  tolerance      numeric NOT NULL,
  rejected_time  timestamptz,                  -- reject: the wrong reading (one of the two above)
  rejected_value numeric(20,0),
  reviewed_by    text NOT NULL CHECK (btrim(reviewed_by) <> ''),
  reviewed_at    timestamptz NOT NULL DEFAULT now(),
  note           text NOT NULL CHECK (btrim(note) <> ''),
  held_at        timestamptz,                  -- when the jump was first held (the held row goes with the recount)
  unit           text,                         -- the counter's unit then: the values are in it (a unit can be corrected later)
  limit_source   text,                         -- where limit_kw came from: entered, derived or default
  CHECK ((decision = 'reject') = (rejected_time IS NOT NULL)),
  CHECK ((rejected_time IS NULL) = (rejected_value IS NULL)),
  UNIQUE (tag_id, prev_time, prev_value, cur_time, cur_value)
);
-- a test or demo database that had an earlier build of 0029 keeps the table through "down"
ALTER TABLE energy_guard_review ADD COLUMN IF NOT EXISTS unit text, ADD COLUMN IF NOT EXISTS limit_source text;
CREATE INDEX IF NOT EXISTS energy_guard_review_rejected_idx ON energy_guard_review (tag_id, rejected_time)
  WHERE decision = 'reject';
COMMENT ON TABLE energy_guard_review IS
'One review per held jump: who, when, what and why (C-1). Written by ems_energy_review. Updates and deletes are refused. Kept by the down migration.';

CREATE OR REPLACE FUNCTION ems_energy_guard_review_keep() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'energy_guard_review is a record: rows are never changed or deleted';
END $$;
DROP TRIGGER IF EXISTS ems_energy_guard_review_keep ON energy_guard_review;
CREATE TRIGGER ems_energy_guard_review_keep BEFORE UPDATE OR DELETE OR TRUNCATE ON energy_guard_review
  FOR EACH STATEMENT EXECUTE FUNCTION ems_energy_guard_review_keep();

-- the review list: held jumps with no review and no rejected reading (a review is applied by the next recount)
CREATE VIEW energy_held_open AS
SELECT h.tag_id, t.device_id, t.key AS tag_key, t.unit, h.prev_time, h.cur_time, h.prev_value, h.cur_value,
       h.delta, h.span_minutes, h.status, h.jump_kwh, h.limit_kw, h.tolerance, h.limit_source, h.held_at,
       -- the unit jump_kwh is in; limit_kw is in kW, kvar or kVA to match
       CASE WHEN t.unit ~* 'varh$' THEN 'kvarh' WHEN t.unit ~* 'vah$' THEN 'kVAh' ELSE 'kWh' END AS jump_unit
  FROM energy_held h
  JOIN tag t ON t.id = h.tag_id
 WHERE NOT EXISTS (SELECT 1 FROM energy_guard_review v
                    WHERE v.tag_id = h.tag_id AND v.prev_time = h.prev_time AND v.cur_time = h.cur_time
                      AND v.prev_value = h.prev_value AND v.cur_value = h.cur_value)
   AND NOT EXISTS (SELECT 1 FROM energy_guard_review v
                    WHERE v.decision = 'reject' AND v.tag_id = h.tag_id
                      AND v.rejected_time IN (h.prev_time, h.cur_time));

CREATE OR REPLACE FUNCTION ems_compute_energy_tag(p_tag integer, p_from timestamptz, p_to timestamptz)
RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  v_from timestamptz := time_bucket('1 minute', p_from);
  v_n    integer;
  v_on   boolean;
  v_eff  timestamptz;
  v_geff timestamptz;
  v_r    record;
BEGIN
  IF p_to <= v_from THEN
    RETURN 0;
  END IF;

  PERFORM pg_advisory_xact_lock(297650028545);

  SELECT s.enabled, s.effective_from INTO v_on, v_eff FROM ems_gap_spread_setting s LIMIT 1;
  v_on := coalesce(v_on, false);
  SELECT g.effective_from INTO v_geff FROM energy_guard_setting g LIMIT 1;

  CREATE TEMP TABLE IF NOT EXISTS _ems_win (
    tag_id integer, slot timestamptz, time timestamptz, value numeric(20,0)
  ) ON COMMIT DELETE ROWS;
  CREATE TEMP TABLE IF NOT EXISTS _ems_calc (
    bucket timestamptz, tag_id integer, delta numeric(20,0), span_minutes integer,
    status smallint, prev_value numeric(20,0), cur_value numeric(20,0),
    prev_time timestamptz, cur_time timestamptz,
    held boolean, jump_kwh numeric, limit_kw numeric, tolerance numeric, limit_source text
  ) ON COMMIT DELETE ROWS;
  TRUNCATE _ems_win, _ems_calc;

  IF p_tag IS NULL THEN
    INSERT INTO _ems_win
    SELECT DISTINCT ON (r.tag_id, time_bucket('1 minute', r.time))
           r.tag_id, time_bucket('1 minute', r.time), r.time, r.value
      FROM counter_reading r
      JOIN tag t ON t.id = r.tag_id AND t.is_counter
     WHERE r.quality = 0 AND r.value IS NOT NULL
       AND r.time >= v_from AND r.time < p_to
       AND NOT EXISTS (SELECT 1 FROM energy_guard_review v
                        WHERE v.decision = 'reject' AND v.tag_id = r.tag_id
                          AND v.rejected_time = r.time AND v.rejected_value = r.value)
     ORDER BY r.tag_id, time_bucket('1 minute', r.time), r.time DESC;
  ELSE
    INSERT INTO _ems_win
    SELECT DISTINCT ON (r.tag_id, time_bucket('1 minute', r.time))
           r.tag_id, time_bucket('1 minute', r.time), r.time, r.value
      FROM counter_reading r
      JOIN tag t ON t.id = r.tag_id AND t.is_counter
     WHERE r.tag_id = p_tag
       AND r.quality = 0 AND r.value IS NOT NULL
       AND r.time >= v_from AND r.time < p_to
       AND NOT EXISTS (SELECT 1 FROM energy_guard_review v
                        WHERE v.decision = 'reject' AND v.tag_id = r.tag_id
                          AND v.rejected_time = r.time AND v.rejected_value = r.value)
     ORDER BY r.tag_id, time_bucket('1 minute', r.time), r.time DESC;
  END IF;

  INSERT INTO _ems_calc
  WITH seed AS (
    SELECT s.tag_id, time_bucket('1 minute', s.time) AS slot, s.time, s.value
      FROM (SELECT DISTINCT tag_id FROM _ems_win) w
      CROSS JOIN LATERAL (
        SELECT r.tag_id, r.time, r.value
          FROM counter_reading r
         WHERE r.tag_id = w.tag_id AND r.quality = 0 AND r.value IS NOT NULL
           AND r.time < v_from
           AND NOT EXISTS (SELECT 1 FROM energy_guard_review v
                            WHERE v.decision = 'reject' AND v.tag_id = r.tag_id
                              AND v.rejected_time = r.time AND v.rejected_value = r.value)
         ORDER BY r.time DESC LIMIT 1) s
  ), allr AS (
    SELECT * FROM seed
    UNION ALL
    SELECT * FROM _ems_win
  ), paired AS (
    SELECT tag_id,
           lag(slot)  OVER w AS p_slot,  slot  AS c_slot,
           lag(time)  OVER w AS p_time,  time  AS c_time,
           lag(value) OVER w AS p_val,   value AS c_val
      FROM allr
    WINDOW w AS (PARTITION BY tag_id ORDER BY slot)
  ), classified AS (
    SELECT p.*, m.modulus, t.device_id, t.unit,
           -- the most a jump of one minute may be at the lowest limit the meter ever had, in counter units
           coalesce(f.low, 7500) / 60 / ems_counter_to_kilo(t.unit, 1) AS low_units,
           (p.c_val < p.p_val
            AND m.modulus IS NOT NULL AND m.modulus > 0
            AND p.p_val < m.modulus AND p.c_val < m.modulus
            AND (p.p_val - p.c_val) > m.modulus / 2) AS is_rollover
      FROM paired p
      JOIN tag t ON t.id = p.tag_id
      CROSS JOIN LATERAL (
        SELECT CASE WHEN t.meta->>'rollover_modulus' ~ '^[0-9]{1,20}$'
                    THEN (t.meta->>'rollover_modulus')::numeric END AS modulus) m
      LEFT JOIN (SELECT g.device_id, min(g.max_kw * g.tolerance) AS low FROM energy_guard_limit g GROUP BY g.device_id) f
        ON f.device_id = t.device_id
     WHERE p.p_slot IS NOT NULL
  )
  , base AS (
  SELECT c.p_slot AS bucket, c.tag_id AS tag_id,
         CASE WHEN c.c_val >= c.p_val THEN c.c_val - c.p_val
              WHEN c.is_rollover THEN c.c_val + c.modulus - c.p_val
              ELSE NULL END AS delta,
         (extract(epoch FROM (c.c_slot - c.p_slot)) / 60)::integer AS span_minutes,
         CASE WHEN c.c_val >= c.p_val THEN CASE WHEN c.c_slot - c.p_slot = INTERVAL '1 minute' THEN 0 ELSE 1 END
              WHEN c.is_rollover THEN 3
              ELSE 2 END::smallint AS status,
         c.p_val AS prev_value, c.c_val AS cur_value, c.p_time AS prev_time, c.c_time AS cur_time,
         c.device_id, c.unit, c.low_units
    FROM classified c
  ), judged AS (
  -- The guard (C-1, OD-01), before any spreading: a jump is held when it is more than Max kW x hours x tolerance, with
  -- the real time between the two readings and at least 1 minute. Both sides are multiplied by 3600 so that the
  -- comparison is exact. The limit is the one in force at the time of the end reading. The same number limits kvarh and
  -- kVAh counters (owner, 2026-12-24). Not judged: a jump of zero, a reset (no energy), a unit that is not an energy
  -- unit, an end reading before the guard started, and a jump a reviewer accepted (same readings, same values).
  -- Only the few jumps above low_units are looked at, so that ordinary rows cost one comparison.
  SELECT b.bucket, b.tag_id, k.kilo AS jump_kwh, coalesce(l.max_kw, 5000) AS limit_kw,
         coalesce(l.tolerance, 1.5) AS tolerance, coalesce(l.source, 'default') AS limit_source
    FROM base b
   CROSS JOIN LATERAL (SELECT ems_counter_to_kilo(b.unit, b.delta) AS kilo) k
    LEFT JOIN LATERAL (
      SELECT g.max_kw, g.tolerance, g.source FROM energy_guard_limit g
       WHERE g.device_id = b.device_id AND g.effective_from <= b.cur_time
       ORDER BY g.effective_from DESC LIMIT 1) l ON true
   WHERE b.delta > b.low_units AND b.cur_time >= v_geff
     AND k.kilo * 3600 > coalesce(l.max_kw, 5000) * coalesce(l.tolerance, 1.5)
                         * greatest(extract(epoch FROM (b.cur_time - b.prev_time)), 60)
     AND NOT EXISTS (SELECT 1 FROM energy_guard_review v
                      WHERE v.decision = 'accept' AND v.tag_id = b.tag_id
                        AND v.prev_time = b.prev_time AND v.cur_time = b.cur_time
                        AND v.prev_value = b.prev_value AND v.cur_value = b.cur_value)
  )
  -- every interval that is not a plain gap (and every gap when spreading is off or the gap ends before effective_from)
  -- A gap in which the counter did not move stays ONE row, now a measured zero (status 0, whatever its length).
  SELECT b.bucket, b.tag_id, b.delta, b.span_minutes,
         CASE WHEN v_on AND b.status = 1 AND b.span_minutes > 1 AND b.cur_time >= v_eff AND b.delta = 0
              THEN 0 ELSE b.status END::smallint,
         b.prev_value, b.cur_value, b.prev_time, b.cur_time,
         h.tag_id IS NOT NULL, h.jump_kwh, h.limit_kw, h.tolerance, h.limit_source
    FROM base b
    LEFT JOIN judged h ON h.tag_id = b.tag_id AND h.bucket = b.bucket
   WHERE h.tag_id IS NOT NULL OR NOT (v_on AND b.status = 1 AND b.span_minutes > 1 AND b.cur_time >= v_eff
              AND b.delta > 0 AND b.cur_time - b.prev_time <= INTERVAL '7 days')
  UNION ALL
  -- a plain gap of up to 7 days with energy: one row per gap minute, whole units that add up to the counter difference
  SELECT b.bucket + g.k * INTERVAL '1 minute', b.tag_id,
         div((g.k + 1) * b.delta, b.span_minutes) - div(g.k * b.delta, b.span_minutes),
         1, b.status,
         b.prev_value, b.cur_value, b.prev_time, b.cur_time,
         false, NULL, NULL, NULL, NULL
    FROM base b
   -- A gap that is already stored (its first and its last minute are there, written from the same two readings, with the same values) is
   -- spread again only from the start of this run's rows on: the minutes before it are not owned by this run and are
   -- already right. Otherwise a run whose window starts inside the gap would write every minute of a gap of days again
   -- (every 5 minutes, until two hours of new readings exist). One look-up of two rows per gap by tag and minute.
   CROSS JOIN LATERAL (
     SELECT EXISTS (SELECT 1 FROM energy_1m e
                     WHERE e.tag_id = b.tag_id AND e.bucket = b.bucket AND e.status = 1 AND e.span_minutes = 1
                       AND e.prev_time = b.prev_time AND e.cur_time = b.cur_time
                       AND e.prev_value = b.prev_value AND e.cur_value = b.cur_value)
        AND EXISTS (SELECT 1 FROM energy_1m e
                     WHERE e.tag_id = b.tag_id AND e.bucket = b.bucket + (b.span_minutes - 1) * INTERVAL '1 minute'
                       AND e.status = 1 AND e.span_minutes = 1
                       AND e.prev_time = b.prev_time AND e.cur_time = b.cur_time
                       AND e.prev_value = b.prev_value AND e.cur_value = b.cur_value) AS stored) st
   CROSS JOIN LATERAL generate_series(
     CASE WHEN st.stored AND b.bucket < v_from
          THEN least(b.span_minutes, (extract(epoch FROM (v_from - b.bucket)) / 60)::integer) ELSE 0 END,
     b.span_minutes - 1) AS g(k)
   WHERE NOT EXISTS (SELECT 1 FROM judged h WHERE h.tag_id = b.tag_id AND h.bucket = b.bucket) AND v_on AND b.status = 1 AND b.span_minutes > 1 AND b.cur_time >= v_eff
     AND b.delta > 0 AND b.cur_time - b.prev_time <= INTERVAL '7 days';

  -- drop every interval owned by this run (see header), for all tags or for the one tag
  IF p_tag IS NULL THEN
    DELETE FROM energy_1m e
     WHERE e.bucket >= v_from AND e.bucket < p_to AND e.cur_time < p_to;
  ELSE
    DELETE FROM energy_1m e
     WHERE e.tag_id = p_tag AND e.bucket >= v_from AND e.bucket < p_to AND e.cur_time < p_to;
  END IF;

  -- stale spread rows: a row written here that covers several minutes (a gap kept as one row because spreading is off,
  -- effective_from moved forward, or a rollover gap) must not leave rows from an earlier spread inside its span, or the
  -- gap would be counted twice. A run whose window starts inside the gap would otherwise keep them (they lie before
  -- v_from and are not owned by the delete above).
  -- One delete per such row, with the tag and the time range as parameters: TimescaleDB then excludes chunks and
  -- compressed batches of other tags and times, so only the few batches of that gap are decompressed. A single
  -- DELETE ... USING _ems_calc has no constant bounds, would decompress every compressed energy_1m row, and would hit
  -- timescaledb.max_tuples_decompressed_per_dml_transaction in every run. No row is multi-minute in a normal run, so
  -- nothing is deleted then.
  -- gaps over 7 days (_ems_calc holds them as single rows at this point): kept in energy_unallocated, in no bucket
  DELETE FROM energy_unallocated u
   WHERE (u.prev_time >= v_from AND u.cur_time < p_to AND (p_tag IS NULL OR u.tag_id = p_tag))
      OR EXISTS (SELECT 1 FROM _ems_calc c WHERE c.tag_id = u.tag_id AND c.prev_time = u.prev_time)
      OR (u.cur_time >= v_from AND u.prev_time < p_to AND (p_tag IS NULL OR u.tag_id = p_tag)
          AND EXISTS (SELECT 1 FROM energy_guard_review v
                       WHERE v.decision = 'reject' AND v.tag_id = u.tag_id
                         AND v.rejected_time IN (u.prev_time, u.cur_time)));
  INSERT INTO energy_unallocated (tag_id, prev_time, cur_time, prev_value, cur_value, delta, span_minutes)
  SELECT c.tag_id, c.prev_time, c.cur_time, c.prev_value, c.cur_value, c.delta, c.span_minutes
    FROM _ems_calc c
   WHERE NOT c.held AND v_on AND c.status = 1 AND c.span_minutes > 1 AND c.cur_time >= v_eff
     AND c.delta > 0 AND c.cur_time - c.prev_time > INTERVAL '7 days';

  -- measured-zero stretches: the list follows the rows (a row written here with status 0 over several minutes)
  DELETE FROM energy_zero_stretch z
   WHERE (z.prev_time >= v_from AND z.cur_time < p_to AND (p_tag IS NULL OR z.tag_id = p_tag))
      OR EXISTS (SELECT 1 FROM _ems_calc c WHERE c.tag_id = z.tag_id AND c.prev_time = z.prev_time)
      OR (z.cur_time >= v_from AND z.prev_time < p_to AND (p_tag IS NULL OR z.tag_id = p_tag)
          AND EXISTS (SELECT 1 FROM energy_guard_review v
                       WHERE v.decision = 'reject' AND v.tag_id = z.tag_id
                         AND v.rejected_time IN (z.prev_time, z.cur_time)));
  INSERT INTO energy_zero_stretch (tag_id, prev_time, cur_time, bucket, span_minutes)
  SELECT c.tag_id, c.prev_time, c.cur_time, c.bucket, c.span_minutes
    FROM _ems_calc c
   WHERE c.status = 0 AND c.span_minutes > 1;

  -- held jumps: kept in energy_held, in no minute, hour or day. Stale rows go the same way as above; a row that is
  -- held again keeps its held_at.
  DELETE FROM energy_held h
   WHERE ((h.prev_time >= v_from AND h.cur_time < p_to AND (p_tag IS NULL OR h.tag_id = p_tag))
          OR EXISTS (SELECT 1 FROM _ems_calc c WHERE c.tag_id = h.tag_id AND c.prev_time = h.prev_time)
          OR (h.cur_time >= v_from AND h.prev_time < p_to AND (p_tag IS NULL OR h.tag_id = p_tag)
          AND EXISTS (SELECT 1 FROM energy_guard_review v
                       WHERE v.decision = 'reject' AND v.tag_id = h.tag_id
                         AND v.rejected_time IN (h.prev_time, h.cur_time))))
     AND NOT EXISTS (SELECT 1 FROM _ems_calc c WHERE c.held AND c.tag_id = h.tag_id AND c.prev_time = h.prev_time);
  INSERT INTO energy_held AS h (tag_id, prev_time, cur_time, prev_value, cur_value, delta, span_minutes, status,
                                jump_kwh, limit_kw, tolerance, limit_source)
  SELECT c.tag_id, c.prev_time, c.cur_time, c.prev_value, c.cur_value, c.delta, c.span_minutes, c.status,
         c.jump_kwh, c.limit_kw, c.tolerance, c.limit_source
    FROM _ems_calc c
   WHERE c.held
  ON CONFLICT (tag_id, prev_time) DO UPDATE SET
    cur_time = EXCLUDED.cur_time, prev_value = EXCLUDED.prev_value, cur_value = EXCLUDED.cur_value,
    delta = EXCLUDED.delta, span_minutes = EXCLUDED.span_minutes, status = EXCLUDED.status,
    jump_kwh = EXCLUDED.jump_kwh, limit_kw = EXCLUDED.limit_kw, tolerance = EXCLUDED.tolerance,
    limit_source = EXCLUDED.limit_source
  WHERE (h.cur_time, h.prev_value, h.cur_value, h.delta, h.limit_kw, h.tolerance, h.limit_source)
        IS DISTINCT FROM (EXCLUDED.cur_time, EXCLUDED.prev_value, EXCLUDED.cur_value, EXCLUDED.delta,
                          EXCLUDED.limit_kw, EXCLUDED.tolerance, EXCLUDED.limit_source);

  FOR v_r IN SELECT c.tag_id AS tag_id, c.bucket AS b0, c.bucket + c.span_minutes * INTERVAL '1 minute' AS b1,
                    (v_on AND c.status = 1 AND c.cur_time >= v_eff AND c.delta > 0
                     AND c.cur_time - c.prev_time > INTERVAL '7 days') AS unalloc,
                    c.held
               FROM _ems_calc c WHERE c.span_minutes > 1 OR c.held LOOP
    -- an unallocated gap has no row at all (the first minute included); the others keep their first row
    IF v_r.held THEN
      -- a held interval has no row at all. Looked up first: the delete would open compressed batches even when
      -- there is nothing to delete, on every run for as long as the interval is in the window.
      IF EXISTS (SELECT 1 FROM energy_1m e WHERE e.tag_id = v_r.tag_id AND e.bucket >= v_r.b0 AND e.bucket < v_r.b1) THEN
        DELETE FROM energy_1m e WHERE e.tag_id = v_r.tag_id AND e.bucket >= v_r.b0 AND e.bucket < v_r.b1;
      END IF;
    ELSIF v_r.unalloc THEN
      DELETE FROM energy_1m e WHERE e.tag_id = v_r.tag_id AND e.bucket >= v_r.b0 AND e.bucket < v_r.b1;
    ELSE
      DELETE FROM energy_1m e WHERE e.tag_id = v_r.tag_id AND e.bucket > v_r.b0 AND e.bucket < v_r.b1;
    END IF;
  END LOOP;
  DELETE FROM _ems_calc c
   WHERE c.held OR (v_on AND c.status = 1 AND c.span_minutes > 1 AND c.cur_time >= v_eff
     AND c.delta > 0 AND c.cur_time - c.prev_time > INTERVAL '7 days');

  INSERT INTO energy_1m (bucket, tag_id, delta, span_minutes, status,
                         prev_value, cur_value, prev_time, cur_time)
  SELECT bucket, tag_id, delta, span_minutes, status, prev_value, cur_value, prev_time, cur_time
    FROM _ems_calc
  ON CONFLICT (tag_id, bucket) DO UPDATE SET
    delta = EXCLUDED.delta, span_minutes = EXCLUDED.span_minutes, status = EXCLUDED.status,
    prev_value = EXCLUDED.prev_value, cur_value = EXCLUDED.cur_value,
    prev_time = EXCLUDED.prev_time, cur_time = EXCLUDED.cur_time
  -- A row that is already as it should be is not written again. After an outage the reading before the gap stays the
  -- seed of every run for as long as the window reaches back past it (two hours of new readings), so a spread gap of
  -- days would otherwise be rewritten, minute by minute, by every 5-minute run. The result is the same rows; only the
  -- number of rows written (the value returned) is smaller.
  WHERE (energy_1m.delta, energy_1m.span_minutes, energy_1m.status, energy_1m.prev_value, energy_1m.cur_value,
         energy_1m.prev_time, energy_1m.cur_time)
        IS DISTINCT FROM (EXCLUDED.delta, EXCLUDED.span_minutes, EXCLUDED.status, EXCLUDED.prev_value,
                          EXCLUDED.cur_value, EXCLUDED.prev_time, EXCLUDED.cur_time);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;

-- Records the review of one held jump and queues the recount. Who may call it is checked by the API.
--   p_decision: 'accept' (the jump is real and is counted), 'reject' (p_rejected_time is the time of the wrong
--   reading, one of the two; it is ignored and energy is counted between the good readings on either side) or
--   'meter_replaced' (recorded; the jump stays out of the totals).
-- Errors: P0002 no such held jump; 23505 already reviewed; 22023 bad argument; 23514 empty name or note.
-- The recount is done by ems_late_data_job (every 15 minutes) from the queue row written here; a caller that may
-- write energy can do it at once with CALL ems_recompute_energy_range(recount_from, recount_to, tag).
CREATE FUNCTION ems_energy_review(p_tag integer, p_prev_time timestamptz, p_decision text, p_rejected_time timestamptz,
                                  p_by text, p_note text)
RETURNS TABLE (review_id bigint, recount_from timestamptz, recount_to timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  h        public.energy_held%ROWTYPE;
  v_value  numeric(20,0);
  v_id     bigint;
  v_from   timestamptz;
  v_next   timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(297650028545);
  IF p_decision IS NULL OR p_decision NOT IN ('accept', 'reject', 'meter_replaced') THEN
    RAISE EXCEPTION 'ems_energy_review: unknown decision %', p_decision USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT * INTO h FROM public.energy_held e WHERE e.tag_id = p_tag AND e.prev_time = p_prev_time;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ems_energy_review: no held jump for tag % at %', p_tag, p_prev_time USING ERRCODE = 'no_data_found';
  END IF;
  IF p_decision = 'reject' THEN
    IF p_rejected_time = h.prev_time THEN
      v_value := h.prev_value;
    ELSIF p_rejected_time = h.cur_time THEN
      v_value := h.cur_value;
    ELSE
      RAISE EXCEPTION 'ems_energy_review: the rejected time must be one of the two readings of the held jump'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  ELSIF p_rejected_time IS NOT NULL THEN
    RAISE EXCEPTION 'ems_energy_review: a rejected time goes with reject only' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- a reading of this jump was already rejected (through the jump next to it): there is nothing left to decide
  IF EXISTS (SELECT 1 FROM public.energy_guard_review v
              WHERE v.decision = 'reject' AND v.tag_id = p_tag AND v.rejected_time IN (h.prev_time, h.cur_time)) THEN
    RAISE EXCEPTION 'ems_energy_review: this jump is already reviewed' USING ERRCODE = 'unique_violation';
  END IF;

  INSERT INTO public.energy_guard_review (tag_id, device_id, decision, prev_time, prev_value, cur_time, cur_value,
                                          jump_kwh, limit_kw, tolerance, rejected_time, rejected_value, reviewed_by, note, held_at,
                                          unit, limit_source)
  SELECT p_tag, t.device_id, p_decision, h.prev_time, h.prev_value, h.cur_time, h.cur_value,
         h.jump_kwh, h.limit_kw, h.tolerance, p_rejected_time, v_value, p_by, p_note, h.held_at,
         t.unit, h.limit_source
    FROM public.tag t WHERE t.id = p_tag
  RETURNING id INTO v_id;

  IF p_decision = 'meter_replaced' THEN
    RETURN QUERY SELECT v_id, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;

  -- from the good reading before the jump to the good reading after it
  SELECT max(c.time) INTO v_from FROM public.counter_reading c
   WHERE c.tag_id = p_tag AND c.quality = 0 AND c.value IS NOT NULL AND c.time <= h.prev_time
     AND NOT EXISTS (SELECT 1 FROM public.energy_guard_review v
                      WHERE v.decision = 'reject' AND v.tag_id = p_tag AND v.rejected_time = c.time AND v.rejected_value = c.value);
  SELECT min(c.time) INTO v_next FROM public.counter_reading c
   WHERE c.tag_id = p_tag AND c.quality = 0 AND c.value IS NOT NULL AND c.time > h.cur_time
     AND NOT EXISTS (SELECT 1 FROM public.energy_guard_review v
                      WHERE v.decision = 'reject' AND v.tag_id = p_tag AND v.rejected_time = c.time AND v.rejected_value = c.value);
  v_from := coalesce(v_from, h.prev_time);
  v_next := coalesce(v_next, h.cur_time);
  INSERT INTO public.ems_late_range (kind, tag_id, t_from, t_to) VALUES ('counter', p_tag, v_from, v_next);
  -- the range ends with the whole minute of the next good reading: the last reading of a minute stands for it
  RETURN QUERY SELECT v_id, v_from, time_bucket('1 minute', v_next) + INTERVAL '1 minute';
END $$;
REVOKE ALL ON FUNCTION ems_energy_review(integer, timestamptz, text, timestamptz, text, text) FROM PUBLIC;

GRANT SELECT ON energy_guard_setting, energy_guard_limit, energy_held, energy_held_open, energy_guard_review TO ems_app_rw;
GRANT EXECUTE ON FUNCTION ems_energy_review(integer, timestamptz, text, timestamptz, text, text) TO ems_app_rw;
-- read only: whether the recount queued by a review is done (ems_late_range: still waiting) and what it changed
GRANT SELECT ON ems_late_range, ems_recount_log TO ems_app_rw;
-- read by ems_energy and ems_energy_unallocated (0021), which run with the caller's rights
GRANT SELECT ON energy_zero_stretch, energy_unallocated TO ems_app_rw;

-- (3) the late-data job of 0020. Changed: the good readings on either side are looked for without the rejected ones,
-- and the window ends with a whole minute (it took only part of the next minute when there are several readings a
-- minute, and booked that minute short).
CREATE OR REPLACE PROCEDURE ems_late_data_job(job_id integer, config jsonb)
LANGUAGE plpgsql AS $$
DECLARE
  v_ids    bigint[];
  v_left   integer := coalesce((config ->> 'max_days')::integer, 100);
  w        record;
  d        timestamptz;
  v_stop   timestamptz;
  v_days   integer;
  v_before numeric;
  v_after  numeric;
  v_a      timestamptz[];
  v_b      timestamptz[];
  i        integer;
  v_keep   timestamptz;
  v_ret    interval;
  v_pol    interval;
BEGIN
  v_ids := ARRAY(SELECT id FROM ems_late_range WHERE kind = 'counter' ORDER BY id);
  IF coalesce(cardinality(v_ids), 0) > 0 THEN
    DROP TABLE IF EXISTS _ems_late_work;
    CREATE TEMP TABLE _ems_late_work (
      tag_id integer, a timestamptz, p timestamptz, b timestamptz,
      tmin timestamptz, tmax timestamptz, ids bigint[], done boolean DEFAULT false);
    INSERT INTO _ems_late_work (tag_id, a, p, b, tmin, tmax, ids)
    SELECT tag_id, min(t_start), min(t_piece), max(t_end), min(t_from), max(t_to), array_agg(id)
      FROM (
        SELECT x.*, count(*) FILTER (WHERE brk) OVER (PARTITION BY tag_id ORDER BY t_piece, t_end) AS grp
          FROM (
            SELECT r.*, r.t_piece > max(r.t_end) OVER (PARTITION BY r.tag_id ORDER BY r.t_piece, r.t_end
                                                        ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS brk
              FROM (
                SELECT l.id, l.tag_id, l.t_from, l.t_to, s.t_start,
                       coalesce(l.resume_from, s.t_start) AS t_piece, e.t_end
                  FROM ems_late_range l
                  CROSS JOIN LATERAL (
                    SELECT coalesce((SELECT max(c.time) FROM counter_reading c
                                      WHERE c.tag_id = l.tag_id AND c.quality = 0 AND c.value IS NOT NULL
                                        AND c.time < time_bucket('1 minute', coalesce(l.resume_from, l.t_from))
                                        AND NOT EXISTS (SELECT 1 FROM energy_guard_review v
                                                         WHERE v.decision = 'reject' AND v.tag_id = c.tag_id
                                                           AND v.rejected_time = c.time AND v.rejected_value = c.value)),
                                    time_bucket('1 minute', coalesce(l.resume_from, l.t_from))) AS t_start) s
                  CROSS JOIN LATERAL (
                    SELECT time_bucket('1 minute',
                             coalesce((SELECT min(c.time) FROM counter_reading c
                                        WHERE c.tag_id = l.tag_id AND c.quality = 0 AND c.value IS NOT NULL
                                          AND c.time > l.t_to
                                          AND NOT EXISTS (SELECT 1 FROM energy_guard_review v
                                                           WHERE v.decision = 'reject' AND v.tag_id = c.tag_id
                                                             AND v.rejected_time = c.time AND v.rejected_value = c.value)),
                                      l.t_to)) + INTERVAL '1 minute' AS t_end) e
                 WHERE l.id = ANY (v_ids)
              ) r
          ) x
      ) y
     GROUP BY tag_id, grp;

    LOOP
      EXIT WHEN v_left <= 0;
      SELECT * INTO w FROM _ems_late_work WHERE NOT done ORDER BY a, tag_id LIMIT 1;
      EXIT WHEN NOT FOUND;
      d      := time_bucket('1 minute', w.p);
      v_days := least(v_left, greatest(1, ceil(extract(epoch FROM (w.b - d)) / 86400)::integer));
      v_stop := least(w.b, d + v_days * INTERVAL '1 day');
      v_before := ems_energy_sum(w.tag_id, time_bucket('1 minute', w.a), v_stop);
      WHILE d < v_stop LOOP
        PERFORM ems_compute_energy_tag(w.tag_id, d, least(d + INTERVAL '1 day', v_stop));
        COMMIT;
        d := d + INTERVAL '1 day';
      END LOOP;
      COMMIT;
      CALL ems_refresh_late_cagg('energy_1h', w.a, v_stop);
      CALL ems_refresh_late_cagg('energy_1d', w.a, v_stop);
      v_after := ems_energy_sum(w.tag_id, time_bucket('1 minute', w.a), v_stop);
      INSERT INTO ems_recount_log (tag_id, device_id, unit, t_from, t_to, energy_before, energy_after, energy_change, kwh_change)
      SELECT t.id, t.device_id, t.unit, time_bucket('1 minute', w.a), v_stop, v_before, v_after, v_after - v_before,
             ems_counter_to_kwh(t.unit, v_after - v_before)
        FROM tag t WHERE t.id = w.tag_id;
      DELETE FROM ems_late_range WHERE id = ANY (w.ids);
      IF v_stop < w.b THEN
        INSERT INTO ems_late_range (kind, tag_id, t_from, t_to, resume_from)
        VALUES ('counter', w.tag_id, w.tmin, w.tmax, v_stop);
      END IF;
      UPDATE _ems_late_work SET done = true WHERE tag_id = w.tag_id AND a = w.a;
      v_left := v_left - v_days;
      COMMIT;
    END LOOP;
  END IF;

  -- analog rollups
  v_ids := ARRAY(SELECT id FROM ems_late_range WHERE kind = 'sample' ORDER BY id);
  IF coalesce(cardinality(v_ids), 0) > 0 THEN
    SELECT array_agg(a ORDER BY a), array_agg(b ORDER BY a) INTO v_a, v_b FROM (
      SELECT min(t_start) AS a, max(t_end) AS b FROM (
        SELECT t_start, t_end,
               count(*) FILTER (WHERE brk) OVER (ORDER BY t_start, t_end) AS grp
          FROM (
            SELECT t_start, t_end,
                   t_start > max(t_end) OVER (ORDER BY t_start, t_end
                                              ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS brk
              FROM (
                SELECT l.t_from AS t_start, l.t_to + INTERVAL '1 minute' AS t_end
                  FROM ems_late_range l
                 WHERE l.id = ANY (v_ids) AND l.kind = 'sample'
              ) r
          ) x
      ) y GROUP BY grp
    ) w;

    -- Never refresh a rollup range that the retention of sample_1m may already have cut: the refresh would
    -- rebuild the buckets from the few rows left and shrink the stored rollup. The limit is the first whole
    -- local day inside retention; no retention policy: no limit.
    v_ret := ems_late_keep();
    IF v_ret IS NOT NULL THEN
      v_keep := time_bucket('1 day', now() - v_ret, 'Asia/Karachi') + INTERVAL '24 hours';
    END IF;
    FOR i IN 1 .. coalesce(cardinality(v_a), 0) LOOP
      IF v_keep IS NOT NULL THEN
        v_a[i] := greatest(v_a[i], v_keep);
      END IF;
      IF v_b[i] > v_a[i] THEN
        CALL ems_refresh_late_cagg('sample_1h', v_a[i], v_b[i]);
        CALL ems_refresh_late_cagg('sample_1d', v_a[i], v_b[i]);
      END IF;
    END LOOP;
    DELETE FROM ems_late_range WHERE id = ANY (v_ids);
    COMMIT;
  END IF;

  -- Old ranges (past the refresh policy window) whose energy_1m rows changed: refresh what is invalidated.
  v_pol := coalesce(ems_policy_interval('policy_refresh_continuous_aggregate',
             (SELECT materialization_hypertable_name FROM timescaledb_information.continuous_aggregates
               WHERE view_name = 'energy_1h'), 'start_offset'), INTERVAL '35 days');
  CALL refresh_continuous_aggregate('energy_1h'::regclass, NULL, time_bucket('1 hour', now() - v_pol));
  CALL refresh_continuous_aggregate('energy_1d'::regclass, NULL, time_bucket('1 day', now() - v_pol, 'Asia/Karachi'));
END $$;
