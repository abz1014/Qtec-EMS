#!/usr/bin/env bash
# Usage: restore.sh -b <dump> -a <admin-dsn> -t <target-db> [-f] [-p <password-file>] [-u <app-login>] [-S] [-C]
#
# Restores a backup.sh dump into a NEW database <target-db> on the server of <admin-dsn>
# (<admin-dsn> must point at a maintenance DB such as postgres, for a PostgreSQL superuser). Steps:
#   1 verify <dump>.sha256 (skip with -C) and check that every login named in the dump exists
#   2 CREATE DATABASE (fails if it exists; -f drops it first)
#   3 CREATE EXTENSION timescaledb                   4 SELECT timescaledb_pre_restore()
#   5 pg_restore -Fc, keeping the owners (no -j: TimescaleDB restores must be single-process)
#   6 SELECT timescaledb_post_restore(), then the database is given to the owner of schema app
#   7 schema_migrations version == highest db/migrations file (skip with -S)
#   8 check-ownership.sql: "ready to start the services" or "do not start the services" (exit code 1)
# The last line names the login the copy is ready for. That login is read from the dump; -u names it yourself, which
# is needed when the services really sign in as the administrator. With -S an older backup ends with exit code 0 and
# "do not start the services: run the migrations first".
# A pg_restore that ends early is a failure: the only accepted non-zero end is exit code 1 after its closing line
# "errors ignored on restore". <target-db>: small letters, digits and _, not starting with a digit, 63 characters at
# most, never postgres or a template. After the ? of <admin-dsn> only sslmode, sslrootcert, sslcert, sslkey,
# connect_timeout and application_name may follow.
# Expected, filtered errors (the extension already exists because step 3 created it):
#   'extension "timescaledb" already exists' and the matching COMMENT ON EXTENSION. Anything else fails.
# Password: PGPASSWORD, -p <file>, or inside the DSN. PG_BIN optional (dir of pg_restore/psql).
set -euo pipefail
# PGHOSTADDR, or PGSERVICE with a hostaddr in its service file, sends psql and pg_restore to that address whatever the
# DSN says. This script runs as its own process, so the caller keeps both.
unset PGHOSTADDR PGSERVICE
start_s=$SECONDS

dump=""; admin=""; target=""; force=0; pwfile=""; skipver=0; skipsum=0; appuser=""
while getopts "b:a:t:p:u:fSC" o; do
  case "$o" in b) dump="$OPTARG";; a) admin="$OPTARG";; t) target="$OPTARG";; p) pwfile="$OPTARG";; u) appuser="$OPTARG";;
    f) force=1;; S) skipver=1;; C) skipsum=1;; *) exit 2;; esac
done
if [ -z "$dump" ] || [ -z "$admin" ] || [ -z "$target" ]; then
  echo "usage: $0 -b <dump> -a <admin-dsn> -t <target-db> [-f] [-p <password-file>] [-u <app-login>] [-S] [-C]" >&2; exit 2
fi
# PostgreSQL cuts a name off at 63 characters: the restore (with -f: the drop) would hit another database
if ! (LC_ALL=C; [[ "$target" =~ ^[a-z_][a-z0-9_]{0,62}$ ]]) || [[ "$target" =~ ^(postgres|template0|template1)$ ]]; then
  echo "'$target' may not be the target: small letters, digits and _ only, not starting with a digit, 63 characters at most, and not a system database. Nothing was restored." >&2; exit 2
fi
[ -f "$dump" ] || { echo "dump not found: $dump" >&2; exit 1; }

bin() { if [ -n "${PG_BIN:-}" ]; then echo "$PG_BIN/$1"; else echo "$1"; fi; }
if [ -n "$pwfile" ]; then
  [ -r "$pwfile" ] || { echo "password file not readable: $pwfile" >&2; exit 1; }
  PGPASSWORD="$(head -n 1 "$pwfile" | tr -d '\r\n')"; export PGPASSWORD
fi
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mask() { sed -E 's#(://[^:/@]*):[^@]*@#\1:****@#; s#([?\&]password=)[^\&]*#\1****#I'; }

# target DSN = admin DSN with the database replaced (URI form only: postgres://user@host:port/db?opts)
case "$admin" in postgres://*|postgresql://*) ;; *) echo "admin dsn must be a postgres:// URI" >&2; exit 2;; esac
if [[ "$admin" =~ ^[a-z]+://[^:/?@]*:[^@?]*/[^?]*@ ]]; then
  echo "the password in the admin address holds a /, so it cannot be read. Use -p <password-file>. Nothing was restored." >&2; exit 2
fi
# something like ?dbname=... (also %-encoded) would restore into another database than <target-db>
case "$admin" in
  *\?*) IFS='&' read -r -a extras <<< "${admin#*\?}"
    for kv in ${extras[@]+"${extras[@]}"}; do
      case "${kv%%=*}" in ''|sslmode|sslrootcert|sslcert|sslkey|connect_timeout|application_name) ;;
        *) # a password with a ? in it lands here: never repeat what could be part of it
          if [[ "${kv%%=*}" =~ [^A-Za-z0-9_%] || "${admin#*\?}" == *@* ]]; then
            echo "AdminDsn has an unknown setting after the ?. Nothing was restored." >&2; exit 2
          fi
          echo "admin dsn may not carry '${kv%%=*}' after the ?. Nothing was restored." >&2; exit 2;; esac
    done;;
