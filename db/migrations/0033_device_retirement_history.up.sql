-- 0033_device_retirement_history.up.sql : turning a retired meter back on keeps its retirement record
-- (owner answer 93, plan item F-11). Migration 0017 deleted the row; it is now copied here first.
-- app.device_retirement stays "the current retirement date", so no total reads anything new: a meter turned back on
-- counts again exactly as before. This table is the record only; nothing calculates from it.
-- A retirement cleared by hand, or a meter turned on again with no date, adds no row (the audit log has the edits).
-- PostgreSQL only: SQL Server is frozen at version 15, so there is no db/mssql twin.
-- Down: restores the 0017 trigger function and drops the table (documented loss: the records of earlier retirements).

CREATE TABLE app.device_retirement_history (
  id         bigserial   PRIMARY KEY,
  device_id  text        NOT NULL REFERENCES public.device(id) ON DELETE CASCADE,
  retired_at timestamptz NOT NULL,
  set_by     text,
  set_at     timestamptz NOT NULL,
  -- when the meter was turned back on
  ended_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX device_retirement_history_device ON app.device_retirement_history (device_id);

-- read only for the API role: rows are written by the trigger alone
GRANT SELECT ON app.device_retirement_history TO ems_app_rw;

CREATE OR REPLACE FUNCTION app.device_retirement_clear() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, public AS $$
BEGIN
  IF NEW.enabled THEN
    WITH gone AS (
      DELETE FROM app.device_retirement WHERE device_id = NEW.id
      RETURNING device_id, retired_at, set_by, set_at
    )
    INSERT INTO app.device_retirement_history (device_id, retired_at, set_by, set_at)
    SELECT device_id, retired_at, set_by, set_at FROM gone;
  END IF;
  RETURN NULL;
END;
$$;
