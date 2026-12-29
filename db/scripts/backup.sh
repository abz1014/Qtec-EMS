#!/usr/bin/env bash
# Usage: backup.sh -d <dsn> -o <dir> [-k <keep=14>] [-p <password-file>] [-c <copy-to-dir>]
#
# Custom-format pg_dump of the database named by <dsn> into
#   <dir>/<db>-<yyyyMMdd-HHmmss>.dump  (+ <same>.dump.sha256, "sha256sum" format),
# then deletes all but the newest <keep> dumps of that database in <dir>.
# Password: PGPASSWORD, or -p <file> (first line), or inside the DSN. It is never
# printed or put on a command line by this script; the DSN is masked in output.
# -c <dir>: optional second copy (second disk / NAS mount; the folder must already exist). Dump and .sha256 are copied after the local backup is
# verified, the copy is checked with sha256sum -c, and the same <keep> retention applies there. If the copy fails the
# local backup stands, an error is printed and the exit code is 3.
# PG_BIN (optional) = directory holding pg_dump/psql (e.g. /usr/lib/postgresql/17/bin).
# Exit code is non-zero on any failure; a failed dump leaves no partial file behind.
set -euo pipefail
# PGHOSTADDR, or PGSERVICE with a hostaddr in its service file, sends psql and pg_dump to that address whatever the
# DSN says. This script runs as its own process, so the caller keeps both.
unset PGHOSTADDR PGSERVICE

dsn=""; dir=""; keep=14; pwfile=""; copyto=""
while getopts "d:o:k:p:c:" o; do
  case "$o" in d) dsn="$OPTARG";; o) dir="$OPTARG";; k) keep="$OPTARG";; p) pwfile="$OPTARG";; c) copyto="$OPTARG";; *) exit 2;; esac
done
if [ -z "$dsn" ] || [ -z "$dir" ]; then
  echo "usage: $0 -d <dsn> -o <dir> [-k <keep=14>] [-p <password-file>] [-c <copy-to-dir>]" >&2; exit 2
fi
case "$keep" in ''|*[!0-9]*|0) echo "keep must be a positive integer" >&2; exit 2;; esac

bin() { if [ -n "${PG_BIN:-}" ]; then echo "$PG_BIN/$1"; else echo "$1"; fi; }
if [ -n "$pwfile" ]; then
  [ -r "$pwfile" ] || { echo "password file not readable: $pwfile" >&2; exit 1; }
  PGPASSWORD="$(head -n 1 "$pwfile" | tr -d '\r\n')"; export PGPASSWORD
fi
case "$dsn" in postgres://*|postgresql://*) ;; *) echo "dsn must be a postgres:// URI" >&2; exit 2;; esac
masked="$(printf '%s' "$dsn" | sed -E 's#(://[^:/@]*):[^@]*@#\1:****@#; s#([?\&]password=)[^\&]*#\1****#I')"

