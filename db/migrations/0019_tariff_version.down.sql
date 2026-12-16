-- 0019_tariff_version.down.sql : reverse of 0019_tariff_version.up.sql.
-- Documented data loss: all tariff versions (the system_setting tariff_doc row is untouched).

DROP TABLE IF EXISTS app.tariff_version;
