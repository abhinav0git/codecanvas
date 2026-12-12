"""Loading and writing `.codecanvas.toml`."""

from __future__ import annotations

import tomllib
from dataclasses import dataclass, field
from pathlib import Path

CONFIG_NAME = ".codecanvas.toml"
STATE_DIR = ".codecanvas"

DEFAULT_EXCLUDE = [
    "**/node_modules/**",
    "**/.venv/**",
    "**/venv/**",
    "**/__pycache__/**",
    "**/site-packages/**",
    "**/.git/**",
    "**/dist/**",
    "**/build/**",
    "**/.codecanvas/**",
]

DEFAULT_ENTRYPOINT_DECORATORS = [
    "*.get",
    "*.post",
    "*.put",
    "*.patch",
    "*.delete",
    "*.route",
    "*.api_route",
    "*.websocket",
    "*.create_function",
    "*.task",
    "*.command",
    "*.on_event",
    "*.middleware",
    "*.exception_handler",
]


@dataclass
class Config:
    """Effective settings for one repo."""

    root: Path
    include: list[str] = field(default_factory=lambda: ["."])
    exclude: list[str] = field(default_factory=list)
    source_roots: list[str] = field(default_factory=lambda: ["."])
    entrypoint_decorators: list[str] = field(default_factory=lambda: list(DEFAULT_ENTRYPOINT_DECORATORS))

    @property
    def state_dir(self) -> Path:
        """Return the per-repo state directory."""
        return self.root / STATE_DIR

    @property
    def all_excludes(self) -> list[str]:
        """Return default excludes plus the user's excludes."""
        return DEFAULT_EXCLUDE + self.exclude


def detect_source_roots(root: Path) -> list[str]:
    """Return source roots for module naming: `src` when it holds packages, plus the repo root."""
    roots = ["."]
    src = root / "src"
    if src.is_dir() and any((p / "__init__.py").exists() for p in src.iterdir() if p.is_dir()):
        roots.insert(0, "src")
    return roots


def load_config(root: Path) -> Config:
    """Read `.codecanvas.toml` under root, falling back to detected defaults."""
    root = root.resolve()
    cfg = Config(root=root, source_roots=detect_source_roots(root))
    path = root / CONFIG_NAME
    if not path.exists():
        return cfg
    data = tomllib.loads(path.read_text())
    section = data.get("codecanvas", data)
    for key in ("include", "exclude", "source_roots", "entrypoint_decorators"):
        if key in section:
            setattr(cfg, key, list(section[key]))
    return cfg


def write_default_config(root: Path) -> Path:
    """Write a starter `.codecanvas.toml` and return its path."""
    roots = detect_source_roots(root)
    body = f"""[codecanvas]
# Paths (dirs, files or globs) to scan, relative to this file.
include = ["."]
# Globs to skip on top of the defaults (node_modules, venvs, build output, ...).
exclude = ["**/tests/**", "**/migrations/**"]
# Directories that module names are computed from (e.g. "src" for src-layout packages).
source_roots = {roots!r}
# Decorators (fnmatch patterns on the decorator name) that mark entrypoints.
# entrypoint_decorators = ["*.get", "*.post", "*.task"]
""".replace("'", '"')
    path = root / CONFIG_NAME
    path.write_text(body)
    return path
