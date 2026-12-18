"""The control layer: a small HTTP API in front of the sandbox runner. It holds the Render API key;
the sandboxes it creates never see it."""

import hashlib
import hmac
import json
from collections.abc import Callable

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from render.sandbox import SyncSandboxClient
from starlette.concurrency import run_in_threadpool

from app.policy import RunRequest, ValidationError, parse_run_request
from app.runner import Logger, RunResult, default_log, redact, run_code

# Room for 64 KiB of code plus 1 MiB of files, with JSON escaping on top.
BODY_LIMIT_BYTES = 3 * 1024 * 1024

Runner = Callable[[SyncSandboxClient, RunRequest, Logger], RunResult]


def token_matches(header: str | None, token: str) -> bool:
    """Constant-time. Hash both sides first so the comparison doesn't depend on the lengths either."""
    given = header[len("Bearer ") :] if header and header.startswith("Bearer ") else ""
    return hmac.compare_digest(_digest(given), _digest(token))


def _digest(value: str) -> bytes:
    return hashlib.sha256(value.encode("utf-8")).digest()


def error(status: int, message: str) -> JSONResponse:
    return JSONResponse({"error": message}, status_code=status)


def create_app(
    sandboxes: SyncSandboxClient, runner_token: str, log: Logger = default_log, run: Runner = run_code
) -> FastAPI:
    if not runner_token:
        raise ValueError("RUNNER_TOKEN must be set: /run runs arbitrary code and must not be open")
    app = FastAPI()

    @app.get("/healthz")
    def healthz() -> dict:
        # No SDK call: a health check shouldn't create sandboxes or fail when the Render API is slow.
        return {"ok": True}

    @app.post("/run")
    async def run_endpoint(request: Request):
        # Auth before reading the body, so an unauthenticated caller can't make us parse 3 MiB.
        if not token_matches(request.headers.get("authorization"), runner_token):
            return error(401, "missing or wrong bearer token")
        length = request.headers.get("content-length")
        if length is not None and length.isdigit() and int(length) > BODY_LIMIT_BYTES:
            return error(413, f"body must be at most {BODY_LIMIT_BYTES} bytes")
        raw = await request.body()
        if len(raw) > BODY_LIMIT_BYTES:
            return error(413, f"body must be at most {BODY_LIMIT_BYTES} bytes")
        try:
            body = json.loads(raw) if raw else None
        except ValueError:
            return error(400, "body must be valid JSON")
        try:
            parsed = parse_run_request(body)
        except ValidationError as err:
            return error(400, str(err))
        try:
            # The SDK client is synchronous; run it off the event loop so /healthz stays responsive.
            result = await run_in_threadpool(run, sandboxes, parsed, log)
        except Exception as err:  # noqa: BLE001 - the runner already logged it
            return error(502, f"sandbox error: {redact(err)}")
        return result.to_json()

    return app
