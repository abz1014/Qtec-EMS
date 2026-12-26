#!/usr/bin/env bash
# Proves that a restored EMS database still belongs to the application login, so the services can run on it.
#   ADMIN_DSN=postgres://postgres@localhost:5432/postgres PGPASSWORD=... db/tests/test-restore-ownership.sh
# ADMIN_DSN: a PostgreSQL superuser on a TEST server with TimescaleDB. PG_BIN as in restore.sh.
# RESTORE=ps1 tests restore.ps1 (Windows PowerShell) instead of restore.sh.
# Creates its own databases and one role that cannot log in (names start with e2t_), and drops them at the end.
# A login of a real site is never used: the test role stands in for "ems" through SET ROLE. It cannot sign in, which
# the check refuses; EMS_TEST_ALLOW_NOLOGIN=1 (and -v allow_nologin=1) lets the test pass that one point.
set -euo pipefail
: "${ADMIN_DSN:?set ADMIN_DSN to a superuser on a test server}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
scripts="$here/../scripts"
bin() { if [ -n "${PG_BIN:-}" ]; then echo "$PG_BIN/$1"; else echo "$1"; fi; }
dsn() { printf '%s' "$ADMIN_DSN" | sed -E "s#^([a-z]+://[^/]*)/[^?]*#\1/$1#"; }
q() { local db="$1"; shift; "$(bin psql)" -X -w -q -At -v ON_ERROR_STOP=1 -d "$(dsn "$db")" "$@" | tr -d '\r'; }
fail() { echo "FAIL: $1" >&2; [ -f "$work/out" ] && cat "$work/out" >&2; exit 1; }

