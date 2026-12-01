#!/usr/bin/env bash
# Usage: apply-migrations.sh <dsn> up|down
# Applies db/migrations/*.up.sql ascending, or *.down.sql descending.
# Password should come from the DSN or PGPASSWORD; it is masked in log output.
set -euo pipefail

if [ $# -ne 2 ]; then echo "usage: $0 <dsn> up|down" >&2; exit 2; fi
dsn="$1"; dir="$2"
case "$dir" in up|down) ;; *) echo "direction must be up or down" >&2; exit 2;; esac

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mig="$here/../migrations"
masked="$(printf '%s' "$dsn" | sed -E 's#(://[^:/@]*):[^@]*@#\1:****@#')"

if [ "$dir" = up ]; then
  files=$(ls "$mig"/*.up.sql | sort)
else
  files=$(ls "$mig"/*.down.sql | sort -r)
fi

for f in $files; do
  echo "[$dir] $(basename "$f") -> $masked"
  psql -v ON_ERROR_STOP=1 --single-transaction -d "$dsn" -f "$f"
done
echo "done ($dir)"
