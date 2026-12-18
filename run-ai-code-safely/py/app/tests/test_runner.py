"""The sandbox lifecycle against a fake SDK: what goes in, what comes out, and that nothing leaks."""

import json

import pytest
from render.sandbox import (
    EgressRule,
    NetworkPolicy,
    SandboxCreateWaitError,
    SandboxEndedError,
    SandboxExecExit,
    SandboxExecOutput,
)

from app.policy import parse_run_request
from app.runner import (
    MAX_OUT_FILE_BYTES,
    MAX_OUT_FILES,
    MAX_OUTPUT_BYTES,
    SANDBOX_TIMEOUT_MARGIN_SECONDS,
    TRUNCATED_MARKER,
    OutputFile,
    redact,
    run_code,
    terminate,
)
from app.tests.fake_sdk import FakeSandboxes


@pytest.fixture
def logs() -> list[str]:
    return []


def request(**body):
    return parse_run_request({"language": "python", "code": "print(1)", **body})


def script(*events):
    return lambda _command: iter(events)


def test_creates_uploads_runs_downloads_and_terminates(logs):
    fake = FakeSandboxes()
    fake.out["result.csv"] = "total\n6\n"
    result = run_code(fake, request(files=[{"path": "input.csv", "content": "a\n1\n"}]), logs.append)

    assert result.stdout == "hello from the sandbox\n"
    assert (result.stderr, result.exitCode, result.timedOut, result.sandboxId) == ("", 0, False, "sbx-1")
    assert result.files == [OutputFile(path="result.csv", content="total\n6\n")]
    assert result.durationMs >= 0
    assert fake.uploads == {"/work/main.py": "print(1)", "/in/input.csv": "a\n1\n"}
    assert fake.execs[1] == "cd /work || exit 1; timeout -s KILL 10 python3 /work/main.py < /dev/null; exit $?"
    assert fake.calls[-1] == "terminate sbx-1"
    assert fake.live() == []


def test_small_plan_hard_timeout_and_name(logs):
    fake = FakeSandboxes()
    run_code(fake, request(timeoutSeconds=7), logs.append)
    created = fake.created()
    assert created.plan == "1c-2g"
    assert created.timeout_seconds == 7 + SANDBOX_TIMEOUT_MARGIN_SECONDS
    assert created.name.startswith("run-ai-code-") and len(created.name) == len("run-ai-code-") + 8
    assert created.wait.timeout_seconds > 0


def test_deny_all_is_the_default(logs):
    fake = FakeSandboxes()
    run_code(fake, request(), logs.append)
    assert fake.created().network_policy == NetworkPolicy(type="deny-all")


def test_allow_list_is_passed_through(logs):
    fake = FakeSandboxes()
    run_code(fake, request(egress={"allow": ["pypi.org", "*.pythonhosted.org"]}), logs.append)
    assert fake.created().network_policy == NetworkPolicy(
        type="allow-list",
        rules=[EgressRule(domain="pypi.org"), EgressRule(domain="*.pythonhosted.org")],
    )


def test_guest_env_is_empty_even_with_secrets_in_process_env(logs, monkeypatch):
    monkeypatch.setenv("RENDER_API_KEY", "rnd_supersecret")
    monkeypatch.setenv("RUNNER_TOKEN", "runner-secret")
    fake = FakeSandboxes()
    run_code(fake, request(), logs.append)
    assert fake.created().env == {}
    assert "secret" not in repr(fake.created())


@pytest.mark.parametrize(("code", "timed_out"), [(137, True), (124, True), (1, False)])
def test_timeout_exit_codes(logs, code, timed_out):
    fake = FakeSandboxes()
    fake.user_code = script(SandboxExecOutput(stream="stdout", data="looping\n"), SandboxExecExit(exit_code=code))
    result = run_code(fake, request(timeoutSeconds=5), logs.append)
    assert (result.exitCode, result.timedOut, result.stdout) == (code, timed_out, "looping\n")
    assert "timeout -s KILL 5 " in fake.execs[1]
    assert fake.live() == []


