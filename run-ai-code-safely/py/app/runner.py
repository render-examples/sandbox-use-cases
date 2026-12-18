"""The sandbox lifecycle for one run: create (no env, locked-down egress, hard timeout) → upload →
exec under `timeout` → collect output → download /out → terminate, always."""

import json
import os
import re
import secrets
import tempfile
import time
from collections.abc import Callable, Iterable
from dataclasses import asdict, dataclass, field
from pathlib import Path

from render.sandbox import (
    SandboxCreateWaitError,
    SandboxEndedError,
    SandboxExecExit,
    SandboxPlan,
    SandboxWaitOptions,
    SyncSandboxClient,
)

from app.policy import RunRequest, network_policy

# The smallest plan. Untrusted snippets rarely need more, and a small box caps what a runaway can burn.
PLAN: SandboxPlan = "1c-2g"

# Added to the request's timeout to get the sandbox's own `timeout_seconds`. It covers create,
# uploads and downloads. If the service dies mid-run, Render still ends the sandbox at this cap.
SANDBOX_TIMEOUT_MARGIN_SECONDS = 120

# Longest we wait for a new sandbox to be `running`.
CREATE_WAIT_SECONDS = 60

# stdout and stderr are each cut off here, so a guest printing in a loop can't exhaust our memory.
MAX_OUTPUT_BYTES = 256 * 1024
TRUNCATED_MARKER = "\n[output truncated]\n"

# Caps on what comes back from /out. Larger files and files past the count are skipped.
MAX_OUT_FILES = 16
MAX_OUT_FILE_BYTES = 1024 * 1024
MAX_OUT_TOTAL_BYTES = 4 * 1024 * 1024

# Exit codes from `timeout`: 124 when it sent the signal, 128 + 9 when the signal was KILL (see run_command).
TIMEOUT_EXIT_CODES = {124, 137}

# Creates /work, /in and /out. The default image may run commands as a non-root user, so use sudo
# when needed and hand the folders to that user.
PREPARE_COMMAND = (
    'set -e; S=""; if [ "$(id -u)" -ne 0 ]; then S=sudo; fi; '
    '$S mkdir -p /work /in /out; $S chown "$(id -u):$(id -g)" /work /in /out'
)

# NUL-separated `<size>\t<path relative to /out>` for each regular file. Symlinks are skipped.
LIST_OUT_COMMAND = f"find /out -type f -printf '%s\\t%P\\0' 2>/dev/null | head -z -n {MAX_OUT_FILES + 1}"


def run_command(timeout_seconds: int) -> str:
    """`timeout -s KILL` can't be caught or ignored by the guest. GNU timeout signals its whole
    process group, so children the code forks die too, and so does `timeout` itself. That's why
    `timeout` is not the last command: bash has to wait for it and report the kill as exit 137,
    instead of exec-ing it and leaving the exit status to however the sandbox reports a killed
    process. stdin is /dev/null so `input()` can't hang the run."""
    return f"cd /work || exit 1; timeout -s KILL {timeout_seconds} python3 /work/main.py < /dev/null; exit $?"


@dataclass
class OutputFile:
    path: str  # relative to /out
    content: str


@dataclass
class RunResult:
    """The /run response. Field names are camelCase because the JSON contract is shared with the
    TypeScript version."""

    stdout: str
    stderr: str
    # None when the run produced no exit code, because the sandbox ended mid-run.
    exitCode: int | None
    timedOut: bool
    files: list[OutputFile] = field(default_factory=list)
    sandboxId: str = ""
    durationMs: int = 0

    def to_json(self) -> dict:
        return asdict(self)


# One line per run: IDs and outcome only. Code and output can contain anything, so they stay out of logs.
Logger = Callable[[str], None]


def default_log(line: str) -> None:
    print(line, flush=True)


def sandbox_name() -> str:
    return f"run-ai-code-{secrets.token_hex(4)}"


