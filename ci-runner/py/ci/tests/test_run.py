"""The run flow against a fake SDK: warm-on-miss, exit codes, and no leaked sandboxes."""

import io
import re
import signal
import tarfile
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace

import pytest
from render.sandbox import SandboxEndedError, SandboxExecError, SandboxExecExit, SandboxExecOutput

from ci.config import ROOT, read_config
from ci.key import KEY_INPUTS, snapshot_key
from ci.run import main, run_remote
from ci.tests.fake_sdk import FakeSandboxes


def config(**changes):
    return replace(read_config({}), **changes)


@pytest.fixture
def warm_fake() -> FakeSandboxes:
    fake = FakeSandboxes()
    fake.snapshots.names.append(snapshot_key(ROOT, "py", "4c-8g"))
    return fake


def test_restores_syncs_runs_make_test_and_deletes_the_sandbox(warm_fake, capsys):
    assert run_remote(warm_fake, config()) == 0
    assert len(warm_fake.calls) == 2
    assert warm_fake.calls[0].startswith("create from ci-runner-py-4c-8g-")
    assert warm_fake.calls[1] == "terminate sbx-1"
    assert warm_fake.uploads == ["/tmp/ci-runner-sync.tgz"]
    assert warm_fake.execs[-2] == 'cd "$HOME/ci-runner" && make test'
    assert warm_fake.live() == []
    out = capsys.readouterr().out
    assert re.search(
        r"✓ passed · \d+\.\ds wall \(create \d+\.\ds · sync \d+\.\ds · test \d+\.\ds\) · 4c-8g · (<\$0\.001|~\$\d\.\d{3})\n$",
        out,
    )


def test_passes_env_and_the_hard_timeout_at_restore_not_at_warm():
    fake = FakeSandboxes()
    run_remote(fake, config(egress="deny-all"))
    warm_box, test_box = fake.sandboxes.values()
    assert getattr(warm_box, "env", None) is None
    assert test_box.env == {"CI": "true"}
    assert test_box.timeout_seconds == 600
    assert test_box.network_policy == "deny-all"


def test_warms_when_the_snapshot_is_missing_then_retries_once(capsys):
    fake = FakeSandboxes()
    assert run_remote(fake, config()) == 0
    key = snapshot_key(ROOT, "py", "4c-8g")
    assert fake.calls == [
        f"create from {key}",
        "create",  # the warm sandbox
        f"snapshot {key}",
        "terminate sbx-1",
        f"create from {key}",
        "terminate sbx-2",
    ]
    assert f"no warm snapshot for {key}, warming (one-time, about a minute)\n" in capsys.readouterr().out
    assert 'cd "$HOME/ci-runner" && bash ci/setup.sh' in fake.execs
    assert fake.live() == []


def test_gives_up_if_the_snapshot_is_still_missing_after_warming():
    fake = FakeSandboxes()
    fake.snapshots.create = lambda *args, **kwargs: type("Snapshot", (), {"size_bytes": None})()
    with pytest.raises(Exception, match="not found"):
        run_remote(fake, config())
    assert len([c for c in fake.calls if c.startswith("create from")]) == 2
    assert fake.live() == []


def test_propagates_the_remote_exit_code_and_deletes_the_sandbox_on_test_failure(warm_fake, capsys):
    def failing(_command):
        yield SandboxExecOutput(stream="stderr", data="1 failed\n")
        yield SandboxExecExit(exit_code=2)

    warm_fake.make_test = failing
    assert run_remote(warm_fake, config()) == 2
    assert warm_fake.live() == []
    assert "✗ exit 2 · " in capsys.readouterr().out


def test_deletes_the_sandbox_when_the_run_raises(warm_fake):
    def crashing(_command):
        yield SandboxExecOutput(stream="stdout", data="starting\n")
        raise SandboxEndedError("sandbox terminated", sandbox_status="terminated")

    warm_fake.make_test = crashing
    with pytest.raises(SandboxEndedError):
        run_remote(warm_fake, config())
    assert warm_fake.calls[-1] == "terminate sbx-1"
    assert warm_fake.live() == []


