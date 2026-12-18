"""Validates a POST /run body before anything touches Render. Everything the guest gets (code, files,
egress rules, time) passes through here, so the limits live in one place and are easy to audit."""

import re
from dataclasses import dataclass, field
from typing import Any, Literal

from render.sandbox import EgressRule, NetworkPolicy

LANGUAGES = ("python",)
MAX_CODE_BYTES = 64 * 1024
MAX_FILES = 8
MAX_FILES_TOTAL_BYTES = 1024 * 1024
MAX_FILE_NAME_LENGTH = 128
MAX_ALLOW_HOSTS = 10
MIN_TIMEOUT_SECONDS = 1
MAX_TIMEOUT_SECONDS = 60
DEFAULT_TIMEOUT_SECONDS = 10

KEYS = {"language", "code", "files", "egress", "timeoutSeconds"}

# Tells "not sent" apart from an explicit `null`, which is rejected like any other wrong type.
MISSING: Any = object()


@dataclass
class InputFile:
    path: str  # placed at /in/<path> in the sandbox
    content: str


@dataclass
class AllowList:
    allow: list[str]


Egress = Literal["deny-all"] | AllowList


@dataclass
class RunRequest:
    language: str
    code: str
    files: list[InputFile] = field(default_factory=list)
    egress: Egress = "deny-all"
    timeout_seconds: int = DEFAULT_TIMEOUT_SECONDS


class ValidationError(ValueError):
    """A bad request. The server turns it into a 400 with this message."""


def _bytes(text: str) -> int:
    return len(text.encode("utf-8"))


def parse_run_request(body: Any) -> RunRequest:
    if not isinstance(body, dict):
        raise ValidationError("body must be a JSON object")
    # Unknown fields are rejected rather than ignored: a typo like "timeout" would otherwise run with
    # the default and look like it worked.
    for key in body:
        if key not in KEYS:
            raise ValidationError(f'unknown field "{key}"')

    language, code = body.get("language"), body.get("code")
    if language not in LANGUAGES:
        raise ValidationError(f"language must be one of: {', '.join(LANGUAGES)}")
    if not isinstance(code, str) or not code:
        raise ValidationError("code must be a non-empty string")
    if _bytes(code) > MAX_CODE_BYTES:
        raise ValidationError(f"code must be at most {MAX_CODE_BYTES} bytes")

    return RunRequest(
        language=language,
        code=code,
        files=_parse_files(body.get("files", MISSING)),
        egress=_parse_egress(body.get("egress", MISSING)),
        timeout_seconds=_parse_timeout(body.get("timeoutSeconds", MISSING)),
    )


# A plain file name, like `input.csv`: no slashes, so no absolute paths, no `..` and no way to write
# outside /in/. Keeping it boring also keeps it safe to show in logs and error messages.
FILE_NAME = re.compile(r"[A-Za-z0-9_][A-Za-z0-9._-]*")


def _parse_files(files: Any) -> list[InputFile]:
    if files is MISSING:
        return []
    if not isinstance(files, list):
        raise ValidationError("files must be an array of { path, content }")
    if len(files) > MAX_FILES:
        raise ValidationError(f"files can hold at most {MAX_FILES} entries")
    seen: set[str] = set()
    total = 0
    parsed = []
    for i, file in enumerate(files):
        if (
            not isinstance(file, dict)
            or not isinstance(file.get("path"), str)
            or not isinstance(file.get("content"), str)
        ):
            raise ValidationError(f"files[{i}] must be {{ path: string, content: string }}")
        path, content = file["path"], file["content"]
        if len(path) > MAX_FILE_NAME_LENGTH or not FILE_NAME.fullmatch(path) or ".." in path:
            raise ValidationError(
                f'files[{i}].path must be a plain file name like "input.csv" '
                f'(letters, digits, ".", "_", "-"; no "/" or ".."; at most {MAX_FILE_NAME_LENGTH} characters)'
            )
        if path in seen:
            raise ValidationError(f'files[{i}].path "{path}" is listed twice')
        seen.add(path)
        total += _bytes(content)
        if total > MAX_FILES_TOTAL_BYTES:
            raise ValidationError(f"files must total at most {MAX_FILES_TOTAL_BYTES} bytes")
        parsed.append(InputFile(path=path, content=content))
    return parsed


def _parse_egress(egress: Any) -> Egress:
    if egress is MISSING or egress == "deny-all":
        return "deny-all"
    if not isinstance(egress, dict) or set(egress) != {"allow"} or not isinstance(egress["allow"], list):
        raise ValidationError('egress must be "deny-all" or { "allow": ["host", ...] }')
    allow = egress["allow"]
    if not allow:
        raise ValidationError('egress.allow is empty; use "deny-all" to block everything')
    if len(allow) > MAX_ALLOW_HOSTS:
        raise ValidationError(f"egress.allow can hold at most {MAX_ALLOW_HOSTS} hosts")
    seen: set[str] = set()
    for host in allow:
        check_host(host)
        if host in seen:
            raise ValidationError(f'egress.allow lists "{host}" twice')
        seen.add(host)
    return AllowList(allow=list(allow))


LABEL = re.compile(r"[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?")


def check_host(host: Any) -> None:
    """A bare hostname (`pypi.org`) or a leftmost wildcard (`*.githubusercontent.com`). No scheme,
    port or path: the policy matches hostnames only, and the API admits HTTPS by default. Lowercase
    only, so what you allow is exactly what the API matches. At least two labels, and the last one
    isn't numeric, which rules out `*`, `*.com`, `localhost` and IP addresses."""
    if not isinstance(host, str):
        raise ValidationError("egress.allow entries must be strings")

    def fail(why: str):
        raise ValidationError(f'egress.allow host "{host}" is invalid: {why}')

    if ":" in host or "/" in host:
        fail("use a bare hostname, without a scheme, port or path")
    if len(host) > 253:
        fail("longer than 253 characters")
    labels = host.split(".")
    first, rest = labels[0], labels[1:]
    named = rest if first == "*" else labels
    if "*" in host and (first != "*" or any("*" in label for label in rest)):
        fail('a wildcard is only allowed as the whole leftmost label, like "*.example.com"')
    if len(named) < 2:
        fail("a wildcard needs a domain under it, like *.example.com" if first == "*" else "not a domain")
    for label in named:
        if not LABEL.fullmatch(label):
            fail("labels are lowercase letters, digits and inner hyphens, 1 to 63 characters each")
    if named[-1].isdigit():
        fail("IP addresses aren't allowed; use a hostname")


def network_policy(egress: Egress) -> NetworkPolicy:
    """The SDK's network policy for an egress setting."""
    if egress == "deny-all":
        return NetworkPolicy(type="deny-all")
    assert isinstance(egress, AllowList)
    return NetworkPolicy(type="allow-list", rules=[EgressRule(domain=host, protocol="https") for host in egress.allow])


def _parse_timeout(value: Any) -> int:
    if value is MISSING:
        return DEFAULT_TIMEOUT_SECONDS
    # JSON has one number type, so 10.0 counts as whole, as it does in the TypeScript version. bool is
    # an int in Python, but `true` is not a timeout.
    whole = isinstance(value, int) or (isinstance(value, float) and value.is_integer())
    if not whole or isinstance(value, bool) or not MIN_TIMEOUT_SECONDS <= value <= MAX_TIMEOUT_SECONDS:
        raise ValidationError(
            f"timeoutSeconds must be a whole number from {MIN_TIMEOUT_SECONDS} to {MAX_TIMEOUT_SECONDS}"
        )
    return int(value)