export EMS_TEST_ALLOW_NOLOGIN=1
id="$$_$RANDOM"
app="e2t_app_$id"; src="e2t_src_$id"; dst="e2t_dst_$id"; bare="e2t_bare_$id"
work="$(mktemp -d)"
admin="$(q postgres -c 'SELECT current_user')"
cleanup() {
  for d in "$bare" "$dst" "$src"; do q postgres -c "DROP DATABASE IF EXISTS $d" 2>/dev/null || true; done
  q postgres -c "DROP ROLE IF EXISTS $app" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

restore() { # <dump> <target> [force] [skipver] [admin-dsn]; output in $work/out, returns the script's exit code
  local a="${5:-$ADMIN_DSN}" sh_opts=() ps_opts=()
  [ -z "${3:-}" ] || { sh_opts+=(-f); ps_opts+=(-Force); }
  [ -z "${4:-}" ] || { sh_opts+=(-S); ps_opts+=(-SkipVersionCheck); }
  [ -z "${APPUSER:-}" ] || { sh_opts+=(-u "$APPUSER"); ps_opts+=(-AppUser "$APPUSER"); }
  if [ "${RESTORE:-sh}" = ps1 ]; then
    powershell -NoProfile -ExecutionPolicy Bypass -File "$(cygpath -w "$scripts/restore.ps1")" -Backup "$(cygpath -w "$1")" \
      -AdminDsn "$a" -Target "$2" ${ps_opts[@]+"${ps_opts[@]}"} >"$work/out" 2>&1
  else
    "$scripts/restore.sh" -b "$1" -a "$a" -t "$2" ${sh_opts[@]+"${sh_opts[@]}"} >"$work/out" 2>&1
  fi
}
said() { tr -d '\r\n' < "$work/out" | grep -q -- "$1"; }
backup() { rm -rf "$work/bk"; "$scripts/backup.sh" -d "$(dsn "$src")" -o "$work/bk" >"$work/out" 2>&1 || fail "backup"; dump="$(ls "$work"/bk/*.dump)"; }
count() { q postgres -c "SELECT count(*) FROM pg_database WHERE datname = '$1'"; }
# A pg_restore that stops early: it restores tables and rows but no keys or triggers, then ends the way FAKE says.
# Reading the dump (the first option is not -Fc) goes to the real program.
fake_pg_restore() {
  local real; real="$(command -v "$(bin pg_restore)")"
  mkdir -p "$work/fake" "$work/fakecmd"
  printf '#!/usr/bin/env bash\nexec "%s" "$@"\n' "$(command -v "$(bin psql)")" > "$work/fake/psql"; chmod +x "$work/fake/psql"
  cat > "$work/fake/pg_restore" <<EOF
#!/usr/bin/env bash
[ "\$1" = -Fc ] || exec "$real" "\$@"
if [ "\$FAKE" = complete-with-errors ]; then
  "$real" "\$@"; line="Warnung: Fehler beim Wiederherstellen ignoriert: 1"
  if [ "\$LC_MESSAGES" = C ] && [[ "\$PGOPTIONS" == *lc_messages=C* ]]; then line="warning: errors ignored on restore: 1"; fi
  echo "pg_restore: \$line" >&2; exit 1
fi
"$real" --section=pre-data --section=data "\$@"
[ "\$FAKE" != killed ] || kill -9 \$\$
exit "\$FAKE"
EOF
  chmod +x "$work/fake/pg_restore"
  if [ "${RESTORE:-sh}" = ps1 ]; then
    real="$(cygpath -w "$real")"
    printf '%s\r\n' '@echo off' 'if "%~1"=="-Fc" goto restore' "\"$real\" %*" 'exit /b %errorlevel%' ':restore' \
      'if not "%FAKE%"=="complete-with-errors" goto half' "\"$real\" %*" 'if not "%LC_MESSAGES%"=="C" goto other' 'if "%PGOPTIONS:lc_messages=C=%"=="%PGOPTIONS%" goto other' \
      '1>&2 echo pg_restore: warning: errors ignored on restore: 1' 'exit /b 1' ':other' '1>&2 echo pg_restore: Warnung: Fehler ignoriert: 1' 'exit /b 1' \
      ':half' "\"$real\" --section=pre-data --section=data %*" 'if "%FAKE%"=="killed" exit /b -1' 'exit /b %FAKE%' > "$work/fakecmd/pg_restore.cmd"
  fi
}
restore_with_fake() { # <how it ends> <dump> <target>
  if [ "${RESTORE:-sh}" = ps1 ]; then FAKE="$1" PATH="$work/fakecmd:$PATH" restore "$2" "$3"
  else FAKE="$1" PG_BIN="$work/fake" restore "$2" "$3"; fi
}
# the state an old --no-owner restore leaves: objects belong to the administrator, the jobs still to the application
# (changing a table's owner also moves its policy jobs, so they are put back)
old_way() { q "$1" -v app="$admin" -f "$scripts/repair-ownership.sql" >"$work/out" 2>&1 && q "$1" -c "UPDATE _timescaledb_config.bgw_job SET owner = '$app'::regrole WHERE id >= 1000"; }
# the rights other logins and groups hold on functions, procedures and tables (0033, 0034 and earlier change some)
rights() { q "$1" -c "SELECT p.oid::regprocedure::text || ' ' || coalesce(p.proacl::text, '-') || ' ' || p.prosecdef
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('public', 'app')
     AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  UNION ALL SELECT c.oid::regclass::text || ' ' || coalesce(c.relacl::text, '-') || ' false' FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('public', 'app')
  UNION ALL SELECT a.attrelid::regclass::text || '.' || a.attname || ' ' || a.attacl::text || ' false' FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname IN ('public', 'app') AND a.attacl IS NOT NULL ORDER BY 1"; }
# the rights check-ownership.sql expects, and the rights the migrations really give to ems_app_rw
listed_sql="$(tr -d '\r' < "$scripts/check-ownership.sql" | sed -n '/^rights (since/,/^held (/p' | sed '$d' | sed '$s/,$//')
SELECT privilege || ' ' || regexp_replace(object, '^(sequence|function|column):', '') FROM expected_rights ORDER BY 1"
granted_sql="WITH g AS (SELECT oid FROM pg_roles WHERE rolname = 'ems_app_rw'), x (line) AS (
  SELECT a.privilege_type || ' ' || n.nspname || '.' || c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL aclexplode(c.relacl) a JOIN g ON a.grantee = g.oid WHERE n.nspname IN ('public', 'app')
  UNION SELECT a.privilege_type || ' ' || n.nspname || '.' || c.relname || '.' || t.attname FROM pg_attribute t
    JOIN pg_class c ON c.oid = t.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL aclexplode(t.attacl) a JOIN g ON a.grantee = g.oid WHERE n.nspname IN ('public', 'app')
  UNION SELECT a.privilege_type || ' ' || n.nspname || '.' || p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    CROSS JOIN LATERAL aclexplode(p.proacl) a JOIN g ON a.grantee = g.oid WHERE n.nspname IN ('public', 'app')
  UNION SELECT a.privilege_type || ' schema:' || n.nspname FROM pg_namespace n
    CROSS JOIN LATERAL aclexplode(n.nspacl) a JOIN g ON a.grantee = g.oid WHERE n.nspname IN ('public', 'app'))
SELECT line FROM x ORDER BY 1"
# the database rules as the restore drill compares them: its own query, so a migration with a rule that a restore
# writes down differently fails here and not at a site
drill_sql="$(tr -d '\r' < "$here/../../tools/rehearsal/restore-drill.ps1" | sed -n '/function Get-Rules/,/^"@$/p' | sed '1,/@"$/d; /^"@$/d; s/\$Scope/all/')"
rules() { q "$1" -c 'SET search_path = pg_catalog' -c "$drill_sql"; }
check() { q "$1" -v allow_nologin=1 -f "$scripts/check-ownership.sql" >"$work/out"; }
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
said "ready to start the services that sign in as $app" || fail "the restore did not say for which login it is ready"
said "TEST SWITCH: NOLOGIN is allowed" || fail "the test switch is on without a word"
[ "$(rights "$dst")" = "$(rights "$src")" ] || fail "rights on functions or tables differ from the source"
diff <(rules "$src") <(rules "$dst") >"$work/out" || fail "the restore drill would call the database rules of this copy different"
grep -q meter_replacement_text_chk <(rules "$dst") || fail "the database rules of the restore drill were not read"
works_as_app "$dst"
# A copy whose group rights are gone (pg_restore --no-privileges, then the repair): the login owns everything, so the
# services can run. That is a note, not a reason to stop.
restore "$dump" "$bare" || fail "restore failed"
q "$bare" -c "REVOKE ALL ON ALL TABLES IN SCHEMA public, app FROM ems_app_rw" \
  -c "REVOKE ALL ON ALL SEQUENCES IN SCHEMA public, app FROM ems_app_rw" \
  -c "REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public, app FROM ems_app_rw" -c "REVOKE USAGE ON SCHEMA app FROM ems_app_rw"
"$scripts/backup.sh" -d "$(dsn "$bare")" -o "$work/bk3" >"$work/out" 2>&1 || fail "backup of the copy without rights"
q postgres -c "DROP DATABASE $bare"
restore "$(ls "$work"/bk3/*.dump)" "$bare" || fail "a restore without the group's rights was refused"
said "ready to start the services that sign in as $app" || fail "a restore without the group's rights is not ready"
said "note: rights of ems_app_rw are missing" || fail "the missing group rights are not said"
works_as_app "$bare"
q postgres -c "DROP DATABASE $bare"
# migration 0036: the application may change two columns of a saved replacement and nothing else
[ "$(q "$dst" -c "SELECT has_column_privilege('ems_app_rw', 'app.meter_replacement', 'undone_at', 'UPDATE')
    AND has_column_privilege('ems_app_rw', 'app.meter_replacement', 'undone_by', 'UPDATE')
    AND NOT has_column_privilege('ems_app_rw', 'app.meter_replacement', 'note', 'UPDATE')")" = t ] ||
  fail "the column rights of app.meter_replacement did not survive the restore"
diff <(q "$dst" -c "WITH $listed_sql") <(q "$dst" -c "$granted_sql") >"$work/out" ||
  fail "the rights listed in check-ownership.sql are not the rights the migrations give"
check "$dst"; said "^OK: " || fail "the good copy is not OK"
q "$dst" -c "ALTER TABLE counter_reading DISABLE TRIGGER ems_note_shift_late"
check "$dst"; said "^NOT OK" && said "switched off: ems_note_shift_late" || fail "a trigger that is switched off is not reported"
q "$dst" -c "ALTER TABLE counter_reading ENABLE REPLICA TRIGGER ems_note_shift_late"
check "$dst"; said "switched off: ems_note_shift_late" || fail "a trigger that fires only on a replica is not reported"
q "$dst" -c "ALTER TABLE counter_reading ENABLE TRIGGER ems_note_shift_late"
for right in "UPDATE (undone_at) ON app.meter_replacement|UPDATE on app.meter_replacement.undone_at" \
             "INSERT ON app.alarm|INSERT on app.alarm" "SELECT ON public.energy_1d|SELECT on public.energy_1d" \
             "USAGE ON SEQUENCE app.audit_event_id_seq|USAGE on app.audit_event_id_seq" "USAGE ON SCHEMA app|USAGE on schema:app" \
             "EXECUTE ON FUNCTION app.device_retirement_set(text, timestamptz, text)|EXECUTE on app.device_retirement_set"; do
  q "$dst" -c "REVOKE ${right%|*} FROM ems_app_rw"
  check "$dst"; said "^OK: " && said "note: rights of ems_app_rw are missing (1): ${right#*|}" || fail "a missing right is not noted: ${right%|*}"
  q "$dst" -c "GRANT ${right%|*} TO ems_app_rw"
done
check "$dst"; said "^OK: " || fail "not OK after the triggers and rights were put back"
# a note next to a reason to stop must not say that the services can start
q "$dst" -c "ALTER TABLE counter_reading DISABLE TRIGGER ems_note_shift_late" -c "REVOKE INSERT ON app.alarm FROM ems_app_rw"
check "$dst"
said "^NOT OK" && said "switched off: ems_note_shift_late" && said "note: rights of ems_app_rw are missing (1)" || fail "switched-off trigger with a missing group right"
said "this alone does not stop the start" || fail "the note does not say that it is not the reason to stop"
if said "services can start"; then fail "the note says the services can start although the check is NOT OK"; fi
q "$dst" -c "ALTER TABLE counter_reading ENABLE TRIGGER ems_note_shift_late" -c "GRANT INSERT ON app.alarm TO ems_app_rw"
# the login does not have the right either: a reason to stop
q "$dst" -c "REVOKE INSERT ON app.alarm FROM ems_app_rw, $app"
check "$dst"; said "^NOT OK" && said "does not have them itself (1): INSERT on app.alarm" || fail "a right the login lacks does not stop"
# a server without the group: the script is run with another group name, the real group is not touched
sed "s/'ems_app_rw'/'e2t_nogroup_$id'/g" "$scripts/check-ownership.sql" >"$work/nogroup.sql"
q "$dst" -v allow_nologin=1 -f "$work/nogroup.sql" >"$work/out"
said "^NOT OK" && said "the group ems_app_rw does not exist" || fail "no group and a right the login lacks: not stopped"
q "$dst" -c "GRANT INSERT ON app.alarm TO ems_app_rw, $app"
q "$dst" -v allow_nologin=1 -f "$work/nogroup.sql" >"$work/out"
said "^OK: " && said "note: the group ems_app_rw does not exist" || fail "a missing group is not only a note"
q "$dst" -c "DROP TABLE app.kpi_denominator"
check "$dst"
said "^NOT OK" && said "missing from the database, so this copy is not complete: table app.kpi_denominator" || fail "a missing table is not named as one"
if said "rights of ems_app_rw are missing"; then fail "a missing table is reported as missing rights"; fi
q "$dst" -f "$scripts/check-ownership.sql" >"$work/out"
said "^NOT OK" || fail "a login that may not sign in is accepted"
said "may not sign in" || fail "no message about the login that may not sign in"
if said "TEST SWITCH"; then fail "the test switch is named although it is off"; fi
q "$dst" -c "DROP TRIGGER ems_note_shift_late ON counter_reading"
check "$dst"; said "^NOT OK" && said "ems_note_shift_late" || fail "a missing trigger is not reported"
q "$dst" -c "DROP TRIGGER meter_replacement_check ON app.meter_replacement"
check "$dst"; said "meter_replacement_check" || fail "the missing trigger of meter replacements is not reported"
q "$dst" -c "ALTER TABLE counter_reading DROP CONSTRAINT counter_reading_pkey"
check "$dst"; said "primary key" || fail "a missing primary key is not reported"
q "$dst" -c "UPDATE schema_migrations SET dirty = true"
check "$dst"; said "stopped half way" || fail "a half-done migration is not reported by the check"
q postgres -c "DROP DATABASE $dst"

echo "2a. PGHOSTADDR and PGSERVICE do not send the calls to another server"
# 192.0.2.1 is an address for documentation: nothing answers there
printf '[e2t_elsewhere]\nhostaddr=192.0.2.1\n' > "$work/pg_service.conf"
for var in PGHOSTADDR=192.0.2.1 PGSERVICE=e2t_elsewhere; do
  rm -rf "$work/bk2"
  env "$var" PGSERVICEFILE="$work/pg_service.conf" PGCONNECT_TIMEOUT=5 "$scripts/backup.sh" -d "$(dsn "$src")" -o "$work/bk2" >"$work/out" 2>&1 ||
    fail "backup.sh with ${var%=*} set"
  export "${var?}" PGSERVICEFILE="$work/pg_service.conf" PGCONNECT_TIMEOUT=5
  rc=0; restore "$dump" "$dst" || rc=$?
  unset "${var%=*}" PGSERVICEFILE PGCONNECT_TIMEOUT
  [ "$rc" = 0 ] || fail "restore with ${var%=*} set"
  said "ready to start the services" || fail "restore with ${var%=*} set is not ready"
  q postgres -c "DROP DATABASE $dst"
done

env PGHOSTADDR=192.0.2.1 PGCONNECT_TIMEOUT=5 "$scripts/apply-migrations.sh" "$(dsn "$src")" up >"$work/out" 2>&1 ||
  fail "apply-migrations.sh with PGHOSTADDR set"
env PGSERVICE=e2t_elsewhere PGSERVICEFILE="$work/pg_service.conf" PGCONNECT_TIMEOUT=5 "$scripts/apply-migrations.sh" "$(dsn "$src")" up >"$work/out" 2>&1 ||
  fail "apply-migrations.sh with PGSERVICE set"

echo "2b. a restore that stops half way is never ready"
fake_pg_restore
for how in 1 137 killed; do
  if restore_with_fake "$how" "$dump" "$dst"; then fail "a half restore (pg_restore ends: $how) succeeded"; fi
  said "ready to start the services" && fail "a half restore (pg_restore ends: $how) is called ready"
  said "ended early" || fail "no message about the early end ($how)"
  said "DROP DATABASE $dst" || fail "no word on how to delete the half copy ($how)"
  check "$dst"; said "^NOT OK" || fail "the check says OK on a half restore ($how)"
  said "only half restored" || fail "the check does not say the copy is half restored ($how)"
  if q "$dst" -v app="$app" -f "$scripts/repair-ownership.sql" >"$work/out" 2>&1; then fail "the repair ran on a half restore ($how)"; fi
  said "only half restored" || fail "the repair does not say why it refused ($how)"
  check "$dst"; said "^NOT OK" || fail "the check says OK after repair was tried on a half restore ($how)"
  q postgres -c "DROP DATABASE $dst"
done
restore_with_fake complete-with-errors "$dump" "$dst" || fail "a complete restore with ignored errors was refused"
said "ready to start the services" || fail "a complete restore with ignored errors is not ready"
q postgres -c "DROP DATABASE $dst"

echo "2c. names and addresses that would hit another database are refused"
rows="$(q "$src" -c "SELECT count(*) FROM counter_reading")"
for bad in "Bad_$dst" "1$dst" "e2t_$(printf 'a%.0s' $(seq 60))" postgres template1; do
  if restore "$dump" "$bad"; then fail "target $bad was accepted"; fi
  said "may not be the target" || fail "target $bad: not refused for its name"
done
sep='?'; case "$ADMIN_DSN" in *'?'*) sep='&';; esac
for extra in "dbname=$src" "db%6Eame=$src" "host=example.invalid"; do
  if restore "$dump" "$dst" "" "" "$ADMIN_DSN$sep$extra"; then fail "admin address with $extra was accepted"; fi
  said "may not carry" || fail "admin address with $extra: not refused for it"
