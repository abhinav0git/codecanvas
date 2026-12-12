from __future__ import annotations

import os
import subprocess
from fnmatch import fnmatch
from pathlib import Path

from .config import Config

SKIP_DIRS = {".git", "node_modules", ".venv", "venv", "__pycache__", "site-packages", ".codecanvas", "dist", "build"}
GLOB_CHARS = set("*?[")


def matches(rel: str, pattern: str) -> bool:
    pattern = pattern.removeprefix("./")
    return fnmatch(rel, pattern) or fnmatch("/" + rel, pattern) or fnmatch(rel, pattern.removeprefix("**/"))


def included(rel: str, include: list[str]) -> bool:
    for entry in include:
        entry = entry.removeprefix("./").rstrip("/")
        if entry in ("", "."):
            return True
        if GLOB_CHARS & set(entry):
            if matches(rel, entry):
                return True
        elif rel == entry or rel.startswith(entry + "/"):
            return True
    return False


def _git_files(root: Path) -> list[str] | None:
    try:
        out = subprocess.run(
            ["git", "ls-files", "-co", "--exclude-standard", "-z"],
            cwd=root,
            capture_output=True,
            check=True,
        ).stdout
    except (OSError, subprocess.CalledProcessError):
        return None
    return [p for p in out.decode().split("\0") if p]


def _walk_files(root: Path) -> list[str]:
    files = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        rel_dir = Path(dirpath).relative_to(root).as_posix()
        for name in filenames:
            files.append(name if rel_dir == "." else f"{rel_dir}/{name}")
    return files


def discover(cfg: Config, extensions: set[str]) -> list[str]:
    files = _git_files(cfg.root)
    if files is None:
        files = _walk_files(cfg.root)
    excludes = cfg.all_excludes
    out = []
    for rel in files:
        if os.path.splitext(rel)[1] not in extensions:
            continue
        if not included(rel, cfg.include):
            continue
        if any(matches(rel, pat) for pat in excludes):
            continue
        if not (cfg.root / rel).is_file():
            continue
        out.append(rel)
    return sorted(out)
