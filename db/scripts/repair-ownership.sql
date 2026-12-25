-- Gives every object of a restored EMS database back to the application login. For a copy restored by an older
-- restore.ps1 / restore.sh. Run as the PostgreSQL administrator inside that database, with the EMS services stopped:
--   psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -U postgres -d <database> -f repair-ownership.sql
-- Changes owners only, never data. Safe to run twice. The login is read from the database (the owner of its
-- background jobs). To name it yourself: -v app=<login>. See docs/ops/restore-ownership.md.
\if :{?app}
\else
  \set app ''
\endif
SELECT set_config('ems.app_login', :'app', false) AS _ \gset
DO $repair$
DECLARE app text := NULLIF(current_setting('ems.app_login'), ''); r record;
BEGIN
  IF current_setting('timescaledb.restoring', true) = 'on' THEN
    RAISE EXCEPTION 'this copy is only half restored (restore mode is still on): delete it and restore again'; END IF;
  IF app IS NULL THEN
    SELECT min(pg_get_userbyid(owner::oid)) INTO app FROM timescaledb_information.jobs WHERE job_id >= 1000
    HAVING count(DISTINCT owner::oid) = 1;
    -- never guess the administrator: that is the very state this file repairs
    IF app IS NULL OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app AND rolsuper) THEN
      RAISE EXCEPTION 'cannot tell which login the application uses. Run again with  -v app=<login>';
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app) THEN RAISE EXCEPTION 'login % does not exist', app; END IF;
  IF to_regclass('public.schema_migrations') IS NULL OR to_regclass('app.app_user') IS NULL THEN
    RAISE EXCEPTION 'this is not an EMS database'; END IF;
  EXECUTE format('ALTER DATABASE %I OWNER TO %I', current_database(), app);
  EXECUTE format('ALTER SCHEMA app OWNER TO %I', app);
  FOR r IN
    SELECT n.nspname, c.relname,
           CASE WHEN ca.view_name IS NOT NULL THEN 'MATERIALIZED VIEW' WHEN c.relkind = 'v' THEN 'VIEW'
                WHEN c.relkind = 'm' THEN 'MATERIALIZED VIEW' WHEN c.relkind = 'S' THEN 'SEQUENCE' ELSE 'TABLE' END AS kind
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN timescaledb_information.continuous_aggregates ca ON ca.view_schema = n.nspname AND ca.view_name = c.relname
     WHERE n.nspname IN ('public', 'app') AND c.relkind IN ('r', 'p', 'v', 'm', 'S') AND pg_get_userbyid(c.relowner) <> app
       -- not extension objects; not sequences that belong to a table column (they follow the table)
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('e', 'a', 'i'))
     ORDER BY 1, 2
  LOOP
    EXECUTE format('ALTER %s %I.%I OWNER TO %I', r.kind, r.nspname, r.relname, app);
  END LOOP;
  FOR r IN
    SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname IN ('public', 'app') AND pg_get_userbyid(p.proowner) <> app
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER ROUTINE %s OWNER TO %I', r.sig, app);
  END LOOP;
  RAISE NOTICE 'owner is now %', app;
END
$repair$;
