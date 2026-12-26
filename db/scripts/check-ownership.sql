-- Read only. Says whether everything in an EMS database belongs to the application login, so that the services can run
-- on it, and whether the copy is obviously unfinished (restore mode on, half-done migration, key or triggers gone). The first line starts with "OK:" or "NOT OK:"; the lines after it give the reasons.
--   psql -X -q -At -h 127.0.0.1 -U postgres -d <database> -f check-ownership.sql
-- The login is read from the database (the owner of its background jobs). To name it yourself: -v app=<login>. A
-- database that belongs to the administrator (a superuser) is only OK when you name that login.
-- -v allow_nologin=1 is for the test of the scripts only (its stand-in login cannot sign in).
-- See docs/ops/restore-ownership.md.
\if :{?app}
\else
  \set app ''
\endif
\if :{?allow_nologin}
\else
  \set allow_nologin ''
\endif
WITH jobs AS (
  SELECT pg_get_userbyid(owner::oid) AS owner FROM timescaledb_information.jobs WHERE job_id >= 1000
),
login AS (
  SELECT coalesce(NULLIF(:'app', ''),
                  (SELECT min(owner) FROM jobs HAVING count(DISTINCT owner) = 1),
                  (SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname = 'app')) AS name
),
things (kind, owner) AS (
  SELECT 'database', pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()
  UNION ALL SELECT 'schema app', pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname = 'app'
  UNION ALL SELECT 'tables, views and sequences', pg_get_userbyid(c.relowner)
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname IN ('public', 'app') AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
     AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
  UNION ALL SELECT 'functions and procedures', pg_get_userbyid(p.proowner)
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname IN ('public', 'app')
     AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
),
-- the triggers the migrations give, each from the migration number on that adds it.
-- A migration that drops or renames one of these must change this list.
expected (since, name) AS (
  VALUES (17, 'device_retirement_clear'), (20, 'ems_note_late_counter'), (20, 'ems_note_late_sample'),
         (22, 'device_stamp_enabled_at'), (29, 'ems_energy_guard_device'), (29, 'ems_energy_guard_device_setting'),
         (29, 'ems_energy_guard_site_setting'), (29, 'ems_energy_guard_review_keep'), (31, 'utility_incomer_same_site'),
         (31, 'utility_connection_for_new_site'), (33, 'ems_note_shift_late'), (36, 'meter_replacement_check')
),
problems (line) AS (
  SELECT 'this copy is only half restored (restore mode is still on): delete it and restore again'
   WHERE current_setting('timescaledb.restoring', true) = 'on'
  UNION ALL SELECT 'a database update (migration) stopped half way at version ' || version FROM schema_migrations WHERE dirty
  UNION ALL SELECT 'the table counter_reading has no primary key, so this copy is not complete'
   WHERE NOT EXISTS (SELECT 1 FROM pg_constraint WHERE contype = 'p' AND conrelid = to_regclass('public.counter_reading'))
  UNION ALL SELECT 'triggers are missing, so this copy is not complete: ' || string_agg(e.name, ', ' ORDER BY e.name)
    FROM expected e
   WHERE e.since <= (SELECT max(version) FROM schema_migrations)
     AND NOT EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
                      WHERE t.tgname = e.name AND n.nspname IN ('public', 'app'))
  HAVING count(*) > 0
  UNION ALL SELECT 'it belongs to the administrator (' || name || '); if your site really signs in as ' || name || ', name it'
    FROM login JOIN pg_roles r ON r.rolname = login.name WHERE r.rolsuper AND :'app' = ''
  UNION ALL SELECT 'the login ' || name || ' may not sign in (NOLOGIN), so the services and background jobs cannot use it'
    FROM login JOIN pg_roles r ON r.rolname = login.name WHERE NOT r.rolcanlogin AND :'allow_nologin' = ''
  UNION ALL SELECT 'the application login ' || name || ' does not exist on this server' FROM login
   WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = name)
  UNION ALL SELECT 'the database has no app schema, so it is not a complete EMS database' WHERE to_regnamespace('app') IS NULL
  UNION ALL SELECT 'the database has no background jobs, so energy would not be calculated' WHERE NOT EXISTS (SELECT 1 FROM jobs)
  UNION ALL SELECT 'the background jobs belong to more than one login' FROM jobs HAVING count(DISTINCT owner) > 1
  UNION ALL SELECT 'owned by ' || t.owner || ' and not by ' || l.name || ': ' || t.kind || ' (' || count(*) || ')'
    FROM things t CROSS JOIN login l WHERE t.owner <> l.name GROUP BY t.owner, l.name, t.kind
  UNION ALL SELECT count(*) || ' background jobs do not belong to ' || l.name
    FROM jobs j CROSS JOIN login l WHERE j.owner <> l.name GROUP BY l.name
)
SELECT line FROM (
  SELECT 0 AS n, CASE WHEN EXISTS (SELECT 1 FROM problems)
                      THEN 'NOT OK: the EMS cannot run on this database'
                      ELSE 'OK: everything belongs to the application login ' || (SELECT name FROM login) END AS line
  UNION ALL SELECT 1, '  - ' || line FROM problems
  UNION ALL SELECT 2, 'TEST SWITCH: NOLOGIN is allowed' WHERE :'allow_nologin' <> ''
) x ORDER BY n, line;
