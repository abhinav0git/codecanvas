"""Registry of language adapters."""

from __future__ import annotations

import os

from .python import PythonAdapter

ADAPTERS = [PythonAdapter()]


def extensions() -> set[str]:
    """Return every file extension some adapter handles."""
    return set().union(*(a.extensions for a in ADAPTERS))


def adapter_for(rel: str):
    """Return the adapter that handles a path, or None."""
    ext = os.path.splitext(rel)[1]
    return next((a for a in ADAPTERS if ext in a.extensions), None)
