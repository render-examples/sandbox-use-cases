"""An in-memory stand-in for `Render().sandboxes`, with just the calls the runner makes.
Tests script what the user's code does when it runs, then inspect what happened."""

import functools
import inspect
from collections.abc import Callable, Iterator
from pathlib import Path
from types import SimpleNamespace

from render.sandbox import SandboxExecExit, SandboxExecOutput, SandboxNotFoundError, SyncSandboxClient


def same_signature_as(real: Callable):
    """Fails the test if the runner calls the fake in a way the real SDK method would reject."""

    def decorate(fake: Callable):
        signature = inspect.signature(real)

        @functools.wraps(fake)
        def wrapper(self, *args, **kwargs):
            signature.bind(self, *args, **kwargs)  # raises TypeError on a wrong or missing argument
            return fake(self, *args, **kwargs)

        return wrapper

    return decorate


def hello(_command: str) -> Iterator:
    yield SandboxExecOutput(stream="stdout", data="hello from the sandbox\n")
    yield SandboxExecExit(exit_code=0)


class FakeSandboxes:
    def __init__(self):
        self.sandboxes: dict[str, SimpleNamespace] = {}
        self.calls: list[str] = []
        self.execs: list[str] = []
        # remote path → content, for every upload.
        self.uploads: dict[str, str] = {}
        # Files the "guest" left in /out: path relative to /out → content.
        self.out: dict[str, str] = {}
        # Raised by copy_to / terminate / create, if set.
        self.upload_error: Exception | None = None
        self.terminate_error: Exception | None = None
        # Called after the sandbox exists, to simulate create failing late. Gets the new sandbox.
        self.create_error: Callable[[SimpleNamespace], Exception] | None = None
        # What `python3 /work/main.py` does. Default: prints a line and exits 0.
        self.user_code: Callable[[str], Iterator] = hello

    def live(self) -> list[str]:
        return [s.id for s in self.sandboxes.values() if s.status != "terminated"]

    def created(self) -> SimpleNamespace:
        """What the runner passed to the one `create()` call."""
        return next(iter(self.sandboxes.values()))

    @same_signature_as(SyncSandboxClient.create)
    def create(self, *, name=None, **kwargs):
        self.calls.append("create")
        sandbox = SimpleNamespace(id=f"sbx-{len(self.sandboxes) + 1}", name=name, status="running", **kwargs)
        self.sandboxes[sandbox.id] = sandbox
        if self.create_error:
            raise self.create_error(sandbox)
        return sandbox

    @same_signature_as(SyncSandboxClient.list)
    def list(self, *, name=None):
        return SimpleNamespace(sandboxes=[s for s in self.sandboxes.values() if s.name == name])

    @same_signature_as(SyncSandboxClient.from_id)
    def from_id(self, sandbox_id: str):
        sandbox = self.sandboxes.get(sandbox_id)
        if sandbox is None or sandbox.status == "terminated":
            raise SandboxNotFoundError(f"sandbox {sandbox_id} not found", status_code=404)
        return sandbox

    @same_signature_as(SyncSandboxClient.terminate)
    def terminate(self, sandbox_id: str):
        self.calls.append(f"terminate {sandbox_id}")
        if self.terminate_error:
            raise self.terminate_error
        if sandbox_id in self.sandboxes:
            self.sandboxes[sandbox_id].status = "terminated"

    @same_signature_as(SyncSandboxClient.copy_to)
    def copy_to(self, _sandbox_id, local_path, remote_path):
        self.calls.append(f"upload {remote_path}")
        if self.upload_error:
            raise self.upload_error
        self.uploads[remote_path] = Path(local_path).read_text()

    @same_signature_as(SyncSandboxClient.copy_from)
    def copy_from(self, _sandbox_id, remote_path, local_path):
        self.calls.append(f"download {remote_path}")
        Path(local_path).write_text(self.out[remote_path.removeprefix("/out/")])
        return str(local_path)

    @same_signature_as(SyncSandboxClient.exec)
    def exec(self, _sandbox_id: str, command: str) -> Iterator:
        self.execs.append(command)
        if "python3 /work/main.py" in command:
            return self.user_code(command)
        events: list = []
        if command.startswith("find /out"):
            listing = "".join(f"{len(content.encode())}\t{path}\0" for path, content in self.out.items())
            if listing:
                events.append(SandboxExecOutput(stream="stdout", data=listing))
        events.append(SandboxExecExit(exit_code=0))
        return iter(events)
