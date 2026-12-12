"""File watching with debounce: filesystem events trigger an incremental rebuild."""

from __future__ import annotations

import os
import threading
import time
from typing import Callable

from watchdog.events import FileSystemEvent, FileSystemEventHandler
from watchdog.observers import Observer

from . import lang
from .discover import SKIP_DIRS

DEBOUNCE_SECONDS = 0.3


class _Handler(FileSystemEventHandler):
    """Marks the repo dirty when a relevant file or directory changes."""

    def __init__(self, root: str, dirty: threading.Event) -> None:
        self.root = root
        self.dirty = dirty
        self.exts = lang.extensions()

    def relevant(self, path: str, is_dir: bool) -> bool:
        rel = os.path.relpath(path, self.root)
        if any(p in SKIP_DIRS for p in rel.split(os.sep)):
            return False
        return is_dir or os.path.splitext(path)[1] in self.exts

    def on_any_event(self, event: FileSystemEvent) -> None:
        if event.event_type in ("opened", "closed_no_write"):
            return
        if event.is_directory and event.event_type == "modified":
            return
        paths = [event.src_path, getattr(event, "dest_path", "") or ""]
        if any(p and self.relevant(os.fsdecode(p), event.is_directory) for p in paths):
            self.dirty.set()


def start_watcher(state, on_patch: Callable[[dict], None]) -> Observer:
    """Start watching the repo; rebuilds run on a background thread after events settle."""
    dirty = threading.Event()
    root = str(state.cfg.root)
    observer = Observer()
    observer.schedule(_Handler(root, dirty), root, recursive=True)
    observer.daemon = True
    observer.start()

    def loop() -> None:
        while True:
            dirty.wait()
            while True:
                dirty.clear()
                time.sleep(DEBOUNCE_SECONDS)
                if not dirty.is_set():
                    break
            try:
                patch = state.rebuild()
            except Exception as exc:  # keep watching even if one rebuild fails
                print(f"  rebuild failed: {type(exc).__name__}: {exc}")
                continue
            if patch is not None:
                on_patch(patch)

    threading.Thread(target=loop, daemon=True).start()
    return observer
