# ci-runner: run your tests in a warm Render Sandbox

`make test-remote` runs your whole test suite, including Postgres and browser tests, in a
[Render Sandbox](https://render.com/docs/sandboxes). The sandbox is restored from a snapshot in which
everything is already installed and running. It runs against your working tree as it is: no branch,
no commit, no push. Output streams to your terminal, the exit code is the suite's exit code, and the
sandbox is gone when the command returns.

```
$ make test-remote
→ restoring ci-runner-ts-4c-8g-1c3f550f725c on 4c-8g
→ sandbox sbx-… ready (…s)
→ synced 31 files, 40 KB (…s)
→ make test
  … your test output, live …
→ reports/ downloaded
→ sandbox sbx-… deleted
✓ 16 passed · …s wall (create …s · sync …s · test …s) · 4c-8g · ~$0.00…
```

The goal is a CI loop of about **20 seconds for about a cent**, instead of minutes. Short loops matter
even more when a coding agent runs the tests: every minute it waits on CI is a minute of context and
tokens. **Numbers: TBD, see [`ts/bench/`](ts/bench/) and [`py/bench/`](py/bench/).**

The same example comes in two languages. Each folder is self-contained, has the same `make`
targets, and prints the same output:

| | App | Tests | Runner | Quickstart |
| --- | --- | --- | --- | --- |
| [`ts/`](ts/) | Fastify + Postgres | Vitest (unit, integration), Playwright | `@renderinc/sdk` + Node built-ins | [ts/README.md](ts/README.md) |
| [`py/`](py/) | FastAPI + Postgres | pytest (unit, integration), Playwright | `render` + standard library | [py/README.md](py/README.md) |

The Render docs explain each building block on its own. This page shows how they fit together, and
why each piece is the way it is.

## How it works

Two commands do all the work. `make test-remote` is the fast path you run all day. It calls
`make warm` by itself the first time, and again whenever your dependencies change.

```mermaid
sequenceDiagram
    participant You as Your laptop / CI
    participant API as Render API
    participant SB as Sandbox (restored)
    You->>You: key = ci-runner-ts-4c-8g-<hash of lockfile, setup.sh, compose.yaml, migrations>
    You->>API: create(snapshotName = key, plan, timeoutSeconds = 600, env)
    alt no snapshot with that name
        API-->>You: snapshot not found
        You->>You: make warm (once per key), then retry once
    end
    API-->>You: sandbox running: Docker, Postgres, deps, browsers already up
    You->>SB: upload tar.gz of `git ls-files -co --exclude-standard`, extract
    You->>SB: exec "make test" (stdout/stderr stream back live)
    SB-->>You: exit code
    You->>SB: download reports/ (JUnit, Playwright traces)
    You->>API: terminate (in finally: on pass, fail, error and Ctrl-C)
```

**`make warm`** runs once per snapshot key:

1. Get or create the sandbox group `ci-runner`. Snapshot names are scoped to a group.
2. Create a sandbox on `PLAN` (default `4c-8g`) from the default image (Debian 12).
3. Upload the tree and run [`ci/setup.sh`](ts/ci/setup.sh). It installs Docker if it's missing and
   runs `docker compose up -d --wait` for Postgres. Then it installs dependencies (`npm ci` or
   `uv sync`), runs `playwright install --with-deps chromium`, and applies the migrations.
4. Run the suite once. This warms caches, the JIT and the page cache, and the snapshot keeps them.
5. Capture a **runtime** snapshot named after the key, with `ttlSeconds` of 7 days. Delete the
   sandbox in `finally`.

**`make test-remote`** is the hot loop:

1. Compute the key. Create a sandbox from `snapshotName: key` with a hard `timeoutSeconds: 600`.
2. If there's no snapshot, print `no warm snapshot for <key>, warming (one-time, ~90s)`, warm, and
   retry once.
3. Sync the working tree. Tar and gzip every tracked and untracked file that isn't ignored, upload
   it, and extract it over the snapshot's copy.
4. `exec make test`, streaming stdout and stderr as they arrive.
5. In `finally`: download `reports/`, then delete the sandbox. Ctrl-C takes the same path.
6. Print one summary line with the timings and the cost.

The code is small on purpose. Each runner is about 650 lines, comments included, across eight files:

| File | Does |
| --- | --- |
| `ci/config.ts` / `config.py` | Reads `PLAN`, `SANDBOX_GROUP`, `TIMEOUT_SECONDS`, `EGRESS`; constants |
| `ci/key.ts` / `key.py` | The snapshot key |
| `ci/sync.ts` / `sync.py` | Tree up (tar.gz), `reports/` down, JUnit counting |
| `ci/sandbox.ts` / `sandbox.py` | SDK helpers: group get-or-create, streaming exec, safe terminate |
| `ci/cost.ts` / `cost.py` | Plan prices, the per-run cost estimate, and number formatting |
| `ci/warm.ts` / `warm.py` | Build the snapshot; `clean-snapshots` |
| `ci/run.ts` / `run.py` | The hot path and the CLI (`test`, `warm`, `clean-snapshots`) |
| `ci/setup.sh` | Everything that goes into the snapshot |

## Production patterns

| Pattern | What it buys you | Where | Docs |
| --- | --- | --- | --- |
| [Content-addressed snapshot key](#content-addressed-snapshot-key) | Re-warm exactly when deps change, never by hand | `ci/key.*` | [Snapshots](https://render.com/docs/sandboxes-snapshots) |
| [Runtime snapshot of running services](#runtime-snapshot-of-running-services) | Postgres and Docker are already up on restore | `ci/warm.*`, `ci/setup.sh` | [Snapshots](https://render.com/docs/sandboxes-snapshots) |
| [`ttlSeconds` instead of a cleanup job](#ttlseconds-instead-of-a-cleanup-job) | Old snapshots expire on their own | `ci/warm.*` | [Snapshots](https://render.com/docs/sandboxes-snapshots) |
| [Hard timeout + `finally`/SIGINT cleanup](#hard-timeout-and-cleanup-on-every-path) | Zero leaked sandboxes, bounded cost | `ci/run.*`, `ci/sandbox.*` | [Creating sandboxes](https://render.com/docs/sandboxes-creating), [Limits](https://render.com/docs/sandboxes-limits) |
| [Stream output + propagate exit code](#stream-output-and-propagate-the-exit-code) | It feels like a local `make test` | `ci/sandbox.*` | [Executing commands](https://render.com/docs/sandboxes-executing) |
| [No secrets in snapshots](#no-secrets-in-snapshots) | A snapshot can't leak what it never saw | `ci/config.*`, `ci/setup.sh` | [Creating sandboxes](https://render.com/docs/sandboxes-creating) |
| [Optional egress lockdown at restore](#optional-egress-lockdown-at-restore) | Tests can't reach the internet | `ci/run.*` | [Creating sandboxes](https://render.com/docs/sandboxes-creating) |
| [Cost printed every run](#cost-printed-every-run) | No surprises on the bill | `ci/cost.*` | [Limits](https://render.com/docs/sandboxes-limits) |

### Content-addressed snapshot key

```
ci-runner-ts-4c-8g-1c3f550f725c
          │  │     └── sha256(lockfile, ci/setup.sh, compose.yaml, migrations/*)[:12]
          │  └── plan: a runtime snapshot restores only on the plan it was taken on
          └── language
```

The key is a name, not an ID. Creating a sandbox with `snapshotName` restores the newest available,
unexpired snapshot with that name in the group. So the runner never stores a snapshot ID, and there's
no "latest" pointer to keep up to date. Change `package-lock.json` (or `uv.lock`), the setup script,
the compose file or a migration, and the hash changes. The next run misses, warms once and carries
on. Change application code or tests and the key stays the same, because those come in through the
tree sync.

Hash the *inputs* to the snapshot, not the whole tree. If the key covered your source files, every
edit would re-warm. Names are case-sensitive, at most 64 characters, and can't start with `snp-`.
The longest key here is 32 characters.

### Runtime snapshot of running services

A **runtime** snapshot (the default kind) captures the filesystem *and* memory and CPU state.
Processes keep running across the restore. Docker is up, the Postgres container is healthy, its
buffers are warm and the migrations are applied, all before the first test starts. A filesystem
snapshot would have to start the Docker daemon and Postgres and wait for health checks on every run.
That's seconds you'd pay each time.

The trade-offs:

- A runtime snapshot restores **only on the same plan**. That's why the plan is in the key, and why
  `PLAN=8c-16g make test-remote` warms its own snapshot.
- Use a **filesystem snapshot** (`kind: "filesystem"`) when you want one snapshot to restore onto any
  plan, or when your services start fast enough that a warm boot doesn't matter.
- Use a **custom image** when the environment changes rarely and many workflows share it. Build it
  once, outside the test loop. You can still take a runtime snapshot on top to get warm processes.
- Restores always use the image the snapshot came from, and only within the same sandbox group.

The default image doesn't ship Docker, so `ci/setup.sh` installs it with `get.docker.com`. The
sandbox can't start the Docker service through systemd, so the script then starts `dockerd`
directly. Both the daemon and the Compose Postgres come back healthy from the runtime snapshot: a
restore takes under a second, and the integration tests can connect to Postgres right away.

### `ttlSeconds` instead of a cleanup job

Every warm creates a snapshot, and over time old keys pile up. Instead of a cron job that deletes
them, the runner sets `ttlSeconds: 7 days` when it creates the snapshot. The TTL counts from the
*last use*, and every restore resets it. A snapshot you use daily lives forever, and one you stopped
using after a lockfile bump disappears a week later. (Without it, snapshots expire after Render's
default lifetime, 30 days.) `make clean-snapshots` is there for when you want them gone now.

### Hard timeout and cleanup on every path

A sandbox bills until it ends. Three things together make sure each one ends:

1. **`timeoutSeconds: 600` at create.** Render ends the sandbox after 10 minutes no matter what
   happens to the runner: a hung test, a laptop closing, a CI runner losing power. Set it with
   `TIMEOUT_SECONDS`. It's the backstop.
2. **`try`/`finally`.** Download the reports, then `terminate()`, on success, on test failure and on
   any thrown error. The cleanup itself never throws, so it can't hide the original error.
3. **Ctrl-C takes the same path.** In TypeScript, a SIGINT handler aborts an `AbortSignal` that every
   SDK call takes. The pending call rejects, `finally` runs, and the process exits with 130. In
   Python, the handler raises `KeyboardInterrupt`, which unwinds through the same `finally`. Both
   ignore a second Ctrl-C until cleanup finishes.

The gap people miss is an interrupt *during* `create()`. The sandbox exists, but you never got its ID.
So every sandbox gets a unique `name`, and if `finally` has no ID it calls `list({ name })` and
terminates what it finds. The runner tests cover all four paths with a fake SDK: failed test, thrown
error, Ctrl-C during the run, and Ctrl-C during create. Each must leave zero sandboxes.
`ci/leak-check.sh` checks the same thing on a real account. It runs a failing test, a test that hangs
past `TIMEOUT_SECONDS=60`, and a Ctrl-C, then lists any live sandboxes this example left behind.

### Stream output and propagate the exit code

`exec()` returns a stream of events: output chunks tagged `stdout` or `stderr`, then one exit event.
The runner writes each chunk to the matching local stream as it arrives and returns the exit code. A
failing command is an exit event, not an exception, so `node ci/run.ts` and `python -m ci.run` exit
with exactly the remote `make test` exit code. (`make` reports any failure of its own recipe as 2,
so `make test-remote` exits 0 or 2.)

The tests write JUnit files to `reports/`, and Playwright keeps traces of failed tests there too. The
runner brings `reports/` back in `finally`, so a failure in CI comes with its evidence. The GitHub
workflows upload it as an artifact.

### No secrets in snapshots

A runtime snapshot captures memory as well as disk. Anything the warm sandbox saw, such as an
environment variable, a token in a shell's memory or a file in `~/.npmrc`, is restored into every
sandbox from that snapshot, for as long as the snapshot lives. So:

- The warm sandbox is created with **no `env`**, and `ci/setup.sh` needs no credentials.
- Per-run values are passed as **`env` when the test sandbox is created** (`config.env`, today just
  `CI=true`). That's where a test-only API token would go.
- `RENDER_API_KEY` stays on your machine. Only the runner uses it, and the sandbox never sees it.

If `setup.sh` needs a private registry, fetch the credential, use it, and remove it in the same step,
before the snapshot is taken. Better still, have the registry accept requests from the sandbox
without a secret in the sandbox.

### Optional egress lockdown at restore

Once the snapshot holds every dependency, the test run doesn't need the internet. Set `EGRESS=deny-all`
and the restored sandbox is created with `networkPolicy: { type: "deny-all" }`. Your tests can't call
real third-party APIs by accident, and a compromised dependency can't send anything out. Warming
always runs with the default `allow-all`, because it has to download things. For a middle ground the
API also has an `allow-list` policy with per-domain rules.

### Cost printed every run

Every run ends with a line like `· 4c-8g · ~$0.004`. Showing the cost every time keeps it on people's
minds, and it makes a jump easy to spot, for example when a test starts hanging until the timeout.
See [cost math](#cost-math) below.

## Cost math

Sandboxes bill **$0.12 per active CPU-hour** plus memory: $0.038/h for 2 GB, $0.076/h for 4 GB,
$0.152/h for 8 GB and $0.304/h for 16 GB. Snapshot storage is $0.08 per GB-month.
[Pricing](https://render.com/pricing).

| Plan | $/hour (all CPUs busy) | 20 s run | 1,000 runs/month |
| --- | --- | --- | --- |
| 1c-2g | 0.158 | $0.0009 | $0.88 |
| 2c-4g | 0.316 | $0.0018 | $1.76 |
| 4c-8g | 0.632 | $0.0035 | $3.51 |
| 8c-16g | 1.264 | $0.0070 | $7.02 |

- The runner prints an **upper bound**: every CPU counted as busy for the sandbox's whole life, from
  `create` to `terminate`. CPU is billed only while it's active, so the real number is lower.
- A **warm** on 4c-8g that takes about 90 seconds costs about $0.016. It happens once per lockfile
  change.
- **Storage**: a snapshot of a few GB costs a few tens of cents a month. The warm step prints the
  size and the monthly cost. With a 7-day TTL you typically keep one or two per plan and language.
- A bigger plan costs more per second but can finish sooner. If the suite parallelizes well, 8c-16g
  can cost the same per run as 4c-8g and save wall time. `bench/` measures this.

## Numbers

**TBD, see [`ts/bench/README.md`](ts/bench/README.md) and [`py/bench/README.md`](py/bench/README.md).**
They compare a cold local run, the GitHub-hosted `native` job, and sandboxes on 2c-4g, 4c-8g and
8c-16g. The target is 20 seconds or less for the hot path on 4c-8g.

## Configuration

| Variable | Default | |
| --- | --- | --- |
| `RENDER_API_KEY` | (required) | [Create an API key](https://render.com/docs/api#1-create-an-api-key). Stays on your machine. |
| `RENDER_WORKSPACE_ID` | (required) | Your workspace ID (`tea-…`). Both SDKs need it for sandbox calls. |
| `PLAN` | `4c-8g` | `1c-2g`, `2c-4g`, `4c-8g` or `8c-16g`. Each plan has its own snapshot. |
| `SANDBOX_GROUP` | `ci-runner` | Created if missing. Snapshots are scoped to it. |
| `TIMEOUT_SECONDS` | `600` | Hard cap on a test sandbox's lifetime. |
| `EGRESS` | `allow-all` | `deny-all` cuts the test sandbox off from the internet. |

## Running it in GitHub Actions

[`.github/workflows/ci-runner-ts.yml`](../.github/workflows/ci-runner-ts.yml) and
[`ci-runner-py.yml`](../.github/workflows/ci-runner-py.yml) each have two jobs:

- **`sandbox`** runs `make test-remote` with the `RENDER_API_KEY` and `RENDER_WORKSPACE_ID` repository
  secrets. The job only needs Node or uv to run the runner, because everything else is in the snapshot.
- **`native`** runs `make test` on `ubuntu-latest` with Postgres as a service container. It's there
  for comparison.

## Things to know

- **Deleted files.** The sync extracts *over* the snapshot's copy. A file you deleted or renamed
  locally stays in the sandbox until the next warm, so a renamed test file runs under both names.
  Run `make warm` to reset.
- **First run.** The first `make test-remote` for each key and plan warms, which takes a few
  minutes. Every run after that is the fast path. Two runs that miss at the same time both warm,
  and the newer snapshot wins.
- **What's in the snapshot is what `setup.sh` installed.** If you add a system package, put it in
  `ci/setup.sh`. That changes the key, so the next run re-warms.
- **Region.** The runner creates the `ci-runner` group in the SDK's default region, Oregon. To run
  somewhere else, create a group in that region yourself and point `SANDBOX_GROUP` at it.
- **`git`** decides what gets synced (`git ls-files -co --exclude-standard`). Outside a git repo
  the runner walks the folder and skips `node_modules`, `.venv`, `reports` and similar folders.

## Render docs used here

- [Sandboxes overview](https://render.com/docs/sandboxes): Firecracker microVMs, Docker support,
  default image.
- [Creating sandboxes](https://render.com/docs/sandboxes-creating): plans, `timeoutSeconds`, `env`,
  `snapshotName`, network policy, sandbox groups.
- [Executing commands](https://render.com/docs/sandboxes-executing): `exec` and its output and exit
  events.
- [Files](https://render.com/docs/sandboxes-files): `upload`/`download` (TypeScript),
  `copy_to`/`copy_from` (Python).
- [Snapshots](https://render.com/docs/sandboxes-snapshots): `runtime` vs `filesystem`, names, TTL.
- [Limits](https://render.com/docs/sandboxes-limits): plans, timeouts, pricing.
- [TypeScript SDK](https://render.com/docs/sandboxes-sdk-typescript) ·
  [Python SDK](https://render.com/docs/sandboxes-sdk-python) ·
  [API: create sandbox](https://api-docs.render.com/reference/create-sandbox)
