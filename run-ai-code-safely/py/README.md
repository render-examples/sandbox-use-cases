# run-ai-code-safely (Python)

A FastAPI API that runs untrusted Python in a new Render Sandbox per request: no secrets in the guest,
deny-all or allow-listed egress, a hard timeout, and terminate after every run. The
[use-case README](../README.md) explains the design, the HTTP contract and the security model.

**You need:** Python 3.12+, [uv](https://docs.astral.sh/uv/), `make`, and a Render API key for a
workspace with Sandboxes enabled. The unit tests need no Render account.

```sh
cp ../.env.example ../.env    # fill in RENDER_API_KEY, RENDER_WORKSPACE_ID, RUNNER_TOKEN

make dev                      # API on localhost:3000; sandboxes run on Render
```

```sh
curl -s localhost:3000/run -H "Authorization: Bearer $RUNNER_TOKEN" -H 'content-type: application/json' \
  -d '{"language": "python", "code": "print(\"hello from the sandbox\")", "timeoutSeconds": 5}'
```

| Target | What it does |
| --- | --- |
| `make dev` | Run the API on `localhost:3000` (`PORT` to change it) with `--reload`. Reads `../.env`. |
| `make test` | `uv run pytest -q`: unit tests for the policy, the runner and the server, against a fake SDK. |
| `make typecheck` / `make lint` | `pyright` against the real SDK's types; `ruff check` and `ruff format --check`. |
| `make e2e` | Run [`../scripts/e2e.sh`](../scripts/e2e.sh) against `E2E_BASE_URL` (default `localhost:3000`). Needs `RUNNER_TOKEN` and `RENDER_API_KEY` in your shell. |

**Layout:** `app/` holds the service: `policy.py` (request validation), `runner.py` (the sandbox
lifecycle), `server.py` (HTTP and auth) and `main.py` (startup; `uvicorn app.main:app`). `app/tests/`
holds the unit tests and `fake_sdk.py`, an in-memory stand-in for `Render().sandboxes` that fails a
test if the runner calls it in a way the real SDK's signatures would reject. There's no database, so
there's no `compose.yaml`.
