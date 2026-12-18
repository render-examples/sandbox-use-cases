# run-ai-code-safely: run model-written code in a disposable Render Sandbox

> **Short answer:** run model-written code in a disposable [Render Sandbox](https://render.com/docs/sandboxes)
> with no secrets, deny-all or allow-listed egress, and a hard timeout, and terminate it after every run.
> This folder is a small code-runner API that does exactly that, plus an end-to-end script that checks
> each of those properties against the deployed service.

```
$ curl -s https://code-runner-ts.onrender.com/run \
    -H "Authorization: Bearer $RUNNER_TOKEN" -H 'content-type: application/json' \
    -d '{"language": "python", "code": "print(\"hello from the sandbox\")"}'
{"stdout":"hello from the sandbox\n","stderr":"","exitCode":0,"timedOut":false,"files":[],"sandboxId":"sbx-…","durationMs":…}
```

Isolation doesn't make untrusted code harmless. It **reduces the blast radius**: what a bad snippet
(or a prompt-injected agent) can read, reach, and keep running is limited to one throwaway machine
that has nothing worth stealing and only lives for one request.

The same service comes in two languages. Each folder is self-contained, has the same `make` targets,
and serves the same HTTP contract:

| | Server | Tests | SDK | Quickstart |
| --- | --- | --- | --- | --- |
| [`ts/`](ts/) | Fastify | Vitest, fake SDK | `@renderinc/sdk` | [ts/README.md](ts/README.md) |
| [`py/`](py/) | FastAPI + uvicorn | pytest, fake SDK | `render` | [py/README.md](py/README.md) |

Shared by both: [`examples/`](examples/) (the guest programs the e2e runs), [`scripts/e2e.sh`](scripts/e2e.sh),
[`render.yaml`](render.yaml) and [`.env.example`](.env.example). There is no database, so unlike
`ci-runner` there's no `compose.yaml`.

## How it works

The web service is the **control layer**: it holds the Render API key, checks the caller's token,
validates the request, and drives the sandbox. **Render Sandboxes** is the **execution layer**: each
run gets its own new sandbox (a Firecracker microVM), which is terminated before the response goes out.

```mermaid
sequenceDiagram
    participant C as Caller (your app or agent)
    participant S as code-runner (Render web service)
    participant API as Render API
    participant SB as Sandbox (new for this run)
    C->>S: POST /run (Bearer RUNNER_TOKEN, code, files, egress, timeoutSeconds)
    S->>S: check token (constant time), validate body (400 on anything off)
    S->>API: create(plan 1c-2g, env {}, networkPolicy deny-all or allow-list, timeoutSeconds = t + 120, wait)
    API-->>S: sandbox running
    S->>SB: mkdir /work /in /out
    S->>SB: upload /work/main.py and /in/<files>
    S->>SB: exec "timeout -s KILL t python3 /work/main.py"
    SB-->>S: stdout / stderr (capped at 256 KiB each), exit code
    S->>SB: list /out, download each file (capped)
    S->>API: terminate (in finally: on success, timeout and every error)
    S-->>C: { stdout, stderr, exitCode, timedOut, files, sandboxId, durationMs }
```

| File | Does |
| --- | --- |
| `app/src/policy.ts` / `app/policy.py` | Validates the request: language, code size, files, egress hosts, timeout |
| `app/src/runner.ts` / `app/runner.py` | The sandbox lifecycle: create → upload → exec → download → terminate |
| `app/src/server.ts` / `app/server.py` | `GET /healthz`, `POST /run`, bearer-token auth, error mapping |
| `app/src/main.ts` / `app/main.py` | Reads the env, refuses to start without `RUNNER_TOKEN`, starts the server |
| `examples/*.py` | Guest programs: hello, files round-trip, network probe, env probe, infinite loop |
| `scripts/e2e.sh` | Checks every property below against a deployed service |

## Request and response

`POST /run` with `Authorization: Bearer <RUNNER_TOKEN>` and a JSON body:

| Field | Type | Default | Limits |
| --- | --- | --- | --- |
| `language` | `"python"` | (required) | Only Python in v1. |
| `code` | string | (required) | At most 64 KiB. Written to `/work/main.py` and run with `python3`. |
| `files` | `[{ path, content }]` | `[]` | At most 8 files, 1 MiB in total, UTF-8 text. `path` is a plain file name like `input.csv` (no `/`, no `..`); the file lands at `/in/<path>`. |
| `egress` | `"deny-all"` or `{ "allow": [host, …] }` | `"deny-all"` | 1 to 10 hosts. Bare lowercase hostnames (`pypi.org`), or a wildcard as the whole leftmost label (`*.example.com`). No scheme, port, path, IP address or `*` on its own. HTTPS only. |
| `timeoutSeconds` | integer | `10` | 1 to 60. |

Unknown fields are rejected, so a typo doesn't silently fall back to a default.

The response:

```json
{
  "stdout": "total: 6\n",
  "stderr": "",
  "exitCode": 0,
  "timedOut": false,
  "files": [{ "path": "result.csv", "content": "total\n6\n" }],
  "sandboxId": "sbx-…",
  "durationMs": 4210
}
```

- `stdout` and `stderr` are cut at 256 KiB each, ending in `[output truncated]` when they are.
- `exitCode` is the program's exit code, or `null` if the sandbox ended before reporting one.
- `timedOut` is `true` when the program hit `timeoutSeconds` (exit 124 or 137 from `timeout`), or the
  sandbox hit its own hard cap. Note that a program killed by `SIGKILL` for another reason, such as
  running out of memory, also exits 137 and is reported as timed out.
- `files` holds every regular file under `/out` (paths relative to `/out`), as UTF-8 text: at most
  16 files, 1 MiB each and 4 MiB in total. Larger files are skipped. Symlinks are skipped.
- `sandboxId` is the sandbox that ran the code. It is already terminated when you get it.

| Status | When |
| --- | --- |
| 200 | The code ran. A non-zero `exitCode` or `timedOut: true` is still a 200. |
| 400 | The body is invalid. `{"error": "…"}` says what to fix. |
| 401 | The bearer token is missing or wrong. Checked before the body is read. |
| 413 | The body is over 3 MiB. |
| 502 | A Render API or sandbox error. The message never contains the API key or the runner token. |

`GET /healthz` returns `{"ok": true}` without calling Render.

## Security model

| Concern | What this service does | Where |
| --- | --- | --- |
| Isolation | A new sandbox (its own microVM) per run. Nothing is reused between runs or callers. | `runner.*` |
| Secrets | The sandbox is created with `env: {}`. `RENDER_API_KEY`, `RENDER_WORKSPACE_ID` and `RUNNER_TOKEN` stay in the web service. The guest sees only the image's default variables, like `PATH` and `HOME`. | `runner.*` |
| Network | `deny-all` by default. An allow-list admits HTTPS to the hosts you name and nothing else. | `policy.*`, `runner.*` |
| Time | The program runs under `timeout -s KILL <t>`, which also kills anything it forks. The sandbox itself is created with `timeoutSeconds = t + 120`, so Render ends it even if this service dies mid-run. | `runner.*` |
| Lifecycle | `terminate()` runs in `finally` on every path. If `create()` fails before returning an ID, cleanup finds the sandbox by its unique `run-ai-code-…` name. Cleanup never throws, so it can't hide the original error. | `runner.*` |
| Resources | The smallest plan, `1c-2g`. Output, `/out` downloads and request bodies are capped, so a guest can't exhaust the service's memory. | `runner.*`, `server.*` |
| Access | `POST /run` needs `Authorization: Bearer <RUNNER_TOKEN>`, compared in constant time. The service refuses to start without the token. | `server.*`, `main.*` |
| Logs | One line per run: `sandboxId`, `exitCode`, `timedOut`, `durationMs`. Never the code or its output. | `runner.*` |

What it does **not** do, so you can decide what else you need:

- **Allow-listed hosts can receive data.** If you allow `api.example.com`, code in the sandbox can send
  whatever it computed there. Allow only what the run needs, and prefer `deny-all` with dependencies
  baked into a custom image or snapshot so untrusted runs don't need a package registry.
- **One shared token, no per-caller limits.** Anyone with `RUNNER_TOKEN` can start sandboxes, up to your
  sandbox group's concurrency limit. Put per-user auth and rate limits in front of it in production.
- **The guest has the image's normal privileges inside its own VM.** Isolation is the VM boundary, not
  a locked-down user inside it.
- **No credential brokering or scoped API keys.** The guest gets no credentials at all. If your code
  must call an authenticated API, look at the Sandboxes docs for the current status of brokered
  credentials before relying on them.
- **No session mode.** Every request is a fresh sandbox. A multi-turn code interpreter that keeps state
  between calls is a different trade-off and isn't in this example.

## Run it locally

The API runs on your machine; the sandboxes it creates run on Render. You need a Render API key for a
workspace with Sandboxes enabled.

```sh
cp .env.example .env        # then fill in RENDER_API_KEY, RENDER_WORKSPACE_ID and RUNNER_TOKEN
cd ts && make dev           # or: cd py && make dev   (both listen on localhost:3000)
```

In another terminal:

```sh
curl -s localhost:3000/run -H "Authorization: Bearer $RUNNER_TOKEN" -H 'content-type: application/json' \
  -d '{"language": "python", "code": "print(\"hello from the sandbox\")"}'
```

`make test`, `make typecheck` and `make lint` need no Render account: the unit tests use a fake SDK.

## Deploy with the Blueprint

The Blueprint is [`run-ai-code-safely/render.yaml`](render.yaml). It defines two web services,
`code-runner-ts` and `code-runner-py`, both in Oregon (where Sandboxes runs) on the `starter` plan,
with `/healthz` as the health check. Delete either one from the file if you only want one language.

1. In the Render Dashboard, choose **New > Blueprint**, pick this repo, and set the Blueprint path to
   `run-ai-code-safely/render.yaml`.
2. Enter `RENDER_API_KEY`, `RENDER_WORKSPACE_ID` and `RUNNER_TOKEN` when asked. They're `sync: false`,
   so they live only in the services' environment. Generate the token with `openssl rand -hex 32`.
3. Deploy. The TypeScript service runs `.ts` files directly on Node 22.18+, so there's no build step
   beyond `npm ci`. The Python service installs from `uv.lock` with uv.

## Verify end to end

[`scripts/e2e.sh`](scripts/e2e.sh) runs real code in real sandboxes through the deployed service and
checks each property above. It needs `curl` and `python3`.

```sh
E2E_BASE_URL=https://code-runner-ts.onrender.com RUNNER_TOKEN=... RENDER_API_KEY=... bash scripts/e2e.sh
```

Set `E2E_BASE_URL_PY` as well to run the suite against both services, with `[ts]` and `[py]` prefixes.
You can also run it on Render itself as a [one-off job](https://render.com/docs/one-off-jobs) on either
service, so the keys never leave the service's environment. For example, on `code-runner-py`:
`E2E_BASE_URL=https://code-runner-py.onrender.com E2E_LABEL=py bash ../scripts/e2e.sh`. On Render,
`COMMIT` comes from `RENDER_GIT_COMMIT`.
`RENDER_API_KEY` is used only to ask the Render API (`GET /v1/sandboxes/{id}`) whether each returned
sandbox is terminated. The script passes it to curl through a config pipe, never on the command line,
and never prints it.

Expected output (`COMMIT` and `VERIFIED_AT` are filled in on each run):

```
PASS: GET /healthz returns 200
PASS: hello.py prints the expected line and exits 0
PASS: files round-trip: input.csv in, /out/result.csv back
PASS: deny-all (the default) blocks https://example.com
PASS: allow-list [pypi.org] reaches pypi.org and still blocks example.com
PASS: infinite_loop.py with timeoutSeconds 5 times out, request under 60s
PASS: no RENDER_API_KEY, RUNNER_TOKEN, RENDER_WORKSPACE_ID or rnd_ value in the guest
PASS: every returned sandbox is terminated
PASS: POST /run without a token returns 401
PASS: POST /run with a wrong token returns 401
PASS: POST /run with an invalid body returns 400
COMMIT=<sha>
VERIFIED_AT=<YYYY-MM-DD>
```

Any `FAIL:` line comes with the response that caused it, and the script exits non-zero.

## Cost

Sandboxes bill active CPU at $0.12 per CPU-hour plus provisioned memory. On `1c-2g` that's at most
$0.158 an hour with the CPU fully busy ([pricing](https://render.com/pricing)). A run lives for a few
seconds plus its timeout, so even a 60-second infinite loop costs well under a cent. Sandboxes pricing
is beta pricing and may change. The two `starter` web services are billed as usual.

## Limits

- **Render Sandboxes is in public beta.** Behavior, limits and pricing can change.
- **Oregon only.** Sandboxes run in Oregon, which is why the Blueprint puts the services there too.
- **No private networking to your other Render services.** A sandbox can't reach a private service or
  database in your workspace. That's usually what you want for untrusted code; pass data in as
  `files` instead.
- **Concurrency** is capped per sandbox group (see [Limits](https://render.com/docs/sandboxes-limits)).
  If Render rejects a create, `/run` returns 502 with the reason.
- **Text only.** `files` and `/out` are UTF-8 text in v1. Encode binary data yourself if you need it.
- **The sandbox image** must have `python3`, GNU `timeout` (coreutils) and GNU `find` (findutils). The
  runner uses Render's default image. If you switch to a custom image, make sure it has them.

## Clean up

- Every run terminates its sandbox, and each sandbox's own timeout is the backstop. To double-check,
  list live sandboxes named `run-ai-code-…` in the Dashboard or with the SDK's `list({ name })`.
- Delete the `code-runner-ts` / `code-runner-py` services (or the whole Blueprint) in the Dashboard
  when you're done, and revoke the API key you created for them.

## Render docs used here

- [Sandboxes overview](https://render.com/docs/sandboxes) ·
  [Creating sandboxes](https://render.com/docs/sandboxes-creating): plans, `timeoutSeconds`, `env`,
  network policy · [Files](https://render.com/docs/sandboxes-files) ·
  [Limits](https://render.com/docs/sandboxes-limits)
- [TypeScript SDK](https://render.com/docs/sandboxes-sdk-typescript) ·
  [Python SDK](https://render.com/docs/sandboxes-sdk-python) ·
  [API: create sandbox](https://api-docs.render.com/reference/create-sandbox) ·
  [Blueprints](https://render.com/docs/blueprint-spec)
