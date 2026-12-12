# Contributing to codecanvas

Thanks for helping. codecanvas turns a Python repo into a live canvas: a Python backend parses the code into a graph,
and a React viewer draws it. This page covers how to set up, what to check before a pull request, and how changes get
merged.

## Set up

You need Python 3.11+ and Node 20+.

```bash
git clone https://github.com/<you>/codecanvas && cd codecanvas
python -m venv .venv && .venv/bin/pip install -e '.[dev]'
cd viewer && npm ci
```

Run it on any Python repo (this one works):

```bash
.venv/bin/codecanvas serve .        # http://127.0.0.1:7777
cd viewer && npm run dev            # viewer with hot reload, talks to the running server
```

## Where things live

| Path | What it is |
| --- | --- |
| `codecanvas/lang/python.py` | Python parser: chunks, call sites and how they resolve |
| `codecanvas/graph.py`, `model.py` | The graph the viewer draws |
| `codecanvas/server.py`, `watch.py` | HTTP API and live file watching |
| `viewer/src/` | React + React Flow viewer |
| `codecanvas/static/` | Built viewer, committed so `pip install` works without Node |
| `tests/` | pytest suite; `tests/fixtures/` is sample code the tests parse |

## Before you open a pull request

1. Keep it to one change. Small pull requests get reviewed quickly; big ones stall.
2. For anything larger than a fix, open an issue first so we can agree on the approach.
3. Run the checks. CI runs the same ones and must pass before a merge:

   ```bash
   .venv/bin/pytest -q
   cd viewer && npx tsc --noEmit && npm run build
   ```

4. If you changed the viewer, commit the rebuilt `codecanvas/static/` along with your source change.
5. Add or update a test when you change how code is parsed or resolved. Do not edit `tests/fixtures/` casually: tests
   check exact line numbers in it.
6. Describe what you changed and how you checked it. A screenshot helps for anything visual.

## How changes get merged

- `main` is protected. Every change goes through a pull request from your fork and needs a maintainer's approval and
  green CI.
- Pull requests are squash-merged, so each one becomes a single commit on `main`.
- Be kind and assume good intent in reviews and issues.

## Good places to start

Look for issues labelled
[good first issue](https://github.com/abhinav0git/codecanvas/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)
or [help wanted](https://github.com/abhinav0git/codecanvas/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22).

## Security

Please do not open a public issue for a security problem. Use **Report a vulnerability** on the repository's Security
tab instead.

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
