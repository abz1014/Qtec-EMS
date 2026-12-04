-- 0011_app_device_setting.up.sql : per-device settings for the % load figures on the device page
-- (plan rev 3 M4, task B3.2). One row per (device, key); the value is a JSON object {"v": <positive number>}
-- (objects only, like app.system_setting, so the SQL Server ISJSON check mirrors it).
-- Keys: rated_current_a (A), nominal_voltage_v (V), rated_kva (kVA).
-- App schema only, no Timescale objects, so no `-- ems:pause-jobs` marker. Mirror: MSSQL 0012_app_device_setting.

CREATE TABLE app.device_setting (
  device_id   text        NOT NULL REFERENCES device(id) ON DELETE CASCADE,
  key         text        NOT NULL,
  value       jsonb       NOT NULL,
  updated_by  text,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (device_id, key),
  CONSTRAINT device_setting_key_check CHECK (key IN ('rated_current_a', 'nominal_voltage_v', 'rated_kva')),
  CONSTRAINT device_setting_value_check CHECK (
    jsonb_typeof(value) = 'object'
    AND CASE WHEN jsonb_typeof(value -> 'v') = 'number' THEN (value ->> 'v')::numeric > 0 ELSE false END
  )
);

GRANT SELECT, INSERT, UPDATE, DELETE ON app.device_setting TO ems_app_rw;
