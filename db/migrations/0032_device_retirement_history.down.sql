-- 0032_device_retirement_history.down.sql : reverse of 0032_device_retirement_history.up.sql.
-- Documented data loss: the records of earlier retirements. Current retirement dates (app.device_retirement) stay.

CREATE OR REPLACE FUNCTION app.device_retirement_clear() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, public AS $$
BEGIN
  IF NEW.enabled THEN
    DELETE FROM app.device_retirement WHERE device_id = NEW.id;
  END IF;
  RETURN NULL;
END;
$$;

DROP TABLE IF EXISTS app.device_retirement_history;
