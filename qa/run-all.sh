#!/usr/bin/env bash
# Runs the whole QA battery against a local static server.
# Prereqs: cd qa && npm install && npx playwright install chromium
#   (or set CHROME_PATH to an existing Chromium binary). QA_URL overrides the app URL.
set -u
cd "$(dirname "$0")"
if ! curl -s -o /dev/null -w '%{http_code}' "${QA_URL:-http://localhost:8123/index.html}" | grep -q 200; then
  (cd .. && nohup python3 -m http.server 8123 >/dev/null 2>&1 &) ; sleep 1
fi
fail=0
run() { echo "== $1"; if node "$1" 2>&1 | grep -v "Failed to load resource\|Geocode error\|^ *at " | grep -E "FAIL|PASS ALL|ALL .*PASS|FATAL|PAGEERROR|distinct errors|violation types|h-scroll" | grep -qE "FAIL|FATAL|PAGEERROR|distinct errors: [1-9]"; then echo "   ✗ $1"; fail=1; else echo "   ✓ $1"; fi; }
for t in smoke.js qa-flows.js qa-students.js qa-certs.js qa-notify.js qa-merge.js qa-xss.js qa-viewer.js qa-mobile.js qa-viewports.js qa-mobile-save.js qa-sync-e2e.js qa-chat.js qa-routing-cache.js qa-keyboard.js qa-clickall.js qa-a11y.js qa-roles.js qa-perf.js qa-dnd.js qa-icons.js qa-mobile-fit.js qa-cert-phone.js; do run "$t"; done
# (Re)build the edge-function bundles when missing or stale, so the unit test
# below always runs against the current TypeScript sources.
stale=0
for fn in self-service yemot-ivr admin-users; do
  if [ ! -f "fn-$fn.js" ] || [ "../supabase/functions/$fn/index.ts" -nt "fn-$fn.js" ]; then stale=1; fi
done
if [ "$stale" = 1 ]; then bash build-edge.sh; fi
run test-edge.js
run test-cert-engine.mjs
run test-cert-service.mjs
run test-cert-ivr.mjs
run test-cert-maintenance.mjs
run test-cert-smtp.mjs
run test-cert-auth.mjs
# the certificates Edge Function (Deno TS) must at least parse
for f in certificates certificates-ivr maintenance; do if npx --yes esbuild ../supabase/functions/$f/index.ts --log-level=error --outfile=/dev/null; then echo "   ✓ $f/index.ts parses"; else echo "   ✗ $f/index.ts"; fail=1; fi; done
# SQL migrations + RLS on a throw-away local Postgres (skips when none is installed)
if bash test-sql.sh 2>&1 | grep -E '^(PASS|FAIL|ERROR|ALL|SKIP)' | grep -qE 'FAIL|ERROR'; then echo "   ✗ test-sql.sh"; fail=1; else echo "   ✓ test-sql.sh"; fi
exit $fail