def test_sandbox_ending_mid_run_is_a_timeout_and_still_terminates(logs):
    fake = FakeSandboxes()

    def ended(_command):
        yield SandboxExecOutput(stream="stderr", data="partial\n")
        raise SandboxEndedError("sandbox sbx-1 is terminated", sandbox_status="terminated", status_code=409)

    fake.user_code = ended
    result = run_code(fake, request(), logs.append)
    assert (result.exitCode, result.timedOut, result.stderr, result.files) == (None, True, "partial\n", [])
    assert not any(call.startswith("download") for call in fake.calls)
    assert fake.calls[-1] == "terminate sbx-1"


def test_output_is_truncated_at_256_kib(logs):
    fake = FakeSandboxes()
    chunk = "x" * (100 * 1024)
    fake.user_code = script(
        *[SandboxExecOutput(stream="stdout", data=chunk) for _ in range(5)],
        SandboxExecOutput(stream="stderr", data="small"),
        SandboxExecExit(exit_code=0),
    )
    result = run_code(fake, request(), logs.append)
    assert result.stdout == "x" * MAX_OUTPUT_BYTES + TRUNCATED_MARKER
    assert result.stderr == "small"


def test_downloads_out_sorted_within_caps(logs):
    fake = FakeSandboxes()
    fake.out = {"b.txt": "b", "a.txt": "a", "nested/c.txt": "c", "huge.bin": "x" * (MAX_OUT_FILE_BYTES + 1)}
    result = run_code(fake, request(), logs.append)
    assert result.files == [
        OutputFile(path="a.txt", content="a"),
        OutputFile(path="b.txt", content="b"),
        OutputFile(path="nested/c.txt", content="c"),
    ]


def test_at_most_max_out_files(logs):
    fake = FakeSandboxes()
    fake.out = {f"f{i:02}": "x" for i in range(MAX_OUT_FILES + 5)}
    assert len(run_code(fake, request(), logs.append).files) == MAX_OUT_FILES


def test_upload_error_terminates_and_raises(logs):
    fake = FakeSandboxes()
    fake.upload_error = RuntimeError("upload refused")
    with pytest.raises(RuntimeError, match="upload refused"):
        run_code(fake, request(), logs.append)
    assert fake.calls[-1] == "terminate sbx-1"
    assert fake.live() == []


def test_exec_error_terminates_and_raises(logs):
    fake = FakeSandboxes()

    def broken(_command):
        raise RuntimeError("stream broke")
        yield  # pragma: no cover - makes this a generator

    fake.user_code = broken
    with pytest.raises(RuntimeError, match="stream broke"):
        run_code(fake, request(), logs.append)
    assert fake.live() == []


def test_sandbox_that_never_reached_running_is_terminated(logs):
    fake = FakeSandboxes()
    fake.create_error = lambda sandbox: SandboxCreateWaitError(
        f"created sandbox {sandbox.id}, but it is not running", sandbox_id=sandbox.id, cause=RuntimeError("wait")
    )
    with pytest.raises(SandboxCreateWaitError):
        run_code(fake, request(), logs.append)
    assert fake.live() == []


def test_sandbox_is_found_by_name_when_create_failed_without_an_id(logs):
    fake = FakeSandboxes()
    fake.create_error = lambda _sandbox: ConnectionError("connection reset")
    with pytest.raises(ConnectionError):
        run_code(fake, request(), logs.append)
    assert fake.live() == []


def test_one_log_line_per_run_without_code_or_output(logs):
    fake = FakeSandboxes()
    run_code(fake, request(code="print('top secret code')"), logs.append)
    assert len(logs) == 1
    line = json.loads(logs[0])
    assert line == {
        "msg": "run",
        "sandboxId": "sbx-1",
        "exitCode": 0,
        "timedOut": False,
        "durationMs": line["durationMs"],
    }
    assert "top secret" not in logs[0] and "hello from" not in logs[0]


def test_terminate_never_raises(logs):
    fake = FakeSandboxes()
    fake.terminate_error = RuntimeError("API down")
    terminate(fake, "sbx-9", "run-ai-code-x", logs.append)
    assert "API down" in logs[0]


def test_run_result_survives_a_failed_cleanup(logs):
    fake = FakeSandboxes()
    fake.terminate_error = RuntimeError("API down")
    assert run_code(fake, request(), logs.append).exitCode == 0


def test_redact():
    message = redact(RuntimeError("bad key rnd_abc123 and token t0k3n and other rnd_ZZZ9"), ["t0k3n"])
    assert message == "bad key [redacted] and token [redacted] and other [redacted]"
