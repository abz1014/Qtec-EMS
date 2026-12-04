-- 0012_app_device_setting.down.sql : reverse of 0012_app_device_setting.up.sql.
-- Documented data loss: every stored device setting (rated current, nominal voltage, rated kVA).

DROP TABLE IF EXISTS app.device_setting;
GO