def test_downloads_reports_and_counts_the_tests(tmp_path: Path, capsys):
    for name in KEY_INPUTS:
        path = tmp_path / name / "001.sql" if name == "app/migrations" else tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(name)
    archive = io.BytesIO()
    with tarfile.open(fileobj=archive, mode="w:gz") as tar:
        xml = b'<testcase name="a"/><testcase name="b"><failure/></testcase>'
        info = tarfile.TarInfo("reports/junit.xml")
        info.size = len(xml)
        tar.addfile(info, io.BytesIO(xml))
    fake = FakeSandboxes()
    fake.snapshots.names.append(snapshot_key(tmp_path, "py", "4c-8g"))
    fake.reports = archive.getvalue()
    fake.make_test = lambda _command: iter([SandboxExecExit(exit_code=1)])

    assert run_remote(fake, config(root=tmp_path)) == 1
    assert (tmp_path / "reports/junit.xml").exists()
    out = capsys.readouterr().out
    assert "→ reports/ downloaded\n" in out
    assert "✗ 1 failed, 1 passed · " in out


def test_main_returns_130_and_deletes_the_sandbox_on_ctrl_c(warm_fake, capsys):
    def interrupted(_command):
        yield SandboxExecOutput(stream="stdout", data="running…\n")
        signal.raise_signal(signal.SIGINT)  # what the terminal sends on Ctrl-C
        yield SandboxExecExit(exit_code=0)  # never reached

    warm_fake.make_test = interrupted
    handler = signal.getsignal(signal.SIGINT)
    assert main(["test"], warm_fake) == 130
    assert "✗ interrupted, cleaning up…\n" in capsys.readouterr().out
    assert warm_fake.live() == []
    assert signal.getsignal(signal.SIGINT) is handler


def test_main_finds_and_deletes_the_sandbox_by_name_on_ctrl_c_before_create_returns(warm_fake):
    warm_fake.interrupt_during_create = True
    assert main(["test"], warm_fake) == 130
    assert len(warm_fake.sandboxes) == 1
    assert warm_fake.live() == []


def test_main_returns_124_when_the_sandbox_hits_its_timeout(warm_fake):
    def timed_out(_command):
        raise SandboxEndedError("sandbox terminated", sandbox_status="terminated")
        yield

    warm_fake.make_test = timed_out
    assert main(["test"], warm_fake) == 124
    assert warm_fake.live() == []


def stream_stops(_command):
    yield SandboxExecOutput(stream="stdout", data="hanging…\n")
    raise SandboxExecError("sandbox exec stream ended without an exit event")


def test_main_returns_124_when_the_exec_stream_just_stops_because_the_sandbox_timed_out(warm_fake, monkeypatch, capsys):
    monkeypatch.setattr("ci.sandbox.time.sleep", lambda _seconds: None)
    # What the real API does: `running` for a moment after the stream closes, then `terminated`.
    real_from_id, checks = warm_fake.from_id, []

    def from_id(sandbox_id):
        checks.append(sandbox_id)
        sandbox = real_from_id(sandbox_id)
        return replace_status(sandbox, "terminated" if len(checks) > 1 else "running")

    monkeypatch.setattr(warm_fake, "from_id", from_id)
    warm_fake.make_test = stream_stops
    assert main(["test"], warm_fake) == 124
    assert len(checks) == 2
    assert "did it hit TIMEOUT_SECONDS?" in capsys.readouterr().out
    assert warm_fake.live() == []


def test_main_returns_1_when_the_exec_stream_drops_but_the_sandbox_is_still_running(warm_fake, monkeypatch):
    sleeps = []
    monkeypatch.setattr("ci.sandbox.time.sleep", sleeps.append)
    warm_fake.make_test = stream_stops
    assert main(["test"], warm_fake) == 1
    assert sum(sleeps) == 5.0  # gave up after ENDED_CHECK_SECONDS
    assert warm_fake.live() == []


def replace_status(sandbox, status):
    return SimpleNamespace(**{**vars(sandbox), "status": status})


def test_main_returns_1_with_a_message_for_bad_settings(monkeypatch, capsys):
    monkeypatch.setenv("PLAN", "3c-6g")
    assert main(["test"], FakeSandboxes()) == 1
    assert "✗ PLAN must be one of 1c-2g, 2c-4g, 4c-8g, 8c-16g" in capsys.readouterr().out


def test_main_deletes_only_this_languages_snapshots(capsys):
    fake = FakeSandboxes()
    fake.snapshots.names += ["ci-runner-py-4c-8g-aaa", "ci-runner-ts-4c-8g-bbb", "ci-runner-py-2c-4g-ccc"]
    assert main(["clean-snapshots"], fake) == 0
    assert fake.calls == ["delete snp-1", "delete snp-3"]
    assert "✓ deleted 2 snapshots\n" in capsys.readouterr().out
