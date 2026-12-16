-- 0017_device_retirement.up.sql : the date a retired meter was retired (plan item C-4, owner decision OD-05).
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

-- Writes (or clears, p_at NULL) the date of a retired meter. SECURITY DEFINER because the API role may only SELECT on
-- `device`, and a row lock (FOR UPDATE) needs the UPDATE right: the lock makes a concurrent "turn the meter back on"
-- (collector sync) and this write take turns, so a switched-on meter is never left with a stale date. After the wait
-- the row is read again, so an enabled meter answers 'not_retired' and nothing is written.
CREATE FUNCTION app.device_retirement_set(p_id text, p_at timestamptz, p_by text)
  RETURNS TABLE (status text, previous timestamptz)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, public AS $$
DECLARE
  v_enabled boolean;
  v_prev    timestamptz;
BEGIN
  SELECT d.enabled INTO v_enabled FROM public.device d WHERE d.id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::timestamptz;
    RETURN;
  END IF;
  IF v_enabled THEN
    RETURN QUERY SELECT 'not_retired'::text, NULL::timestamptz;
    RETURN;
  END IF;
  SELECT r.retired_at INTO v_prev FROM app.device_retirement r WHERE r.device_id = p_id;
  IF p_at IS NULL THEN
    DELETE FROM app.device_retirement WHERE device_id = p_id;
  ELSE
    INSERT INTO app.device_retirement (device_id, retired_at, set_by, set_at)
    VALUES (p_id, p_at, p_by, now())
    ON CONFLICT (device_id) DO UPDATE
      SET retired_at = EXCLUDED.retired_at, set_by = EXCLUDED.set_by, set_at = EXCLUDED.set_at;
  END IF;
  RETURN QUERY SELECT 'ok'::text, v_prev;
END;
$$;
REVOKE ALL ON FUNCTION app.device_retirement_set(text, timestamptz, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.device_retirement_set(text, timestamptz, text) TO ems_app_rw;
