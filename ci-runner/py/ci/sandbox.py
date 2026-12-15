"""Small helpers around the Render SDK that both warm.py and run.py use."""

import secrets
import sys

from render.sandbox import SandboxExecExit, SandboxGroup, SyncSandboxClient


def log(line: str) -> None:
    print(line, flush=True)


def get_or_create_group(sandboxes: SyncSandboxClient, name: str) -> SandboxGroup:
    """Groups scope snapshot names, so every run looks in the same group. There's no get-by-name:
    list, then create."""
    for group in sandboxes.list_groups().groups:  # without a cursor, list_groups returns them all
        if group.name == name:
            return group
    return sandboxes.create_group(name)


def sandbox_name(lang: str) -> str:
    """A unique label for one sandbox. If we're interrupted before `create()` returns its ID,
    cleanup can still find the sandbox by this name."""
    return f"ci-runner-{lang}-{secrets.token_hex(4)}"


def exec_stream(sandboxes: SyncSandboxClient, sandbox_id: str, command: str) -> int:
    """Runs `command` with `bash -c` in the sandbox, streams its output live, and returns its exit code."""
    for event in sandboxes.exec(sandbox_id, command):
        if isinstance(event, SandboxExecExit):
            return event.exit_code
        stream = sys.stderr if event.stream == "stderr" else sys.stdout
        stream.write(event.data)
        stream.flush()
    raise RuntimeError(f"exec ended without an exit code: {command}")


def exec_quiet(sandboxes: SyncSandboxClient, sandbox_id: str, command: str) -> tuple[int, str]:
    """Runs `command` and returns its exit code and output without printing it."""
    output = []
    for event in sandboxes.exec(sandbox_id, command):
        if isinstance(event, SandboxExecExit):
            return event.exit_code, "".join(output)
        output.append(event.data)
    raise RuntimeError(f"exec ended without an exit code: {command}")


def terminate(sandboxes: SyncSandboxClient, sandbox_id: str | None, name: str) -> None:
    """Terminates the sandbox. Without an ID (interrupted mid-create), finds it by name instead.
    Never raises: it runs in `finally`, where an error would hide the one that got us there."""
    try:
        if sandbox_id:
            ids = [sandbox_id]
        else:
            found = sandboxes.list(name=name).sandboxes
            ids = [s.id for s in found if s.status != "terminated"]
        for id_ in ids:
            sandboxes.terminate(id_)
            log(f"→ sandbox {id_} deleted")
    except Exception as err:  # noqa: BLE001 - cleanup must not mask the original error
        log(f"! could not delete sandbox {sandbox_id or name}: {err} (its timeout will end it)")
