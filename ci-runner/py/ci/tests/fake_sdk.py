"""An in-memory stand-in for `Render().sandboxes`, with just the calls the runner makes.
Tests script what each `exec` does and then inspect what happened."""

import signal
from collections.abc import Callable, Iterator
from types import SimpleNamespace

from render.sandbox import SandboxExecExit, SandboxExecOutput, SnapshotNotFoundError


def passing_make_test(_command: str) -> Iterator:
    yield SandboxExecOutput(stream="stdout", data="tests ran\n")
    yield SandboxExecExit(exit_code=0)


class FakeSandboxes:
    def __init__(self):
        self.groups: list[SimpleNamespace] = []
        self.snapshots = FakeSnapshots(self)
        self.sandboxes: dict[str, SimpleNamespace] = {}
        self.calls: list[str] = []
        self.execs: list[str] = []
        self.uploads: list[str] = []
        # Archive returned for `copy_from(reports)`, if any.
        self.reports: bytes | None = None
        # Simulates Ctrl-C after the sandbox exists but before `create()` returns its ID.
        self.interrupt_during_create = False
        # What `make test` does. Default: prints a line and exits 0.
        self.make_test: Callable[[str], Iterator] = passing_make_test

    def live(self) -> list[str]:
        return [s.id for s in self.sandboxes.values() if s.status != "terminated"]

    def list_groups(self):
        return SimpleNamespace(groups=list(self.groups), next_cursor=None)

    def create_group(self, name: str):
        group = SimpleNamespace(id=f"sbg-{len(self.groups) + 1}", name=name)
        self.groups.append(group)
        return group

    def create(self, *, snapshot_name=None, name=None, **kwargs):
        self.calls.append(f"create from {snapshot_name}" if snapshot_name else "create")
        if snapshot_name and snapshot_name not in self.snapshots.names:
            raise SnapshotNotFoundError(f"snapshot {snapshot_name} not found", status_code=404)
        sandbox = SimpleNamespace(
            id=f"sbx-{len(self.sandboxes) + 1}", name=name, status="running", snapshot_name=snapshot_name, **kwargs
        )
        self.sandboxes[sandbox.id] = sandbox
        if self.interrupt_during_create:
            signal.raise_signal(signal.SIGINT)
        return sandbox

    def list(self, *, name=None):
        return SimpleNamespace(sandboxes=[s for s in self.sandboxes.values() if s.name == name])

    def terminate(self, sandbox_id: str):
        self.calls.append(f"terminate {sandbox_id}")
        if sandbox_id in self.sandboxes:
            self.sandboxes[sandbox_id].status = "terminated"

    def copy_to(self, _sandbox_id, _local_path, remote_path):
        self.uploads.append(remote_path)

    def copy_from(self, _sandbox_id, _remote_path, local_path):
        with open(local_path, "wb") as f:
            f.write(self.reports or b"")
        return str(local_path)

    def exec(self, _sandbox_id: str, command: str) -> Iterator:
        self.execs.append(command)
        if command.endswith("make test"):
            return self.make_test(command)
        failed = "tar -czf /tmp/ci-runner-reports.tgz" in command and not self.reports
        return iter([SandboxExecExit(exit_code=1 if failed else 0)])


class FakeSnapshots:
    def __init__(self, parent: FakeSandboxes):
        self.parent = parent
        self.names: list[str] = []

    def create(self, sandbox_id, *, name, **_kwargs):
        self.parent.calls.append(f"snapshot {name}")
        self.names.append(name)
        return SimpleNamespace(id=f"snp-{len(self.names)}", name=name, size_bytes=1_500_000_000)

    def list(self, *, sandbox_group_id, cursor=None, limit=None):
        snapshots = [SimpleNamespace(id=f"snp-{i + 1}", name=n) for i, n in enumerate(self.names)]
        return SimpleNamespace(snapshots=snapshots, next_cursor=None)

    def delete(self, *, sandbox_group_id, snapshot_id):
        self.parent.calls.append(f"delete {snapshot_id}")
