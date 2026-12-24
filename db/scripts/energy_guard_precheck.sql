-- Run BEFORE upgrading to migration 0029 (it also works afterwards). Reads only, changes nothing.
--   psql -d <database> -f db/scripts/energy_guard_precheck.sql
-- After the upgrade a counter jump above Max kW x hours x 1.5 is held out of the totals. A meter with no Max kW
-- entered, and no CT primary and line voltage entered, gets 5000 kW. This lists every meter that has already had an
-- hour of more energy than its fallback limit allows in one hour. Enter Max kW for those meters right after the
-- upgrade. would_hold = the hour is also above limit x tolerance. An empty result means none was found; an hour can
-- hide a short peak, and energy older than the hourly rows is not looked at.
WITH meter AS (
  SELECT d.id AS device_id, d.name,
         coalesce(
           (SELECT (s.value ->> 'v')::numeric FROM app.device_setting s WHERE s.device_id = d.id AND s.key = 'max_kw'),
           (SELECT sqrt(3::numeric) * (v.value ->> 'v')::numeric * (c.value ->> 'v')::numeric / 1000
              FROM app.device_setting v JOIN app.device_setting c ON c.device_id = v.device_id AND c.key = 'ct_primary_a'
             WHERE v.device_id = d.id AND v.key = 'line_voltage_v'),
           5000) AS limit_kw,
         coalesce((SELECT (s.value ->> 'v')::numeric FROM app.site_setting s
                    WHERE s.site_id = d.site_id AND s.key = 'energy_guard_tolerance'), 1.5) AS tolerance
    FROM device d
), hourly AS (
  SELECT t.device_id, t.key AS tag_key, h.bucket, ems_counter_to_kwh(t.unit, h.energy) AS kwh
    FROM energy_1h h JOIN tag t ON t.id = h.tag_id
)
SELECT m.device_id, m.name, h.tag_key, round(m.limit_kw, 1) AS limit_kw,
       round(max(h.kwh), 1) AS highest_hour_kwh, count(*) AS hours_above,
       bool_or(h.kwh > m.limit_kw * m.tolerance) AS would_hold, max(h.bucket) AS last_hour_above
  FROM meter m JOIN hourly h ON h.device_id = m.device_id
 WHERE h.kwh > m.limit_kw
 GROUP BY m.device_id, m.name, h.tag_key, m.limit_kw
 ORDER BY max(h.kwh) / m.limit_kw DESC;