done
# a password with a ? in it must not come back on the screen
scheme="${ADMIN_DSN%%://*}"; rest="${ADMIN_DSN#*://}"; rest="${rest#*@}"
for secret in 'ab?FAKEsecret' 'ab?x&FAKEsecret' 'ab?x=1&FAKEsecret'; do
  if restore "$dump" "$dst" "" "" "$scheme://postgres:$secret@$rest"; then fail "a password with a ? was accepted"; fi
  said "unknown setting after the ?" || fail "a password with a ?: no plain message"
  if said FAKEsecret; then fail "part of a password was printed"; fi
done
for secret in 'FAKEsecret' 'FAKE/secret'; do
  if restore "$dump" "$dst" "" "" "$scheme://postgres:$secret@127.0.0.1:1/postgres"; then fail "a server that is not there was accepted"; fi
  if said FAKE; then fail "a password was printed"; fi
done
# an @ written as it is in a password (made-up words): psql takes what follows it for the server's name and quotes it
if restore "$dump" "$dst" "" "" "$scheme://postgres:apple@plum@127.0.0.1:1/postgres"; then fail "an address with a bare @ was accepted"; fi
if said plum; then fail "restore: part of a password was printed"; fi
said "database address could not be read" || fail "restore: no general message for a bare @"
if "$scripts/backup.sh" -d "$scheme://postgres:apple@plum@127.0.0.1:1/postgres" -o "$work/bk4" >"$work/out" 2>&1; then fail "backup.sh took an address with a bare @"; fi
if said plum; then fail "backup: part of a password was printed"; fi
said "database address could not be read" || fail "backup: no general message for a bare @"
# psql reads # and ? in a password correctly: the real reason must show (restore refuses a ? before psql is called)
for secret in 'kiwi#melon' 'kiwi?melon'; do
  if "$scripts/backup.sh" -d "$scheme://postgres:$secret@127.0.0.1:1/postgres" -o "$work/bk4" >"$work/out" 2>&1; then fail "backup.sh reached a server that is not there"; fi
  if said kiwi || said melon; then fail "backup: part of a password with # or ? was printed"; fi
  said "onnection refused" || fail "backup: the real reason is hidden for a password with # or ?"
  if restore "$dump" "$dst" "" "" "$scheme://postgres:$secret@127.0.0.1:1/postgres"; then fail "restore reached a server that is not there"; fi
  if said kiwi || said melon; then fail "restore: part of a password with # or ? was printed"; fi
  case "$secret" in
    *'#'*) said "onnection refused" || fail "restore: the real reason is hidden for a password with #" ;;
    *) said "unknown setting after the ?" || fail "restore: a password with a ? is not refused" ;;
  esac
