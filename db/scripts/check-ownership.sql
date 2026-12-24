-- Read only. Says whether everything in an EMS database belongs to the application login, so that the services can run
-- on it. The first line starts with "OK:" or "NOT OK:"; the lines after it give the reasons.
--   psql -X -q -At -h 127.0.0.1 -U postgres -d <database> -f check-ownership.sql
-- The login is read from the database (the owner of its background jobs). To name it yourself: -v app=<login>
-- See docs/ops/restore-ownership.md.
\if :{?app}
\else
  \set app ''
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
problems (line) AS (
  SELECT 'the application login ' || name || ' does not exist on this server' FROM login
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
) x ORDER BY n, line;
