#!/usr/bin/env bash
# Runs every supabase/tests/0*.sql against a throwaway local Postgres, using the
# pgTAP stand-in in this folder instead of pgTAP. For a Mac where pgTAP can't be
# installed; the official run is supabase/tests/run.sh in the cloud environment.
#
#   supabase/tests/local/run-local.sh
#
# PGBIN defaults to Homebrew's Postgres 17. A line starting "not ok", or a
# "# failed N" with N > 0, is a failure. After the tests it applies each later
# migration's down file and the migration again, to check both are clean.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
HERE="$ROOT/supabase/tests/local"
PGBIN="${PGBIN:-/usr/local/opt/postgresql@17/bin}"
PORT="${PGPORT_LOCAL:-5498}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/brain-pg.XXXXXX")"
SOCK="$WORK/s"
export LC_ALL=C

mkdir -p "$SOCK"
"$PGBIN/initdb" -D "$WORK/data" -U postgres --auth=trust >/dev/null
"$PGBIN/pg_ctl" -D "$WORK/data" -l "$WORK/pg.log" -o "-p $PORT -k $SOCK -c listen_addresses=''" start >/dev/null
trap '"$PGBIN/pg_ctl" -D "$WORK/data" stop -m fast >/dev/null; rm -rf "$WORK"' EXIT

PSQL=("$PGBIN/psql" -h "$SOCK" -p "$PORT" -U postgres -d postgres -X -q)

# The harness, without its "create extension pgtap", then the stand-in.
grep -v 'create extension if not exists pgtap' "$ROOT/supabase/tests/harness.sql" \
  | "${PSQL[@]}" -v ON_ERROR_STOP=1 >/dev/null
"${PSQL[@]}" -v ON_ERROR_STOP=1 -f "$HERE/tap-shim.sql" >/dev/null

for f in "$ROOT"/supabase/migrations/*.sql; do
  "${PSQL[@]}" -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>&1 \
    || { echo "FAILED applying $(basename "$f")"; exit 1; }
done

failed=0
for t in "$ROOT"/supabase/tests/0*.sql; do
  echo "== $(basename "$t")"
  out="$("${PSQL[@]}" -tA -f "$t" 2>&1 | grep -v '^$')"
  echo "$out" | grep -vE '^ok '
  echo "$out" | grep -qE '^not ok|ERROR|# failed [1-9]|# planned' && failed=1
done

echo "== down then up, for each migration after phase 0"
for up in "$ROOT"/supabase/migrations/*.sql; do
  name="$(basename "$up" .sql)"
  down="$ROOT/supabase/down/${name}_down.sql"
  [ "$name" = "20261125090000_brain_phase0" ] && continue
  [ -f "$down" ] || { echo "no down file for $name"; failed=1; continue; }
  if "${PSQL[@]}" -v ON_ERROR_STOP=1 -f "$down" >/dev/null 2>&1 \
     && "${PSQL[@]}" -v ON_ERROR_STOP=1 -f "$up" >/dev/null 2>&1; then
    echo "ok - $name"
  else
    echo "not ok - $name"; failed=1
  fi
done

[ "$failed" = 0 ] && echo "# all passed" || { echo "# FAILURES above"; exit 1; }
