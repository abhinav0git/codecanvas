"""`codecanvas` command line."""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path

from .config import CONFIG_NAME, load_config, write_default_config
from .graph import Builder


def _build(root: Path) -> tuple[Builder, dict]:
    cfg = load_config(root)
    builder = Builder(cfg)
    builder.scan()
    return builder, builder.graph()


def cmd_init(args: argparse.Namespace) -> int:
    """Write a starter config into the repo."""
    root = Path(args.root).resolve()
    path = root / CONFIG_NAME
    if path.exists() and not args.force:
        print(f"{path} already exists (use --force to overwrite)")
        return 1
    write_default_config(root)
    print(f"wrote {path}\nedit include/exclude if needed, then run: codecanvas serve")
    return 0


def cmd_build(args: argparse.Namespace) -> int:
    """Build the graph once and write it as JSON."""
    builder, graph = _build(Path(args.root))
    out = Path(args.out) if args.out else builder.cfg.state_dir / "graph.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(graph, indent=None if args.compact else 1))
    print(f"{len(graph['files'])} files, {len(graph['nodes'])} nodes, {len(graph['edges'])} edges -> {out}")
    return 0


def cmd_stats(args: argparse.Namespace) -> int:
    """Print how well references were resolved."""
    _, graph = _build(Path(args.root))
    kinds = Counter(n["kind"] for n in graph["nodes"])
    edges = Counter(e["kind"] for e in graph["edges"])
    print(f"files: {len(graph['files'])}  nodes: {len(graph['nodes'])}  edges: {len(graph['edges'])}")
    print("node kinds:  " + ", ".join(f"{k}={v}" for k, v in kinds.most_common()))
    print("edge kinds:  " + ", ".join(f"{k}={v}" for k, v in edges.most_common()))
    for lang_name, s in graph["stats"].items():
        total = sum(s.values()) or 1
        print(f"[{lang_name}] call sites: " + ", ".join(f"{k}={v} ({v * 100 // total}%)" for k, v in sorted(s.items(), key=lambda kv: -kv[1])))
        project = s.get("exact", 0) + s.get("self_attr", 0) + s.get("unknown", 0) + s.get("missing", 0)
        if project:
            print(f"[{lang_name}] resolved share of likely-project calls: {s.get('exact', 0) * 100 // project}%")
    broken = [f for f in graph["files"] if f["error"]]
    for f in broken:
        print(f"parse error: {f['path']}: {f['error']}")
    missing = [n for n in graph["nodes"] if n["kind"] == "missing"]
    if missing:
        print(f"missing targets ({len(missing)}): " + ", ".join(n["qualname"] for n in missing[:20]))
    if args.top:
        worst = sorted(graph["nodes"], key=lambda n: -n["unresolved"])[: args.top]
        print("most unresolved calls:")
        for n in worst:
            if n["unresolved"]:
                print(f"  {n['unresolved']:4d}  {n['id']}")
    return 0


def cmd_serve(args: argparse.Namespace) -> int:
    """Serve the live canvas."""
    from .server import serve

    cfg = load_config(Path(args.root))
    return serve(cfg, host=args.host, port=args.port, watch=not args.no_watch, open_browser=not args.no_open)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="codecanvas", description="Live canvas of a codebase.")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("init", help="write .codecanvas.toml")
    p.add_argument("root", nargs="?", default=".")
    p.add_argument("--force", action="store_true")
    p.set_defaults(func=cmd_init)

    p = sub.add_parser("build", help="build graph JSON once")
    p.add_argument("root", nargs="?", default=".")
    p.add_argument("-o", "--out")
    p.add_argument("--compact", action="store_true")
    p.set_defaults(func=cmd_build)

    p = sub.add_parser("stats", help="print resolution quality")
    p.add_argument("root", nargs="?", default=".")
    p.add_argument("--top", type=int, default=0, help="list the N nodes with most unresolved calls")
    p.set_defaults(func=cmd_stats)

    p = sub.add_parser("serve", help="serve the live canvas")
    p.add_argument("root", nargs="?", default=".")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=7777)
    p.add_argument("--no-watch", action="store_true")
    p.add_argument("--no-open", action="store_true")
    p.set_defaults(func=cmd_serve)

    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
