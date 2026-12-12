"""Core module."""
import os
from . import helpers
from .helpers import fmt, Base

LIMIT = 10
mode = os.getenv("MODE")


def compute(x, limit=LIMIT):
    """Compute things."""
    return fmt(helpers.double(x)) if x < limit else None


class Worker(Base):
    def run(self):
        self.prepare()
        self.shared()
        return compute(self.value)

    def prepare(self):
        fmt = lambda v: v
        return fmt(1)


def uses_local_import():
    from samplepkg.sub.deep import deep_fn as d
    return d()


def broken():
    from .helpers import gone
    return gone()


if __name__ == "__main__":
    compute(1)
