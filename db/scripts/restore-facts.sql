-- Restore check: prints one deterministic text line per fact. Run it on the source and on the restored
-- database with the same -v scope=..., then diff the two outputs (CI does this; verify-restore.ps1 does it locally).
--   psql -X -q -At -v ON_ERROR_STOP=1 -v scope=all -d <dsn> -f db/scripts/restore-facts.sql
-- scope=all : public schema + the whole app schema (default). For a source that is not changing.
-- scope=app : only the app schema, and without the tables and columns that change every minute on a live system
--             (alarm, alarm_transition, incident, user_session, login_attempt, app_user.failed_count and
--             app_user.locked_until). Use it to compare a restored backup with a LIVE database that has moved on.
--             audit_event and report_run grow and are also trimmed by retention (report_run status also changes), so on a live
--             database they may legitimately differ; compare them over a time window both sides have (see docs/backup-restore.md).
-- Only counts and hashes are printed, never row values, so password hashes and report files stay out of logs.
-- Row hashes are order independent (count + sums of two 64-bit slices of md5 of each row), so there is no 1 GB
-- string_agg limit on a big table and no dependence on collation.

\if :{?scope}
\else
  \set scope all
\endif

-- make the text form of every value identical in both sessions
SET TimeZone = 'UTC';
SET DateStyle = 'ISO, YMD';
SET IntervalStyle = 'postgres';
SET bytea_output = 'hex';
SET extra_float_digits = 1;

-- public schema: row count + hash of every table/view
SELECT 'rows+md5 ' || c.relname || ' = ' ||
       (xpath('/row/r/text()', query_to_xml(format('SELECT count(*) || '' '' || coalesce(sum((''x'' || substr(h, 1, 16))::bit(64)::bigint::numeric)::text || '' '' || sum((''x'' || substr(h, 17, 16))::bit(64)::bigint::numeric)::text, ''empty'') AS r FROM (SELECT md5(t::text) AS h FROM %I t) s', c.relname), false, true, '')))[1]::text
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE :'scope' = 'all' AND n.nspname = 'public' AND c.relkind IN ('r', 'v') AND c.relispartition = false
 ORDER BY c.relname COLLATE "C";
SELECT 'sum ' || view_name || ' = ' || (xpath('/row/s/text()', query_to_xml(format('SELECT coalesce(sum(energy), 0) AS s FROM %I.%I', hypertable_schema, view_name), false, true, '')))[1]::text
  FROM timescaledb_information.continuous_aggregates
 WHERE :'scope' = 'all' AND view_name LIKE 'energy\_%' AND EXISTS (SELECT 1 FROM information_schema.columns k WHERE k.table_schema = hypertable_schema AND k.table_name = view_name AND k.column_name = 'energy')
 ORDER BY view_name COLLATE "C";
SELECT 'migration ' || version || ' dirty=' || dirty FROM schema_migrations;
SELECT 'job ' || proc_name || ' x' || count(*) FROM timescaledb_information.jobs WHERE :'scope' = 'all' GROUP BY proc_name ORDER BY proc_name COLLATE "C";
SELECT 'chunks ' || hypertable_name || ' total=' || count(*) || ' compressed=' || count(*) FILTER (WHERE is_compressed) FROM timescaledb_information.chunks WHERE :'scope' = 'all' GROUP BY hypertable_name ORDER BY hypertable_name COLLATE "C";

-- app schema (users, sessions, hierarchy, tariff and other settings, library/report templates, report runs,
-- alarms, audit): row count + hash for EVERY table, so new tables are covered automatically. Rows are hashed,
-- never printed. In scope=app the volatile tables are left out and two volatile user columns are ignored.
SELECT 'app.rows+md5 ' || c.relname || ' = ' ||
       (xpath('/row/r/text()', query_to_xml(format('SELECT count(*) || '' '' || coalesce(sum((''x'' || substr(h, 1, 16))::bit(64)::bigint::numeric)::text || '' '' || sum((''x'' || substr(h, 17, 16))::bit(64)::bigint::numeric)::text, ''empty'') AS r FROM (SELECT md5(CASE WHEN %2$L = ''app'' THEN (to_jsonb(t) - ''{failed_count,locked_until}''::text[])::text ELSE t::text END) AS h FROM app.%1$I t) s', c.relname, :'scope'), false, true, '')))[1]::text
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'app' AND c.relkind = 'r' AND c.relispartition = false
   AND (:'scope' = 'all' OR c.relname NOT IN ('alarm', 'alarm_transition', 'incident', 'user_session', 'login_attempt'))
 ORDER BY c.relname COLLATE "C";
