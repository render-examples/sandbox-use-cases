"""Starts the code-runner API: `uv run uvicorn app.main:app`. Refuses to start without RUNNER_TOKEN
(fail closed)."""

import os
import sys

from render import Render

from app.server import create_app

# RENDER_API_KEY and RENDER_WORKSPACE_ID are read by the SDK; RUNNER_TOKEN protects /run. Checking
# them here gives one clear message at boot instead of a 502 on the first request.
missing = [name for name in ("RUNNER_TOKEN", "RENDER_API_KEY", "RENDER_WORKSPACE_ID") if not os.environ.get(name)]
if missing:
    sys.exit(f"refusing to start: {', '.join(missing)} not set (see .env.example)")

app = create_app(Render().sandboxes, os.environ["RUNNER_TOKEN"])
