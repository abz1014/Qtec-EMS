#!/usr/bin/env bash
# Usage: apply-migrations.sh <dsn> up|down [steps]
#
# Versioned applier, compatible with golang-migrate's state table
# (schema_migrations(version bigint PRIMARY KEY, dirty boolean NOT NULL), one row).
#   up   [N]  apply pending db/migrations/NNNN_*.up.sql (version > current), ascending;
#             at most N if given (default all).
#   down [N]  apply NNNN_*.down.sql for versions <= current, descending, N steps (default all).
# Each file and its schema_migrations update run in ONE psql --single-transaction.
# A file whose first line is "-- ems:no-transaction" runs without a transaction;
# the state row is set dirty=true before and dirty=false after.
# A dirty database is refused; fix it by hand, then set dirty=false (or the right version).
# Password should come from the DSN or PGPASSWORD; it is masked in log output.
set -euo pipefail

if [ $# -lt 2 ] || [ $# -gt 3 ]; then echo "usage: $0 <dsn> up|down [steps]" >&2; exit 2; fi
dsn="$1"; dir="$2"; steps="${3:-0}"
case "$dir" in up|down) ;; *) echo "direction must be up or down" >&2; exit 2;; esac
case "$steps" in ''|*[!0-9]*) echo "steps must be a non-negative integer" >&2; exit 2;; esac

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mig="$here/../migrations"
masked="$(printf '%s' "$dsn" | sed -E 's#(://[^:/@]*):[^@]*@#\1:****@#')"

psqlq() { psql -X -q -At -v ON_ERROR_STOP=1 -d "$dsn" "$@"; }
setver() { # version dirty -> SQL replacing the single state row
  if [ "$1" = 0 ]; then echo "DELETE FROM schema_migrations;"
  else echo "DELETE FROM schema_migrations; INSERT INTO schema_migrations (version, dirty) VALUES ($1, $2);"; fi
}
vnum() { local b; b="$(basename "$1")"; echo $((10#${b%%_*})); }

psqlq -c "CREATE TABLE IF NOT EXISTS schema_migrations (version bigint NOT NULL PRIMARY KEY, dirty boolean NOT NULL)" >/dev/null
row="$(psqlq -F ' ' -c "SELECT version, dirty FROM schema_migrations LIMIT 1")"
if [ -z "$row" ]; then cur=0; dirty=f; else cur="${row%% *}"; dirty="${row##* }"; fi
if [ "$dirty" = t ]; then
  echo "schema_migrations is dirty at version $cur ($masked): a previous migration failed part-way." >&2
  echo "Repair the schema by hand, then fix the state row; refusing to continue." >&2
  exit 1
fi

# apply <file> <version-after>: runs file + state update.
apply() {
  local f="$1" after="$2" first
  first="$(head -n 1 "$f" | tr -d '\r')"
  if [ "$first" = "-- ems:no-transaction" ]; then
    psqlq -c "$(setver "$3" true)" >/dev/null
    psql -X -q -v ON_ERROR_STOP=1 -d "$dsn" -f "$f"
    psqlq -c "$(setver "$after" false)" >/dev/null
  else
    psql -X -q -v ON_ERROR_STOP=1 --single-transaction -d "$dsn" -f "$f" -c "$(setver "$after" false)"
  fi
}

n=0
if [ "$dir" = up ]; then
  for f in $(ls "$mig"/*.up.sql | sort); do
    v=$(vnum "$f")
    [ "$v" -gt "$cur" ] || continue
    if [ "$steps" -gt 0 ] && [ "$n" -ge "$steps" ]; then break; fi
    echo "[up] $(basename "$f") -> $masked"
    apply "$f" "$v" "$v"
    cur=$v; n=$((n+1))
  done
else
  versions=$(for f in "$mig"/*.up.sql; do vnum "$f"; done | sort -n)
  for f in $(ls "$mig"/*.down.sql | sort -r); do
    v=$(vnum "$f")
    [ "$v" -le "$cur" ] || continue
    if [ "$steps" -gt 0 ] && [ "$n" -ge "$steps" ]; then break; fi
    prev=0
    for x in $versions; do [ "$x" -lt "$v" ] && prev=$x; done
    echo "[down] $(basename "$f") -> $masked"
    apply "$f" "$prev" "$v"
    cur=$prev; n=$((n+1))
  done
fi
echo "done ($dir, $n applied, version $cur)"
