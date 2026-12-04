-- 0012_app_device_setting.up.sql : per-device settings for the % load figures on the device page
-- (plan rev 3 M4, task B3.2); mirror of PG 0011_app_device_setting. One row per (device, key); the value is a
-- JSON object {"v": <positive number>}. Keys: rated_current_a (A), nominal_voltage_v (V), rated_kva (kVA).
-- The CASE matters: a non-numeric v makes TRY_CONVERT return NULL, NULL > 0 is UNKNOWN and a CHECK accepts UNKNOWN,
-- so a bare AND would let {"v": "x"} through; the CASE turns UNKNOWN into 0 (rejected).
-- Types per docs/db-contract.md: identifiers varchar BIN2, datetime2(6) UTC, JSON as nvarchar(max) + ISJSON.

CREATE TABLE app.device_setting (
  device_id   varchar(64)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  [key]       varchar(32)   COLLATE Latin1_General_100_BIN2 NOT NULL,
  value       nvarchar(max) NOT NULL,
  updated_by  nvarchar(200) NULL,
  updated_at  datetime2(6)  NOT NULL CONSTRAINT df_device_setting_updated DEFAULT (SYSUTCDATETIME()),
  CONSTRAINT pk_device_setting PRIMARY KEY CLUSTERED (device_id, [key]),
  CONSTRAINT fk_device_setting_device FOREIGN KEY (device_id) REFERENCES dbo.device (id) ON DELETE CASCADE,
  CONSTRAINT ck_device_setting_key CHECK ([key] IN ('rated_current_a', 'nominal_voltage_v', 'rated_kva')),
  CONSTRAINT ck_device_setting_value_json CHECK (
    CASE WHEN ISJSON(value) = 1 AND TRY_CONVERT(float, JSON_VALUE(value, '$.v')) > 0 THEN 1 ELSE 0 END = 1
  )
);
GO
-- the schema-level grant of 0008 covers the new table
