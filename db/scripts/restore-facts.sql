-- Restore check: prints one deterministic text line per fact. Run it on the source and on the restored
-- database with the same -v scope=..., then diff the two outputs (CI does this; verify-restore.ps1 does it locally).
--   psql -X -q -At -v ON_ERROR_STOP=1 -v scope=all -d <dsn> -f db/scripts/restore-facts.sql
-- scope=all : public schema + app schema.  scope=app : app schema only (use it to compare a restored backup with
--             a LIVE database that has moved on, because readings and jobs change every minute; app data barely does).
-- Only counts and md5 hashes are printed, never row values, so password hashes and report files stay out of logs.

-- public schema: row count + md5 of every table/view
SELECT 'rows+md5 ' || c.relname || ' = ' ||
       (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I', c.relname), false, true, '')))[1]::text || ' ' ||
       coalesce((xpath('/row/h/text()', query_to_xml(format('SELECT md5(string_agg(t::text, ''|'' ORDER BY t::text)) AS h FROM %I t', c.relname), false, true, '')))[1]::text, 'empty')
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE :'scope' = 'all' AND n.nspname = 'public' AND c.relkind IN ('r', 'v') AND c.relispartition = false
 ORDER BY c.relname;
SELECT 'sum ' || view_name || ' = ' || (xpath('/row/s/text()', query_to_xml(format('SELECT coalesce(sum(energy), 0) AS s FROM %I.%I', hypertable_schema, view_name), false, true, '')))[1]::text
  FROM timescaledb_information.continuous_aggregates
 WHERE :'scope' = 'all' AND view_name LIKE 'energy\_%' AND EXISTS (SELECT 1 FROM information_schema.columns k WHERE k.table_schema = hypertable_schema AND k.table_name = view_name AND k.column_name = 'energy')
 ORDER BY view_name;
SELECT 'migration ' || version || ' dirty=' || dirty FROM schema_migrations;
SELECT 'job ' || proc_name || ' x' || count(*) FROM timescaledb_information.jobs WHERE :'scope' = 'all' GROUP BY proc_name ORDER BY proc_name;
SELECT 'chunks ' || hypertable_name || ' total=' || count(*) || ' compressed=' || count(*) FILTER (WHERE is_compressed) FROM timescaledb_information.chunks WHERE :'scope' = 'all' GROUP BY hypertable_name ORDER BY hypertable_name;

-- app schema (users, sessions, hierarchy, tariff and other settings, library/report templates, report runs,
-- alarms, audit): row count + md5 over the md5 of each row's text, for EVERY table, so new tables are covered
-- automatically. Rows are hashed, never printed.
SELECT 'app.rows+md5 ' || c.relname || ' = ' ||
       (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM app.%I', c.relname), false, true, '')))[1]::text || ' ' ||
       coalesce((xpath('/row/h/text()', query_to_xml(format('SELECT md5(string_agg(md5(t::text), '''' ORDER BY md5(t::text))) AS h FROM app.%I t', c.relname), false, true, '')))[1]::text, 'empty')
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'app' AND c.relkind = 'r' AND c.relispartition = false
 ORDER BY c.relname;
