-- 0017_counter_unit_kwh.down.sql : reverse of 0017_counter_unit_kwh.up.sql (view back to the 0004 definition). No data is touched.
CREATE OR REPLACE VIEW energy_daily_v AS
SELECT e.tag_id,
       t.key         AS tag_key,
       t.unit        AS unit,
       t.device_id   AS device_id,
       d.name        AS device_name,
       e.bucket      AS day,
       e.energy,
       CASE WHEN t.unit = 'Wh'   THEN e.energy / 1000 END AS energy_kwh,
       CASE WHEN t.unit = 'VARh' THEN e.energy / 1000 END AS energy_kvarh,
       e.n_ok, e.n_gap, e.n_reset, e.minutes
  FROM energy_1d e
  JOIN tag t    ON t.id = e.tag_id
  JOIN device d ON d.id = t.device_id;

COMMENT ON VIEW energy_daily_v IS
'Daily (Asia/Karachi) interval energy per tag from energy_1d, joined to tag and device. energy is in the tag unit; energy_kwh is energy/1000 when the unit is Wh, energy_kvarh when it is VARh, NULL otherwise.';

DROP FUNCTION IF EXISTS ems_counter_to_kwh(text, numeric);