done
if "$scripts/backup.sh" -d "$scheme://postgres:FAKE%zz@127.0.0.1:1/postgres" -o "$work/bk4" >"$work/out" 2>&1; then fail "backup.sh took a badly written address"; fi
if said FAKE; then fail "backup: a password with a badly written % was printed"; fi
if "$scripts/backup.sh" -d "$scheme://postgres:FAKEsecret@127.0.0.1:1/postgres" -o "$work/bk4" >"$work/out" 2>&1; then fail "backup.sh reached a server that is not there"; fi
said "onnection" || fail "backup: the real reason is not shown"
if restore "$dump" "$dst" "" "" "$scheme://postgres:FAKEsecret@127.0.0.1:1/postgres"; then fail "a server that is not there was accepted"; fi
said "onnection" || fail "the real reason is not shown"
if restore "$dump" "$dst" "" "" "$scheme://postgres:FAKE%zz@127.0.0.1:1/postgres"; then fail "a badly written address was accepted"; fi
if said FAKE; then fail "a password with a badly written % was printed"; fi
said "database address could not be read" || fail "no general message for a badly written address"
# "security" and "during" hold the letters URI: the reason must still be shown (a stand-in psql says it)
if [ "${RESTORE:-sh}" = sh ]; then
  mkdir -p "$work/fakepsql"
  printf '#!/usr/bin/env bash\necho "psql: error: security check failed during sign-in" >&2\nexit 2\n' > "$work/fakepsql/psql"
  chmod +x "$work/fakepsql/psql"
  if PG_BIN="$work/fakepsql" restore "$dump" "$dst"; then fail "a failing psql was accepted"; fi
  said "security check failed during sign-in" || fail "the real reason is hidden because it holds the letters URI"
