# Render Sandboxes: use cases

Each folder is a complete, small workflow built on [Render Sandboxes](https://render.com/docs/sandboxes).
The [docs](https://render.com/docs/sandboxes) explain each primitive on its own. These examples show how
to put them together.

| Use case | What it shows | Languages |
| --- | --- | --- |
| [`ci-runner`](ci-runner/) | Run your test suite, including Postgres and Playwright, in a sandbox restored from a warm runtime snapshot. Runs `make test` on your working tree in seconds, for a fraction of a cent, with no commit or push. | [TypeScript](ci-runner/ts/) · [Python](ci-runner/py/) |
| [`pause-resume`](pause-resume/) | Suspend a sandbox to stop paying for idle compute, then wake it with an exec, a file transfer or a request to its public URL. The same process and its in-memory state are still there. | [TypeScript](pause-resume/ts/) |

Each language folder is self-contained. You can copy it into your own repo and it works.

## Prerequisites

- A Render account with Sandboxes enabled, and an [API key](https://render.com/docs/api#1-create-an-api-key)
  exported as `RENDER_API_KEY`.
- Your workspace ID (`tea-...`, shown in your workspace settings in the Render Dashboard) exported as
  `RENDER_WORKSPACE_ID`. The SDKs need it for every sandbox call.
- For TypeScript: Node.js 22.18 or later (it runs `.ts` files directly).
- For Python: Python 3.11.4 or later and [uv](https://docs.astral.sh/uv/).
- `git`, `make` and `tar`.
- Optional, to run the tests on your laptop too: Docker, for the Postgres in `compose.yaml`.

## Links

- [Sandboxes overview](https://render.com/docs/sandboxes)
- [TypeScript SDK](https://render.com/docs/sandboxes-sdk-typescript)
- [Python SDK](https://render.com/docs/sandboxes-sdk-python)
- [API reference: create a sandbox](https://api-docs.render.com/reference/create-sandbox)

## License

[MIT](LICENSE)
