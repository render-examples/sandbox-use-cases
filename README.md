# Render Sandboxes: use cases

Each folder is a complete, small workflow built on [Render Sandboxes](https://render.com/docs/sandboxes).
The [docs](https://render.com/docs/sandboxes) explain each primitive on its own. These examples show how
to put them together.

| Use case | What it shows | Languages |
| --- | --- | --- |
| [`ci-runner`](ci-runner/) | Run your test suite, including Postgres and Playwright, in a sandbox restored from a warm runtime snapshot. Runs `make test` on your working tree in seconds, for a fraction of a cent, with no commit or push. | [TypeScript](ci-runner/ts/) · [Python](ci-runner/py/) |
| [`run-ai-code-safely`](run-ai-code-safely/) | Run model-written code in a disposable sandbox with no secrets, deny-all or allow-listed egress and a hard timeout, terminated after every run. A small code-runner API with a Blueprint and an end-to-end check of each property. | [TypeScript](run-ai-code-safely/ts/) · [Python](run-ai-code-safely/py/) |

Each language folder is self-contained. You can copy it into your own repo and it works.

## Prerequisites

- A Render account with Sandboxes enabled, and an [API key](https://render.com/docs/api#1-create-an-api-key)
  exported as `RENDER_API_KEY`.
- Your workspace ID (`tea-...`, shown in your workspace settings in the Render Dashboard) exported as
  `RENDER_WORKSPACE_ID`. The SDKs need it for every sandbox call.
- For TypeScript: Node.js 22.18 or later (it runs `.ts` files directly).
- For Python: Python 3.11.4 or later (3.12 or later for `run-ai-code-safely`) and [uv](https://docs.astral.sh/uv/).
- `git`, `make` and `tar`.
- Optional, to run the tests on your laptop too: Docker, for the Postgres in `compose.yaml`.

## Links

- [Sandboxes overview](https://render.com/docs/sandboxes)
- [TypeScript SDK](https://render.com/docs/sandboxes-sdk-typescript)
- [Python SDK](https://render.com/docs/sandboxes-sdk-python)
- [API reference: create a sandbox](https://api-docs.render.com/reference/create-sandbox)

## License

[MIT](LICENSE)