fi
[ "$(count "$dst")" = 0 ] || fail "a database was created by a refused restore"
[ "$(q "$src" -c "SELECT count(*) FROM counter_reading")" = "$rows" ] || fail "a refused restore wrote into the source"

echo "2d. -SkipVersionCheck still says when the database and the software do not fit"
latest="$(q "$src" -c "SELECT version FROM schema_migrations")"
for v in "$((latest - 1))" 999; do
  q "$src" -c "UPDATE schema_migrations SET version = $v"
  backup
  rc=0; restore "$dump" "$dst" "" skipver || rc=$?
  # an older backup was asked for on purpose: the restore itself succeeded; a newer one is a failure
  if [ "$v" = 999 ]; then [ "$rc" != 0 ] || fail "version $v: the restore succeeded"
  else [ "$rc" = 0 ] || fail "version $v: restoring an older backup on purpose failed"; fi
  said "ready to start the services" && fail "version $v is called ready"
  if said "$v/false"; then fail "version $v: the message shows /false"; fi
  if [ "$v" = 999 ]; then said "newer than the software" || fail "version $v: no 'newer' message"
  else said "run the migrations first" || fail "version $v: no 'migrations first' message"; fi
  q postgres -c "DROP DATABASE $dst"
done
q "$src" -c "UPDATE schema_migrations SET version = $latest, dirty = true"
backup
for skip in "" skipver; do
  if restore "$dump" "$dst" "" "$skip"; then fail "half-done migration ($skip): the restore succeeded"; fi
  said "stopped half way" || fail "half-done migration ($skip): no plain message"
  if said "$latest/true"; then fail "half-done migration ($skip): the message shows /true"; fi
  q postgres -c "DROP DATABASE $dst"