def redact(err: BaseException | str, secret_values: Iterable[str | None] | None = None) -> str:
    """An error message that is safe to log or return: any secret this process holds, and anything
    that looks like a Render API key, is replaced. SDK messages shouldn't contain the key, but a 502
    body goes to whoever called /run, so don't rely on it."""
    if secret_values is None:
        secret_values = [os.environ.get("RENDER_API_KEY"), os.environ.get("RUNNER_TOKEN")]
    message = str(err)
    for secret in secret_values:
        if secret:
            message = message.replace(secret, "[redacted]")
    return re.sub(r"rnd_[A-Za-z0-9]+", "[redacted]", message)


class CappedText:
    """Collects a stream's text up to MAX_OUTPUT_BYTES and drops the rest."""

    def __init__(self) -> None:
        self._chunks: list[bytes] = []
        self._size = 0
        self._truncated = False

    def add(self, data: str) -> None:
        if self._truncated:
            return
        chunk = data.encode("utf-8")
        room = MAX_OUTPUT_BYTES - self._size
        if len(chunk) > room:
            chunk = chunk[:room]
            self._truncated = True
        self._chunks.append(chunk)
        self._size += len(chunk)

    def text(self) -> str:
        # A cut can land inside a multi-byte character; drop the partial bytes.
        text = b"".join(self._chunks).decode("utf-8", errors="ignore")
        return text + (TRUNCATED_MARKER if self._truncated else "")


@dataclass
class ExecOutcome:
    stdout: str
    stderr: str
    exit_code: int | None
    timed_out: bool
    ended: bool = False


def run_code(sandboxes: SyncSandboxClient, request: RunRequest, log: Logger = default_log) -> RunResult:
    started = time.monotonic()

    def elapsed_ms() -> int:
        return round((time.monotonic() - started) * 1000)

    name = sandbox_name()
    sandbox_id: str | None = None
    try:
        try:
            sandbox = sandboxes.create(
                name=name,
                plan=PLAN,
                # Hard cap on the sandbox's life, enforced by Render, not by this process.
                timeout_seconds=request.timeout_seconds + SANDBOX_TIMEOUT_MARGIN_SECONDS,
                network_policy=network_policy(request.egress),
                # Nothing from os.environ goes in. The guest can read every env value it's given, and
                # this process holds RENDER_API_KEY and RUNNER_TOKEN.
                env={},
                wait=SandboxWaitOptions(timeout_seconds=CREATE_WAIT_SECONDS),
            )
            sandbox_id = created_id = sandbox.id
        except SandboxCreateWaitError as err:
            # The sandbox exists but never reached `running`. Keep its ID so `finally` can end it.
            sandbox_id = err.sandbox_id
            raise

        checked_exec(sandboxes, created_id, PREPARE_COMMAND, "preparing /work, /in and /out")
        upload_text(sandboxes, created_id, "/work/main.py", request.code)
        for file in request.files:
            upload_text(sandboxes, created_id, f"/in/{file.path}", file.content)

        outcome = exec_user_code(sandboxes, created_id, request.timeout_seconds)
        # If the sandbox already ended there is nothing left to download.
        files = [] if outcome.ended else download_out(sandboxes, created_id)
    except Exception as err:
        log(
            json.dumps({"msg": "run failed", "sandboxId": sandbox_id, "durationMs": elapsed_ms(), "error": redact(err)})
        )
        raise
    finally:
        # Every path comes through here: success, a timeout, a failed upload, a failed exec.
        terminate(sandboxes, sandbox_id, name, log)

    duration_ms = elapsed_ms()
    log(
        json.dumps(
            {
                "msg": "run",
                "sandboxId": created_id,
                "exitCode": outcome.exit_code,
                "timedOut": outcome.timed_out,
                "durationMs": duration_ms,
            }
        )
    )
    return RunResult(
        stdout=outcome.stdout,
        stderr=outcome.stderr,
        exitCode=outcome.exit_code,
        timedOut=outcome.timed_out,
        files=files,
        sandboxId=created_id,
        durationMs=duration_ms,
    )


