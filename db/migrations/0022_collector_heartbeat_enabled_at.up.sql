-- 0022_collector_heartbeat_enabled_at.up.sql : plan item F-17 (owner answers 4 and 41, 2026-12-17).
-- Two small facts the data-health check needs to tell "still starting" from "no data for 15 minutes":
--   1. collector_heartbeat: ONE row, written by the collector every 15 s. first_started_at is the collector's first
--      ever start (never changed afterwards), started_at its latest start, beat_at its latest sign of life. The API
--      calls the collector connected while beat_at is recent. (One collector per database; the row id is fixed to 1.)
--   2. device.enabled_at: when the device was last turned on (insert with enabled = true, or enabled false -> true).
--      A trigger keeps it, so neither the collector sync nor the API has to change how it writes `device`.
--      Existing devices keep NULL = "not known": they are never given a start grace.
-- PostgreSQL only: SQL Server is frozen at version 15, so there is no db/mssql twin.
-- A plain table and trigger, no Timescale objects, so no `-- ems:pause-jobs` marker.
-- Down: drops the trigger, the function, the column and the table (documented loss: the recorded times).

ALTER TABLE device ADD COLUMN enabled_at timestamptz;

CREATE FUNCTION device_stamp_enabled_at() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.enabled THEN
      NEW.enabled_at := now();
    END IF;
  ELSIF NEW.enabled AND NOT OLD.enabled THEN
    NEW.enabled_at := now();
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER device_stamp_enabled_at
  BEFORE INSERT OR UPDATE OF enabled ON device
  FOR EACH ROW EXECUTE FUNCTION device_stamp_enabled_at();

CREATE TABLE collector_heartbeat (
  id               smallint    PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  first_started_at timestamptz NOT NULL,
  started_at       timestamptz NOT NULL,
  beat_at          timestamptz NOT NULL,
  version          text
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ems_app_rw') THEN
    GRANT SELECT ON collector_heartbeat TO ems_app_rw;
  END IF;
END $$;
