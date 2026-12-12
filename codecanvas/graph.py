"""Incremental graph building and graph diffing."""

from __future__ import annotations

import dataclasses
import hashlib
import os
import time

from . import lang
from .config import Config
from .discover import discover
from .model import FileFacts


class Builder:
    """Keeps per-file facts across rebuilds and re-parses only files whose content changed."""

    def __init__(self, cfg: Config) -> None:
        self.cfg = cfg
        self.facts: dict[str, FileFacts] = {}
        self._stamps: dict[str, tuple[int, int]] = {}
        self.version = 0

    def scan(self) -> list[str]:
        """Re-read the repo and return the paths whose facts were added, changed or removed."""
        paths = discover(self.cfg, lang.extensions())
        changed = []
        for rel in paths:
            full = self.cfg.root / rel
            try:
                st = os.stat(full)
            except OSError:
                continue
            stamp = (st.st_mtime_ns, st.st_size)
            if self._stamps.get(rel) == stamp:
                continue
            self._stamps[rel] = stamp
            text = full.read_text(encoding="utf-8", errors="replace")
            digest = hashlib.sha1(text.encode()).hexdigest()
            old = self.facts.get(rel)
            if old is not None and old.hash == digest:
                continue
            new = lang.adapter_for(rel).extract(rel, text, self.cfg)
            if new.error and old is not None and not old.error:
                new = dataclasses.replace(old, error=new.error, hash=digest)
            self.facts[rel] = new
            changed.append(rel)
        present = set(paths)
        for rel in [r for r in self.facts if r not in present]:
            del self.facts[rel]
            self._stamps.pop(rel, None)
            changed.append(rel)
        if changed:
            self.version += 1
        return changed

    def graph(self) -> dict:
        """Resolve all current facts into a graph dict."""
        nodes: list[dict] = []
        edges: list[dict] = []
        stats: dict[str, dict] = {}
        for adapter in lang.ADAPTERS:
            facts = [f for f in self.facts.values() if f.lang == adapter.name]
            if not facts:
                continue
            n, e, s = adapter.resolve(facts)
            nodes.extend(n)
            edges.extend(e)
            stats[adapter.name] = s
        files = [
            {"path": f.path, "module": f.module, "lang": f.lang, "lines": f.lines, "error": f.error}
            for f in sorted(self.facts.values(), key=lambda f: f.path)
        ]
        return {
            "version": self.version,
            "root": str(self.cfg.root),
            "name": self.cfg.root.name,
            "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
            "files": files,
            "nodes": nodes,
            "edges": edges,
            "stats": stats,
        }


def _by_id(items: list[dict]) -> dict[str, dict]:
    return {item["id"]: item for item in items}


def diff(old: dict, new: dict) -> dict:
    """Return the patch that turns graph `old` into graph `new`."""
    patch: dict = {
        "from_version": old["version"],
        "version": new["version"],
        "files": new["files"],
        "files_changed": old["files"] != new["files"],
        "stats": new["stats"],
    }
    for key in ("nodes", "edges"):
        before, after = _by_id(old[key]), _by_id(new[key])
        patch[f"added_{key}"] = [v for k, v in after.items() if k not in before]
        patch[f"removed_{key}"] = [k for k in before if k not in after]
        patch[f"changed_{key}"] = [v for k, v in after.items() if k in before and before[k] != v]
    return patch


def patch_is_empty(patch: dict) -> bool:
    """Return whether a patch changes no nodes or edges."""
    if patch["files_changed"]:
        return False
    return not any(patch[f"{op}_{key}"] for op in ("added", "removed", "changed") for key in ("nodes", "edges"))
