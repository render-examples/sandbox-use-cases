#!/usr/bin/env bash
# Helpers and check_* functions run through `check`, which shellcheck can't follow.
# shellcheck disable=SC2329
# End-to-end check of a deployed code runner. Every assertion runs real code in real Render Sandboxes.
#
#   E2E_BASE_URL=https://code-runner-ts.onrender.com RUNNER_TOKEN=... RENDER_API_KEY=... bash scripts/e2e.sh
#
# E2E_BASE_URL     the service to test (required)
# RUNNER_TOKEN     the service's bearer token (required)
# RENDER_API_KEY   used only to ask the Render API whether each sandbox was terminated (required).
#                  It is passed to curl on stdin, never on the command line, and never printed.
# E2E_BASE_URL_PY  optional: a second service (the Python one). The suite then runs against both,
#                  with [ts] / [py] prefixes.
# E2E_LABEL        optional: a label for a single-service run, like "ts" or "py", shown as [ts] / [py].
# E2E_COMMIT       optional: the commit to report; defaults to RENDER_GIT_COMMIT on Render (for example
#                  in a one-off job), else `git rev-parse HEAD`.
#
# Prints PASS:/FAIL: lines, then COMMIT=<sha> and VERIFIED_AT=<YYYY-MM-DD>. Exits non-zero on any FAIL.
set -uo pipefail

: "${E2E_BASE_URL:?set E2E_BASE_URL to the service URL, like https://code-runner-ts.onrender.com}"
: "${RUNNER_TOKEN:?set RUNNER_TOKEN to the token the service was deployed with}"
: "${RENDER_API_KEY:?set RENDER_API_KEY; it is used only for the lifecycle check}"
RENDER_API_URL="${RENDER_API_URL:-https://api.render.com}"

HERE="$(cd "$(dirname "$0")/.." && pwd)"
EXAMPLES="$HERE/examples"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

fail=0
PREFIX=""
BASE=""

# check "<name>" <command...>: runs the command quietly, prints PASS or FAIL, and on FAIL the
# command's own explanation, indented.
check() {
  local name="$1"
  shift
  if "$@" >"$TMP/check.out" 2>&1; then
    echo "PASS: ${PREFIX}${name}"
  else
    echo "FAIL: ${PREFIX}${name}"
    sed -e 's/^/      /' "$TMP/check.out" | head -n 20
    fail=1
  fi
}

# curl reads the Authorization header from a config file (a pipe here), so secrets stay out of `ps`.
auth_config() { printf 'header = "Authorization: Bearer %s"\n' "$1"; }

# body <example.py> [extra JSON object merged into the body] → JSON on stdout
body() {
  local extra="${2:-}"
  [ -n "$extra" ] || extra='{}'
  python3 - "$1" "$extra" <<'PY'
import json, sys
body = {"language": "python", "code": open(sys.argv[1], encoding="utf-8").read()}
body.update(json.loads(sys.argv[2]))
print(json.dumps(body))
PY
}

# run <out-file> <body-file> [token]: POSTs /run, writes the response to <out-file>, prints the status.
# Records every returned sandboxId for the lifecycle check.
run() {
  local out="$1" body_file="$2" token="${3-$RUNNER_TOKEN}" code
  if [ -n "$token" ]; then
    code=$(curl -sS -m 150 -o "$out" -w '%{http_code}' -K <(auth_config "$token") \
      -H 'content-type: application/json' --data-binary @"$body_file" "$BASE/run" 2>"$TMP/curl.err")
  else
    code=$(curl -sS -m 150 -o "$out" -w '%{http_code}' \
      -H 'content-type: application/json' --data-binary @"$body_file" "$BASE/run" 2>"$TMP/curl.err")
  fi
  python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("sandboxId") or "")' "$out" 2>/dev/null \
    | grep . >>"$TMP/ids-$PREFIX" || true
  echo "$code"
}

# expect <file> <python expression over d, the parsed JSON response>
expect() {
  python3 - "$1" "$2" <<'PY'
import json, sys
raw = open(sys.argv[1], encoding="utf-8").read()
try:
    d = json.loads(raw)
except ValueError:
    sys.exit(f"response is not JSON: {raw[:300]}")
# Helpers for the guest's stdout: JSON lines from net_probe.py and env_probe.py.
lines = lambda: [json.loads(l) for l in d.get("stdout", "").splitlines() if l.startswith("{")]
probe = lambda host: next((l["reachable"] for l in lines() if l.get("host") == host), None)
if not eval(sys.argv[2]):
    sys.exit(f"expected {sys.argv[2]}\n  got {json.dumps(d)[:600]}")
PY
}

# run_example <name> <example.py> [extra JSON] → response in $TMP/<name>.json; fails unless 200
run_example() {
  local name="$1"
  body "$EXAMPLES/$2" "${3-}" >"$TMP/$name.body" || return 1
  local code
  code=$(run "$TMP/$name.json" "$TMP/$name.body")
  if [ "$code" != 200 ]; then
    echo "POST /run returned $code: $(head -c 300 "$TMP/$name.json" 2>/dev/null) $(cat "$TMP/curl.err")"
    return 1
  fi
}

check_healthz() {
  local code
  code=$(curl -sS -m 30 -o "$TMP/healthz.json" -w '%{http_code}' "$BASE/healthz")
  [ "$code" = 200 ] || { echo "GET /healthz returned $code"; return 1; }
  expect "$TMP/healthz.json" 'd == {"ok": True}'
}

