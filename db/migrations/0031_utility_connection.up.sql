-- 0031_utility_connection.up.sql : the utility connection (the bill) of a site (plan item F-4; owner answers Q2, N-3,
-- N-4 and 168). PostgreSQL only; SQL Server stays frozen at version 15 (no db/mssql twin). It comes after 0029 and
-- 0030 (merged before it, or this file is renumbered) and does not depend on them.
-- utility_connection: one bill. utility_incomer: the meters assigned to it (one connection per meter at most).
-- sanctioned_load: kW from a start date (NULL = from the beginning). billing_period: the bill (meter-reading) dates
-- as typed; only starts are stored, a bill ends where the next one starts.
-- Upgrade: every site gets one connection; where a contract MDI is set, it is copied as its sanctioned load.
-- The contract MDI
-- setting is left in place and every screen still reads it, so no figure changes. No bill date and no billing day is
-- set, so bills stay calendar months. A site added later gets its connection from the trigger.
-- No Timescale objects, so no `-- ems:pause-jobs` marker.
-- Down: drops the trigger, the function and the four tables (documented loss: everything entered in them).

CREATE TABLE app.utility_connection (
  id          uuid        PRIMARY KEY,
  site_id     text        NOT NULL REFERENCES site(id) ON DELETE CASCADE,
  name        text        NOT NULL CONSTRAINT utility_connection_name_chk CHECK (char_length(name) BETWEEN 1 AND 80),
  billing_day integer     CONSTRAINT utility_connection_billing_day_chk CHECK (billing_day BETWEEN 1 AND 31),
  -- owner answer N-2: how a shared bill's incomer demand is added; the choice is saved but changes no figure yet
  demand_combination text NOT NULL DEFAULT 'coincident'
              CONSTRAINT utility_connection_demand_chk CHECK (demand_combination IN ('coincident', 'separatePeaks')),
  revision    integer     NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  text,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  text
);
CREATE UNIQUE INDEX utility_connection_name_uq ON app.utility_connection (site_id, lower(name));

CREATE TABLE app.utility_incomer (
  device_id     text PRIMARY KEY REFERENCES public.device(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL REFERENCES app.utility_connection(id) ON DELETE CASCADE
);
CREATE INDEX utility_incomer_connection_idx ON app.utility_incomer (connection_id);

-- a meter belongs to a connection of its own site
CREATE FUNCTION app.utility_incomer_same_site() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, app, public AS $$
BEGIN
  IF (SELECT site_id FROM public.device WHERE id = NEW.device_id)
     <> (SELECT site_id FROM app.utility_connection WHERE id = NEW.connection_id) THEN
    RAISE EXCEPTION 'meter % belongs to another site than the connection', NEW.device_id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'utility_incomer_same_site';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER utility_incomer_same_site
  BEFORE INSERT OR UPDATE ON app.utility_incomer
  FOR EACH ROW EXECUTE FUNCTION app.utility_incomer_same_site();

CREATE TABLE app.sanctioned_load (
  id            uuid             PRIMARY KEY,
  connection_id uuid             NOT NULL REFERENCES app.utility_connection(id) ON DELETE CASCADE,
  start_date    date             CONSTRAINT sanctioned_load_start_chk
                                 CHECK (start_date BETWEEN '2000-01-01' AND '2100-12-31'),
  kw            double precision NOT NULL CONSTRAINT sanctioned_load_kw_chk CHECK (kw > 0 AND kw < 'Infinity'),
  created_at    timestamptz      NOT NULL DEFAULT now(),
  created_by    text,
  updated_at    timestamptz      NOT NULL DEFAULT now(),
  updated_by    text
);
CREATE UNIQUE INDEX sanctioned_load_start_uq ON app.sanctioned_load (connection_id, start_date)
  WHERE start_date IS NOT NULL;
CREATE UNIQUE INDEX sanctioned_load_first_uq ON app.sanctioned_load (connection_id) WHERE start_date IS NULL;

CREATE TABLE app.billing_period (
  connection_id uuid        NOT NULL REFERENCES app.utility_connection(id) ON DELETE CASCADE,
  reading_date  date        NOT NULL CONSTRAINT billing_period_date_chk
                            CHECK (reading_date BETWEEN '2000-01-01' AND '2100-12-31'),
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    text,
  PRIMARY KEY (connection_id, reading_date)
);

INSERT INTO app.utility_connection (id, site_id, name, created_by, updated_by)
SELECT gen_random_uuid(), s.id, 'Utility connection', 'migration 0031', 'migration 0031'
  FROM site s;

-- the same values the API reads as a contract MDI: a positive number
INSERT INTO app.sanctioned_load (id, connection_id, start_date, kw, created_by, updated_by)
SELECT gen_random_uuid(), c.id, NULL, (s.value ->> 'v')::double precision, 'migration 0031', 'migration 0031'
  FROM app.site_setting s
  JOIN app.utility_connection c ON c.site_id = s.site_id
 WHERE s.key = 'contract_mdi_kw'
   AND CASE WHEN jsonb_typeof(s.value -> 'v') = 'number' THEN (s.value ->> 'v')::numeric > 0 ELSE false END;

-- SECURITY DEFINER because the collector role, which adds sites, has no rights on schema app.
CREATE FUNCTION app.utility_connection_for_new_site() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, public AS $$
BEGIN
  INSERT INTO app.utility_connection (id, site_id, name, created_by, updated_by)
  VALUES (gen_random_uuid(), NEW.id, 'Utility connection', 'new site', 'new site');
  RETURN NULL;
END;
$$;

CREATE TRIGGER utility_connection_for_new_site
  AFTER INSERT ON public.site
  FOR EACH ROW EXECUTE FUNCTION app.utility_connection_for_new_site();

GRANT SELECT, INSERT, UPDATE, DELETE
  ON app.utility_connection, app.utility_incomer, app.sanctioned_load, app.billing_period TO ems_app_rw;
