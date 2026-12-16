-- 0016_device_retirement.up.sql : the date a retired meter was retired (plan item C-4, owner decision OD-05).
-- A retired meter (device.enabled = false, set by the collector sync) counts in totals only for time before its
-- retirement date. This table holds that date, one row per device. A device with no row is "retired with no known
-- date": it is never counted, exactly as before this migration. No existing device gets a row here; the owner decides
-- what date the already retired meters get, and an admin enters it in the app (audited).
-- The row is removed by a trigger when the collector sync turns the device back on (enabled = true), so a meter that
-- is retired again later never inherits an old date. The trigger function is SECURITY DEFINER because the collector
-- role has no rights on schema app.
-- PostgreSQL only: SQL Server is frozen at version 15 (OD-09), so there is no db/mssql twin.
-- App schema and a plain trigger on `device`, no Timescale objects, so no `-- ems:pause-jobs` marker.
-- Down: drops the trigger, the function and the table (documented loss: the entered retirement dates).

CREATE TABLE app.device_retirement (
  device_id  text        PRIMARY KEY REFERENCES public.device(id) ON DELETE CASCADE,
  retired_at timestamptz NOT NULL,
  set_by     text,
  set_at     timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON app.device_retirement TO ems_app_rw;

CREATE FUNCTION app.device_retirement_clear() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, public AS $$
BEGIN
  IF NEW.enabled THEN
    DELETE FROM app.device_retirement WHERE device_id = NEW.id;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER device_retirement_clear
  AFTER UPDATE OF enabled ON public.device
  FOR EACH ROW WHEN (NEW.enabled AND NOT OLD.enabled)
  EXECUTE FUNCTION app.device_retirement_clear();
