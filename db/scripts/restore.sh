#!/usr/bin/env bash
# Usage: restore.sh -b <dump> -a <admin-dsn> -t <target-db> [-f] [-p <password-file>] [-S] [-C]
#
# Restores a backup.sh dump into a NEW database <target-db> on the server of <admin-dsn>
# (<admin-dsn> must point at a maintenance DB such as postgres and a role allowed to CREATE DATABASE
# and CREATE EXTENSION timescaledb). Steps:
#   1 verify <dump>.sha256 (skip with -C)           2 CREATE DATABASE (fails if it exists; -f drops it first)
#   3 CREATE EXTENSION timescaledb                   4 SELECT timescaledb_pre_restore()
#   5 pg_restore -Fc --no-owner (no -j: TimescaleDB restores must be single-process)
#   6 SELECT timescaledb_post_restore()              7 schema_migrations version == highest db/migrations file (skip with -S)
# Expected, filtered errors (the extension already exists because step 3 created it):
#   'extension "timescaledb" already exists' and the matching COMMENT ON EXTENSION. Anything else fails.
# Password: PGPASSWORD, -p <file>, or inside the DSN. PG_BIN optional (dir of pg_restore/psql).
set -euo pipefail
start_s=$SECONDS

dump=""; admin=""; target=""; force=0; pwfile=""; skipver=0; skipsum=0
while getopts "b:a:t:p:fSC" o; do
  case "$o" in b) dump="$OPTARG";; a) admin="$OPTARG";; t) target="$OPTARG";; p) pwfile="$OPTARG";;
    f) force=1;; S) skipver=1;; C) skipsum=1;; *) exit 2;; esac
done
if [ -z "$dump" ] || [ -z "$admin" ] || [ -z "$target" ]; then
  echo "usage: $0 -b <dump> -a <admin-dsn> -t <target-db> [-f] [-p <password-file>] [-S] [-C]" >&2; exit 2
fi
case "$target" in *[!A-Za-z0-9_]*|'') echo "target db name must match [A-Za-z0-9_]+" >&2; exit 2;; esac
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
tdsn="$(printf '%s' "$admin" | sed -E "s#^([a-z]+://[^/]*)/[^?]*#\1/$target#")"
case "$tdsn" in *"/$target"|*"/$target?"*) ;; *) echo "could not build target dsn (admin dsn needs /dbname)" >&2; exit 2;; esac
psqla() { "$(bin psql)" -X -q -At -v ON_ERROR_STOP=1 -d "$admin" "$@"; }
psqlt() { "$(bin psql)" -X -q -At -v ON_ERROR_STOP=1 -d "$tdsn" "$@"; }

if [ "$skipsum" = 0 ]; then
  [ -f "$dump.sha256" ] || { echo "missing $dump.sha256 (use -C to skip verification)" >&2; exit 1; }
  want="$(cut -d' ' -f1 "$dump.sha256" | tr 'A-F' 'a-f')"
  got="$(sha256sum "$dump" | cut -d' ' -f1)"
  [ "$want" = "$got" ] || { echo "CHECKSUM MISMATCH for $dump (expected $want, got $got)" >&2; exit 1; }
  echo "[restore] checksum ok"
fi

exists="$(psqla -c "SELECT 1 FROM pg_database WHERE datname = '$target'")"
if [ -n "$exists" ]; then
  [ "$force" = 1 ] || { echo "database $target already exists (use -f to drop and recreate)" >&2; exit 1; }
  echo "[restore] dropping existing $target"
  psqla -c "DROP DATABASE \"$target\" WITH (FORCE)"
fi
echo "[restore] creating $target on $(printf '%s' "$admin" | mask)"
psqla -c "CREATE DATABASE \"$target\""
psqlt -c "CREATE EXTENSION IF NOT EXISTS timescaledb"
psqlt -c "SELECT timescaledb_pre_restore()" >/dev/null

errs="$(mktemp)"; trap 'rm -f "$errs"' EXIT
set +e
"$(bin pg_restore)" -Fc --no-owner -d "$tdsn" "$dump" 2>"$errs"
rc=$?
set -e
# filter expected harmless errors; pg_restore prints "pg_restore: error: could not execute query: ERROR: ..." + context lines
bad="$(grep -vE 'extension "timescaledb" already exists|^Command was: (CREATE EXTENSION|COMMENT ON EXTENSION)|^pg_restore: (error: could not execute query: ERROR:  extension "timescaledb" already exists|warning: errors ignored on restore)|^pg_restore: (while PROCESSING TOC|from TOC entry .*(EXTENSION|COMMENT))|^[[:space:]]*$' "$errs" || true)"
if [ -n "$bad" ]; then echo "$bad" >&2; echo "pg_restore reported unexpected errors (rc=$rc)" >&2; exit 1; fi
if [ "$rc" -ne 0 ]; then echo "[restore] pg_restore rc=$rc, only expected extension errors seen"; fi

psqlt -c "SELECT timescaledb_post_restore()" >/dev/null
echo "[restore] data restored into $target"

if [ "$skipver" = 0 ]; then
  want="$(for f in "$here"/../migrations/*.up.sql; do b="$(basename "$f")"; echo $((10#${b%%_*})); done | sort -n | tail -n 1)"
  got="$(psqlt -c "SELECT version::text || '/' || dirty::text FROM schema_migrations")"
  [ "$got" = "$want/false" ] || { echo "schema_migrations is '$got', expected '$want/false'" >&2; exit 1; }
  echo "[restore] schema_migrations version $want ok"
fi
echo "done in $((SECONDS - start_s)) s (restore time, for the RTO figure in docs/backup-restore.md)"
