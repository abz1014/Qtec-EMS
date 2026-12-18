-- 0024_device_setting_wiring.up.sql : a per-meter "wiring" setting (Trends restructure T-1, owner decision 2026-12-17).
-- 3 = three-wire (no neutral), 4 = four-wire (the default when nothing is stored). Stored like the other keys as
-- {"v": 3} or {"v": 4}. Trends hides the line-to-neutral voltages and per-phase power of a three-wire meter.
-- Only the allowed key list of app.device_setting grows, plus a check that a wiring value is 3 or 4. No data changes.
-- PostgreSQL only: SQL Server is frozen at version 15 (OD-09), so there is no db/mssql twin.
-- App schema only, no Timescale objects, so no `-- ems:pause-jobs` marker.

ALTER TABLE app.device_setting DROP CONSTRAINT device_setting_key_check;
ALTER TABLE app.device_setting ADD CONSTRAINT device_setting_key_check
  CHECK (key IN ('rated_current_a', 'nominal_voltage_v', 'rated_kva', 'wiring'));
ALTER TABLE app.device_setting ADD CONSTRAINT device_setting_wiring_check CHECK (
  CASE WHEN key = 'wiring' AND jsonb_typeof(value -> 'v') = 'number' THEN (value ->> 'v')::numeric IN (3, 4) ELSE true END
);