mkdir -p "$dir"
# psql quotes a piece of an address it cannot read, which can be the password: keep its text back and look first
errs="$(mktemp)"; trap 'rm -f "$errs"' EXIT
if ! db="$("$(bin psql)" -X -q -At -v ON_ERROR_STOP=1 -d "$dsn" -c "SELECT current_database()" 2>"$errs")"; then
  # libpq's words for an address it cannot read, or an unencoded @ or / in the password (psql reads # and ? correctly)
  if grep -qiE '(^|[^[:alnum:]_])URI([^[:alnum:]_]|$)|percent-encoded' "$errs" ||
     { [[ "$dsn" =~ ^[a-z]+://[^:/?@]*:(.*)@ ]] && [[ "${BASH_REMATCH[1]}" =~ [@/] ]]; }; then
    echo "the database address could not be read (check how it is written). Nothing was backed up." >&2
  else sed -E 's#(://[^:/@]*):[^@]*@#\1:****@#; s#([?\&]password=)[^\&]*#\1****#I' "$errs" >&2; fi
  exit 1
fi
[ -n "$db" ] || { echo "could not determine database name" >&2; exit 1; }
ts="$(date +%Y%m%d-%H%M%S)"
out="$dir/$db-$ts.dump"
echo "[backup] $masked -> $out"
if ! "$(bin pg_dump)" -Fc -d "$dsn" -f "$out"; then
  rm -f "$out"; echo "pg_dump failed" >&2; exit 1
fi
[ -s "$out" ] || { rm -f "$out"; echo "dump is empty" >&2; exit 1; }
( cd "$dir" && sha256sum "$(basename "$out")" > "$(basename "$out").sha256" )
echo "[backup] $(wc -c < "$out") bytes, sha256 $(cut -d' ' -f1 "$out.sha256")"

# retention: newest $keep for this db (names sort chronologically)
i=0
for f in $(ls -1 "$dir" | grep -E "^$(printf '%s' "$db" | sed 's/[][\.*^$/]/\\&/g')-[0-9]{8}-[0-9]{6}\.dump$" | sort -r); do
  i=$((i+1))
  if [ "$i" -gt "$keep" ]; then
    echo "[backup] prune $f"; rm -f "$dir/$f" "$dir/$f.sha256"
  fi
done

if [ -n "$copyto" ]; then
  name="$(basename "$out")"
  copy_fail() { rm -f "$copyto/$name.part" "$copyto/$name.sha256.part"; case "$1" in *[.?!]) why="$1";; *) why="$1.";; esac
  echo "[backup] ERROR: copy to '$copyto' failed: $why The local backup $out is fine; fix the second location and run again." >&2; exit 3; }
  # the second location must already exist (never create it: an unmounted NAS would silently fill the local disk)
  [ -d "$copyto" ] || copy_fail "second location not found - is the NAS mounted?"
  if [ "$(stat -c %d "$dir" 2>/dev/null)" = "$(stat -c %d "$copyto" 2>/dev/null)" ]; then
    echo "[backup] WARNING: -c is on the same filesystem as -o: this does not protect against a disk failure." >&2
  fi
  # leftovers of an earlier interrupted copy
  for f in $(ls -1 "$copyto" 2>/dev/null | grep -E "^$(printf '%s' "$db" | sed 's/[][\.*^$/]/\\&/g')-[0-9]{8}-[0-9]{6}\.dump(\.sha256)?\.part$" || true); do rm -f "$copyto/$f"; done
  # dump and checksum go to .part names first; the checksum is renamed first, the dump last
  cp "$out" "$copyto/$name.part" 2>/dev/null || copy_fail "cannot write the dump"
  want="$(cut -d' ' -f1 "$out.sha256")"
  got="$(sha256sum "$copyto/$name.part" | cut -d' ' -f1)"
  [ "$want" = "$got" ] || copy_fail "checksum of the copy does not match"
  cp "$out.sha256" "$copyto/$name.sha256.part" 2>/dev/null || copy_fail "cannot write the .sha256 file"
  [ "$(cut -d' ' -f1 "$copyto/$name.sha256.part")" = "$want" ] || copy_fail "the copied .sha256 file does not match the dump"
  mv -f "$copyto/$name.sha256.part" "$copyto/$name.sha256" 2>/dev/null || copy_fail "cannot finish the .sha256 file"
  mv -f "$copyto/$name.part" "$copyto/$name" 2>/dev/null || copy_fail "cannot finish the dump"
  ( cd "$copyto" && sha256sum -c "$name.sha256" >/dev/null ) || copy_fail "sha256sum -c failed on the copy"
  echo "[backup] copied and verified: $copyto/$name"
  i=0
  for f in $(ls -1 "$copyto" | grep -E "^$(printf '%s' "$db" | sed 's/[][\.*^$/]/\\&/g')-[0-9]{8}-[0-9]{6}\.dump$" | sort -r); do
    i=$((i+1))
    if [ "$i" -gt "$keep" ]; then echo "[backup] prune $f in $copyto"; rm -f "$copyto/$f" "$copyto/$f.sha256"; fi
  done
fi
echo "done"
