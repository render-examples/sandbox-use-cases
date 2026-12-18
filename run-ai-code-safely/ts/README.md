# run-ai-code-safely (TypeScript)

A Fastify API that runs untrusted Python in a new Render Sandbox per request: no secrets in the guest,
deny-all or allow-listed egress, a hard timeout, and terminate after every run. The
[use-case README](../README.md) explains the design, the HTTP contract and the security model.

**You need:** Node.js 22.18+ (it runs `.ts` files directly with `node`), `make`, and a Render API key
for a workspace with Sandboxes enabled. The unit tests need no Render account.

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
| `make dev` | Run the API on `localhost:3000` (`PORT` to change it), restarting on changes. Reads `../.env`. |
| `make test` | Unit tests for the policy, the runner and the server, against a fake SDK. |
| `make typecheck` / `make lint` | Type-check with `tsc` against the real SDK's types; check formatting and lint rules with Biome. |
| `make e2e` | Run [`../scripts/e2e.sh`](../scripts/e2e.sh) against `E2E_BASE_URL` (default `localhost:3000`). Needs `RUNNER_TOKEN` and `RENDER_API_KEY` in your shell. |

**Layout:** `app/src/` holds the service: `policy.ts` (request validation), `runner.ts` (the sandbox
lifecycle), `server.ts` (HTTP and auth) and `main.ts` (startup). `app/test/` holds the unit tests and
`fake-sdk.ts`, an in-memory stand-in for `new Render().sandboxes`. There's no database, so there's no
`compose.yaml`.
