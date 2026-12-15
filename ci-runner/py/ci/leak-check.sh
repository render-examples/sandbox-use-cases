#!/usr/bin/env bash
# Checks that a failed test, a timeout and Ctrl-C each leave zero sandboxes behind, on a real
# account. Runs three `test-remote`s with throwaway untracked test files (they're synced like any
# other change), then lists this example's live sandboxes. Takes about 3 minutes; costs a few cents.
#
#   ci/leak-check.sh        # needs RENDER_API_KEY and RENDER_WORKSPACE_ID; warms first if needed
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

PROBE=app/tests/unit/test_zz_leak_probe.py
PY=.venv/bin/python # not `uv run`, so Ctrl-C goes straight to the runner
uv sync --quiet
trap 'rm -f "$PROBE"' EXIT
fail=0
expect() { # expect <name> <wanted exit code> <actual>
  if [ "$3" = "$2" ]; then echo "ok   $1 (exit $3)"; else echo "FAIL $1: exit $3, wanted $2"; fail=1; fi
}

echo "== failing test"
printf 'def test_fails_on_purpose():\n    assert 1 == 2\n' >"$PROBE"
$PY -m ci.run test; expect "failing test" 2 $?

echo "== timeout (TIMEOUT_SECONDS=60, test hangs)"
printf 'import time\n\n\ndef test_hangs():\n    time.sleep(600)\n' >"$PROBE"
TIMEOUT_SECONDS=60 $PY -m ci.run test; expect "timeout" 124 $?

echo "== Ctrl-C after 20s"
$PY -m ci.run test &
sleep 20 && kill -INT $!
wait $!; expect "ctrl-c" 130 $?

echo "== live sandboxes named ci-runner-py-*"
$PY - <<'PY' || fail=1
import sys

from render import Render

statuses = ["creating", "running", "suspending", "suspended", "resuming"]
live = [
    s
    for s in Render().sandboxes.list(status=statuses, limit=100).sandboxes
    if (s.name or "").startswith("ci-runner-py-")
]
for s in live:
    print(f"LEAK {s.id} {s.name} {s.status}")
sys.exit(1 if live else 0)
PY

[ "$fail" = 0 ] && echo "✓ no leaks" || echo "✗ see above"
exit "$fail"