esac
tdsn="$(printf '%s' "$admin" | sed -E "s#^([a-z]+://[^/]*)/[^?]*#\1/$target#")"
case "$tdsn" in *"/$target"|*"/$target?"*) ;; *) echo "could not build target dsn (admin dsn needs /dbname)" >&2; exit 2;; esac
psqla() { "$(bin psql)" -X -q -At -v ON_ERROR_STOP=1 -d "$admin" "$@"; }
psqlt() { "$(bin psql)" -X -q -At -v ON_ERROR_STOP=1 -d "$tdsn" "$@"; }
# psql quotes a piece of an address it cannot read, which can be the password: try once and keep its text back
if ! probe="$(psqla -c 'SELECT 1' 2>&1)"; then
  # libpq's own words for an address it cannot read; the letters alone are also in "security" and "during"
  # an unencoded @ or / in the password: psql then quotes a part of it as a server name or port (it reads # and ? correctly)
  if printf '%s' "$probe" | grep -qiE '(^|[^[:alnum:]_])URI([^[:alnum:]_]|$)|percent-encoded' ||
     { [[ "$admin" =~ ^[a-z]+://[^:/?@]*:(.*)@ ]] && [[ "${BASH_REMATCH[1]}" =~ [@/] ]]; }; then
    echo "the database address could not be read (check how it is written). Nothing was restored." >&2
  else printf '%s\n' "$probe" | mask >&2; fi
  exit 1
fi

if [ "$skipsum" = 0 ]; then
  [ -f "$dump.sha256" ] || { echo "missing $dump.sha256 (use -C to skip verification)" >&2; exit 1; }
  want="$(cut -d' ' -f1 "$dump.sha256" | tr 'A-F' 'a-f')"
  got="$(sha256sum "$dump" | cut -d' ' -f1)"
  [ "$want" = "$got" ] || { echo "CHECKSUM MISMATCH for $dump (expected $want, got $got)" >&2; exit 1; }
  echo "[restore] checksum ok"
fi

# The owners, and the logins that are granted rights, must exist before anything is created: read them from the dump.
errs="$(mktemp)"; dumptext="$(mktemp)"; unfinished=0
on_exit() {
  rm -f "$errs" "$dumptext"
  if [ "$unfinished" = 1 ]; then
    echo "[restore] The unfinished copy $target is still on the server. Do not use it. Delete it before you try again, in psql as the administrator: DROP DATABASE $target;" >&2
  fi
}
trap on_exit EXIT
dump_text() { "$(bin pg_restore)" "$@" -f "$dumptext" "$dump" 2>"$errs" || { cat "$errs" >&2; echo "cannot read the backup file: $dump. Nothing was restored." >&2; exit 1; }; }
name='("([^"]|"")+"|[A-Za-z0-9_$]+)'
dump_text --schema-only
needed="$(tr -d '\r' < "$dumptext" | sed -nE \
  -e "s/^(ALTER .* OWNER TO|GRANT .* TO|REVOKE .* FROM) $name( WITH GRANT OPTION)?;\$/\2/p" \
  -e "s/^ALTER DEFAULT PRIVILEGES FOR ROLE $name .*/\1/p")"
# background jobs carry their owner in the data, not in the schema
dump_text --data-only --table=bgw_job
needed="$needed
$(tr -d '\r' < "$dumptext" | awk -F'\t' '
  /^COPY [^ ]*bgw_job \(/ { l=$0; sub(/^[^(]*\(/, "", l); sub(/\).*/, "", l); n=split(l, c, ", "); col=0; for (i=1;i<=n;i++) if (c[i]=="owner") col=i; next }
  $0 == "\\." { col=0; next }
  col { print $col }')"
list="$(printf '%s\n' "$needed" | grep -vxE 'PUBLIC|' | sed -E 's/^"(.*)"$/\1/; s/""/"/g' | sort -u | sed "s/'/''/g; s/.*/('&')/" | paste -sd, -)"
if [ -n "$list" ]; then
  missing="$(printf 'SELECT n FROM (VALUES %s) v(n) WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = n) ORDER BY 1;\n' "$list" | psqla -f - | tr -d '\r' | paste -sd, -)"
  if [ -n "$missing" ]; then
    echo "these database logins do not exist on this server: $missing. Nothing was restored." >&2
    echo "On a new server create them first (the installer does), then run this restore again. See docs/ops/restore-ownership.md." >&2
    exit 1
  fi
fi

exists="$(psqla -c "SELECT 1 FROM pg_database WHERE datname = '$target'")"
if [ -n "$exists" ]; then
  [ "$force" = 1 ] || { echo "database $target already exists (use -f to drop and recreate)" >&2; exit 1; }
  echo "[restore] dropping existing $target"
  psqla -c "DROP DATABASE \"$target\" WITH (FORCE)"
fi
echo "[restore] creating $target on $(printf '%s' "$admin" | mask)"
psqla -c "CREATE DATABASE \"$target\""
unfinished=1   # until the check at the end has looked at the copy
psqlt -c "CREATE EXTENSION IF NOT EXISTS timescaledb"
psqlt -c "SELECT timescaledb_pre_restore()" >/dev/null

set +e
# the script reads pg_restore's English text, also on a server set to another language
LC_ALL= LC_MESSAGES=C LANGUAGE=C PGOPTIONS="${PGOPTIONS:+$PGOPTIONS }-c lc_messages=C" "$(bin pg_restore)" -Fc -d "$tdsn" "$dump" 2>"$errs"
rc=$?
set -e
# filter expected harmless errors; pg_restore prints "pg_restore: error: could not execute query: ERROR: ..." + context lines
bad="$(grep -vE 'extension "timescaledb" already exists|^Command was: (CREATE EXTENSION|COMMENT ON EXTENSION)|^pg_restore: (error: could not execute query: ERROR:  extension "timescaledb" already exists|warning: errors ignored on restore)|^pg_restore: (while PROCESSING TOC|from TOC entry .*(EXTENSION|COMMENT))|^[[:space:]]*$' "$errs" || true)"
if [ -n "$bad" ]; then echo "$bad" >&2; echo "pg_restore reported unexpected errors (rc=$rc)" >&2; exit 1; fi
# killed or crashed, pg_restore writes nothing: only its own closing line says it got to the end
if [ "$rc" -ne 0 ] && ! { [ "$rc" -eq 1 ] && grep -q 'errors ignored on restore' "$errs"; }; then
  echo "pg_restore ended early (rc=$rc): the database is only half restored" >&2; exit 1
fi
if [ "$rc" -ne 0 ]; then echo "[restore] pg_restore rc=$rc, only expected extension errors seen"; fi

psqlt -c "SELECT timescaledb_post_restore()" >/dev/null
echo "[restore] data restored into $target"

# The database itself is not part of the dump: give it to the owner of schema app (the application login).
psqlt <<'SQL'
DO $$ DECLARE q text; BEGIN SELECT format('ALTER DATABASE %I OWNER TO %I', current_database(), pg_get_userbyid(nspowner)) INTO q FROM pg_namespace WHERE nspname = 'app'; IF q IS NOT NULL THEN EXECUTE q; END IF; END $$;
SQL

want="$(for f in "$here"/../migrations/*.up.sql; do b="$(basename "$f")"; echo $((10#${b%%_*})); done | sort -n | tail -n 1)"
got="$(psqlt -c "SELECT version::text || '/' || dirty::text FROM schema_migrations" | tr -d '\r')"
version="${got%/*}"
half="a database update (migration) stopped half way at version $version, call the developer"
misfit=""
if [ "$got" = "$want/false" ]; then echo "[restore] schema_migrations version $want ok"
elif [ "$skipver" = 0 ]; then
  if [ "${got#*/}" = true ]; then echo "$half" >&2; exit 1; fi
  echo "schema_migrations: the database is at version $version, the software needs version $want" >&2; exit 1
elif [ "${got#*/}" = true ]; then misfit="$half"
elif [ "$version" -gt "$want" ]; then misfit="this database is newer than the software (version $version, software $want)"
else misfit="run the migrations first (version $version, software $want)"
fi
echo "done in $((SECONDS - start_s)) s (restore time, for the RTO figure in docs/backup-restore.md)"

named=()
[ -z "$appuser" ] || named+=(-v "app=$appuser")
[ "${EMS_TEST_ALLOW_NOLOGIN:-}" != 1 ] || named+=(-v allow_nologin=1)   # the test of this script only
if report="$(psqlt ${named[@]+"${named[@]}"} -f "$here/check-ownership.sql" | tr -d '\r')"; then unfinished=0
else report="NOT OK: the ownership check could not run"; fi
printf '%s\n' "$report" | sed 's/^/[restore] /'
case "$report" in
  OK:*)
    if [ -n "$misfit" ]; then
      echo "[restore] RESULT: do not start the services on $target: $misfit." >&2
      # an older backup was asked for on purpose (-S): the restore itself succeeded
      if [ "$version" -gt "$want" ] || [ "${got#*/}" = true ]; then exit 1; fi
    else
      login="${report%%$'\n'*}"; login="${login##*application login }"
      echo "[restore] RESULT: ready to start the services that sign in as $login (database $target)."
    fi ;;
  *) echo "[restore] RESULT: do not start the services on $target (reasons above). See docs/ops/restore-ownership.md." >&2; exit 1 ;;
esac
