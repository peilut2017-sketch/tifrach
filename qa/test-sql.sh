#!/usr/bin/env bash
# Runs the SQL migrations + supabase/tests/*.test.sql on a throw-away local Postgres.
# Usage: bash qa/test-sql.sh      (needs Postgres 14+ binaries; PGBIN overrides the location)
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PGBIN="${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
[ -x "$PGBIN/initdb" ] || { echo "SKIP: no local Postgres found (set PGBIN)"; exit 0; }
D="$(mktemp -d)"; chmod 755 "$D"
RUN=""; if [ "$(id -u)" = 0 ]; then chown postgres "$D"; RUN="runuser -u postgres --"; fi
cleanup() { $RUN "$PGBIN/pg_ctl" -D "$D/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$D"; }
trap cleanup EXIT
$RUN "$PGBIN/initdb" -D "$D/data" -A trust -E UTF8 --locale=C.UTF-8 >/dev/null
$RUN "$PGBIN/pg_ctl" -D "$D/data" -o "-k $D -c listen_addresses=''" -l "$D/log" -w start >/dev/null
if [ -n "$RUN" ]; then PGU=postgres; else PGU="$(id -un)"; fi
psql_() { $RUN "$PGBIN/psql" -h "$D" -U "$PGU" -d postgres -v ON_ERROR_STOP=1 -q "$@"; }
psql_ -f "$ROOT/supabase/tests/00_supabase_stubs.sql" >/dev/null
for f in "$ROOT"/supabase/migrations/*.sql; do psql_ -f "$f" >/dev/null 2>&1 || { echo "FAIL migration $(basename "$f")"; exit 1; }; done
echo "PASS migrations 0001-0007 apply on an empty database"
# the certificate migration must be re-runnable (people paste it into the SQL editor twice)
psql_ -f "$ROOT/supabase/migrations/0004_student_certificates.sql" >/dev/null 2>&1 || { echo "FAIL re-running 0004"; exit 1; }
echo "PASS 0004 is idempotent"
psql_ -f "$ROOT/supabase/migrations/0005_certificate_templates.sql" >/dev/null 2>&1 || { echo "FAIL re-running 0005"; exit 1; }
echo "PASS 0005 is idempotent"
rc=0
for f in "$ROOT"/supabase/tests/*.test.sql; do
  out="$(psql_ -f "$f" 2>&1)" || rc=1
  echo "$out" | grep -E "PASS|FAIL|ERROR" | sed 's/^psql:[^ ]* //; s/^NOTICE:  //'
done
# a wording edited by the office must survive a re-run of 0005
psql_ -c "update public.certificate_types set template_html = 'EDITED' where code = 'bank'" >/dev/null
psql_ -f "$ROOT/supabase/migrations/0005_certificate_templates.sql" >/dev/null 2>&1
[ "$(psql_ -At -c "select template_html from public.certificate_types where code = 'bank'")" = "EDITED" ] && echo "PASS re-running 0005 keeps an edited wording" || { echo "FAIL 0005 overwrote an edited wording"; rc=1; }
[ $rc = 0 ] && echo "ALL SQL TESTS PASS" || echo "FAIL: SQL tests"
exit $rc