check_hello() {
  run_example hello hello.py &&
    expect "$TMP/hello.json" 'd["stdout"] == "hello from the sandbox\n" and d["exitCode"] == 0 and not d["timedOut"]'
}

check_files() {
  run_example files write_output.py \
    '{"files": [{"path": "input.csv", "content": "item,amount\na,1\nb,2\nc,3\n"}]}' &&
    expect "$TMP/files.json" \
      'd["exitCode"] == 0 and {"path": "result.csv", "content": "total\n6\n"} in d["files"]'
}

check_deny_all() {
  run_example deny net_probe.py '{"files": [{"path": "hosts.txt", "content": "example.com\n"}], "timeoutSeconds": 30}' &&
    expect "$TMP/deny.json" 'd["exitCode"] == 0 and probe("example.com") is False'
}

check_allow_list() {
  run_example allow net_probe.py \
    '{"files": [{"path": "hosts.txt", "content": "pypi.org\nexample.com\n"}], "egress": {"allow": ["pypi.org"]}, "timeoutSeconds": 30}' &&
    expect "$TMP/allow.json" 'd["exitCode"] == 0 and probe("pypi.org") is True and probe("example.com") is False'
}

check_timeout() {
  local started elapsed
  started=$(date +%s)
  run_example loop infinite_loop.py '{"timeoutSeconds": 5}' || return 1
  elapsed=$(($(date +%s) - started))
  echo "request took ${elapsed}s"
  expect "$TMP/loop.json" 'd["timedOut"] is True' && [ "$elapsed" -lt 60 ]
}

check_no_secrets() {
  run_example env env_probe.py &&
    expect "$TMP/env.json" \
      'd["exitCode"] == 0 and lines() and not {"RENDER_API_KEY", "RUNNER_TOKEN", "RENDER_WORKSPACE_ID"} & set(lines()[0]["names"]) and lines()[0]["renderKeyValueFound"] is False'
}

check_no_token() {
  body "$EXAMPLES/hello.py" >"$TMP/auth.body"
  local code
  code=$(run "$TMP/noauth.json" "$TMP/auth.body" "")
  [ "$code" = 401 ] || { echo "expected 401, got $code"; return 1; }
}

check_wrong_token() {
  body "$EXAMPLES/hello.py" >"$TMP/auth.body"
  local code
  code=$(run "$TMP/badauth.json" "$TMP/auth.body" "wrong-$RANDOM")
  [ "$code" = 401 ] || { echo "expected 401, got $code"; return 1; }
}

check_bad_body() {
  echo '{"language": "python", "code": "print(1)", "egress": {"allow": ["https://example.com"]}}' >"$TMP/bad.body"
  local code
  code=$(run "$TMP/bad.json" "$TMP/bad.body")
  [ "$code" = 400 ] || { echo "expected 400, got $code"; return 1; }
}

# A sandbox is gone when the API says 404 or `terminated`. The runner terminates before it responds,
# but give the API a few seconds to catch up.
sandbox_gone() {
  local id="$1" code status
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    code=$(curl -sS -m 15 -o "$TMP/sandbox.json" -w '%{http_code}' -K <(auth_config "$RENDER_API_KEY") \
      "$RENDER_API_URL/v1/sandboxes/$id")
    [ "$code" = 404 ] && return 0
    if [ "$code" = 200 ]; then
      status=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["status"])' "$TMP/sandbox.json")
      [ "$status" = terminated ] && return 0
    else
      status="HTTP $code"
    fi
    sleep 1
  done
  echo "$id is still $status"
  return 1
}

check_lifecycle() {
  local ids="$TMP/ids-$PREFIX"
  [ -s "$ids" ] || { echo "no run returned a sandboxId, so there is nothing to check"; return 1; }
  local id ok=0
  while read -r id; do
    sandbox_gone "$id" || ok=1
  done <"$ids"
  echo "checked $(wc -l <"$ids" | tr -d ' ') sandboxes"
  return "$ok"
}

suite() {
  BASE="${1%/}"
  PREFIX="$2"
  : >"$TMP/ids-$PREFIX"
  check "GET /healthz returns 200" check_healthz
  check "hello.py prints the expected line and exits 0" check_hello
  check "files round-trip: input.csv in, /out/result.csv back" check_files
  check "deny-all (the default) blocks https://example.com" check_deny_all
  check "allow-list [pypi.org] reaches pypi.org and still blocks example.com" check_allow_list
  check "infinite_loop.py with timeoutSeconds 5 times out, request under 60s" check_timeout
  check "no RENDER_API_KEY, RUNNER_TOKEN, RENDER_WORKSPACE_ID or rnd_ value in the guest" check_no_secrets
  check "every returned sandbox is terminated" check_lifecycle
  check "POST /run without a token returns 401" check_no_token
  check "POST /run with a wrong token returns 401" check_wrong_token
  check "POST /run with an invalid body returns 400" check_bad_body
}

if [ -n "${E2E_BASE_URL_PY:-}" ]; then
  suite "$E2E_BASE_URL" "[ts] "
  suite "$E2E_BASE_URL_PY" "[py] "
else
  suite "$E2E_BASE_URL" "${E2E_LABEL:+[$E2E_LABEL] }"
fi

echo "COMMIT=${E2E_COMMIT:-${RENDER_GIT_COMMIT:-$(git -C "$HERE" rev-parse HEAD 2>/dev/null || echo unknown)}}"
echo "VERIFIED_AT=$(date -u +%Y-%m-%d)"
exit "$fail"
