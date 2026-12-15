# ci-runner (TypeScript)

Run this folder's test suite (Vitest unit and integration tests against Postgres, and Playwright
e2e tests) in a Render Sandbox restored from a warm snapshot. The [tutorial](../README.md) explains
how it works.

**You need:** Node.js 22.18+ (the runner runs `.ts` files directly with `node`), `git`, `make`,
`tar`, and a Render API key.

```sh
export RENDER_API_KEY=rnd_...          # https://render.com/docs/api#1-create-an-api-key
export RENDER_WORKSPACE_ID=tea-...     # workspace settings in the Render Dashboard

make test-remote                       # first run warms a snapshot (about a minute), then seconds a run
```

| Target | What it does |
| --- | --- |
| `make test-remote` | Run `make test` on your working tree in a sandbox. Exit code = the suite's. |
| `make warm` | Rebuild the snapshot for `PLAN` now (runs automatically when the key changes). |
| `make clean-snapshots` | Delete this example's snapshots. They also expire after 7 days unused. |
| `make test` | Run the suite here. Needs Postgres at `DATABASE_URL`, e.g. after `make db-up` (Docker). |
| `make test-ci` | Test the runner itself against a fake SDK. No Render account needed. |
| `make typecheck` / `make lint` | Type-check with `tsc`; check formatting and lint rules with Biome. |

Settings (environment variables): `PLAN` (`4c-8g`), `SANDBOX_GROUP` (`ci-runner`),
`TIMEOUT_SECONDS` (`600`), `EGRESS` (`allow-all` or `deny-all`). For example: `make test-remote PLAN=8c-16g`.

To run it locally as well, run `npm ci`, `npx playwright install chromium`, `make db-up` and then
`make test`. If something else already uses port 5432, pick another host port for Postgres:
`make db-up test PG_PORT=55432`.

**Layout:** `app/` holds the app, its migrations and its tests. `ci/` holds the runner
(`@renderinc/sdk` + Node built-ins) and `ci/setup.sh`, which is everything that goes into the
snapshot. `bench/` holds the benchmarks.
