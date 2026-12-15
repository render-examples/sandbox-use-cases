"""Settings for the runner. Everything comes from the environment, so `make test-remote PLAN=8c-16g` works."""

import os
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path

from ci.cost import PLANS

LANG = "py"

# The project folder: the one with the Makefile. Everything is relative to it.
ROOT = Path(__file__).resolve().parent.parent

# Where the project lives inside the sandbox. Used in shell commands, so `$HOME` expands there.
WORKDIR = "$HOME/ci-runner"

# A snapshot lives this long after its last restore. Every restore resets the clock.
SNAPSHOT_TTL_SECONDS = 7 * 24 * 60 * 60

# Warming installs Docker, browsers and deps, so it gets more time than a test run.
WARM_TIMEOUT_SECONDS = 30 * 60


class ConfigError(Exception):
    pass


@dataclass
class Config:
    root: Path
    lang: str
    plan: str
    # Name of the sandbox group that scopes our snapshots.
    group: str
    # Hard cap on a test sandbox's lifetime, so a hung test can't keep billing.
    timeout_seconds: int
    # `deny-all` cuts the restored sandbox off from the internet. Warming always needs it.
    egress: str
    # Environment for the restored sandbox. Put per-run secrets here, never in ci/setup.sh: a runtime
    # snapshot captures memory, so anything the warm sandbox saw is in the snapshot.
    env: dict[str, str] = field(default_factory=lambda: {"CI": "true"})


def read_config(env: Mapping[str, str] = os.environ) -> Config:
    plan = env.get("PLAN") or "4c-8g"
    if plan not in PLANS:
        raise ConfigError(f'PLAN must be one of {", ".join(PLANS)} (got "{plan}")')
    timeout = env.get("TIMEOUT_SECONDS") or "600"
    if not timeout.isdigit() or int(timeout) < 60:
        raise ConfigError("TIMEOUT_SECONDS must be a whole number of seconds, at least 60")
    egress = env.get("EGRESS") or "allow-all"
    if egress not in ("allow-all", "deny-all"):
        raise ConfigError(f'EGRESS must be allow-all or deny-all (got "{egress}")')
    return Config(
        root=ROOT,
        lang=LANG,
        plan=plan,
        group=env.get("SANDBOX_GROUP") or "ci-runner",
        timeout_seconds=int(timeout),
        egress=egress,
    )


def check_credentials(env: Mapping[str, str] = os.environ) -> None:
    """The SDK reads both variables itself; check them up front for a clearer message."""
    for name in ("RENDER_API_KEY", "RENDER_WORKSPACE_ID"):
        if not env.get(name):
            raise ConfigError(f"{name} is not set. See README.md#prerequisites")
