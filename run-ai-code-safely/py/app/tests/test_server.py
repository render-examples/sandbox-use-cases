"""The HTTP layer: auth, validation, error mapping. The runner is swapped out; test_runner.py covers it."""

import pytest
from fastapi.testclient import TestClient

from app.policy import RunRequest
from app.runner import RunResult
from app.server import create_app, token_matches
from app.tests.fake_sdk import FakeSandboxes

TOKEN = "test-runner-token"
AUTH = {"authorization": f"Bearer {TOKEN}"}
BODY = {"language": "python", "code": "print('hi')"}
OK = RunResult(stdout="hi\n", stderr="", exitCode=0, timedOut=False, files=[], sandboxId="sbx-1", durationMs=1234)


class Recorder:
    def __init__(self, result=OK, error: Exception | None = None):
        self.calls: list[RunRequest] = []
        self.result, self.error = result, error

    def __call__(self, _sandboxes, request, _log):
        self.calls.append(request)
        if self.error:
            raise self.error
        return self.result


def client(run=None) -> tuple[TestClient, FakeSandboxes, Recorder]:
    fake = FakeSandboxes()
    run = run or Recorder()
    return TestClient(create_app(fake, TOKEN, log=lambda _line: None, run=run)), fake, run  # type: ignore[arg-type]


def test_healthz_is_200_without_sdk_calls():
    http, fake, _ = client()
    res = http.get("/healthz")
    assert (res.status_code, res.json()) == (200, {"ok": True})
    assert fake.calls == []


def test_run_without_token_is_401():
    http, _, run = client()
    assert http.post("/run", json=BODY).status_code == 401
    assert run.calls == []


@pytest.mark.parametrize("authorization", ["Bearer nope", f"Bearer {TOKEN}x", TOKEN, "Bearer ", f"Basic {TOKEN}"])
def test_run_with_wrong_token_is_401(authorization):
    http, _, run = client()
    assert http.post("/run", json=BODY, headers={"authorization": authorization}).status_code == 401
    assert run.calls == []


def test_bad_body_is_400_with_the_reason():
    http, _, run = client()
    res = http.post("/run", json={**BODY, "egress": {"allow": ["https://evil.example.com"]}}, headers=AUTH)
    assert res.status_code == 400
    assert "without a scheme" in res.json()["error"]
    assert run.calls == []


def test_invalid_json_is_400():
    http, _, _ = client()
    res = http.post("/run", content=b"{not json", headers={**AUTH, "content-type": "application/json"})
    assert (res.status_code, res.json()) == (400, {"error": "body must be valid JSON"})


def test_oversize_body_is_413():
    http, _, run = client()
    res = http.post("/run", json={**BODY, "code": "x" * (4 * 1024 * 1024)}, headers=AUTH)
    assert res.status_code == 413
    assert run.calls == []


def test_valid_run_returns_the_result():
    http, _, run = client()
    res = http.post("/run", json=BODY, headers=AUTH)
    assert res.status_code == 200
    assert res.json() == {
        "stdout": "hi\n",
        "stderr": "",
        "exitCode": 0,
        "timedOut": False,
        "files": [],
        "sandboxId": "sbx-1",
        "durationMs": 1234,
    }
    assert run.calls[0].egress == "deny-all" and run.calls[0].timeout_seconds == 10


def test_sdk_errors_are_502_without_the_api_key(monkeypatch):
    monkeypatch.setenv("RENDER_API_KEY", "rnd_leakme123")
    http, _, _ = client(Recorder(error=RuntimeError("auth failed for rnd_leakme123")))
    res = http.post("/run", json=BODY, headers=AUTH)
    assert res.status_code == 502
    assert "rnd_leakme123" not in res.text
    assert res.json() == {"error": "sandbox error: auth failed for [redacted]"}


def test_real_runner_against_the_fake_sdk():
    fake = FakeSandboxes()
    http = TestClient(create_app(fake, TOKEN, log=lambda _line: None))  # type: ignore[arg-type]
    res = http.post("/run", json=BODY, headers=AUTH)
    assert res.status_code == 200
    assert res.json()["stdout"] == "hello from the sandbox\n" and res.json()["sandboxId"] == "sbx-1"
    assert fake.live() == []


def test_refuses_to_build_without_a_token():
    with pytest.raises(ValueError, match="RUNNER_TOKEN"):
        create_app(FakeSandboxes(), "")  # type: ignore[arg-type]


def test_token_matches():
    assert token_matches(f"Bearer {TOKEN}", TOKEN)
    assert not token_matches(None, TOKEN)
    assert not token_matches(f"Bearer {TOKEN[:-1]}", TOKEN)
