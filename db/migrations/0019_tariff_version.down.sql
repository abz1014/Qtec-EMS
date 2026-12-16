-- 0019_tariff_version.down.sql : reverse of 0019_tariff_version.up.sql.
-- Documented data loss: all tariff versions. The system_setting tariff_doc row is untouched: it holds the last old-style
-- single save (or the tariff of migration time), so a rollback returns that tariff.

DROP TABLE IF EXISTS app.tariff_version;
