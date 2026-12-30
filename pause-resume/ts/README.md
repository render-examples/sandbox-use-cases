# pause-resume (TypeScript)

Pause a Render Sandbox so it stops using compute, then pick it up later with its memory, running
processes and files intact. Render calls pausing a sandbox **suspending** it. There's no resume
call: the sandbox resumes on its own the next time you run a command in it, transfer a file, or
send a request to one of its public URLs.

> Render Sandboxes is in public beta, and Oregon is the only region. APIs, defaults and limits
> might change during the beta.

## What it proves

`npm run e2e` drives one sandbox through its lifecycle and prints a `PASS` or `FAIL` line for each
step:

1. **Create** a sandbox with port 8000 exposed. Write `/work/state.txt`, start a small Python HTTP
   server ([`sandbox/counter.py`](sandbox/counter.py)) that keeps a counter in memory, and hit it
   until the counter reaches N=4.
2. **Suspend** it and poll `get()` until it's `suspended`. `suspend()` returns before suspension
   finishes. Polling status doesn't wake the sandbox, and `waitUntilRunning()` throws
   `SandboxNotRunningError` while it's suspended.
3. **Resume** it with a harmless exec (`cat /work/state.txt`) under a caller timeout, then wait for
   `running` with a separate deadline.
4. **Check state:** the file is intact, the server has the same PID, and the next request returns
   N+1, not 1. Memory survived, not just the disk.
5. **Suspend again**, then send a request to the public URL. The request wakes the sandbox and the
   counter keeps going.
6. **Clean up:** terminate the sandbox in `finally`, even when a step fails, and check that it's
   `terminated`.

`E2E_IDLE=1 npm run e2e` also creates a sandbox with `idleTimeoutSeconds: 300` (the documented
minimum), stops calling it, and checks that it suspends on its own. That adds 5 to 10 minutes.
Before that, it creates and immediately terminates a probe sandbox with `idleTimeoutSeconds: 60` and
prints whether the API accepted that value (`idleTimeoutSeconds=60: accepted, ...` or `rejected: ...`).
The probe records API behavior only; it's not an assertion.

## Prerequisites

- A Render account with Sandboxes access, and an [API key](https://render.com/docs/api#1-create-an-api-key).
- Your workspace ID (`tea-...`, in your workspace settings in the Render Dashboard).
- Node.js 22.18 or later. It runs the `.ts` files directly.

## Run it

```sh
cd pause-resume/ts
export RENDER_API_KEY=your_render_api_key
export RENDER_WORKSPACE_ID=your_workspace_id

npm ci
npm run e2e
```

Expected output (the IDs, PID, timings and timestamps vary):

```text
  sandbox sbx-..., public URL https://...
PASS: create: sandbox is running and port 8000 has a public URL
PASS: create: wrote /work/state.txt, started the counter server, counter at N=4 (pid ...)
PASS: suspend: status reached suspended (observed ...s)
PASS: suspend: polling get() for 10s left it suspended (suspended)
PASS: suspend: waitUntilRunning() throws SandboxNotRunningError while suspended (SandboxNotRunningError)
PASS: resume: exec woke the sandbox and it is running (observed ...s)
PASS: state: /work/state.txt is intact
PASS: state: server has the same PID (pid ...)
PASS: state: counter returned N+1, so memory survived (got 5, N=4)
PASS: suspend again: status reached suspended
PASS: public URL: request woke the sandbox and the counter kept going (got 6 after 1 attempt(s), observed ...s)
PASS: cleanup: sandbox terminated (sbx-...)
COMMIT=<git sha>
VERIFIED_AT=<ISO timestamp>
```

`npm run verify` (or `make verify`) is the full check: it runs `npm ci`, the type check, lint, the
unit tests and the e2e check, then prints `PASS`, `COMMIT=` and `VERIFIED_AT=` if everything passed.

## Use it in your agent

[`src/lifecycle.ts`](src/lifecycle.ts) has the two helpers you need:

- `suspendSandbox(sandboxes, id)` suspends and polls until `suspended`.
- `wakeSandbox(sandboxes, id, command?)` resumes with a harmless exec, then waits for `running`. It
  retries with backoff when the sandbox group is at its concurrency limit (HTTP 429).

[`src/session.ts`](src/session.ts) maps an agent session to a sandbox: `sandboxForTurn()` gets the
session's sandbox and wakes it, or creates a new one if the stored one is gone, and `endTurn()`
suspends it. The example store is an in-memory `Map`. Use a database or Redis so sessions survive
a restart.

## Cleanup

The e2e script terminates every sandbox it creates in a `finally` block, including when a step
fails. Each sandbox also has `timeoutSeconds: 1800`, so if the process is killed before cleanup
runs, Render ends the sandbox after 30 minutes. To check for leftovers with the
[Render CLI](https://render.com/docs/cli):

```sh
# The Render CLI reads RENDER_API_KEY, but takes the workspace from RENDER_WORKSPACE
# (or `render workspace set`), not RENDER_WORKSPACE_ID.
RENDER_WORKSPACE="$RENDER_WORKSPACE_ID" render sandboxes list --output json   # names start with pause-resume-
```

## Other commands

| Command | What it does |
| --- | --- |
| `npm test` | Unit tests for the helpers against a fake SDK. No Render account needed. |
| `npm run typecheck` / `npm run lint` | Type-check with `tsc`, and check formatting and lint rules with Biome. |

## Links

- [Suspending a sandbox](https://render.com/docs/sandboxes-creating#suspending-a-sandbox)
- [Resuming a sandbox](https://render.com/docs/sandboxes-creating#resuming-a-sandbox)
- [Idle timeout](https://render.com/docs/sandboxes-creating#idle-timeout)
- [Sandbox limits](https://render.com/docs/sandboxes-limits)
- [TypeScript SDK](https://render.com/docs/sandboxes-sdk-typescript)
