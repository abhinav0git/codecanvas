from __future__ import annotations

import os

from .python import PythonAdapter

ADAPTERS = [PythonAdapter()]


def extensions() -> set[str]:
    return set().union(*(a.extensions for a in ADAPTERS))


def adapter_for(rel: str):
    ext = os.path.splitext(rel)[1]
    return next((a for a in ADAPTERS if ext in a.extensions), None)
