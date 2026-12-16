-- 0017_device_retirement.down.sql : reverse of 0017_device_retirement.up.sql.
-- Documented data loss: the entered retirement dates. After this, every retired meter is "retired with no known date"
-- again (never counted).

DROP TRIGGER IF EXISTS device_retirement_clear ON public.device;
DROP FUNCTION IF EXISTS app.device_retirement_clear();
DROP FUNCTION IF EXISTS app.device_retirement_set(text, timestamptz, text);
DROP TABLE IF EXISTS app.device_retirement;
