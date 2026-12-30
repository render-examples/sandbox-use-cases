#!/usr/bin/env bash
# Standard verify entry point: installs pinned dependencies, runs the offline checks, then the live
# end-to-end check (`npm run e2e`) against your Render account. The e2e script terminates its
# sandboxes in `finally`. Prints PASS/FAIL per assertion, then PASS, COMMIT=<sha> and
# VERIFIED_AT=<iso> if everything passed. Exits non-zero on any failure.
set -euo pipefail
cd "$(dirname "$0")/.."

for var in RENDER_API_KEY RENDER_WORKSPACE_ID; do
  if [ -z "${!var:-}" ]; then echo "FAIL: $var is not set (see .env.example)"; exit 1; fi
done

# --include=dev: a NODE_ENV=production shell would otherwise skip tsc, Biome and Vitest.
npm ci --include=dev --no-audit --no-fund --loglevel=error
npm run --silent typecheck
npm run --silent lint >/dev/null
npm test --silent >/dev/null && echo "PASS: unit tests (fake SDK)"

log="$(mktemp)"
trap 'rm -f "$log"' EXIT
status=0
npm run --silent e2e | tee "$log" || status=$?

if [ "$status" -eq 0 ] && ! grep -q '^FAIL' "$log" && grep -q '^PASS' "$log"; then
  echo "PASS"
  echo "COMMIT=$(git rev-parse HEAD 2>/dev/null || echo unknown)"
  echo "VERIFIED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
else
  echo "FAIL"
  exit 1
fi
