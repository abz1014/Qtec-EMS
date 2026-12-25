-- 0030_counter_unit_correction.up.sql : one-off correction of a counter stored in the wrong unit (plan item F-5,
-- owner answer 68). PostgreSQL only; SQL Server stays frozen at version 15.
-- No BEGIN/COMMIT here: the applier wraps the file in a transaction.
--
-- Run it with the admin command "counters correct-unit" (apps/api), not by hand: the command also refreshes the
-- hourly and daily rollups, which cannot run inside a transaction, and then calls ems_finish_unit_correction.
--
-- Which counter: only one the collector HOLDS. When the unit or scale of a counter with history changes, the
-- collector keeps tag.unit and tag.meta.counter_factor (absent = 1), adds meta.pending_unit and meta.pending_factor
-- and stores nothing for that counter. In ONE transaction this function multiplies the whole history by
-- pending_factor / counter_factor (rounded to whole units, halves away from zero, as the collector does), sets the
-- new unit, factor (meta.counter_factor, absent when it is 1) and rollover size (meta.pending_rollover_modulus, or
-- none) and removes the pending keys, so the collector starts saving again. A factor of 1 (a counter that had no unit)
-- is handled the same way. No reading in another unit
-- can arrive in between, and without the pending keys a second run has nothing to do.
-- Changed: counter_reading.value, energy_1m (prev_value, cur_value, delta; a spread gap is spread again from the
-- corrected total), energy_unallocated, tag.meta.rollover_modulus. energy_zero_stretch and ems_late_range hold no
-- values. ems_recount_log is a record of past recounts and is left as written.
--
-- Max kW guard (0029). Limits are in kW and are not touched. Held jumps (energy_held) are judged again by the
-- corrected values, and so is every stored interval whose corrected jump may now be above the limit, by computing
-- those stretches again with ems_compute_energy_tag: an interval is in the totals or in the held list, never both.
-- A reviewer's decision is about two readings, matched by their values, so it is written again for the same readings
-- in the new unit (energy_guard_review rows are records: the old row stays, a copy with the same decision, person and
-- time is added). "Meter replaced" keeps a jump out of the totals only while the jump is above the limit; if the
-- corrected jump would be counted, the correction is refused.

-- A record of every correction, kept by the down file.
CREATE TABLE IF NOT EXISTS ems_unit_correction (
  id               bigserial PRIMARY KEY,
  tag_id           integer NOT NULL,
  device_id        text NOT NULL,
  tag_key          text NOT NULL,
  old_unit         text,
  new_unit         text NOT NULL,
  factor           numeric NOT NULL,              -- new factor / old factor
  reason           text NOT NULL,
  corrected_by     text NOT NULL,
  scaled_at        timestamptz NOT NULL DEFAULT now(),
  t_from           timestamptz NOT NULL,          -- rollups to refresh: [t_from, t_to)
  t_to             timestamptz NOT NULL,
  counter_rows     bigint NOT NULL,
  energy_rows      bigint NOT NULL,
  unallocated_rows bigint NOT NULL,
  completed_at     timestamptz                    -- null: values are corrected, rollups not yet refreshed
);
CREATE UNIQUE INDEX IF NOT EXISTS ems_unit_correction_open ON ems_unit_correction (tag_id) WHERE completed_at IS NULL;
COMMENT ON TABLE ems_unit_correction IS
'One row per unit correction of a held counter (F-5). completed_at null means the command must be started again to refresh the rollups. Kept by the down migration.';

