import io
import subprocess
import tarfile
from pathlib import Path

from ci.sync import TestCounts, count_tests, list_files, pack_files


def make_tree(root: Path, files: dict[str, str]) -> Path:
    for name, content in files.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(content)
    return root


def git(root: Path, *args: str) -> None:
    subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@t", *args], cwd=root, check=True, capture_output=True
    )


def test_includes_committed_modified_and_untracked_but_not_ignored_or_deleted(tmp_path: Path):
    make_tree(
        tmp_path,
        {
            ".gitignore": "node_modules/\nreports/\n",
            "app/a.py": "a",
            "app/gone.py": "gone",
            "node_modules/x/index.js": "x",
            "reports/junit.xml": "<testsuites/>",
        },
    )
    git(tmp_path, "init", "-q")
    git(tmp_path, "add", ".")
    git(tmp_path, "commit", "-qm", "init")
    (tmp_path / "app/a.py").write_text("changed")
    (tmp_path / "app/new.py").write_text("untracked")
    (tmp_path / "app/gone.py").unlink()

    assert list_files(tmp_path) == [".gitignore", "app/a.py", "app/new.py"]


def test_falls_back_to_walking_the_folder_outside_a_git_repo(tmp_path: Path):
    make_tree(tmp_path, {"app/a.py": "a", "node_modules/x.js": "x", ".venv/y.py": "y", "reports/r.xml": "r"})
    assert list_files(tmp_path) == ["app/a.py"]


def test_packs_exactly_the_listed_files(tmp_path: Path):
    make_tree(tmp_path, {"a.txt": "a", "sub/b.txt": "b", "skip.txt": "s"})
    archive = pack_files(tmp_path, ["a.txt", "sub/b.txt"])
    assert archive[:2] == b"\x1f\x8b"  # gzip magic
    with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
        assert tar.getnames() == ["a.txt", "sub/b.txt"]


def test_counts_passed_failed_and_skipped_across_junit_files(tmp_path: Path):
    make_tree(
        tmp_path,
        {
            "junit-vitest.xml": """<testsuites tests="3" failures="1"><testsuite>
                <testcase name="a"/><testcase name="b"><failure message="x"/></testcase><testcase name="c"/>
            </testsuite></testsuites>""",
            "junit-e2e.xml": """<testsuites><testsuite errors="0"><testcase name="d"><skipped/></testcase>
                <testcase name="e"><error message="boom"/></testcase></testsuite></testsuites>""",
            "test-results/trace.zip": "not xml",
        },
    )
    assert count_tests(tmp_path) == TestCounts(passed=2, failed=2, skipped=1)


def test_returns_none_when_there_are_no_reports(tmp_path: Path):
    assert count_tests(tmp_path / "does-not-exist") is None
    assert count_tests(make_tree(tmp_path, {"notes.txt": ""})) is None
