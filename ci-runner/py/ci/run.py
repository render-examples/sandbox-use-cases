"""`make test-remote`: run `make test` on your working tree in a sandbox restored from the warm snapshot.

    python -m ci.run [test|warm|clean-snapshots]

Exit code: the remote `make test` exit code; 1 for runner errors; 124 if the sandbox hit its timeout;
130 on Ctrl-C. The sandbox is deleted in every case.
"""

import signal
import sys
import time
from dataclasses import dataclass

from render import Render
from render.sandbox import SandboxEndedError, SandboxWaitOptions, SnapshotNotFoundError, SyncSandboxClient

from ci.config import WORKDIR, Config, ConfigError, check_credentials, read_config
from ci.cost import format_bytes, format_seconds, format_usd, run_cost_usd
from ci.key import snapshot_key
from ci.sandbox import exec_stream, get_or_create_group, log, sandbox_name, terminate
from ci.sync import TestCounts, count_tests, fetch_reports, sync_tree
from ci.warm import clean_snapshots, warm


@dataclass
class Timings:
    wall: float = 0
    create: float = 0
    sync: float = 0
    test: float = 0
    billed: float = 0


def run_remote(sandboxes: SyncSandboxClient, config: Config) -> int:
    started = time.monotonic()
    key = snapshot_key(config.root, config.lang, config.plan)
    group = get_or_create_group(sandboxes, config.group)
    name = sandbox_name(config.lang)
    timings = Timings()

    def restore():
        return sandboxes.create(
            sandbox_group_id=group.id,
            snapshot_name=key,  # the newest available snapshot with this name
            name=name,
            plan=config.plan,  # a runtime snapshot restores only on its own plan
            timeout_seconds=config.timeout_seconds,  # hard cap: a hung test can't keep billing
            env=config.env,
            network_policy="deny-all" if config.egress == "deny-all" else None,
            wait=SandboxWaitOptions(timeout_seconds=60),
        )

    sandbox_id = None
    created_at = time.monotonic()
    exit_code = 1
    counts = None
    log(f"→ restoring {key} on {config.plan}")
    try:
        try:
            sandbox = restore()
        except SnapshotNotFoundError:
            log(f"no warm snapshot for {key}, warming (one-time, about a minute)")
            warm(sandboxes, config, group.id, key)
            created_at = time.monotonic()
            sandbox = restore()  # retry once; a second miss is a real error
        sandbox_id = sandbox.id
        timings.create = time.monotonic() - created_at
        log(f"→ sandbox {sandbox_id} ready ({format_seconds(timings.create)})")

        t = time.monotonic()
        synced = sync_tree(sandboxes, sandbox_id, config.root)
        timings.sync = time.monotonic() - t
        log(f"→ synced {synced.files} files, {format_bytes(synced.bytes)} ({format_seconds(timings.sync)})")

        log("→ make test")
        t = time.monotonic()
        exit_code = exec_stream(sandboxes, sandbox_id, f'cd "{WORKDIR}" && make test')
        timings.test = time.monotonic() - t
    finally:
        # Reports first (they show why a test failed), then the sandbox. Ctrl-C comes through here too.
        if sandbox_id:
            try:
                if fetch_reports(sandboxes, sandbox_id, config.root):
                    log("→ reports/ downloaded")
                    counts = count_tests(config.root / "reports")
            except Exception as err:  # noqa: BLE001
                log(f"! could not download reports/: {err}")
        terminate(sandboxes, sandbox_id, name)
        timings.billed = time.monotonic() - created_at
    timings.wall = time.monotonic() - started
    log(summary(exit_code, counts, timings, config))
    return exit_code


def summary(exit_code: int, counts: TestCounts | None, timings: Timings, config: Config) -> str:
    """`✓ 214 passed · 19.8s wall (create 1.9s · sync 0.6s · test 17.3s) · 4c-8g · ~$0.004`"""
    parts = []
    if exit_code != 0 and not (counts and counts.failed):
        parts.append(f"exit {exit_code}")
    if counts and counts.failed:
        parts.append(f"{counts.failed} failed")
    if counts:
        parts.append(f"{counts.passed} passed")
    if not counts and exit_code == 0:
        parts.append("passed")
    t = timings
    return (
        f"{'✓' if exit_code == 0 else '✗'} {', '.join(parts)} · {format_seconds(t.wall)} wall "
        f"(create {format_seconds(t.create)} · sync {format_seconds(t.sync)} · test {format_seconds(t.test)}) · "
        f"{config.plan} · {format_usd(run_cost_usd(config.plan, t.billed))}"
    )


def _on_sigint(_signum, _frame):
    log("✗ interrupted, cleaning up…")
    signal.signal(signal.SIGINT, signal.SIG_IGN)  # a second Ctrl-C must not cut the cleanup short
    raise KeyboardInterrupt


def main(args: list[str], sandboxes: SyncSandboxClient | None = None) -> int:
    """The CLI. `sandboxes` is injectable so the tests can pass a fake."""
    command = args[0] if args else "test"
    previous = signal.signal(signal.SIGINT, _on_sigint)
    try:
        config = read_config()
        if sandboxes is None:
            check_credentials()
            sandboxes = Render().sandboxes
        if command == "test":
            return run_remote(sandboxes, config)
        if command == "warm":
            group = get_or_create_group(sandboxes, config.group)
            key = snapshot_key(config.root, config.lang, config.plan)
            warm(sandboxes, config, group.id, key)
            return 0
        if command == "clean-snapshots":
            group = get_or_create_group(sandboxes, config.group)
            log(f"✓ deleted {clean_snapshots(sandboxes, config, group.id)} snapshots")
            return 0
        raise ConfigError(f'unknown command "{command}" (expected test, warm or clean-snapshots)')
    except KeyboardInterrupt:
        return 130
    except SandboxEndedError:
        log("✗ the sandbox ended before the tests finished (did it hit TIMEOUT_SECONDS?)")
        return 124
    except ConfigError as err:
        log(f"✗ {err}")
        return 1
    except Exception as err:  # noqa: BLE001 - the CLI reports every error the same way
        log(f"✗ error: {err}")
        return 1
    finally:
        signal.signal(signal.SIGINT, previous)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