done
q "$src" -c "UPDATE schema_migrations SET dirty = false"
backup
restore "$dump" "$dst" "" skipver || fail "same version with -SkipVersionCheck failed"
said "ready to start the services" || fail "same version with -SkipVersionCheck is not ready"

echo "3. a copy made the old way (everything owned by the administrator) is reported, then repaired"
old_way "$dst" || fail "could not break the copy"
check "$dst"
said "^NOT OK" || fail "the check did not report the wrong owner"
q "$dst" -f "$scripts/repair-ownership.sql" >"$work/out" 2>&1 || fail "repair failed"
check "$dst"
said "^OK: " || fail "still not OK after the repair"
works_as_app "$dst"
q postgres -c "DROP DATABASE $dst"

echo "4. a restore the services cannot run on fails and says so"
old_way "$src" || fail "could not break the source"
backup
if restore "$dump" "$dst"; then fail "the restore of a wrongly owned database succeeded"; fi
said "do not start the services" || fail "no 'do not start' message"
q postgres -c "DROP DATABASE $dst"

echo "4b. a database that belongs to the administrator is ready only when that login is named"
q postgres -c "DROP DATABASE IF EXISTS $dst"
q "$src" -v app="$admin" -f "$scripts/repair-ownership.sql" >"$work/out" 2>&1 || fail "could not give the source to the administrator"
q "$src" -c "UPDATE _timescaledb_config.bgw_job SET owner = '$admin'::regrole WHERE id >= 1000"
backup
if restore "$dump" "$dst"; then fail "a database of the administrator is called ready"; fi
said "belongs to the administrator" || fail "no message that it belongs to the administrator"
q postgres -c "DROP DATABASE $dst"
APPUSER="$admin" restore "$dump" "$dst" || fail "naming the administrator did not work"
said "ready to start the services that sign in as $admin" || fail "not ready for the named login"
q postgres -c "DROP DATABASE $dst"
q "$src" -v app="$app" -f "$scripts/repair-ownership.sql" >"$work/out" 2>&1 || fail "could not give the source back"
q "$src" -c "UPDATE _timescaledb_config.bgw_job SET owner = '$app'::regrole WHERE id >= 1000"
old_way "$src" || fail "could not break the source again"
backup

echo "5. a server without the login is refused before anything is created"
q postgres -c "DROP DATABASE $src"
q postgres -c "DROP ROLE $app"
if restore "$dump" "$dst"; then fail "restore without the login succeeded"; fi
said "do not exist on this server: $app" || fail "the message does not name the missing login"
[ -z "$(q postgres -c "SELECT 1 FROM pg_database WHERE datname = '$dst'")" ] || fail "a database was created anyway"

echo "PASS (restore.${RESTORE:-sh})"
