# Benchmarks (Python)

How long `make test-remote` takes and what it costs, against the same suite run on a laptop and on
a GitHub-hosted runner.

## Results

**TBD.** These need a Render account; nothing here has been measured yet.

| Where | Warm (one-time) | Wall | Create | Sync | Test | Cost/run |
| --- | --- | --- | --- | --- | --- | --- |
| Laptop, `make test` (cold) | – | TBD | – | – | – | – |
| GitHub `native` job | – | TBD | – | – | – | – |
| Sandbox 2c-4g | TBD | TBD | TBD | TBD | TBD | TBD |
| Sandbox 4c-8g | TBD | TBD | TBD | TBD | TBD | TBD |
| Sandbox 8c-16g | TBD | TBD | TBD | TBD | TBD | TBD |

Target from the spec: the hot path takes 20 seconds or less on 4c-8g.

## Method

- **Sandbox rows.** `bench/bench.sh` runs one `make warm` per plan, then `N` (default 5)
  `make test-remote` runs. It reads the timings from each run's summary line and writes the medians
  to `bench/results.md`. *Wall* is the whole command as you'd feel it: key, create, sync, test,
  report download and delete. *Cost/run* is the upper bound that the runner prints. It bills every CPU
  for the sandbox's whole lifetime.

  ```sh
  export RENDER_API_KEY=... RENDER_WORKSPACE_ID=tea-...
  bench/bench.sh                     # N=5 on 2c-4g, 4c-8g and 8c-16g
  N=10 PLANS="4c-8g" bench/bench.sh
  ```

- **Laptop (cold).** `LOCAL=1 bench/bench.sh` also times `make test` locally. "Cold" means a
  fresh shell with deps already installed (`uv sync`, `uv run playwright install chromium`) and Postgres up
  (`make db-up`). Record the machine (CPU, RAM, OS) next to the number.

- **GitHub native.** Take the duration of the `native` job's `make ... test` step from the
  [workflow](../../../.github/workflows/ci-runner-py.yml) runs. Use the median of 5 runs on
  `ubuntu-latest`. Count the job's setup steps (checkout, install, browsers) separately. They're
  the part the warm snapshot removes.

- Run everything from the same region as the sandbox group, if you can. Upload and exec latency show
  up in *Sync* and *Create*.
- Re-run after any change to the lockfile, `ci/setup.sh`, `compose.yaml` or migrations. Each of
  those changes the snapshot key, so the first run re-warms.
