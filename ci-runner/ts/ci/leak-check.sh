#!/usr/bin/env bash
# Checks that a failed test, a timeout and Ctrl-C each leave zero sandboxes behind, on a real
# account. Runs three `test-remote`s with throwaway untracked test files (they're synced like any
# other change), then lists this example's live sandboxes. Takes about 3 minutes; costs a few cents.
#
#   ci/leak-check.sh        # needs RENDER_API_KEY and RENDER_WORKSPACE_ID; warms first if needed
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

PROBE=app/test/unit/zz-leak-probe.test.ts
trap 'rm -f "$PROBE"' EXIT
fail=0
expect() { # expect <name> <wanted exit code> <actual>
  if [ "$3" = "$2" ]; then echo "ok   $1 (exit $3)"; else echo "FAIL $1: exit $3, wanted $2"; fail=1; fi
}

echo "== failing test"
printf 'import { expect, it } from "vitest";\nit("fails on purpose", () => expect(1).toBe(2));\n' >"$PROBE"
node ci/run.ts test; expect "failing test" 2 $?

echo "== timeout (TIMEOUT_SECONDS=60, test hangs)"
printf 'import { it } from "vitest";\nit("hangs", () => new Promise(() => {}), 600_000);\n' >"$PROBE"
TIMEOUT_SECONDS=60 node ci/run.ts test; expect "timeout" 124 $?

echo "== Ctrl-C after 20s"
node ci/run.ts test &
sleep 20 && kill -INT $!
wait $!; expect "ctrl-c" 130 $?

echo "== live sandboxes named ci-runner-ts-*"
# shellcheck disable=SC2016 # JavaScript, not shell
node --input-type=module -e '
import { Render } from "@renderinc/sdk";
const statuses = ["creating", "running", "suspending", "suspended", "resuming"];
const live = (await new Render().sandboxes.list({ status: statuses, limit: 100 }))
  .map((entry) => entry.sandbox)
  .filter((sandbox) => sandbox.name?.startsWith("ci-runner-ts-"));
for (const sandbox of live) console.log(`LEAK ${sandbox.id} ${sandbox.name} ${sandbox.status}`);
process.exit(live.length ? 1 : 0);
' || fail=1

[ "$fail" = 0 ] && echo "✓ no leaks" || echo "✗ see above"
exit "$fail"