-- The first good reading where the values jump by about p_factor, up or down: part of the history is then already in
-- the other unit (another meter, or values changed by hand). Up: it is about p_factor times the one before. Down: the
-- one before it is about p_factor times this one (a history whose newer part is in the old unit). Null when there is no
-- such jump. A rollover by the saved rollover size is not a downward jump. Only asked for factors of 100 and more (or 0.01 and less); a smaller factor cannot be told from ordinary
-- counting, and nor can a jump from a reading under 100. A real counter reset to about 1/1000 of its value looks the
-- same and is refused too.
CREATE FUNCTION ems_unit_switch_time(p_tag integer, p_factor numeric)
RETURNS timestamptz
LANGUAGE sql STABLE AS $$
  SELECT s.time
    FROM (SELECT r.time, r.value, lag(r.value) OVER (ORDER BY r.time) AS prev,
                 CASE WHEN t.meta->>'rollover_modulus' ~ '^[0-9]{1,20}$'
                      THEN (t.meta->>'rollover_modulus')::numeric END AS modulus
            FROM counter_reading r JOIN tag t ON t.id = r.tag_id
           WHERE r.tag_id = p_tag AND r.quality = 0 AND r.value IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM energy_guard_review v
                              WHERE v.decision = 'reject' AND v.tag_id = r.tag_id
                                AND v.rejected_time = r.time AND v.rejected_value = r.value)) s
   WHERE (p_factor >= 100 OR p_factor <= 0.01)
     AND ((s.prev >= 100 AND s.value / (s.prev * p_factor) BETWEEN 0.5 AND 2)
       OR (s.value >= 100 AND s.prev / nullif(s.value * p_factor, 0) BETWEEN 0.5 AND 2
           AND NOT coalesce(s.value < s.prev AND s.prev < s.modulus AND s.value < s.modulus
                            AND s.prev - s.value > s.modulus / 2, false)))
   ORDER BY s.time
   LIMIT 1
$$;

