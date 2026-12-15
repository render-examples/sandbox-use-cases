import os
import subprocess
import sys
import time
import urllib.request

import pytest

PORT = int(os.environ.get("E2E_PORT", "3200"))


@pytest.fixture(scope="session")
def base_url():
    """Starts the app for the browser tests and stops it afterwards."""
    url = f"http://127.0.0.1:{PORT}"
    server = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "app.server:app", "--port", str(PORT), "--log-level", "warning"]
    )
    try:
        for _ in range(100):
            try:
                urllib.request.urlopen(f"{url}/healthz", timeout=1)
                break
            except OSError:
                time.sleep(0.1)
        else:
            raise RuntimeError("the app did not start")
        yield url
    finally:
        server.terminate()
        server.wait()
