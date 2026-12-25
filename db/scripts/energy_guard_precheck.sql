-- Run BEFORE upgrading to migration 0029 (it also works afterwards). Needs database version 0021 or later.
-- Reads only, changes nothing (it makes one temporary view, gone when psql ends). It can print many thousand lines, so
-- send it to a file:
--   psql -d <database> -f db/scripts/energy_guard_precheck.sql -o precheck.txt
-- First comes a summary, one line for each counter; after it the full list, one line for each jump.
-- Max kW can only be entered AFTER the upgrade (0029 adds the setting). So: run this, note the meters that really run
-- high, upgrade, enter their Max kW straight away, then look at the view energy_held_open. A Max kW entered later does
-- not release readings held before it.
-- After the upgrade a counter jump above Max kW x hours between the two readings x the site's tolerance as it is now
-- (1.5 when not set) is held out of the totals. This check uses today's value for all dates. A
-- meter with no Max kW, and no CT primary and line voltage, entered gets 5000 kW. This lists EVERY stored jump of a
-- kWh, kvarh or kVAh counter that is above that limit, one line each, so that the meters that really run that high can
-- be noted and bad readings can be seen. Readings from before the upgrade are never held.
-- A jump of one step of a whole-number register (0034) is not listed: the guard does not hold it.
-- jump is in kWh, kvarh or kVAh (see unit). A gap already spread over its minutes is shown as one jump. An empty
-- result means none was found. Looked at: the energy the database has worked out (energy_1m, energy_unallocated).
\set ON_ERROR_STOP on
DO $$
BEGIN
  IF to_regclass('energy_unallocated') IS NULL THEN
    RAISE EXCEPTION 'This check needs database version 0021 or later. This database is older: the check cannot run on it.';
  END IF;
END $$;
CREATE OR REPLACE TEMP VIEW ems_precheck_jumps AS
WITH meter AS (
  SELECT d.id AS device_id, d.name,
         coalesce(
           (SELECT (s.value ->> 'v')::numeric FROM app.device_setting s WHERE s.device_id = d.id AND s.key = 'max_kw'),
           (SELECT sqrt(3::numeric) * (v.value ->> 'v')::numeric * (c.value ->> 'v')::numeric / 1000
              FROM app.device_setting v JOIN app.device_setting c ON c.device_id = v.device_id AND c.key = 'ct_primary_a'
             WHERE v.device_id = d.id AND v.key = 'line_voltage_v'),
           5000) AS limit_kw,
         -- as in 0029: a tolerance that is not a number above 0 counts as 1.5
         coalesce((SELECT CASE WHEN jsonb_typeof(s.value -> 'v') = 'number' AND (s.value ->> 'v')::numeric > 0
                               THEN (s.value ->> 'v')::numeric END
                     FROM app.site_setting s
                    WHERE s.site_id = d.site_id AND s.key = 'energy_guard_tolerance'), 1.5) AS tolerance
    FROM device d
), counter AS (
  SELECT id AS tag_id, device_id, key AS tag_key,
         CASE WHEN unit ~ '^k' THEN 1 WHEN unit ~ '^M' THEN 1000 ELSE 0.001 END AS factor,
         CASE WHEN unit ~* 'varh$' THEN 'kvarh' WHEN unit ~* 'vah$' THEN 'kVAh' ELSE 'kWh' END AS unit,
         -- one register step, never held: the same rule as ems_counter_step in 0034 (this script also runs before it)
         CASE WHEN meta ->> 'type' IN ('int16', 'uint16', 'int32', 'uint32', 'int64') THEN
                greatest(1, ceil(CASE WHEN meta ->> 'counter_factor' ~ '^[0-9]{1,12}([.][0-9]+)?$'
                                      THEN (meta ->> 'counter_factor')::numeric END))
              ELSE 0 END AS step
    FROM tag
   WHERE is_counter AND unit ~ '^[kM]?(Wh|VAh|[Vv][Aa][Rr]h)$'
), jumps AS (
  SELECT tag_id, prev_time, cur_time, prev_value, cur_value, sum(delta) AS delta
    FROM energy_1m
   WHERE status IN (0, 1, 3) AND delta > 0
   GROUP BY tag_id, prev_time, cur_time, prev_value, cur_value
  UNION ALL
  SELECT tag_id, prev_time, cur_time, prev_value, cur_value, delta FROM energy_unallocated
)
SELECT m.device_id, m.name, c.tag_key, j.prev_time, j.cur_time, j.prev_value, j.cur_value,
       round(j.delta * c.factor, 1) AS jump, c.unit, round(m.limit_kw, 1) AS limit_kw, m.tolerance,
       round(m.limit_kw * m.tolerance * greatest(extract(epoch FROM (j.cur_time - j.prev_time)), 60) / 3600, 1) AS allowed
  FROM jumps j
  JOIN counter c ON c.tag_id = j.tag_id
  JOIN meter m ON m.device_id = c.device_id
 WHERE j.delta > c.step AND j.delta * c.factor * 3600 > m.limit_kw * m.tolerance * greatest(extract(epoch FROM (j.cur_time - j.prev_time)), 60)
;

\qecho 'Summary: one line for each counter with jumps above the limit'
SELECT device_id, name, tag_key, unit, count(*) AS jumps, max(jump) AS largest_jump, min(prev_time) AS first_time,
       max(cur_time) AS last_time
  FROM ems_precheck_jumps
 GROUP BY device_id, name, tag_key, unit
 ORDER BY name, device_id, tag_key;

\qecho 'Full list: one line for each jump'
SELECT * FROM ems_precheck_jumps ORDER BY name, device_id, tag_key, prev_time;
