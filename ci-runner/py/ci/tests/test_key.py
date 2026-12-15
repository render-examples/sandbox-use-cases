import shutil
from pathlib import Path

import pytest

from ci.config import ROOT
from ci.cost import PLANS
from ci.key import KEY_INPUTS, MAX_KEY_LENGTH, key_files, snapshot_key


@pytest.fixture
def project(tmp_path: Path) -> Path:
    for name in KEY_INPUTS:
        source, target = ROOT / name, tmp_path / name
        target.parent.mkdir(parents=True, exist_ok=True)
        if source.is_dir():
            shutil.copytree(source, target)
        else:
            shutil.copy(source, target)
    return tmp_path


def test_is_stable_for_the_same_inputs(project: Path):
    assert snapshot_key(project, "py", "4c-8g") == snapshot_key(project, "py", "4c-8g")
    assert snapshot_key(project, "py", "4c-8g") == snapshot_key(ROOT, "py", "4c-8g")


def test_has_the_documented_shape(project: Path):
    assert snapshot_key(project, "py", "4c-8g").startswith("ci-runner-py-4c-8g-")
    assert len(snapshot_key(project, "py", "4c-8g").rsplit("-", 1)[1]) == 12


def test_changes_when_the_lockfile_changes(project: Path):
    before = snapshot_key(project, "py", "4c-8g")
    (project / "uv.lock").write_text("version = 1\n")
    assert snapshot_key(project, "py", "4c-8g") != before


def test_changes_when_a_migration_is_added(project: Path):
    before = snapshot_key(project, "py", "4c-8g")
    (project / "app/migrations/999_more.sql").write_text("SELECT 1;\n")
    assert snapshot_key(project, "py", "4c-8g") != before


def test_ignores_files_outside_the_key_inputs(project: Path):
    before = snapshot_key(project, "py", "4c-8g")
    (project / "README.md").write_text("changed\n")
    assert snapshot_key(project, "py", "4c-8g") == before


def test_differs_per_plan_and_stays_within_64_characters(project: Path):
    keys = [snapshot_key(project, "py", plan) for plan in PLANS]
    assert len(set(keys)) == len(keys)
    assert all(len(key) <= MAX_KEY_LENGTH for key in keys)


def test_lists_folder_contents_as_sorted_relative_paths(project: Path):
    assert key_files(project) == ["app/migrations/001_create_todos.sql", "ci/setup.sh", "compose.yaml", "uv.lock"]