-- Every refusal that can be known without writing. Both the dry run and ems_correct_counter_unit call it, so they
-- cannot say different things. It only reads and takes no lock that the collector or an energy job waits for.
-- p_factor, when given, is what the person confirmed. Returns when the correction would be accepted as the data is now.
CREATE FUNCTION ems_check_counter_unit(p_tag integer, p_factor numeric DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_tag    record;
  v_new    numeric;              -- pending factor
  v_old    numeric;              -- saved factor
  v_unit   text;                 -- pending unit
  v_mod    numeric;              -- pending rollover size
  v_switch timestamptz;
  v_big    record;
  v_counted timestamptz;
  v_reset  boolean;              -- that jump would become a counter reset
  v_zone   text;                 -- the site's time zone, for the times in the messages
BEGIN
  SELECT t.id, t.device_id, t.meta INTO v_tag FROM tag t WHERE t.id = p_tag AND t.is_counter;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tag % is not a counter', p_tag USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT s.timezone INTO v_zone FROM device d JOIN site s ON s.id = d.site_id WHERE d.id = v_tag.device_id;
  IF EXISTS (SELECT 1 FROM ems_unit_correction c WHERE c.tag_id = p_tag AND c.completed_at IS NULL) THEN
    RAISE EXCEPTION 'an earlier correction of this counter is not finished; run the command again'
      USING ERRCODE = 'unique_violation';
  END IF;
  IF NOT v_tag.meta ? 'pending_unit' THEN
    RAISE EXCEPTION 'this counter is not held by the collector: there is nothing to correct'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  v_new := (v_tag.meta ->> 'pending_factor')::numeric;
  v_old := coalesce(v_tag.meta ->> 'counter_factor', '1')::numeric;
  IF v_new IS NULL OR v_new <= 0 OR v_old <= 0 THEN
    RAISE EXCEPTION 'the counter has no usable pending factor' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_factor IS NOT NULL AND abs(p_factor * v_old - v_new) > v_new * 0.000000001 THEN
    RAISE EXCEPTION 'the factor to correct by is % / %, not %', v_new, v_old, p_factor
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- a late reading or a review that the late-data job has not yet counted: the held list may not be up to date
  IF EXISTS (SELECT 1 FROM ems_late_range q WHERE q.kind = 'counter' AND q.tag_id = p_tag) THEN
    RAISE EXCEPTION 'A recount of this counter is waiting. Nothing was changed; try again in 15 minutes. After a long outage it can take a few hours.'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  v_switch := ems_unit_switch_time(p_tag, v_new / v_old);
  IF v_switch IS NOT NULL THEN
    RAISE EXCEPTION 'the stored values already jump by this factor at %: part of the history is in another unit, so it cannot all be multiplied. Nothing was changed. Call the developer.',
      to_char(v_switch AT TIME ZONE v_zone, 'YYYY-MM-DD HH24:MI:SS') USING ERRCODE = 'check_violation';
  END IF;

  -- values are numeric(20,0)
  SELECT r.time, r.value INTO v_big FROM counter_reading r
   WHERE r.tag_id = p_tag AND round(r.value * v_new / v_old) >= 1e20
   ORDER BY r.time LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'the reading at % (value %) is too large to be stored after multiplying. Nothing was changed. Call the developer.',
      to_char(v_big.time AT TIME ZONE v_zone, 'YYYY-MM-DD HH24:MI:SS'), v_big.value
      USING ERRCODE = 'numeric_value_out_of_range';
  END IF;

  -- "meter replaced" keeps a jump out of the totals only while the guard still holds it. The same rule as
  -- ems_compute_energy_tag (0029), applied to the two readings as they will be.
  v_unit := v_tag.meta ->> 'pending_unit';
  v_mod := CASE WHEN v_tag.meta ->> 'pending_rollover_modulus' ~ '^[0-9]{1,20}$'
                THEN (v_tag.meta ->> 'pending_rollover_modulus')::numeric END;
  SELECT h.prev_time, d.delta IS NULL INTO v_counted, v_reset
    FROM energy_held h
    JOIN energy_guard_review v ON v.tag_id = h.tag_id AND v.prev_time = h.prev_time AND v.cur_time = h.cur_time
                              AND v.prev_value = h.prev_value AND v.cur_value = h.cur_value
   CROSS JOIN LATERAL (
     SELECT round(h.prev_value * v_new / v_old) AS p, round(h.cur_value * v_new / v_old) AS c) n
   -- null: a counter reset (no energy, never held)
   CROSS JOIN LATERAL (
     SELECT CASE
              WHEN n.c >= n.p THEN n.c - n.p
              WHEN v_mod > 0 AND n.p < v_mod AND n.c < v_mod AND n.p - n.c > v_mod / 2 THEN n.c + v_mod - n.p
            END AS delta) d
    LEFT JOIN LATERAL (
      SELECT g.max_kw, g.tolerance FROM energy_guard_limit g
       WHERE g.device_id = v_tag.device_id AND g.effective_from <= h.cur_time
       ORDER BY g.effective_from DESC LIMIT 1) l ON true
   WHERE h.tag_id = p_tag AND v.decision = 'meter_replaced'
     AND NOT coalesce(
           h.cur_time >= (SELECT g.effective_from FROM energy_guard_setting g LIMIT 1)
           AND ems_counter_to_kilo(v_unit, d.delta) * 3600
               > coalesce(l.max_kw, 5000) * coalesce(l.tolerance, 1.5)
                 * greatest(extract(epoch FROM (h.cur_time - h.prev_time)), 60), false)
   ORDER BY h.prev_time LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'the jump at % was reviewed as "meter replaced", but with the corrected values it %; this counter cannot be corrected by this command. Nothing was changed. Call the developer.',
      to_char(v_counted AT TIME ZONE v_zone, 'YYYY-MM-DD HH24:MI:SS'),
      CASE WHEN v_reset THEN 'would become a counter reset' ELSE 'is below the limit and would be counted' END
      USING ERRCODE = 'check_violation';
  END IF;
END $$;

-- All or nothing: either the whole history is corrected, logged and the counter released, or nothing changes.
-- p_factor is what the person confirmed; it must be the factor the collector asked for.
CREATE FUNCTION ems_correct_counter_unit(
  p_tag    integer,
  p_factor numeric,
  p_reason text,
  p_by     text)
RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE
  v_tag      record;
  v_old_unit text;
  v_new      numeric;              -- pending factor
  v_old      numeric;              -- saved factor
  v_first    timestamptz;
  v_last     timestamptz;
  v_counter  bigint;
  v_energy   bigint;
  v_unalloc  bigint;
  v_id       bigint;
  v_replaced timestamptz[];        -- held jumps a reviewer marked "meter replaced": prev_time of each
  v_replaced_to timestamptz[];     -- and their cur_time
  v_geff     timestamptz;          -- guard start
  v_limit    numeric;              -- lowest kW x tolerance the meter ever had
  v_from_t   timestamptz[];        -- stretches to compute again
  v_to_t     timestamptz[];
  i          integer;
BEGIN
  IF coalesce(btrim(p_reason), '') = '' OR coalesce(btrim(p_by), '') = '' THEN
    RAISE EXCEPTION 'a reason and the name of the person are required' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- this transaction only: compressed history of one meter is far more than the default 100000 rows
  PERFORM set_config('timescaledb.max_tuples_decompressed_per_dml_transaction', '0', true);
  -- the lock of ems_compute_energy: no energy job reads or writes while the values are half changed
  PERFORM pg_advisory_xact_lock(297650028545);

  -- the collector's config sync updates this row too; it waits until this correction is done
  SELECT t.id, t.device_id, t.key, t.unit, t.meta INTO v_tag FROM tag t WHERE t.id = p_tag AND t.is_counter FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tag % is not a counter', p_tag USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- the same checks as the dry run, now with the counter locked
  PERFORM ems_check_counter_unit(p_tag, p_factor);
  IF p_factor IS NULL THEN
    RAISE EXCEPTION 'the factor to correct by must be given' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_new := (v_tag.meta ->> 'pending_factor')::numeric;
  v_old := coalesce(v_tag.meta ->> 'counter_factor', '1')::numeric;

  SELECT min(r.time), max(r.time) INTO v_first, v_last FROM counter_reading r WHERE r.tag_id = p_tag;

  SELECT array_agg(h.prev_time), array_agg(h.cur_time) INTO v_replaced, v_replaced_to
    FROM energy_held h
    JOIN energy_guard_review v ON v.tag_id = h.tag_id AND v.prev_time = h.prev_time AND v.cur_time = h.cur_time
                              AND v.prev_value = h.prev_value AND v.cur_value = h.cur_value
   WHERE h.tag_id = p_tag AND v.decision = 'meter_replaced';

  -- the new unit and rollover size first: everything below that judges a jump reads them
  UPDATE tag t
     SET unit = t.meta ->> 'pending_unit',
         meta = (t.meta - 'pending_unit' - 'pending_factor' - 'pending_rollover_modulus' - 'counter_factor'
                        - 'rollover_modulus')
                || jsonb_strip_nulls(jsonb_build_object(
                     'counter_factor', nullif(t.meta ->> 'pending_factor', '1'),
                     'rollover_modulus', t.meta ->> 'pending_rollover_modulus'))
   WHERE t.id = p_tag;
  v_old_unit := v_tag.unit;
  v_tag.unit := v_tag.meta ->> 'pending_unit';

  UPDATE counter_reading r SET value = round(r.value * v_new / v_old)
   WHERE r.tag_id = p_tag AND r.value IS NOT NULL;
  GET DIAGNOSTICS v_counter = ROW_COUNT;

  -- held jumps: the size follows the new unit even when the values do not change (a factor of 1). The values are
  -- written by the judging below; 0029 does not rewrite a row whose values and limit are the same.
  UPDATE energy_held h
     SET jump_kwh = coalesce(ems_counter_to_kilo(v_tag.unit, round(h.delta * v_new / v_old)), h.jump_kwh)
   WHERE h.tag_id = p_tag;

  -- reviews: the same decision, person and time for the same two readings in the new unit
  INSERT INTO energy_guard_review (tag_id, device_id, decision, prev_time, prev_value, cur_time, cur_value,
                                   jump_kwh, limit_kw, tolerance, rejected_time, rejected_value,
                                   reviewed_by, reviewed_at, note, held_at, unit, limit_source)
  SELECT v.tag_id, v.device_id, v.decision, v.prev_time, round(v.prev_value * v_new / v_old),
         v.cur_time, round(v.cur_value * v_new / v_old),
         coalesce(ems_counter_to_kilo(v_tag.unit, round(v.cur_value * v_new / v_old) - round(v.prev_value * v_new / v_old)),
                  v.jump_kwh),
         v.limit_kw, v.tolerance, v.rejected_time, round(v.rejected_value * v_new / v_old),
         v.reviewed_by, v.reviewed_at, 'carried over by unit correction: ' || v.note, v.held_at, v_tag.unit, v.limit_source
    FROM energy_guard_review v
   WHERE v.tag_id = p_tag
     -- only reviews of the values as they were until now (not those left behind by an earlier correction)
     AND EXISTS (SELECT 1 FROM counter_reading r
                  WHERE r.tag_id = p_tag AND r.time = v.cur_time AND r.value = round(v.cur_value * v_new / v_old))
   ORDER BY v.id
  ON CONFLICT (tag_id, prev_time, prev_value, cur_time, cur_value) DO NOTHING;

  -- whole units; a spread gap (one row per gap minute) is spread again from the corrected difference, so that
  -- for example 100 units over 3 minutes times 1000 give 33333, 33333, 33334 and not 33000, 33000, 34000
  UPDATE energy_1m e
     SET prev_value = round(e.prev_value * v_new / v_old),
         cur_value  = round(e.cur_value * v_new / v_old),
         delta = CASE
           WHEN e.status = 2 THEN NULL
           WHEN e.status = 3 THEN round(e.delta * v_new / v_old)
           WHEN e.status = 1 AND e.span_minutes = 1
                AND time_bucket('1 minute', e.cur_time) - time_bucket('1 minute', e.prev_time) > INTERVAL '1 minute'
           THEN (SELECT div((g.k + 1) * g.d, g.n) - div(g.k * g.d, g.n)
                   FROM (SELECT (extract(epoch FROM (e.bucket - time_bucket('1 minute', e.prev_time))) / 60)::integer::numeric AS k,
                                (extract(epoch FROM (time_bucket('1 minute', e.cur_time)
                                                     - time_bucket('1 minute', e.prev_time))) / 60)::integer::numeric AS n,
                                round(e.cur_value * v_new / v_old) - round(e.prev_value * v_new / v_old) AS d) g)
           ELSE round(e.cur_value * v_new / v_old) - round(e.prev_value * v_new / v_old)
         END
   WHERE e.tag_id = p_tag;
  GET DIAGNOSTICS v_energy = ROW_COUNT;

  DELETE FROM energy_unallocated u
   WHERE u.tag_id = p_tag AND round(u.cur_value * v_new / v_old) <= round(u.prev_value * v_new / v_old);
  UPDATE energy_unallocated u
     SET prev_value = round(u.prev_value * v_new / v_old),
         cur_value  = round(u.cur_value * v_new / v_old),
         delta      = round(u.cur_value * v_new / v_old) - round(u.prev_value * v_new / v_old)
   WHERE u.tag_id = p_tag;
  GET DIAGNOSTICS v_unalloc = ROW_COUNT;

  -- judge again: every held jump that touches a corrected reading, and every stored interval whose corrected jump
  -- may be above the limit (a generous filter; ems_compute_energy_tag decides). Touching stretches are merged.
  SELECT g.effective_from INTO v_geff FROM energy_guard_setting g LIMIT 1;
  SELECT min(l.max_kw * l.tolerance) INTO v_limit FROM energy_guard_limit l WHERE l.device_id = v_tag.device_id;
  SELECT array_agg(y.a), array_agg(y.b) INTO v_from_t, v_to_t FROM (
    SELECT min(x.a) AS a, max(x.b) AS b FROM (
      SELECT r.a, r.b, count(*) FILTER (WHERE r.brk) OVER (ORDER BY r.a, r.b) AS grp
        FROM (SELECT q.a, q.b,
                     q.a > max(q.b) OVER (ORDER BY q.a, q.b ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS brk
                FROM (
                  -- where a reviewer rejected one of the two readings, from the good reading before to the one after
                  SELECT time_bucket('1 minute', coalesce(w.a, s.prev_time)) AS a,
                         time_bucket('1 minute', coalesce(w.b, s.cur_time)) + INTERVAL '1 minute' AS b
                    FROM (
                      SELECT h.prev_time, h.cur_time FROM energy_held h
                       WHERE h.tag_id = p_tag
                      UNION
                      SELECT v.prev_time, v.cur_time FROM energy_guard_review v
                       WHERE v.tag_id = p_tag
                      UNION
                      SELECT c.prev_time, c.cur_time
                        FROM (SELECT e.prev_time, e.cur_time,
                                     CASE WHEN e.status = 3 THEN e.delta ELSE e.cur_value - e.prev_value END AS jump
                                FROM energy_1m e
                               WHERE e.tag_id = p_tag AND e.status <> 2
                              UNION ALL
                              SELECT u.prev_time, u.cur_time, u.delta
                                FROM energy_unallocated u
                               WHERE u.tag_id = p_tag) c
                       WHERE c.cur_time >= v_geff
                         AND ems_counter_to_kilo(v_tag.unit, c.jump) * 3600
                             > v_limit * greatest(extract(epoch FROM (c.cur_time - c.prev_time)), 60)
                    ) s
                    LEFT JOIN LATERAL (
                      SELECT (SELECT max(r.time) FROM counter_reading r
                               WHERE r.tag_id = p_tag AND r.quality = 0 AND r.value IS NOT NULL AND r.time <= s.prev_time
                                 AND NOT EXISTS (SELECT 1 FROM energy_guard_review v
                                                  WHERE v.decision = 'reject' AND v.tag_id = p_tag
                                                    AND v.rejected_time = r.time AND v.rejected_value = r.value)) AS a,
                             (SELECT min(r.time) FROM counter_reading r
                               WHERE r.tag_id = p_tag AND r.quality = 0 AND r.value IS NOT NULL AND r.time >= s.cur_time
                                 AND NOT EXISTS (SELECT 1 FROM energy_guard_review v
                                                  WHERE v.decision = 'reject' AND v.tag_id = p_tag
                                                    AND v.rejected_time = r.time AND v.rejected_value = r.value)) AS b
                       WHERE EXISTS (SELECT 1 FROM energy_guard_review v
                                      WHERE v.decision = 'reject' AND v.tag_id = p_tag
                                        AND v.rejected_time IN (s.prev_time, s.cur_time))
                       -- keeps the planner from looking up both readings for every row (hours on many held jumps)
                      OFFSET 0
                    ) w ON true
                ) q) r
    ) x GROUP BY x.grp
  ) y;
  FOR i IN 1 .. coalesce(cardinality(v_from_t), 0) LOOP
    PERFORM ems_compute_energy_tag(p_tag, v_from_t[i], v_to_t[i]);
  END LOOP;

  -- the check above has said so already; this stops the correction if the judging ever disagrees with it
  FOR i IN 1 .. coalesce(cardinality(v_replaced), 0) LOOP
    IF NOT EXISTS (SELECT 1 FROM energy_held h
                    WHERE h.tag_id = p_tag AND h.prev_time = v_replaced[i] AND h.cur_time = v_replaced_to[i]) THEN
      RAISE EXCEPTION 'Nothing was changed: the jump at % reviewed as "meter replaced" did not stay held when it was computed again. Call the developer.',
        to_char(v_replaced[i] AT TIME ZONE (SELECT z.timezone FROM device d JOIN site z ON z.id = d.site_id
                                              WHERE d.id = v_tag.device_id), 'YYYY-MM-DD HH24:MI:SS') USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;

  INSERT INTO ems_unit_correction (tag_id, device_id, tag_key, old_unit, new_unit, factor, reason, corrected_by,
                                   t_from, t_to, counter_rows, energy_rows, unallocated_rows)
  VALUES (p_tag, v_tag.device_id, v_tag.key, v_old_unit, v_tag.unit, v_new / v_old, btrim(p_reason), btrim(p_by),
          coalesce(v_first, now()), coalesce(v_last, now()) + INTERVAL '1 minute', v_counter, v_energy, v_unalloc)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- After the rollups are refreshed: mark the correction done and write its audit entry, in one step, so there is
-- exactly one entry however often the command was interrupted. False when it was already finished.
CREATE FUNCTION ems_finish_unit_correction(p_id bigint)
RETURNS boolean
LANGUAGE plpgsql AS $$
DECLARE
  c ems_unit_correction%ROWTYPE;
BEGIN
  UPDATE ems_unit_correction SET completed_at = now() WHERE id = p_id AND completed_at IS NULL RETURNING * INTO c;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  INSERT INTO app.audit_event (actor_name, action, target_type, target_id, detail)
  VALUES (c.corrected_by, 'counter_unit_correction', 'device', c.device_id,
          jsonb_build_object('counter', c.tag_key, 'factor', trim_scale(c.factor), 'fromUnit', c.old_unit,
                             'toUnit', c.new_unit, 'reason', c.reason, 'correctedAt', c.scaled_at, 'readings', c.counter_rows, 'energyRows', c.energy_rows,
                             'unallocatedRows', c.unallocated_rows));
  RETURN true;
END $$;

REVOKE ALL ON FUNCTION ems_check_counter_unit(integer, numeric) FROM PUBLIC;
REVOKE ALL ON FUNCTION ems_correct_counter_unit(integer, numeric, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION ems_finish_unit_correction(bigint) FROM PUBLIC;