def exec_user_code(sandboxes: SyncSandboxClient, sandbox_id: str, timeout_seconds: int) -> ExecOutcome:
    stdout, stderr = CappedText(), CappedText()
    # Unlike the TypeScript SDK, `exec` takes no cancellation signal. The guest-side `timeout` ends
    # the command, the SDK's 45 s read timeout catches a stalled stream, and the sandbox's own
    # timeout_seconds is the final backstop.
    try:
        for event in sandboxes.exec(sandbox_id, run_command(timeout_seconds)):
            if isinstance(event, SandboxExecExit):
                return ExecOutcome(stdout.text(), stderr.text(), event.exit_code, event.exit_code in TIMEOUT_EXIT_CODES)
            (stderr if event.stream == "stderr" else stdout).add(event.data)
        raise RuntimeError("the command's output stream ended without an exit code")
    except SandboxEndedError:
        # The sandbox hit its own hard cap mid-run.
        return ExecOutcome(stdout.text(), stderr.text(), None, True, ended=True)


def exec_collect(sandboxes: SyncSandboxClient, sandbox_id: str, command: str) -> tuple[int, str, str]:
    stdout, stderr = [], []
    for event in sandboxes.exec(sandbox_id, command):
        if isinstance(event, SandboxExecExit):
            return event.exit_code, "".join(stdout), "".join(stderr)
        (stderr if event.stream == "stderr" else stdout).append(event.data)
    raise RuntimeError(f"exec ended without an exit code: {command}")


def checked_exec(sandboxes: SyncSandboxClient, sandbox_id: str, command: str, what: str) -> str:
    exit_code, stdout, stderr = exec_collect(sandboxes, sandbox_id, command)
    if exit_code != 0:
        raise RuntimeError(f"{what} failed (exit {exit_code}): {(stderr or stdout)[:500]}")
    return stdout


def upload_text(sandboxes: SyncSandboxClient, sandbox_id: str, remote_path: str, content: str) -> None:
    """The Python SDK copies from a local path, so stage the text in a private temp file first."""
    with tempfile.TemporaryDirectory() as tmp:
        local = Path(tmp) / "upload"
        local.write_text(content, encoding="utf-8")
        sandboxes.copy_to(sandbox_id, local, remote_path)


def download_out(sandboxes: SyncSandboxClient, sandbox_id: str) -> list[OutputFile]:
    """Every regular file in /out, as UTF-8 text, within the caps above."""
    listing = checked_exec(sandboxes, sandbox_id, LIST_OUT_COMMAND, "listing /out")
    entries = []
    for line in filter(None, listing.split("\0")):
        size, _, path = line.partition("\t")
        entries.append((int(size), path))
    entries.sort(key=lambda entry: entry[1])

    files: list[OutputFile] = []
    total = 0
    with tempfile.TemporaryDirectory() as tmp:
        for i, (size, path) in enumerate(entries[:MAX_OUT_FILES]):
            if size > MAX_OUT_FILE_BYTES or total + size > MAX_OUT_TOTAL_BYTES:
                continue
            local = Path(tmp) / str(i)
            sandboxes.copy_from(sandbox_id, f"/out/{path}", local)
            data = local.read_bytes()
            # copy_from has no size limit, so check again in case the file grew after the listing.
            if len(data) > MAX_OUT_FILE_BYTES:
                continue
            total += len(data)
            files.append(OutputFile(path=path, content=data.decode("utf-8", errors="replace")))
    return files


def terminate(sandboxes: SyncSandboxClient, sandbox_id: str | None, name: str, log: Logger = default_log) -> None:
    """Terminates the sandbox. Without an ID (create failed before returning one), finds it by name.
    Never raises: it runs in `finally`, where an error would hide the one that got us there. If it
    fails, the sandbox's own timeout_seconds still ends it."""
    try:
        if sandbox_id:
            ids = [sandbox_id]
        else:
            ids = [s.id for s in sandboxes.list(name=name).sandboxes if s.status != "terminated"]
        for id_ in ids:
            sandboxes.terminate(id_)
    except Exception as err:  # noqa: BLE001 - cleanup must not mask the original error
        log(
            json.dumps(
                {
                    "msg": "terminate failed; the sandbox's timeout will end it",
                    "sandbox": sandbox_id or name,
                    "error": redact(err),
                }
            )
        )
