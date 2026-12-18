-- 0016_counter_unit_kwh.up.sql : one SQL place that turns a counter's native unit into kWh (plan item C-8, gap DB-M6).
-- PostgreSQL only; SQL Server stays frozen at version 15. Nothing is recomputed or rewritten: the stored counter
-- values and the energy_1m/1h/1d tables keep the tag's own unit. Only the daily view changes how it reads energy_kwh.
-- The TypeScript twin is counterToKwh() in packages/contracts/src/energy.ts; both give Wh / 1000, kWh x 1, MWh x 1000.

CREATE FUNCTION ems_counter_to_kwh(p_unit text, p_value numeric) RETURNS numeric
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE p_unit
           WHEN 'Wh'  THEN p_value / 1000
           WHEN 'kWh' THEN p_value
           WHEN 'MWh' THEN p_value * 1000
         END
$$;

COMMENT ON FUNCTION ems_counter_to_kwh(text, numeric) IS
'An energy amount in a counter''s native unit (Wh, kWh, MWh) as kWh; NULL for any other unit (reactive and apparent units are never turned into kWh).';

-- Same columns, same types, same order as 0004, so existing grants and readers are untouched.
CREATE OR REPLACE VIEW energy_daily_v AS
SELECT e.tag_id,
       t.key         AS tag_key,
       t.unit        AS unit,
       t.device_id   AS device_id,
       d.name        AS device_name,
       e.bucket      AS day,
       e.energy,
       ems_counter_to_kwh(t.unit, e.energy) AS energy_kwh,
       CASE WHEN t.unit = 'VARh' THEN e.energy / 1000 END AS energy_kvarh,
       e.n_ok, e.n_gap, e.n_reset, e.minutes
  FROM energy_1d e
  JOIN tag t    ON t.id = e.tag_id
  JOIN device d ON d.id = t.device_id;

COMMENT ON VIEW energy_daily_v IS
'Daily (Asia/Karachi) interval energy per tag from energy_1d, joined to tag and device. energy is in the tag unit; energy_kwh is the same amount in kWh when the unit is Wh, kWh or MWh (ems_counter_to_kwh), energy_kvarh is energy/1000 when the unit is VARh, NULL otherwise.';
