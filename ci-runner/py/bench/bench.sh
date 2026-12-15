#!/usr/bin/env bash
# Benchmarks `make test-remote`: for each plan, one `make warm`, then N hot runs.
# Writes a markdown table to bench/results.md. Run from the language folder:
#
#   bench/bench.sh                        # N=5 on 2c-4g, 4c-8g and 8c-16g
#   N=10 PLANS="4c-8g" bench/bench.sh
#   LOCAL=1 bench/bench.sh                # also time `make test` here (needs Postgres, see `make db-up`)
#
# Needs RENDER_API_KEY and RENDER_WORKSPACE_ID. Each run costs a fraction of a cent; each warm about a cent.
set -euo pipefail
cd "$(dirname "$0")/.."

N="${N:-5}"
PLANS="${PLANS-2c-4g 4c-8g 8c-16g}"
OUT=bench/results.md
LOG=bench/bench.log
: >"$LOG"

# Prints the median of the numbers on stdin.
median() { sort -n | awk '{ a[NR] = $1 } END { printf "%.1f\n", (NR % 2 ? a[(NR + 1) / 2] : (a[NR / 2] + a[NR / 2 + 1]) / 2) }'; }
# Pulls one field out of the summary line, e.g. `field wall` → 5.8. grep -o, so it works with BSD and GNU tools.
field() {
  if [ "$1" = wall ]; then grep -oE '[0-9.]+s wall' | sed -E 's/s wall$//'; else grep -oE "$1 [0-9.]+s" | sed -E "s/^$1 //; s/s$//"; fi
}

{
  echo "# ci-runner benchmark ($(basename "$PWD"))"
  echo
  echo "$(date -u +%Y-%m-%d) · $N hot runs per plan · medians, seconds"
  echo
  echo "| Where | Warm (one-time) | Wall | Create | Sync | Test | Cost/run |"
  echo "| --- | --- | --- | --- | --- | --- | --- |"
} >"$OUT"

if [ -n "${LOCAL:-}" ]; then
  : >bench/local.times
  TIMEFORMAT=%R # bash's `time` prints wall seconds only
  for i in $(seq "$N"); do
    echo "== local: run $i/$N" >&2
    { time make test >>"$LOG" 2>&1 || true; } 2>>bench/local.times
  done
  echo "| local \`make test\` | – | $(median <bench/local.times) | – | – | – | – |" >>"$OUT"
  rm bench/local.times
fi

for plan in $PLANS; do
  echo "== $plan: warming" >&2
  if ! make warm PLAN="$plan" >bench/warm.txt 2>&1; then
    cat bench/warm.txt >&2
    exit 1
  fi
  cat bench/warm.txt >>"$LOG"
  warm=$(sed -nE 's/^✓ warmed .* in ([0-9.]+)s .*/\1/p' bench/warm.txt)
  : >bench/runs.txt
  for i in $(seq "$N"); do
    echo "== $plan: run $i/$N" >&2
    make test-remote PLAN="$plan" 2>&1 | tee -a "$LOG" | grep -E '^[✓✗] .* wall ' >>bench/runs.txt || true
  done
  m() { field "$1" <bench/runs.txt | median; }
  cost=$(sed -E 's/.* · //' bench/runs.txt | sort | uniq -c | sort -rn | awk 'NR == 1 { print $2 }')
  echo "| sandbox $plan | ${warm:-?} | $(m wall) | $(m create) | $(m sync) | $(m test) | $cost |" >>"$OUT"
  rm bench/runs.txt bench/warm.txt
done

echo >&2
cat "$OUT"
