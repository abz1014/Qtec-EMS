-- 0024_device_setting_wiring.down.sql : reverse of 0024_device_setting_wiring.up.sql.
-- Documented data loss: every stored wiring setting (the meters are four-wire again, the default).

DELETE FROM app.device_setting WHERE key = 'wiring';
ALTER TABLE app.device_setting DROP CONSTRAINT device_setting_wiring_check;
ALTER TABLE app.device_setting DROP CONSTRAINT device_setting_key_check;
ALTER TABLE app.device_setting ADD CONSTRAINT device_setting_key_check
  CHECK (key IN ('rated_current_a', 'nominal_voltage_v', 'rated_kva'));
