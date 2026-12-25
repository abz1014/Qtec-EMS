#!/usr/bin/env bash
# Proves that a restored EMS database still belongs to the application login, so the services can run on it.
#   ADMIN_DSN=postgres://postgres@localhost:5432/postgres PGPASSWORD=... db/tests/test-restore-ownership.sh
# ADMIN_DSN: a PostgreSQL superuser on a TEST server with TimescaleDB. PG_BIN as in restore.sh.
# RESTORE=ps1 tests restore.ps1 (Windows PowerShell) instead of restore.sh.
# Creates its own databases and one role that cannot log in (names start with e2t_), and drops them at the end.
# A login of a real site is never used: the test role stands in for "ems" through SET ROLE.
set -euo pipefail
: "${ADMIN_DSN:?set ADMIN_DSN to a superuser on a test server}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
scripts="$here/../scripts"
bin() { if [ -n "${PG_BIN:-}" ]; then echo "$PG_BIN/$1"; else echo "$1"; fi; }
dsn() { printf '%s' "$ADMIN_DSN" | sed -E "s#^([a-z]+://[^/]*)/[^?]*#\1/$1#"; }
q() { local db="$1"; shift; "$(bin psql)" -X -w -q -At -v ON_ERROR_STOP=1 -d "$(dsn "$db")" "$@" | tr -d '\r'; }
fail() { echo "FAIL: $1" >&2; [ -f "$work/out" ] && cat "$work/out" >&2; exit 1; }

id="$$_$RANDOM"
app="e2t_app_$id"; src="e2t_src_$id"; dst="e2t_dst_$id"
work="$(mktemp -d)"
admin="$(q postgres -c 'SELECT current_user')"
cleanup() {
  for d in "$dst" "$src"; do q postgres -c "DROP DATABASE IF EXISTS $d" 2>/dev/null || true; done
  q postgres -c "DROP ROLE IF EXISTS $app" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

restore() { # <dump> <target>; output in $work/out, returns the script's exit code
  if [ "${RESTORE:-sh}" = ps1 ]; then
    powershell -NoProfile -ExecutionPolicy Bypass -File "$(cygpath -w "$scripts/restore.ps1")" -Backup "$(cygpath -w "$1")" \
      -AdminDsn "$ADMIN_DSN" -Target "$2" >"$work/out" 2>&1
  else
    "$scripts/restore.sh" -b "$1" -a "$ADMIN_DSN" -t "$2" >"$work/out" 2>&1
  fi
}
said() { tr -d '\r\n' < "$work/out" | grep -q -- "$1"; }
backup() { rm -rf "$work/bk"; "$scripts/backup.sh" -d "$(dsn "$src")" -o "$work/bk" >"$work/out" 2>&1 || fail "backup"; dump="$(ls "$work"/bk/*.dump)"; }
# the state an old --no-owner restore leaves: objects belong to the administrator, the jobs still to the application
# (changing a table's owner also moves its policy jobs, so they are put back)
old_way() { q "$1" -v app="$admin" -f "$scripts/repair-ownership.sql" >"$work/out" 2>&1 && q "$1" -c "UPDATE _timescaledb_config.bgw_job SET owner = '$app'::regrole WHERE id >= 1000"; }
# the rights other logins and groups hold on functions, procedures and tables (0033, 0034 and earlier change some)
rights() { q "$1" -c "SELECT p.oid::regprocedure::text || ' ' || coalesce(p.proacl::text, '-') || ' ' || p.prosecdef
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('public', 'app')
     AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  UNION ALL SELECT c.oid::regclass::text || ' ' || coalesce(c.relacl::text, '-') || ' false' FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('public', 'app') ORDER BY 1"; }
# what the collector, the next upgrade and the job scheduler do, as the application login
works_as_app() { # <db>
  q "$1" -c "SET ROLE $app" -c "INSERT INTO counter_reading (time, tag_id, value, quality) VALUES (now(), 1, 2, 0)" >"$work/out" 2>&1 || fail "$1: the application login cannot save a reading"
  q "$1" -c "SET ROLE $app" -c "BEGIN; ALTER TABLE device ADD COLUMN probe int; CREATE TABLE public.probe (x int); ROLLBACK" >"$work/out" 2>&1 || fail "$1: a migration would fail"
  for j in $(q "$1" -c "SELECT job_id FROM timescaledb_information.jobs WHERE job_id >= 1000 ORDER BY 1"); do
    q "$1" -c "SET ROLE $app" -c "CALL run_job($j)" >"$work/out" 2>&1 || fail "$1: background job $j fails"
  done
  [ "$(q "$1" -c "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()")" = "$app" ] || fail "$1: the database does not belong to the application login"
}

echo "1. a source like an installed site: everything, and the background jobs, belong to the application login"
q postgres -c "CREATE ROLE $app NOLOGIN"
q postgres -c "CREATE DATABASE $src"
"$scripts/apply-migrations.sh" "$(dsn "$src")" up >"$work/out" 2>&1 || fail "migrations"
q postgres -c "GRANT ems_app_rw TO $app"
q "$src" >/dev/null <<SQL
INSERT INTO site (id, name) VALUES ('s1', 'Test site');
INSERT INTO device (id, site_id, name, template, unit_id, connection) VALUES ('m1', 's1', 'Meter', 'generic', 1, 'tcp1');
INSERT INTO tag (device_id, key, unit, is_counter) VALUES ('m1', 'e_import', 'Wh', true);
INSERT INTO counter_reading (time, tag_id, value, quality)
SELECT now() - interval '2 days' + i * interval '1 minute', 1, 100 + i, 0 FROM generate_series(0, 59) i;
UPDATE _timescaledb_config.bgw_job SET owner = '$app'::regrole WHERE id >= 1000;
SQL
q "$src" -v app="$app" -f "$scripts/repair-ownership.sql" >"$work/out" 2>&1 || fail "could not set up the source"
works_as_app "$src"

echo "2. a dump from the unchanged backup.sh restores ready to start"
backup
restore "$dump" "$dst" || fail "restore failed"
said "ready to start the services" || fail "the restore did not say it is ready"
[ "$(rights "$dst")" = "$(rights "$src")" ] || fail "rights on functions or tables differ from the source"
works_as_app "$dst"

echo "3. a copy made the old way (everything owned by the administrator) is reported, then repaired"
old_way "$dst" || fail "could not break the copy"
q "$dst" -f "$scripts/check-ownership.sql" >"$work/out"
said "^NOT OK" || fail "the check did not report the wrong owner"
q "$dst" -f "$scripts/repair-ownership.sql" >"$work/out" 2>&1 || fail "repair failed"
q "$dst" -f "$scripts/check-ownership.sql" >"$work/out"
said "^OK: " || fail "still not OK after the repair"
works_as_app "$dst"
q postgres -c "DROP DATABASE $dst"

echo "4. a restore the services cannot run on fails and says so"
old_way "$src" || fail "could not break the source"
backup
if restore "$dump" "$dst"; then fail "the restore of a wrongly owned database succeeded"; fi
said "do not start the services" || fail "no 'do not start' message"
q postgres -c "DROP DATABASE $dst"

echo "5. a server without the login is refused before anything is created"
q postgres -c "DROP DATABASE $src"
q postgres -c "DROP ROLE $app"
if restore "$dump" "$dst"; then fail "restore without the login succeeded"; fi
said "do not exist on this server: $app" || fail "the message does not name the missing login"
[ -z "$(q postgres -c "SELECT 1 FROM pg_database WHERE datname = '$dst'")" ] || fail "a database was created anyway"

echo "PASS (restore.${RESTORE:-sh})"
