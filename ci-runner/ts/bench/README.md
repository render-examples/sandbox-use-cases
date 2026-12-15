# Benchmarks (TypeScript)

Measure how long `make test-remote` takes and what it costs on each plan, optionally next to the same
suite run on your machine.

```sh
export RENDER_API_KEY=... RENDER_WORKSPACE_ID=tea-...
bench/bench.sh                     # N=5 runs on each of 2c-4g, 4c-8g and 8c-16g
N=10 PLANS="4c-8g" bench/bench.sh  # more runs, one plan
LOCAL=1 bench/bench.sh             # also time `make test` locally
```

For each plan, the script runs one `make warm`, then `N` runs of `make test-remote`. It reads the
timings from each run's summary line and writes a table of medians to `bench/results.md`:

- **Warm** is the one-time cost of building the snapshot for that plan.
- **Wall** is the whole command as you'd feel it: key, create, sync, test, report download and delete.
- **Create**, **Sync** and **Test** break that down.
- **Cost/run** is the upper bound the runner prints. It counts every CPU as busy for the sandbox's
  whole lifetime.

With `LOCAL=1`, the script also times `make test` on your machine. Install the dependencies first
(`npm ci`, `npx playwright install chromium`) and start Postgres (`make db-up`). Note the machine's
CPU, RAM and OS next to the result.

Tips:

- Run from a machine close to the sandbox group's region. Upload and exec latency show up in
  *Create* and *Sync*.
- A change to the lockfile, `ci/setup.sh`, `compose.yaml` or a migration changes the snapshot key,
  so the first run after it re-warms.
- A run costs a fraction of a cent, so the default (5 runs on 3 plans, plus a warm per plan) costs
  well under $0.10.
