"""Moves files between your working tree and the sandbox: the tree goes up, reports/ comes back."""

import io
import re
import shutil
import subprocess
import tarfile
import tempfile
from dataclasses import dataclass
from pathlib import Path

from render.sandbox import SyncSandboxClient

from ci.config import WORKDIR
from ci.sandbox import exec_quiet

UPLOAD_PATH = "/tmp/ci-runner-sync.tgz"
REPORTS_PATH = "/tmp/ci-runner-reports.tgz"

# Used only when the folder isn't in a git repo. Mirrors the repo's .gitignore.
IGNORED = {".git", "node_modules", ".venv", "reports", "test-results", "playwright-report", "__pycache__"}


def list_files(root: Path) -> list[str]:
    """The files to sync: tracked and untracked, minus ignored ones, exactly as `git` sees them.
    Uncommitted changes are included; that's the point. Deleted files are skipped."""
    try:
        out = subprocess.run(
            ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
            cwd=root,
            capture_output=True,
            text=True,
            check=True,
        ).stdout
        files = [f for f in out.split("\0") if f]
    except (OSError, subprocess.CalledProcessError):
        files = _walk(root, root)
    return sorted(f for f in files if (root / f).exists())


def _walk(root: Path, folder: Path) -> list[str]:
    files = []
    for path in folder.iterdir():
        if path.name in IGNORED:
            continue
        if path.is_dir() and not path.is_symlink():
            files += _walk(root, path)
        elif path.is_file():
            files.append(path.relative_to(root).as_posix())
    return files


def pack_files(root: Path, files: list[str]) -> bytes:
    """A gzipped tar of `files`."""
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz", compresslevel=6) as tar:
        for file in files:
            tar.add(root / file, arcname=file, recursive=False)
    return buffer.getvalue()


@dataclass
class Synced:
    files: int
    bytes: int


def sync_tree(sandboxes: SyncSandboxClient, sandbox_id: str, root: Path) -> Synced:
    """Uploads the working tree and unpacks it over the copy in the sandbox."""
    files = list_files(root)
    archive = pack_files(root, files)
    with tempfile.TemporaryDirectory() as tmp:
        local = Path(tmp) / "sync.tgz"
        local.write_bytes(archive)
        sandboxes.copy_to(sandbox_id, local, UPLOAD_PATH)
    code, output = exec_quiet(
        sandboxes,
        sandbox_id,
        f'mkdir -p "{WORKDIR}" && tar -xzf {UPLOAD_PATH} -C "{WORKDIR}" --no-same-owner --warning=no-timestamp'
        f" && rm {UPLOAD_PATH}",
    )
    if code != 0:
        raise RuntimeError(f"unpacking the tree failed: {output}")
    return Synced(files=len(files), bytes=len(archive))


def fetch_reports(sandboxes: SyncSandboxClient, sandbox_id: str, root: Path) -> bool:
    """Downloads reports/ (JUnit, Playwright traces) into the local reports/. Returns False if there were none."""
    code, _ = exec_quiet(sandboxes, sandbox_id, f'cd "{WORKDIR}" && test -d reports && tar -czf {REPORTS_PATH} reports')
    if code != 0:
        return False
    with tempfile.TemporaryDirectory() as tmp:
        local = Path(tmp) / "reports.tgz"
        sandboxes.copy_from(sandbox_id, REPORTS_PATH, local)
        shutil.rmtree(root / "reports", ignore_errors=True)
        with tarfile.open(local) as tar:
            if hasattr(tarfile, "data_filter"):  # Python 3.11.4+: refuse absolute paths and `..`
                tar.extractall(root, filter="data")
            else:
                tar.extractall(root)
    return True


@dataclass
class TestCounts:
    __test__ = False  # not a pytest test class

    passed: int
    failed: int
    skipped: int


def count_tests(reports_dir: Path) -> TestCounts | None:
    """Counts test cases in reports/*.xml (JUnit from Vitest, Playwright or pytest)."""
    if not reports_dir.is_dir():
        return None
    xml = "\n".join(p.read_text() for p in sorted(reports_dir.glob("*.xml")) if p.is_file())
    total = len(re.findall(r"<testcase\b", xml))
    if total == 0:
        return None
    failed = len(re.findall(r"<(?:failure|error)\b", xml))
    skipped = len(re.findall(r"<skipped\b", xml))
    return TestCounts(passed=total - failed - skipped, failed=failed, skipped=skipped)
