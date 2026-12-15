"""Builds the warm snapshot: a sandbox with Docker, Postgres, deps and browsers installed and running.
Runs only when the snapshot key changes (or on `make warm`)."""

import time

from render.sandbox import SandboxWaitOptions, SnapshotNotReadyError, SyncSandboxClient

from ci.config import SNAPSHOT_TTL_SECONDS, WARM_TIMEOUT_SECONDS, WORKDIR, Config
from ci.cost import format_bytes, format_seconds, format_usd, run_cost_usd, storage_usd_per_month
from ci.sandbox import exec_stream, log, sandbox_name, terminate
from ci.sync import sync_tree


def warm(sandboxes: SyncSandboxClient, config: Config, group_id: str, key: str) -> None:
    started = time.monotonic()
    name = sandbox_name(config.lang)
    sandbox_id = None
    log(f"→ warming {key} on {config.plan}")
    try:
        # No `env` here: whatever this sandbox sees ends up in the snapshot.
        sandbox = sandboxes.create(
            sandbox_group_id=group_id,
            name=name,
            plan=config.plan,
            timeout_seconds=WARM_TIMEOUT_SECONDS,
            wait=SandboxWaitOptions(timeout_seconds=120),
        )
        sandbox_id = sandbox.id
        log(f"→ sandbox {sandbox_id} ready ({format_seconds(time.monotonic() - started)})")

        sync_started = time.monotonic()
        synced = sync_tree(sandboxes, sandbox_id, config.root)
        sync_seconds = time.monotonic() - sync_started
        log(f"→ synced {synced.files} files, {format_bytes(synced.bytes)} ({format_seconds(sync_seconds)})")

        log("→ ci/setup.sh")
        setup = exec_stream(sandboxes, sandbox_id, f'cd "{WORKDIR}" && bash ci/setup.sh')
        if setup != 0:
            raise RuntimeError(f"ci/setup.sh exited {setup}")

        # One full run warms the interpreter, the page cache and the test tools' caches. The snapshot keeps them.
        log("→ make test (warm-up run)")
        test = exec_stream(sandboxes, sandbox_id, f'cd "{WORKDIR}" && make test')
        if test != 0:
            log(f"! warm-up run exited {test}; snapshotting anyway")

        snapshot_started = time.monotonic()
        snapshot = sandboxes.snapshots.create(
            sandbox_id,
            kind="runtime",  # memory too: Docker and Postgres are running when we restore
            name=key,
            ttl_seconds=SNAPSHOT_TTL_SECONDS,  # unused snapshots expire on their own; no cleanup job
            wait=SandboxWaitOptions(timeout_seconds=600),
        )
        size = ""
        if snapshot.size_bytes:
            storage = format_usd(storage_usd_per_month(snapshot.size_bytes))
            size = f", {format_bytes(snapshot.size_bytes)}, {storage}/month"
        log(f"→ snapshot {key} captured ({format_seconds(time.monotonic() - snapshot_started)}{size})")
    finally:
        terminate(sandboxes, sandbox_id, name)
    seconds = time.monotonic() - started
    cost = format_usd(run_cost_usd(config.plan, seconds))
    log(f"✓ warmed {key} in {format_seconds(seconds)} · {config.plan} · {cost}")


def clean_snapshots(sandboxes: SyncSandboxClient, config: Config, group_id: str) -> int:
    """Deletes this language's snapshots in the group. Rarely needed: snapshots expire after their TTL."""
    prefix = f"ci-runner-{config.lang}-"
    deleted = 0
    cursor = None
    while True:
        page = sandboxes.snapshots.list(sandbox_group_id=group_id, cursor=cursor, limit=100)
        for snapshot in page.snapshots:
            if not (snapshot.name or "").startswith(prefix):
                continue
            try:
                sandboxes.snapshots.delete(sandbox_group_id=group_id, snapshot_id=snapshot.id)
                log(f"→ deleted {snapshot.id} {snapshot.name}")
                deleted += 1
            except SnapshotNotReadyError:
                log(f"! skipped {snapshot.id} {snapshot.name}: still being captured")
        if not page.snapshots:  # a short page isn't the last one; only an empty page is
            return deleted
        cursor = page.next_cursor
