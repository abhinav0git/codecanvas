from samplepkg import compute_public
from samplepkg.helpers import *


def deep_fn():
    return compute_public(fmt(3))


@app.get("/x")
def route():
    return deep_fn()
