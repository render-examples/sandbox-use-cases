"""The snapshot key: a name that changes exactly when the snapshot's contents would."""

import hashlib
from pathlib import Path

# Everything ci/setup.sh bakes into the snapshot. Change any of these and the next run re-warms.
KEY_INPUTS = ["uv.lock", "ci/setup.sh", "compose.yaml", "app/migrations"]

# Snapshot names are at most 64 characters and can't start with `snp-`.
MAX_KEY_LENGTH = 64


def snapshot_key(root: Path, lang: str, plan: str) -> str:
    """`ci-runner-py-4c-8g-1a2b3c4d5e6f`: the plan is in the key because runtime snapshots restore
    only on their own plan."""
    digest = hashlib.sha256()
    for file in key_files(root):
        digest.update(f"{file}\0".encode())
        digest.update((root / file).read_bytes())
        digest.update(b"\0")
    key = f"ci-runner-{lang}-{plan}-{digest.hexdigest()[:12]}"
    if len(key) > MAX_KEY_LENGTH:
        raise ValueError(f"snapshot key too long: {key}")
    return key


def key_files(root: Path) -> list[str]:
    """KEY_INPUTS with folders expanded, as sorted POSIX paths relative to `root`."""
    files = []
    for name in KEY_INPUTS:
        path = root / name
        if path.is_dir():
            files += [p.relative_to(root).as_posix() for p in path.rglob("*") if p.is_file()]
        else:
            files.append(name)
    return sorted(files)
