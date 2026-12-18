"""Request validation: every limit the guest is held to, and the messages a caller sees."""

import pytest
from render.sandbox import EgressRule, NetworkPolicy

from app.policy import (
    MAX_CODE_BYTES,
    MAX_FILES,
    MAX_FILES_TOTAL_BYTES,
    AllowList,
    InputFile,
    RunRequest,
    ValidationError,
    check_host,
    network_policy,
    parse_run_request,
)

VALID = {"language": "python", "code": "print(1)"}


def fails(body, message: str):
    with pytest.raises(ValidationError, match=message):
        parse_run_request(body)


def test_defaults_are_deny_all_ten_seconds_no_files():
    assert parse_run_request(VALID) == RunRequest(
        language="python", code="print(1)", files=[], egress="deny-all", timeout_seconds=10
    )


def test_keeps_allow_list_files_and_timeout():
    body = {**VALID, "files": [{"path": "input.csv", "content": "a,b\n"}], "egress": {"allow": ["pypi.org"]}}
    parsed = parse_run_request({**body, "timeoutSeconds": 60})
    assert parsed.files == [InputFile(path="input.csv", content="a,b\n")]
    assert parsed.egress == AllowList(allow=["pypi.org"])
    assert parsed.timeout_seconds == 60


def test_rejects_non_objects_and_unknown_fields():
    fails(None, "body must be a JSON object")
    fails([VALID], "body must be a JSON object")
    fails({**VALID, "timeout": 5}, 'unknown field "timeout"')


def test_accepts_only_python():
    fails({**VALID, "language": "bash"}, "language must be one of: python")
    fails({"code": "x"}, "language")


def test_code_is_required_and_capped_in_bytes():
    fails({"language": "python"}, "code must be a non-empty string")
    fails({**VALID, "code": ""}, "code must be a non-empty string")
    parse_run_request({**VALID, "code": "x" * MAX_CODE_BYTES})
    fails({**VALID, "code": "x" * (MAX_CODE_BYTES + 1)}, "at most 65536 bytes")
    fails({**VALID, "code": "é" * (MAX_CODE_BYTES // 2 + 1)}, "at most 65536 bytes")


@pytest.mark.parametrize("value", [1, 60, 10.0])
def test_timeout_in_range(value):
    assert parse_run_request({**VALID, "timeoutSeconds": value}).timeout_seconds == int(value)


@pytest.mark.parametrize("value", [0, 61, -1, 1.5, "10", None, True])
def test_timeout_out_of_range(value):
    fails({**VALID, "timeoutSeconds": value}, "timeoutSeconds")


@pytest.mark.parametrize(
    "path", ["../etc/passwd", "/etc/passwd", "a/b.csv", "..", ".", ".env", "a..b", "", "a b", "a\\b"]
)
def test_file_paths_must_be_plain_names(path):
    fails({**VALID, "files": [{"path": path, "content": ""}]}, "must be a plain file name")


def test_file_name_with_dots_dashes_underscores_is_fine():
    parse_run_request({**VALID, "files": [{"path": "data_1.v2-final.csv", "content": ""}]})


def test_files_count_and_total_size_are_capped():
    many = [{"path": f"f{i}", "content": ""} for i in range(MAX_FILES + 1)]
    fails({**VALID, "files": many}, "at most 8 entries")
    big = [
        {"path": "a", "content": "x" * (MAX_FILES_TOTAL_BYTES // 2)},
        {"path": "b", "content": "x" * (MAX_FILES_TOTAL_BYTES // 2 + 1)},
    ]
    fails({**VALID, "files": big}, "total at most 1048576 bytes")


def test_malformed_and_duplicate_files():
    fails({**VALID, "files": "input.csv"}, "files must be an array")
    fails({**VALID, "files": None}, "files must be an array")
    fails({**VALID, "files": [{"path": "a"}]}, r"files\[0\] must be")
    fails({**VALID, "files": [{"path": "a", "content": ""}, {"path": "a", "content": ""}]}, "listed twice")


@pytest.mark.parametrize(
    "egress", ["allow-all", None, {"allow": "pypi.org"}, {"hosts": ["pypi.org"]}, {"allow": [], "x": 1}]
)
def test_egress_shape(egress):
    fails({**VALID, "egress": egress}, "egress must be")


def test_egress_needs_one_to_ten_distinct_hosts():
    assert parse_run_request({**VALID, "egress": "deny-all"}).egress == "deny-all"
    fails({**VALID, "egress": {"allow": []}}, "egress.allow is empty")
    fails({**VALID, "egress": {"allow": [f"h{i}.example.com" for i in range(11)]}}, "at most 10 hosts")
    fails({**VALID, "egress": {"allow": ["pypi.org", "pypi.org"]}}, "twice")


@pytest.mark.parametrize(
    "host", ["pypi.org", "files.pythonhosted.org", "*.example.com", "a-b.c0.io", "xn--bcher-kva.example"]
)
def test_good_hosts(host):
    check_host(host)


@pytest.mark.parametrize(
    ("host", "message"),
    [
        ("https://pypi.org", "without a scheme, port or path"),
        ("pypi.org:443", "without a scheme, port or path"),
        ("pypi.org/simple", "without a scheme, port or path"),
        ("*", "wildcard needs a domain"),
        ("*.com", "wildcard needs a domain"),
        ("api.*.example.com", "only allowed as the whole leftmost label"),
        ("*api.example.com", "only allowed as the whole leftmost label"),
        ("*.*.example.com", "only allowed as the whole leftmost label"),
        ("PyPI.org", "lowercase"),
        ("-bad.example.com", "lowercase"),
        ("bad..example.com", "lowercase"),
        ("localhost", "not a domain"),
        ("10.0.0.1", "IP addresses"),
        ("a" * 64 + ".com", "1 to 63 characters"),
        ("a." * 127 + "com", "longer than 253"),
        (42, "must be strings"),
    ],
)
def test_bad_hosts(host, message):
    with pytest.raises(ValidationError, match=message):
        check_host(host)


def test_network_policy_shapes():
    assert network_policy("deny-all") == NetworkPolicy(type="deny-all")
    assert network_policy(AllowList(allow=["pypi.org", "*.example.com"])) == NetworkPolicy(
        type="allow-list",
        rules=[EgressRule(domain="pypi.org", protocol="https"), EgressRule(domain="*.example.com", protocol="https")],
    )
