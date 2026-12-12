"""Local HTTP server: viewer assets, graph API, SSE patch stream and saved layout."""

from __future__ import annotations

import json
import mimetypes
import queue
import sys
import threading
import time
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import re
from urllib.parse import unquote, urlparse

from .config import Config
from .graph import Builder, diff, patch_is_empty

STATIC = Path(__file__).parent / "static"
HEARTBEAT_SECONDS = 15


class State:
    """Shared graph state plus the set of connected SSE clients."""

    def __init__(self, cfg: Config) -> None:
        self.cfg = cfg
        self.builder = Builder(cfg)
        self.lock = threading.Lock()
        self.clients: list[queue.Queue] = []
        self.builder.scan()
        self.graph = self.builder.graph()
        self.graph_json = json.dumps(self.graph).encode()

    def rebuild(self) -> dict | None:
        """Rescan the repo; broadcast and return the patch when anything changed."""
        with self.lock:
            changed = self.builder.scan()
            if not changed:
                return None
            new = self.builder.graph()
            patch = diff(self.graph, new)
            self.graph = new
            self.graph_json = json.dumps(new).encode()
        if patch_is_empty(patch) and not changed:
            return None
        patch["changed_files"] = changed
        payload = json.dumps(patch)
        for q in list(self.clients):
            q.put(payload)
        return patch

    @property
    def layout_path(self) -> Path:
        return self.cfg.state_dir / "layout.json"

    @property
    def stories_dir(self) -> Path:
        return self.cfg.state_dir / "stories"


# saved stories ------------------------------------------------------------------------------------
# A story is an ordered list of steps through the code, saved as plain JSON in .codecanvas/stories/ so a team can
# commit and share it. The file name is a slug of the title; the title itself lives inside the file.


def story_file(stories_dir: Path, title: str) -> Path | None:
    slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:80]
    return stories_dir / f"{slug}.json" if slug else None


def list_stories(stories_dir: Path) -> list[dict]:
    out = []
    for f in sorted(stories_dir.glob("*.json")) if stories_dir.is_dir() else []:
        try:
            data = json.loads(f.read_text())
        except (OSError, ValueError):
            continue
        if isinstance(data, dict) and isinstance(data.get("title"), str) and isinstance(data.get("steps"), list):
            out.append(data)
    return out


def make_handler(state: State) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args) -> None:
            pass

        def send_bytes(self, body: bytes, ctype: str, status: int = 200) -> None:
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self) -> None:
            path = urlparse(self.path).path
            if path == "/api/graph":
                with state.lock:
                    body = state.graph_json
                self.send_bytes(body, "application/json")
            elif path == "/api/layout":
                body = state.layout_path.read_bytes() if state.layout_path.exists() else b"{}"
                self.send_bytes(body, "application/json")
            elif path == "/api/events":
                self.stream_events()
            elif path == "/api/stories":
                self.send_bytes(json.dumps(list_stories(state.stories_dir)).encode(), "application/json")
            else:
                self.serve_static(path)

        def story_target(self) -> Path | None:
            path = urlparse(self.path).path
            if not path.startswith("/api/stories/"):
                return None
            return story_file(state.stories_dir, unquote(path[len("/api/stories/"):]))

        def do_DELETE(self) -> None:
            target = self.story_target()
            if target is None:
                self.send_bytes(b"not found", "text/plain", HTTPStatus.NOT_FOUND)
                return
            target.unlink(missing_ok=True)
            self.send_bytes(b"{}", "application/json")

        def do_PUT(self) -> None:
            if urlparse(self.path).path.startswith("/api/stories/"):
                self.put_story()
                return
            if urlparse(self.path).path != "/api/layout":
                self.send_bytes(b"not found", "text/plain", HTTPStatus.NOT_FOUND)
                return
            length = int(self.headers.get("Content-Length", 0))
            body = self.rfile.read(length)
            try:
                json.loads(body)
            except ValueError:
                self.send_bytes(b"bad json", "text/plain", HTTPStatus.BAD_REQUEST)
                return
            state.layout_path.parent.mkdir(parents=True, exist_ok=True)
            state.layout_path.write_bytes(body)
            self.send_bytes(b"{}", "application/json")

        def put_story(self) -> None:
            target = self.story_target()
            length = int(self.headers.get("Content-Length", 0))
            try:
                data = json.loads(self.rfile.read(length))
            except ValueError:
                data = None
            if target is None or not isinstance(data, dict) or not isinstance(data.get("steps"), list):
                self.send_bytes(b"bad story", "text/plain", HTTPStatus.BAD_REQUEST)
                return
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(json.dumps(data, indent=2) + "\n")
            self.send_bytes(b"{}", "application/json")

        def serve_static(self, path: str) -> None:
            rel = path.lstrip("/") or "index.html"
            target = (STATIC / rel).resolve()
            if not str(target).startswith(str(STATIC.resolve())) or not target.is_file():
                target = STATIC / "index.html"
            if not target.is_file():
                self.send_bytes(b"viewer not built: run `npm run build` in viewer/", "text/plain", 500)
                return
            ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
            self.send_bytes(target.read_bytes(), ctype)

        def stream_events(self) -> None:
            q: queue.Queue = queue.Queue()
            state.clients.append(q)
            try:
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Connection", "keep-alive")
                self.end_headers()
                self.wfile.write(f"event: hello\ndata: {state.graph['version']}\n\n".encode())
                self.wfile.flush()
                while True:
                    try:
                        payload = q.get(timeout=HEARTBEAT_SECONDS)
                        self.wfile.write(f"event: patch\ndata: {payload}\n\n".encode())
                    except queue.Empty:
                        self.wfile.write(b": ping\n\n")
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass
            finally:
                if q in state.clients:
                    state.clients.remove(q)

    return Handler


def serve(cfg: Config, host: str, port: int, watch: bool, open_browser: bool) -> int:
    """Build the graph, start the watcher and serve until interrupted."""
    sys.stdout.reconfigure(line_buffering=True)
    started = time.time()
    state = State(cfg)
    g = state.graph
    print(
        f"codecanvas: {len(g['files'])} files, {len(g['nodes'])} nodes, {len(g['edges'])} edges "
        f"in {time.time() - started:.1f}s"
    )
    observer = None
    if watch:
        from .watch import start_watcher

        def on_patch(patch: dict) -> None:
            added = len(patch["added_nodes"])
            removed = len(patch["removed_nodes"])
            changed = len(patch["changed_nodes"])
            print(f"  v{patch['version']}: {', '.join(patch['changed_files'][:3])} (+{added} -{removed} ~{changed} nodes)")

        observer = start_watcher(state, on_patch)
    server = ThreadingHTTPServer((host, port), make_handler(state))
    server.daemon_threads = True
    url = f"http://{host}:{port}/"
    print(f"codecanvas: serving {cfg.root} at {url}" + (" (watching)" if watch else ""))
    if open_browser:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        if observer is not None:
            observer.stop()
    return 0
