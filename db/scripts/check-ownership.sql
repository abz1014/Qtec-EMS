-- Read only. Says whether everything in an EMS database belongs to the application login, so that the services can run
-- on it, and whether the copy is obviously unfinished (restore mode on, half-done migration, key or triggers gone or switched off,
-- rights gone that the application login needs). The first line starts with "OK:" or "NOT OK:"; the lines after it give the reasons.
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
-- what the migrations grant to the group ems_app_rw (the API and the collector work through it), each from the
-- migration number on. A migration that grants a new right or takes one away must change this list.
-- An object is schema.name, or starts with schema:, sequence:, function: or column:.
rights (since, privileges, objects) AS (VALUES
  (7, 'USAGE', 'schema:app'),
  (7, 'SELECT INSERT UPDATE DELETE', 'app.app_user app.user_session app.hierarchy_node app.hierarchy_revision app.library_item app.site_setting app.audit_event'),
  (7, 'USAGE SELECT', 'sequence:app.hierarchy_revision_id_seq sequence:app.audit_event_id_seq'),
  (7, 'SELECT', 'public.site public.device public.tag public.config_revision public.sample public.counter_reading public.event public.sample_1m public.sample_1h public.sample_1d public.energy_1m public.energy_1h public.energy_1d public.energy_daily_v'),
  (7, 'EXECUTE', 'function:public.ems_trend function:public.ems_energy'),
  (8, 'SELECT INSERT UPDATE DELETE', 'app.alarm_rule app.alarm'),
  (9, 'SELECT INSERT UPDATE DELETE', 'app.alarm_transition app.incident app.system_setting'),
  (9, 'USAGE SELECT', 'sequence:app.alarm_transition_id_seq'),
  (11, 'SELECT INSERT UPDATE DELETE', 'app.device_setting'),
  (13, 'SELECT INSERT UPDATE DELETE', 'app.alarm_rule_w5_backup'),
  (14, 'SELECT INSERT UPDATE DELETE', 'app.password_history app.login_attempt'),
  (14, 'USAGE SELECT', 'sequence:app.password_history_id_seq sequence:app.login_attempt_id_seq'),
  (15, 'SELECT INSERT UPDATE DELETE', 'app.report_run app.kpi_denominator'),
  (17, 'SELECT INSERT UPDATE DELETE', 'app.device_retirement'),
  (17, 'EXECUTE', 'function:app.device_retirement_set'),
  (19, 'SELECT INSERT UPDATE DELETE', 'app.tariff_version'),
  (22, 'SELECT', 'public.collector_heartbeat'),
  (23, 'SELECT INSERT UPDATE DELETE', 'app.production_calendar_rule'),
  (26, 'SELECT', 'public.device_last_good'),
  (29, 'SELECT', 'public.energy_guard_setting public.energy_guard_limit public.energy_held public.energy_held_open public.energy_guard_review public.ems_late_range public.ems_recount_log public.energy_zero_stretch public.energy_unallocated'),
  (29, 'EXECUTE', 'function:public.ems_energy_review'),
  (31, 'SELECT INSERT UPDATE DELETE', 'app.utility_connection app.utility_incomer app.sanctioned_load app.billing_period'),
  (32, 'SELECT', 'app.device_retirement_history'),
  (36, 'SELECT INSERT', 'app.meter_replacement'),
  (36, 'UPDATE', 'column:app.meter_replacement.undone_at column:app.meter_replacement.undone_by')
),
expected_rights (since, privilege, object) AS (
  SELECT r.since, p, o FROM rights r, unnest(string_to_array(r.privileges, ' ')) p, unnest(string_to_array(r.objects, ' ')) o
),
-- whether each thing on the list is there at all: a missing table is named as such, not as a missing right
listed (since, privilege, object, present) AS (
  SELECT e.since, e.privilege, e.object, CASE split_part(e.object, ':', 1)
       WHEN 'schema' THEN to_regnamespace(split_part(e.object, ':', 2)) IS NOT NULL
       WHEN 'column' THEN EXISTS (SELECT 1 FROM pg_attribute a
                                   WHERE a.attrelid = to_regclass(regexp_replace(split_part(e.object, ':', 2), '\.[^.]+$', ''))
                                     AND a.attname = regexp_replace(e.object, '^.*\.', '') AND NOT a.attisdropped)
       WHEN 'function' THEN EXISTS (SELECT 1 FROM pg_proc f JOIN pg_namespace n ON n.oid = f.pronamespace
                                     WHERE n.nspname || '.' || f.proname = split_part(e.object, ':', 2))
       ELSE to_regclass(regexp_replace(e.object, '^sequence:', '')) IS NOT NULL
     END
    FROM expected_rights e
   WHERE e.since <= (SELECT max(version) FROM schema_migrations)
),
gone (name) AS (
  SELECT DISTINCT CASE split_part(object, ':', 1) WHEN 'schema' THEN 'schema ' WHEN 'column' THEN 'column ' WHEN 'function' THEN 'function '
                       WHEN 'sequence' THEN 'sequence ' ELSE 'table ' END || regexp_replace(object, '^(schema|sequence|function|column):', '')
    FROM listed WHERE NOT present
),
held (name, who, has) AS (
  SELECT e.privilege || ' on ' || regexp_replace(e.object, '^(sequence|function|column):', ''), h.who,
     coalesce(CASE split_part(e.object, ':', 1)
       WHEN 'schema' THEN has_schema_privilege(h.oid, to_regnamespace(split_part(e.object, ':', 2))::oid, e.privilege)
       WHEN 'sequence' THEN has_sequence_privilege(h.oid, to_regclass(split_part(e.object, ':', 2))::oid, e.privilege)
       WHEN 'column' THEN (SELECT has_column_privilege(h.oid, a.attrelid, a.attnum, e.privilege) FROM pg_attribute a
                            WHERE a.attrelid = to_regclass(regexp_replace(split_part(e.object, ':', 2), '\.[^.]+$', ''))
                              AND a.attname = regexp_replace(e.object, '^.*\.', '') AND NOT a.attisdropped)
       WHEN 'function' THEN (SELECT bool_or(has_function_privilege(h.oid, f.oid, e.privilege)) FROM pg_proc f
                              JOIN pg_namespace n ON n.oid = f.pronamespace
                             WHERE n.nspname || '.' || f.proname = split_part(e.object, ':', 2))
       ELSE has_table_privilege(h.oid, to_regclass(e.object)::oid, e.privilege)
     END, false)
    FROM listed e
   CROSS JOIN (SELECT 'group' AS who, (SELECT oid FROM pg_roles WHERE rolname = 'ems_app_rw') AS oid
               UNION ALL SELECT 'login', (SELECT r.oid FROM login JOIN pg_roles r ON r.rolname = login.name)) h
   WHERE e.present
),
-- what the group lacks. The login owns the database on an installed site, so it has every right without the group:
-- only a right that the login lacks too stops the start.
missing_rights (name, login_lacks) AS (
  SELECT name, bool_or(who = 'login' AND NOT has) FROM held GROUP BY name HAVING bool_or(who = 'group' AND NOT has)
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
  UNION ALL SELECT 'triggers are switched off: ' || string_agg(t.tgname, ', ' ORDER BY t.tgname)
    FROM expected e JOIN pg_trigger t ON t.tgname = e.name
    JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname IN ('public', 'app') AND t.tgenabled NOT IN ('O', 'A')
  HAVING count(*) > 0
  UNION ALL SELECT 'missing from the database, so this copy is not complete: ' || array_to_string((array_agg(name ORDER BY name))[1:8], ', ')
                   || CASE WHEN count(*) > 8 THEN ' and more' ELSE '' END
    FROM gone HAVING count(*) > 0
  UNION ALL SELECT 'the group ems_app_rw does not exist on this server'
   WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ems_app_rw') AND EXISTS (SELECT 1 FROM missing_rights WHERE login_lacks)
  UNION ALL SELECT 'rights of ems_app_rw are missing and the login ' || coalesce((SELECT name FROM login), '?') || ' does not have them itself ('
                   || count(*) || '): ' || array_to_string((array_agg(name ORDER BY name))[1:8], ', ')
                   || CASE WHEN count(*) > 8 THEN ' and more' ELSE '' END
    FROM missing_rights WHERE login_lacks HAVING count(*) > 0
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
),
notes (line) AS (
  SELECT 'the group ems_app_rw does not exist on this server. The login ' || (SELECT name FROM login)
         || ' has the rights itself, so this alone does not stop the start: tell the developer'
   WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ems_app_rw') AND NOT EXISTS (SELECT 1 FROM missing_rights WHERE login_lacks)
  UNION ALL SELECT 'rights of ems_app_rw are missing (' || count(*) || '): ' || array_to_string((array_agg(name ORDER BY name))[1:8], ', ')
                   || CASE WHEN count(*) > 8 THEN ' and more' ELSE '' END
                   || '. The login ' || (SELECT name FROM login) || ' has them itself, so this alone does not stop the start: tell the developer'
    FROM missing_rights WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ems_app_rw')
  HAVING count(*) > 0 AND NOT bool_or(login_lacks)
)
SELECT line FROM (
  SELECT 0 AS n, CASE WHEN EXISTS (SELECT 1 FROM problems)
                      THEN 'NOT OK: the EMS cannot run on this database'
                      ELSE 'OK: everything belongs to the application login ' || (SELECT name FROM login) END AS line
  UNION ALL SELECT 1, '  - ' || line FROM problems
  -- notes do not change the result
  UNION ALL SELECT 2, '  note: ' || line FROM notes
  UNION ALL SELECT 3, 'TEST SWITCH: NOLOGIN is allowed' WHERE :'allow_nologin' <> ''
) x ORDER BY n, line;
