import {
  Background,
  BackgroundVariant,
  ControlButton,
  Controls,
  Panel,
  PanOnScrollMode,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useOnViewportChange,
  useReactFlow,
  useStore,
  type Node,
  type Viewport,
} from "@xyflow/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type React from "react";
import {
  CARD_W,
  cardCode,
  cardRowY,
  cardSize,
  fileLinks,
  layoutFrames,
  placeNear,
  resolveOverlaps,
  type FrameLayout,
} from "./layout";
import { LineLayer, type Line } from "./edges";
import { folderRects, folderTree } from "./foldermap";
import { DIR, FOLDER_ZOOM, filesUnder, folderBundles, groupAround, groupDeps, levelPath } from "./levels";
import { FolderPanel } from "./GroupPanel";
import { flyTo } from "./fly";
import { ViewMenu } from "./viewmenu";
import { folderMap } from "./foldermap";
import { arrangeByConnections, computeHubs, hubUses } from "./graphmodel";
import { CODE_ZOOM, FolderLabels, nodeTypes, OVERVIEW_ZOOM, type FolderLabel } from "./nodes";
import { setThumbSource, type ThumbItem } from "./thumbs";
import { setDraggingFrame, TileLayer } from "./tiles";
import { geometry, localPath, RouteStore, throughPath } from "./routing";
import { setMarks, type Mark } from "./marks";
import { Minimap } from "./Minimap";
import { Peek } from "./peek";
import { OffscreenPointers } from "./pointers";
import { StepBadges, type Badge } from "./badges";
import { FlowsMenu } from "./flows";
import { buildFlow, callsInOrder, entryPoints, indexEdges, type Story } from "./story";
import { TraceDock } from "./TraceDock";
import { BundlePanel, SidePanel } from "./SidePanel";
import { EDGE_KINDS, type GEdge, type GNode, type Graph, type Patch, type Rect, type XY } from "./types";

type Toast = { id: number; text: string; target?: string; tone: "add" | "change" | "remove" | "error"; leaving?: boolean };

const DEFAULT_KINDS = ["calls", "instantiates", "inherits"];
const LAYOUT_VERSION = 7;
type Arrange = "connections" | "folders";

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = () => setMatches(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}
type SavedLayout = { version?: number; mode?: Arrange; frames?: Record<string, XY> };
const PULSE_MS = 4000;
/** Extra area around the viewport (as a fraction of its size) whose frames get their cards mounted. */
const DETAIL_MARGIN = 0.3;
/** Open frames close once they are this much further away (as a fraction of the viewport). */
const KEEP_MARGIN = 0.7;
/** Frames this far around the viewport (fraction of its size) are rendered, even without their cards. */
const SHOW_MARGIN = 0.6;
/** Most cards mounted in one animation frame while zooming or panning into new code. */
const MOUNT_BUDGET = 120;
/** Longest stretch of routing work done at once, so the page stays responsive. */
const ROUTE_SLICE_MS = 10;

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable */
  }
}

function applyPatch(g: Graph, p: Patch): Graph {
  const nodes = new Map(g.nodes.map((n) => [n.id, n]));
  p.removed_nodes.forEach((id) => nodes.delete(id));
  [...p.added_nodes, ...p.changed_nodes].forEach((n) => nodes.set(n.id, n));
  const edges = new Map(g.edges.map((e) => [e.id, e]));
  p.removed_edges.forEach((id) => edges.delete(id));
  [...p.added_edges, ...p.changed_edges].forEach((e) => edges.set(e.id, e));
  return { ...g, version: p.version, files: p.files, stats: p.stats, nodes: [...nodes.values()], edges: [...edges.values()] };
}


function rectsOf(positions: Map<string, XY>, layout: FrameLayout): Map<string, Rect> {
  const rects = new Map<string, Rect>();
  for (const [id, p] of positions) {
    const s = layout.size.get(id);
    if (s) rects.set(id, { x: p.x, y: p.y, w: s.w, h: s.h });
  }
  return rects;
}

/** Hub targets, the "uses …" notes they produce on cards, and the frame layout that makes room for those notes. */
function viewOf(g: Graph) {
  const hubs = computeHubs(g.nodes, g.edges);
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const notes = hubUses(g.edges, hubs, byId);
  const layout = layoutFrames(g.nodes, new Set(notes.keys()));
  return { hubs, notes, layout };
}

/** Generated frame positions for the chosen arrangement. */
function arrange(mode: Arrange, g: Graph, layout: FrameLayout, hubs: Map<string, number>): Map<string, XY> {
  const modules = visibleModules(g.nodes, layout);
  const sizes = new Map(modules.map((id) => [id, layout.size.get(id)!]));
  if (mode === "folders") return folderMap(sizes, pathsOf(g), g.nodes, g.edges).frames;
  return arrangeByConnections(sizes, g.nodes, g.edges, hubs);
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
}

function Canvas() {
  const rf = useReactFlow();
  const [graph, setGraph] = useState<Graph | null>(null);
  const [positions, setPositions] = useState<Map<string, XY>>(new Map());
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const overview = useStore((st) => st.transform[2] < OVERVIEW_ZOOM);
  /** Code too small to read: each file's picture draws it, cards are see-through boxes on top. */
  const outline = useStore((st) => st.transform[2] < CODE_ZOOM);
  // whole-number steps so labels re-style a handful of times per zoom gesture, not every frame
  const invZoom = useStore((st) => (st.transform[2] < OVERVIEW_ZOOM ? Math.round(1 / st.transform[2]) : 1));
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [pulse, setPulse] = useState<Set<string>>(new Set());
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [live, setLive] = useState<"connecting" | "live" | "offline">("connecting");
  const [kinds, setKinds] = useState<Set<string>>(() => new Set(load<string[]>("cc.kinds.v2", [...DEFAULT_KINDS])));
  const [showHubs, setShowHubs] = useState<boolean>(() => load("cc.hubs", false));
  /** The code peek under the pointer at outline zoom; P turns it on and off. */
  const [peekOn, setPeekOn] = useState<boolean>(() => load("cc.peek", true));
  const togglePeek = useCallback(() => {
    setPeekOn((on) => {
      save("cc.peek", !on);
      return !on;
    });
  }, []);
  const [mode, setMode] = useState<Arrange>(() => load<Arrange>("cc.arrange.v2", "folders"));
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const [bundle, setBundle] = useState<string | null>(null);
  /** A selected folder box (DIR-prefixed id): its panel and its links to the rest of the repo. */
  const [folderSel, setFolderSel] = useState<string | null>(null);
  /** The trace dock: the trail of functions visited, and where in it we are. */
  const [trace, setTrace] = useState<{ trail: string[]; at: number } | null>(null);
  const traceRef = useRef(trace);
  traceRef.current = trace;
  /** A flow or saved story being played: its steps are the dock's trail while it plays. */
  const [story, setStory] = useState<Story | null>(null);
  const [recording, setRecording] = useState<string[] | null>(null);
  const [storyName, setStoryName] = useState("");
  const [stories, setStories] = useState<Story[]>([]);
  const [dragging, setDragging] = useState<string | null>(null);
  /** Frames whose cards are mounted; grows as frames come into view, reset in the overview. */
  const [detail, setDetail] = useState<Set<string>>(new Set());
  /** Frames rendered at all: those around the viewport, kept until well off screen (own culling, with margins). */
  const [shown, setShown] = useState<Set<string>>(new Set());
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const detailRef = useRef(detail);
  detailRef.current = detail;
  const [editor, setEditor] = useState<string>(() => load("cc.editor", "vscode"));
  const [query, setQuery] = useState("");
  const [legendOpen, setLegendOpen] = useState<boolean>(() => load("cc.legend", true));
  const [active, setActive] = useState(0);
  const toastsHovered = useRef(false);
  const pointerNode = useRef<string | null>(null);
  const selectedRef = useRef<string | null>(null);
  const [busy, setBusy] = useState("loading graph…");
  const graphRef = useRef<Graph | null>(null);
  const positionsRef = useRef(positions);
  const searchRef = useRef<HTMLInputElement>(null);
  const narrow = useMediaQuery("(max-width: 720px)");
  const liveText = live === "live" ? "Live" : live === "offline" ? "Reconnecting…" : "Connecting…";
  const toastId = useRef(0);
  const fitted = useRef(false);
  /** Fits every file frame (React Flow's fitView only sees the frames that are currently rendered). */
  /** The viewport that shows every file, clear of the legend and the outermost folder label. */
  const fitViewport = useCallback(() => {
      const lay = layoutRef.current;
      if (!lay) return null;
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const [id, p] of positionsRef.current) {
        const sz = lay.size.get(id);
        if (!sz) continue;
        x0 = Math.min(x0, p.x);
        y0 = Math.min(y0, p.y);
        x1 = Math.max(x1, p.x + sz.w);
        y1 = Math.max(y1, p.y + sz.h);
      }
      if (!Number.isFinite(x0)) return null;
      const pane = document.querySelector(".react-flow")?.getBoundingClientRect();
      const W = pane?.width ?? window.innerWidth;
      const H = pane?.height ?? window.innerHeight;
      // keep clear of the legend: beside it when open, below its collapsed button otherwise
      const legendEl = document.querySelector(".legend");
      const legend = legendEl?.getBoundingClientRect();
      const open = legendEl && !legendEl.classList.contains("collapsed");
      const left = open && legend && pane ? legend.right - pane.left + 12 : 16;
      // folder labels sit above their boxes: leave room for the outermost one
      const top = (!open && legend && pane ? legend.bottom - pane.top + 12 : 16) + 32;
      const availW = W - left - 16;
      const availH = H - top - 16;
      const zoom = Math.max(0.01, Math.min(1, (availW * 0.97) / (x1 - x0), (availH * 0.94) / (y1 - y0)));
      return { x: left + availW / 2 - ((x0 + x1) / 2) * zoom, y: top + availH / 2 - ((y0 + y1) / 2) * zoom, zoom };
  }, []);
  const fitAll = useCallback(
    (duration = 300) => {
      const v = fitViewport();
      if (v) rf.setViewport(v, { duration });
    },
    [rf, fitViewport],
  );
  /** While the camera is flying to a target, frames along the way do not mount their cards. */
  const flyingUntil = useRef(0);
  graphRef.current = graph;
  selectedRef.current = selected;
  positionsRef.current = positions;

  // `?debug` exposes the camera and graph for profiling from the console
  useEffect(() => {
    if (new URLSearchParams(location.search).has("debug")) Object.assign(window, { __rf: rf, __graph: () => graphRef.current, __pos: () => positionsRef.current });
  }, [rf]);
  const view = useMemo(() => (graph ? viewOf(graph) : null), [graph]);
  const layout = useMemo(() => view?.layout ?? layoutFrames([]), [view]);
  const hubs = useMemo(() => view?.hubs ?? new Map<string, number>(), [view]);
  const notes = useMemo(() => view?.notes ?? new Map<string, string[]>(), [view]);
  const layoutRef = useRef<FrameLayout | null>(null);
  layoutRef.current = layout;
  const byId = useMemo(() => new Map((graph?.nodes ?? []).map((n) => [n.id, n])), [graph]);
  const fileByModule = useMemo(() => new Map((graph?.files ?? []).map((f) => [f.module, f])), [graph]);

  const persist = useRef<number>();
  const saveLayout = useCallback((pos: Map<string, XY>) => {
    window.clearTimeout(persist.current);
    persist.current = window.setTimeout(() => {
      const frames = Object.fromEntries([...pos].map(([id, p]) => [id, { x: Math.round(p.x), y: Math.round(p.y) }]));
      const body: SavedLayout = { version: LAYOUT_VERSION, mode: modeRef.current, frames };
      fetch("api/layout", { method: "PUT", body: JSON.stringify(body) }).catch(() => undefined);
    }, 500);
  }, []);

  const pushToast = useCallback((t: Omit<Toast, "id">) => {
    const id = ++toastId.current;
    setToasts((ts) => [...ts.slice(-3), { ...t, id }]);
    const dismiss = (ms: number) =>
      window.setTimeout(() => {
        if (toastsHovered.current || document.hidden) return dismiss(1500);
        setToasts((ts) => ts.map((x) => (x.id === id ? { ...x, leaving: true } : x)));
        window.setTimeout(() => setToasts((ts) => ts.filter((x) => x.id !== id)), 160);
      }, ms);
    dismiss(6000);
  }, []);

  const focusNode = useCallback(
    (id: string) => {
      setSelected(id);
      const lay = layoutRef.current;
      const g = graphRef.current;
      if (!lay || !g) return;
      const node = g.nodes.find((n) => n.id === id);
      if (!node) return;
      let x = 0;
      let y = 0;
      let { w, h } = lay.size.get(id) ?? cardSize(node);
      let cur: string | undefined = id;
      while (cur && lay.container.has(cur)) {
        const rel = lay.rel.get(cur)!;
        x += rel.x;
        y += rel.y;
        cur = lay.container.get(cur);
      }
      const frame = cur ? positionsRef.current.get(cur) : undefined;
      if (!frame) return;
      x += frame.x;
      y += frame.y;
      // the trace dock takes the bottom of the screen instead of the side panel
      const docked = traceRef.current !== null;
      const panelW = docked ? 0 : Math.min(520, window.innerWidth);
      const dockH = docked ? dockHeight() : 0;
      const viewW = Math.max(200, window.innerWidth - panelW - 80);
      const viewH = Math.max(160, window.innerHeight - 140 - dockH);
      const zoom = Math.min(1.1, viewW / w, viewH / Math.min(h, 900));
      const cx = x + w / 2 + panelW / 2 / zoom;
      const cy = (docked ? y + Math.min(h, viewH / zoom) / 2 : y + h / 2) + dockH / 2 / zoom;
      // fly: pull back, glide and come in, never a cut; cards along the way stay unmounted until it lands
      const duration = flyTo(rf, { cx, cy, zoom });
      flyingUntil.current = performance.now() + duration + 30;
    },
    [rf],
  );

  // full (re)load ---------------------------------------------------------------------------------
  const loadAll = useCallback(async () => {
    const [g, saved] = await Promise.all([
      fetchJson<Graph>("api/graph"),
      fetchJson<SavedLayout>("api/layout").catch((): SavedLayout => ({})),
    ]);
    const { layout: lay, hubs: h } = viewOf(g);
    const pos = new Map<string, XY>();
    const usable = saved.version === LAYOUT_VERSION && saved.mode === modeRef.current;
    const savedFrames = usable ? saved.frames ?? {} : {};
    const moduleIds = new Set(g.nodes.filter((n) => n.kind === "module").map((n) => n.id));
    for (const id of lay.size.keys()) if (savedFrames[id] && moduleIds.has(id)) pos.set(id, savedFrames[id]);
    const modules = visibleModules(g.nodes, lay);
    const links = fileLinks(g.nodes, g.edges);
    if (pos.size === 0) {
      arrange(modeRef.current, g, lay, h).forEach((p, id) => pos.set(id, p));
    } else {
      const rects = rectsOf(pos, lay);
      for (const id of modules) {
        if (pos.has(id)) continue;
        const s = lay.size.get(id)!;
        const p = placeNear(id, s.w, s.h, rects, links);
        pos.set(id, p);
        rects.set(id, { ...p, ...s });
      }
    }
    setBusy("");
    setGraph(g);
    setPositions(pos);
    saveLayout(pos);
  }, [saveLayout]);

  // live patches ----------------------------------------------------------------------------------
  const onPatch = useCallback(
    (p: Patch) => {
      const g = graphRef.current;
      if (!g || p.from_version !== g.version) {
        loadAll();
        return;
      }
      const oldLayout = viewOf(g).layout;
      const ng = applyPatch(g, p);
      const lay = viewOf(ng).layout;
      const links = fileLinks(ng.nodes, ng.edges);
      const pos = new Map(positionsRef.current);
      for (const id of p.removed_nodes) pos.delete(id);
      const rects = rectsOf(pos, lay);
      const added = p.added_nodes.filter((n) => n.kind === "module");
      for (const m of added) {
        const s = lay.size.get(m.id)!;
        const xy = placeNear(m.id, s.w, s.h, rects, links);
        pos.set(m.id, xy);
        rects.set(m.id, { ...xy, ...s });
      }
      const grown = [...lay.size.keys()].filter((id) => {
        const a = oldLayout.size.get(id);
        const b = lay.size.get(id)!;
        return pos.has(id) && a && (b.w > a.w || b.h > a.h);
      });
      for (const id of resolveOverlaps(rects, grown)) {
        const r = rects.get(id)!;
        pos.set(id, { x: r.x, y: r.y });
      }
      const oldById = new Map(g.nodes.map((n) => [n.id, n]));
      const pulseIds = new Set<string>(p.added_nodes.map((n) => n.id));
      for (const n of p.changed_nodes) if (oldById.get(n.id)?.source !== n.source) pulseIds.add(n.id);
      setGraph(ng);
      setPositions(pos);
      saveLayout(pos);
      setPulse(pulseIds);
      window.setTimeout(() => setPulse(new Set()), PULSE_MS);

      const fileModules = new Map(ng.files.map((f) => [f.path, f.module]));
      for (const path of p.changed_files.slice(0, 4)) {
        const mod = fileModules.get(path);
        const isNew = added.some((m) => m.file === path);
        const file = ng.files.find((f) => f.path === path);
        if (!mod) pushToast({ text: `Removed ${path}`, tone: "remove" });
        else if (file?.error) pushToast({ text: `${path}: parse error, keeping last good version`, target: mod, tone: "error" });
        else if (isNew) {
          const count = p.added_nodes.filter((n) => n.file === path && n.kind !== "module").length;
          pushToast({ text: `New file ${path} · ${count} chunks`, target: mod, tone: "add" });
        } else {
          const a = p.added_nodes.filter((n) => n.file === path).length;
          const c = p.changed_nodes.filter((n) => n.file === path && pulseIds.has(n.id)).length;
          pushToast({ text: `Updated ${path}${a ? ` · +${a}` : ""}${c ? ` · ${c} changed` : ""}`, target: mod, tone: "change" });
        }
      }
    },
    [loadAll, pushToast, saveLayout],
  );

  useEffect(() => {
    loadAll().catch((err) => setBusy(String(err)));
    const es = new EventSource("api/events");
    let wasOffline = false;
    es.addEventListener("hello", () => {
      setLive("live");
      if (wasOffline) loadAll();
      wasOffline = false;
    });
    es.addEventListener("patch", (ev) => onPatch(JSON.parse((ev as MessageEvent).data)));
    es.onerror = () => {
      wasOffline = true;
      setLive("offline");
    };
    return () => es.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // build React Flow nodes ------------------------------------------------------------------------
  const cardCount = useRef(new Map<string, number>());
  /** Members of every frame (module or class), in source order, and each file's summary line; once per graph. */
  const members = useMemo(() => {
    const children = new Map<string, GNode[]>();
    const kindCount = new Map<string, Record<string, number>>();
    for (const n of graph?.nodes ?? []) {
      const c = layout.container.get(n.id);
      if (c) (children.get(c) ?? children.set(c, []).get(c)!).push(n);
      const kc = kindCount.get(n.module) ?? kindCount.set(n.module, {}).get(n.module)!;
      kc[n.kind] = (kc[n.kind] ?? 0) + 1;
    }
    for (const list of children.values()) list.sort((a, b) => a.line - b.line);
    const cards = new Map<string, number>();
    for (const id of layout.container.keys()) {
      const n = byId.get(id);
      if (n) cards.set(n.module, (cards.get(n.module) ?? 0) + 1);
    }
    cardCount.current = cards;
    const summary = new Map<string, string>();
    for (const n of graph?.nodes ?? []) {
      if (n.kind !== "module") continue;
      const kc = kindCount.get(n.id) ?? {};
      const fns = kc.function ?? 0;
      const cls = kc.class ?? 0;
      const consts = (kc.constant ?? 0) + (kc.variable ?? 0);
      const file = fileByModule.get(n.id);
      summary.set(
        n.id,
        [fns && `${fns} fn`, cls && `${cls} class`, consts && `${consts} const/var`, file && `${file.lines} lines`, !children.get(n.id)?.length && "empty"]
          .filter(Boolean)
          .join(" · "),
      );
    }
    return { children, summary };
  }, [graph, layout, fileByModule, byId]);

  /** Boxes and code for each file's zoomed-out picture, positioned inside the file frame. */
  const thumbVersion = useMemo(() => ({}), [members, layout]);
  useEffect(() => {
    const cache = new Map<string, ThumbItem[]>();
    setThumbSource((mid) => {
      const hit = cache.get(mid);
      if (hit) return hit;
      const items: ThumbItem[] = [];
      const walk = (cid: string, ox: number, oy: number) => {
        for (const child of members.children.get(cid) ?? []) {
          const rel = layout.rel.get(child.id);
          const size = layout.size.get(child.id);
          if (!rel || !size) continue;
          const x = ox + rel.x;
          const y = oy + rel.y;
          if (child.kind === "class") {
            items.push({ id: child.id, x, y, ...size, kind: "cls", code: layout.classCode.get(child.id) || undefined, top: 44 });
            walk(child.id, x, y);
          } else items.push({ id: child.id, x, y, ...size, kind: "card", code: cardCode(child).code, top: 36 });
        }
      };
      walk(mid, 0, 0);
      cache.set(mid, items);
      return items;
    });
  }, [members, layout]);

  /**
   * The card and class nodes inside one file, built once and reused: React Flow skips nodes whose object did not
   * change, so mounting one more frame costs only that frame's cards, not a rebuild of every node.
   */
  const frameChildren = useMemo(() => {
    const cache = new Map<string, Node[]>();
    return (mid: string): Node[] => {
      const hit = cache.get(mid);
      if (hit) return hit;
      const out: Node[] = [];
      const emit = (cid: string) => {
        for (const child of members.children.get(cid) ?? []) {
          const rel = layout.rel.get(child.id)!;
          const parentNode = child.parent ? byId.get(child.parent) : undefined;
          const nested = parentNode && parentNode.kind !== "module" && parentNode.kind !== "class";
          if (child.kind === "class") {
            const s = layout.size.get(child.id)!;
            out.push({
              id: child.id,
              type: "cls",
              parentId: cid,
              position: rel,
              draggable: false,
              width: s.w,
              height: s.h,
              data: { node: child, pulse: pulse.has(child.id), body: layout.classCode.get(child.id) },
            });
            emit(child.id);
          } else {
            out.push({
              id: child.id,
              type: "card",
              parentId: cid,
              position: rel,
              draggable: false,
              width: layout.size.get(child.id)?.w ?? CARD_W,
              height: layout.size.get(child.id)?.h ?? cardSize(child).h,
              data: {
                node: child,
                pulse: pulse.has(child.id),
                label: nested ? `⤷ ${child.name}` : undefined,
                uses: notes.get(child.id),
                usedBy: hubs.get(child.id),
              },
            });
          }
        }
      };
      emit(mid);
      cache.set(mid, out);
      return out;
    };
  }, [members, layout, byId, pulse, notes, hubs]);

  /** File frame nodes; rebuilt only when frames move or the graph changes, not when cards mount. */
  const fileNodes = useMemo(() => {
    const out = new Map<string, Node>();
    if (!graph) return out;
    const modules = graph.nodes
      .filter((n) => n.kind === "module" && !isHiddenModule(n, members.children))
      .sort((a, b) => a.file.localeCompare(b.file));
    for (const m of modules) {
      const s = layout.size.get(m.id)!;
      out.set(m.id, {
        id: m.id,
        type: "file",
        position: positions.get(m.id) ?? { x: 0, y: 0 },
        width: s.w,
        height: s.h,
        dragHandle: ".frame-head",
        data: { node: m, file: fileByModule.get(m.id), counts: members.summary.get(m.id) ?? "", pulse: pulse.has(m.id), hue: folderHue(m.file) },
      });
    }
    return out;
  }, [graph, layout, positions, members, fileByModule, pulse]);

  /** Folder boxes around the files (folder arrangement only); they follow files that are dragged. */
  const tree = useMemo(() => (graph && mode === "folders" ? folderTree([...fileNodes.keys()], pathsOf(graph)) : null), [graph, mode, fileNodes]);
  const folderNodes = useMemo<Node[]>(() => {
    if (!graph || !tree) return [];
    const rects = new Map<string, Rect>();
    for (const [id, fn] of fileNodes) rects.set(id, { x: fn.position.x, y: fn.position.y, w: fn.width ?? 0, h: fn.height ?? 0 });
    return folderRects(tree, rects).map(({ id, rect, depth }) => ({
      id: `dir:${id}`,
      type: "folder",
      position: { x: rect.x, y: rect.y },
      width: rect.w,
      height: rect.h,
      draggable: false,
      selectable: false,
      focusable: false,
      zIndex: -100 + depth,
      data: { path: id, depth, hue: folderHue(`${id}/x`) },
    }));
  }, [graph, tree, fileNodes]);
  const folderLabels = useMemo<FolderLabel[]>(
    () =>
      folderNodes.map((n) => {
        const d = n.data as { path: string; depth: number; hue: number };
        return { id: n.id, x: n.position.x + 24, y: n.position.y, w: Math.max(0, (n.width ?? 0) - 48), path: d.path, depth: d.depth, hue: d.hue };
      }),
    [folderNodes],
  );
  const openFrames = useRef(new WeakMap<Node, Node>());
  useEffect(() => {
    if (!graph) return;
    const out: Node[] = [...folderNodes];
    let minX = Infinity;
    let minY = Infinity;
    for (const [id, fn] of fileNodes) {
      minX = Math.min(minX, fn.position.x);
      minY = Math.min(minY, fn.position.y);
      if (!shown.has(id) && id !== dragging) continue;
      if (!detail.has(id)) {
        out.push(fn);
        continue;
      }
      let open = openFrames.current.get(fn);
      if (!open) openFrames.current.set(fn, (open = { ...fn, data: { ...fn.data, detailed: true } }));
      out.push(open);
      for (const c of frameChildren(id)) out.push(c);
    }
    const missing = graph.nodes.filter((n) => n.kind === "missing");
    if (!overview) missing.forEach((n, i) => {
      out.push({
        id: n.id,
        type: "missing",
        position: { x: (Number.isFinite(minX) ? minX : 0) - CARD_W - 160, y: (Number.isFinite(minY) ? minY : 0) + i * 130 },
        width: CARD_W,
        height: 112,
        draggable: true,
        data: { node: n, pulse: pulse.has(n.id) },
      });
    });
    setNodes(out);
    if (!fitted.current && out.length) {
      fitted.current = true;
      window.setTimeout(() => fitAll(0), 250);
    }
  }, [graph, fileNodes, folderNodes, frameChildren, pulse, overview, detail, shown, dragging, setNodes, rf, fitAll]);

  // progressive detail ----------------------------------------------------------------------------
  const updateDetail = useCallback((vp: Viewport) => {
    const lay = layoutRef.current;
    if (!lay) return;
    const w = window.innerWidth / vp.zoom;
    const h = window.innerHeight / vp.zoom;
    const x0 = -vp.x / vp.zoom - w * DETAIL_MARGIN;
    const y0 = -vp.y / vp.zoom - h * DETAIL_MARGIN;
    const x1 = x0 + w * (1 + 2 * DETAIL_MARGIN);
    const y1 = y0 + h * (1 + 2 * DETAIL_MARGIN);
    // frames to render at all: around the viewport, kept until well off screen
    {
      const sx0 = x0 - w * SHOW_MARGIN;
      const sy0 = y0 - h * SHOW_MARGIN;
      const sx1 = x1 + w * SHOW_MARGIN;
      const sy1 = y1 + h * SHOW_MARGIN;
      const kx0 = sx0 - w * KEEP_MARGIN;
      const ky0 = sy0 - h * KEEP_MARGIN;
      const kx1 = sx1 + w * KEEP_MARGIN;
      const ky1 = sy1 + h * KEEP_MARGIN;
      const prevShown = shownRef.current;
      const nextShown = new Set<string>();
      for (const [id, p] of positionsRef.current) {
        const s = lay.size.get(id);
        if (!s) continue;
        const inA = !(p.x > sx1 || p.y > sy1 || p.x + s.w < sx0 || p.y + s.h < sy0);
        const inK = !(p.x > kx1 || p.y > ky1 || p.x + s.w < kx0 || p.y + s.h < ky0);
        if (inA || (inK && prevShown.has(id))) nextShown.add(id);
      }
      if (nextShown.size !== prevShown.size || [...nextShown].some((id) => !prevShown.has(id))) {
        shownRef.current = nextShown;
        setShown(nextShown);
      }
    }
    // the overview draws each file as one picture (see FileThumb), so no cards are mounted there
    if (vp.zoom < OVERVIEW_ZOOM) {
      if (detailRef.current.size) setDetail(new Set());
      return;
    }
    // frames already open stay open until they are well off screen, so small pans do not remount them,
    // but the open set never grows past what is around the viewport: long pans cannot pile up cards
    const kx0 = x0 - w * KEEP_MARGIN;
    const ky0 = y0 - h * KEEP_MARGIN;
    const kx1 = x1 + w * KEEP_MARGIN;
    const ky1 = y1 + h * KEEP_MARGIN;
    const prev = detailRef.current;
    const next = new Set<string>();
    const wanted: [string, number][] = [];
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    for (const [id, p] of positionsRef.current) {
      const s = lay.size.get(id);
      if (!s) continue;
      const near = !(p.x > x1 || p.y > y1 || p.x + s.w < x0 || p.y + s.h < y0);
      if (prev.has(id)) {
        if (near || !(p.x > kx1 || p.y > ky1 || p.x + s.w < kx0 || p.y + s.h < ky0)) next.add(id);
      } else if (near) {
        const dx = Math.max(p.x - cx, 0, cx - p.x - s.w);
        const dy = Math.max(p.y - cy, 0, cy - p.y - s.h);
        wanted.push([id, dx * dx + dy * dy]);
      }
    }
    // new frames open a few hundred cards per frame, nearest first, so zooming into a dense area never stalls
    wanted.sort((a, b) => a[1] - b[1]);
    let budget = MOUNT_BUDGET;
    let pending = false;
    for (const [id] of wanted) {
      const cost = cardCount.current.get(id) ?? 1;
      if (budget <= 0 || (cost > budget && budget < MOUNT_BUDGET)) {
        pending = true;
        break;
      }
      next.add(id);
      budget -= cost;
    }
    if (pending) {
      cancelAnimationFrame(moreFrame.current);
      moreFrame.current = requestAnimationFrame(() => updateDetail(rf.getViewport()));
    }
    if (next.size !== prev.size || [...next].some((id) => !prev.has(id))) setDetail(next);
  }, [rf]);
  const moreFrame = useRef(0);
  const detailFrame = useRef(0);
  const detailTimer = useRef<number>();
  const scheduleDetail = useCallback(
    (vp: Viewport) => {
      cancelAnimationFrame(detailFrame.current);
      const wait = flyingUntil.current - performance.now();
      if (wait > 0) {
        // settle once the flight ends, with the final viewport
        window.clearTimeout(detailTimer.current);
        detailTimer.current = window.setTimeout(() => updateDetail(rf.getViewport()), wait);
        return;
      }
      detailFrame.current = requestAnimationFrame(() => updateDetail(vp));
    },
    [updateDetail, rf],
  );
  useOnViewportChange({ onChange: scheduleDetail, onEnd: scheduleDetail });
  useEffect(() => {
    if (graph) scheduleDetail(rf.getViewport());
  }, [graph, positions, scheduleDetail, rf]);

  // routing ---------------------------------------------------------------------------------------
  const geo = useMemo(() => {
    return graph ? geometry(graph.nodes, layout, positions) : null;
  }, [graph, layout, positions]);

  /** Connections drawn without a selection: chosen kinds, no shared-helper lines unless asked for. */
  const visibleEdges = useMemo(
    () =>
      (graph?.edges ?? []).filter(
        (e) => kinds.has(e.kind) && e.source !== e.target && e.resolution !== "missing" && (showHubs || !hubs.has(e.target)),
      ),
    [graph, kinds, showHubs, hubs],
  );

  /** Background routing: paths appear as they are computed, frames on screen first. */
  const routing = useMemo(() => (geo ? new RouteStore(geo, visibleEdges) : null), [geo, visibleEdges]);
  const [routeTick, setRouteTick] = useState(0);
  useEffect(() => {
    if (!routing) return;
    let cancelled = false;
    let last = 0;
    const idle = (window as { requestIdleCallback?: (cb: () => void, o: { timeout: number }) => number }).requestIdleCallback;
    const schedule = () => (idle ? idle.call(window, run, { timeout: 120 }) : window.setTimeout(run, 16));
    const run = () => {
      if (cancelled) return;
      const t0 = performance.now();
      const more = routing.work(t0 + ROUTE_SLICE_MS);
      if (!more || t0 - last > 150) {
        last = t0;
        setRouteTick((t) => t + 1);
      }
      if (more) schedule();
    };
    schedule();
    return () => {
      cancelled = true;
    };
  }, [routing]);
  useEffect(() => routing?.prioritise(detail), [routing, detail]);

  /** Line objects kept by id and path, so redrawing after routing progress only touches lines that changed. */
  const lineCache = useRef(new Map<string, Line>());
  const keepLine = useCallback((l: Line): Line => {
    const old = lineCache.current.get(l.id);
    if (old && old.d === l.d && old.className === l.className && old.width === l.width && old.labels?.[0].text === l.labels?.[0].text)
      return old;
    lineCache.current.set(l.id, l);
    return l;
  }, []);

  /** Where the "missing" cards sit: a column left of every frame. */
  const missingAt = useMemo(() => {
    let minX = Infinity;
    let minY = Infinity;
    for (const p of positions.values()) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
    }
    const out = new Map<string, XY>();
    (graph?.nodes ?? [])
      .filter((n) => n.kind === "missing")
      .forEach((n, i) => out.set(n.id, { x: (Number.isFinite(minX) ? minX : 0) - CARD_W - 160, y: (Number.isFinite(minY) ? minY : 0) + i * 130 }));
    return out;
  }, [graph, positions]);

  const baseLines = useMemo<Line[]>(() => {
    if (!graph || !geo || !routing) return [];
    const out: Line[] = [];
    // zoomed out, only the file-to-file bundles: the same right-angle lines as when zoomed in
    if (!overview)
      for (const e of visibleEdges) {
        const route = routing.local.get(e.id);
        if (!route) continue;
        out.push(keepLine({ id: e.id, d: route.d, frames: [route.frame], className: `e-${e.kind} local`, marker: e.kind }));
      }
    const nameOf = (id: string) => byId.get(id)?.name ?? id;
    for (const t of routing.trunks.values()) {
      if (!t.d) continue;
      const n = t.edges.length;
      const id = t.id;
      out.push(
        keepLine({
          id,
          d: t.d,
          frames: [t.from, t.to],
          className: "e-trunk",
          marker: "trunk",
          width: Math.min(9, 1.25 + Math.log2(n) * 1.1),
          labels: [
            { at: t.pa.pt, side: t.pa.side, text: `→ ${nameOf(t.to)}`, count: n },
            { at: t.pb.pt, side: t.pb.side, text: `← ${nameOf(t.from)}`, count: n },
          ],
          onOpen: () => {
            setSelected(null);
            setBundle(id);
          },
          title: `${nameOf(t.from)} → ${nameOf(t.to)}`,
          count: n,
        }),
      );
    }
    if (!overview)
      for (const e of graph.edges) {
        if (e.resolution !== "missing" || !kinds.has(e.kind) || !byId.has(e.source)) continue;
        const frame = geo.frameOf.get(e.source);
        const fp = frame ? positions.get(frame) : undefined;
        const to = missingAt.get(e.target);
        if (!frame || !fp || !to) continue;
        const sy = fp.y + 24;
        const ty = to.y + 40;
        const tx = to.x + CARD_W;
        const mx = (fp.x + tx) / 2;
        out.push(keepLine({ id: e.id, d: `M${fp.x},${sy}H${mx}V${ty}H${tx}`, frames: [frame], className: `e-${e.kind} r-missing`, marker: "missing" }));
      }
    return out;
  }, [graph, geo, routing, routeTick, visibleEdges, overview, positions, kinds, byId, missingAt, keepLine]);

  // focus highlight -------------------------------------------------------------------------------
  const focus = hovered ?? selected;

  /**
   * Every connection of the focused card, routed through the bundles to the exact cards at both ends.
   * Routed in ~10 ms slices so selecting a heavily used helper never blocks the page.
   */
  const [focusLines, setFocusLines] = useState<Line[]>([]);
  const focusDrawn = useRef<string | null>(null);
  // the traced item's lines use the routed bundles: re-run once routing finishes, without clearing what is drawn
  const routingDone = routing?.done ?? false;
  useEffect(() => {
    const again = focusDrawn.current === focus;
    focusDrawn.current = focus;
    if (!again) setFocusLines([]);
    if (!graph || !geo || !routing || !focus || overview) {
      setFocusLines([]);
      return;
    }
    const kind = byId.get(focus)?.kind;
    if (!kind || kind === "module") return;
    const todo = graph.edges.filter(
      (e) =>
        e.kind !== "imports" &&
        e.source !== e.target &&
        e.resolution !== "missing" &&
        (e.source === focus || e.target === focus),
    );
    const out: Line[] = [];
    let i = 0;
    let cancelled = false;
    const step = () => {
      if (cancelled) return;
      const until = performance.now() + ROUTE_SLICE_MS;
      while (i < todo.length && performance.now() < until) {
        const e = todo[i++];
        const fa = geo.frameOf.get(e.source);
        const fb = geo.frameOf.get(e.target);
        if (!fa || !fb) continue;
        // start at the exact row that uses the target, not the middle of the card
        const src = byId.get(e.source);
        const rect = geo.abs.get(e.source);
        const rowY = src && rect && e.lines.length ? cardRowY(src, rect, e.lines[0]) ?? undefined : undefined;
        const d = fa === fb ? localPath(e, geo, routing.routers, rowY) : throughPath(e, geo, routing.routers, routing.trunks, rowY);
        if (!d) continue;
        // "used by" and "uses" in two colours, so direction reads at a glance
        const dir = e.target === focus ? "in" : "out";
        // the flowing dash only for small traces: hundreds of animated lines would cost every frame
        const flow = todo.length <= FLOW_MAX ? " flow" : "";
        out.push({ id: `focus|${e.id}`, d, frames: [fa, fb], className: `e-${e.kind} hl dir-${dir}${flow}`, marker: dir });
      }
      if (!again || i >= todo.length) setFocusLines(out.slice());
      if (i < todo.length) requestAnimationFrame(step);
    };
    step();
    return () => {
      cancelled = true;
    };
  }, [graph, geo, routing, routingDone, focus, overview, byId]);

  // storyline: trace dock, numbered calls, flows ------------------------------------------------------
  const idx = useMemo(() => indexEdges(graph?.edges ?? EMPTY_EDGES), [graph]);
  const entries = useMemo(() => (graph ? entryPoints(graph.nodes, idx, byId, hubs) : []), [graph, idx, byId, hubs]);
  const traceable = useCallback((id: string | null) => {
    const k = id ? byId.get(id)?.kind : undefined;
    return !!k && k !== "module" && k !== "missing" && k !== "imports";
  }, [byId]);

  const openTrace = useCallback(
    (id: string) => {
      if (!traceable(id)) return;
      const t = { trail: [id], at: 0 };
      traceRef.current = t;
      setTrace(t);
      setStory(null);
      focusNode(id);
    },
    [focusNode, traceable],
  );
  const moveTrace = useCallback(
    (to: number) => {
      const t = traceRef.current;
      if (!t || to < 0 || to >= t.trail.length) return;
      const next = { ...t, at: to };
      traceRef.current = next;
      setTrace(next);
      focusNode(t.trail[to]);
    },
    [focusNode],
  );
  const closeTrace = useCallback(() => {
    traceRef.current = null;
    setTrace(null);
    setStory(null);
  }, []);

  // with the dock open, selecting another card (on the canvas, in the dock, from search) adds it to the trail
  useEffect(() => {
    const t = traceRef.current;
    if (!t || !selected || selected === t.trail[t.at] || !traceable(selected)) return;
    const next = { trail: [...t.trail.slice(0, t.at + 1), selected], at: t.at + 1 };
    traceRef.current = next;
    setTrace(next);
    // leaving the path of a playing story ends it; its steps stay in the trail
    setStory(null);
  }, [selected, traceable]);

  // recording a story: every card selected becomes the next step
  useEffect(() => {
    if (!recording || !selected || !traceable(selected)) return;
    setRecording((r) => (r && r[r.length - 1] !== selected ? [...r, selected] : r));
  }, [selected, recording, traceable]);

  const playStory = useCallback(
    (st: Story) => {
      const steps = st.steps.filter((x) => byId.has(x.id));
      if (!steps.length) return;
      const t = { trail: steps.map((x) => x.id), at: 0 };
      traceRef.current = t;
      setTrace(t);
      setStory({ ...st, steps });
      focusNode(steps[0].id);
    },
    [byId, focusNode],
  );
  const playFlow = useCallback(
    (entry: string) => {
      const n = byId.get(entry);
      if (!n) return;
      const title = n.kind === "main" ? `${n.file} (__main__)` : n.qualname;
      playStory({ title, steps: buildFlow(entry, idx, byId, hubs) });
    },
    [byId, idx, hubs, playStory],
  );

  useEffect(() => {
    fetchJson<Story[]>("api/stories")
      .then((list) => setStories(list.map((x) => ({ ...x, saved: true }))))
      .catch(() => undefined);
  }, []);
  const saveRecording = useCallback(() => {
    const ids = recording ?? [];
    setRecording(null);
    if (ids.length < 2) {
      pushToast({ tone: "change", text: "A story needs at least two cards." });
      return;
    }
    const title = storyName.trim() || `${byId.get(ids[0])?.name ?? "story"} walkthrough`;
    const st: Story = {
      title,
      steps: ids.map((id, i) => ({ id, from: i ? ids[i - 1] : null, line: byId.get(id)?.line ?? 0, depth: 0 })),
    };
    fetch(`api/stories/${encodeURIComponent(title)}`, { method: "PUT", body: JSON.stringify(st) })
      .then((r) => {
        if (!r.ok) throw new Error(String(r.status));
        setStories((list) => [...list.filter((x) => x.title !== title), { ...st, saved: true }]);
        pushToast({ tone: "change", text: `Saved “${title}” to .codecanvas/stories` });
      })
      .catch(() => pushToast({ tone: "error", text: "Couldn’t save the story." }));
  }, [recording, storyName, byId, pushToast]);
  const deleteStory = useCallback(
    (st: Story) => {
      fetch(`api/stories/${encodeURIComponent(st.title)}`, { method: "DELETE" })
        .then(() => setStories((list) => list.filter((x) => x.title !== st.title)))
        .catch(() => pushToast({ tone: "error", text: "Couldn’t delete the story." }));
    },
    [pushToast],
  );

  /** Lines between consecutive steps of the playing story, routed like the trace lines. */
  const [storyLines, setStoryLines] = useState<Line[]>([]);
  useEffect(() => {
    setStoryLines([]);
    if (!story || !graph || !geo || !routing) return;
    const out: Line[] = [];
    for (const st of story.steps) {
      if (!st.from) continue;
      const fa = geo.frameOf.get(st.from);
      const fb = geo.frameOf.get(st.id);
      if (!fa || !fb) continue;
      const e = (idx.out.get(st.from) ?? []).find((x) => x.target === st.id) ?? {
        id: `${st.from}>${st.id}`,
        source: st.from,
        target: st.id,
        kind: "calls",
        lines: [],
        resolution: "exact" as const,
      };
      const d = fa === fb ? localPath(e, geo, routing.routers) : throughPath(e, geo, routing.routers, routing.trunks);
      if (d) out.push({ id: `story|${st.from}|${st.id}`, d, frames: [fa, fb], className: "e-calls hl dir-out story", marker: "out", width: 2.5 });
    }
    setStoryLines(out);
  }, [story, graph, geo, routing, routingDone, idx]);
  const storyIds = useMemo(() => new Set(story?.steps.map((x) => x.id) ?? []), [story]);
  /** Zoomed out while a story plays: only its files and links are drawn, the rest of the map steps back. */
  const storyFar = !!story && overview;
  const storyFiles = useMemo<Line[]>(() => {
    if (!storyFar || !story || !geo) return [];
    const frames = new Set<string>();
    for (const st of story.steps) {
      const f = geo.frameOf.get(st.id);
      if (f) frames.add(f);
    }
    return [...frames].flatMap((f) => {
      const r = geo.abs.get(f);
      return r ? [{ id: `story-file|${f}`, d: `M${r.x},${r.y} h${r.w} v${r.h} h${-r.w} Z`, frames: [f], className: "story-file", width: 2 }] : [];
    });
  }, [storyFar, story, geo]);

  /** Numbers on cards: steps of the playing story, or the order the selected function runs things. */
  const badges = useMemo<Badge[]>(() => {
    if (!geo || (overview && !story)) return [];
    const out: Badge[] = [];
    const cur = trace ? trace.trail[trace.at] : selected;
    if (story) {
      story.steps.forEach((st, i) => {
        const r = geo.abs.get(st.id);
        if (r) out.push({ id: st.id, n: i + 1, rect: r, current: st.id === cur });
      });
    } else if (selected && traceable(selected)) {
      for (const c of callsInOrder(selected, idx)) {
        const r = geo.abs.get(c.target);
        if (r && !out.some((b) => b.id === c.target)) out.push({ id: c.target, n: c.n, rect: r });
      }
    }
    return out;
  }, [geo, overview, story, selected, trace, idx, traceable]);

  /** Lines of the rendered frames; a dragged frame hides its lines; a focused file highlights its bundles. */
  // levels: folders far out, files in the overview, code up close ------------------------------------
  /** Zoom that shows the whole repo; the folder level starts a little above it, so Fit always lands on folders. */
  const [fitZoom, setFitZoom] = useState(0);
  useEffect(() => {
    const measure = () => setFitZoom(fitViewport()?.zoom ?? 0);
    const raf = requestAnimationFrame(measure);
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", measure);
    };
  }, [positions, fitViewport]);
  const folderZoom = tree && fitZoom ? Math.min(OVERVIEW_ZOOM * 0.75, Math.max(FOLDER_ZOOM, fitZoom * 1.25)) : 0;
  const farOut = useStore((st) => st.transform[2] < folderZoom);
  /** Connections that count for files and folders: the chosen kinds, shared helpers included. */
  const levelEdges = useMemo(
    () => (graph?.edges ?? []).filter((e) => kinds.has(e.kind) && e.source !== e.target && e.resolution !== "missing"),
    [graph, kinds],
  );
  const folderRect = useMemo(() => {
    const m = new Map<string, Rect>();
    for (const n of folderNodes) m.set(n.id, { x: n.position.x, y: n.position.y, w: n.width ?? 0, h: n.height ?? 0 });
    return m;
  }, [folderNodes]);
  const levelRect = useCallback((id: string) => (id.startsWith(DIR) ? folderRect.get(id) : geo?.abs.get(id)), [folderRect, geo]);
  const levelName = useCallback(
    (id: string) => (id === DIR ? "(repo root)" : id.startsWith(DIR) ? `${id.slice(DIR.length)}/` : byId.get(id)?.file ?? id),
    [byId],
  );
  /** What the folder level asks about: the selected folder, else the file of the selected card. */
  const levelAnchor = folderSel ?? (selected && geo ? geo.frameOf.get(selected) ?? null : null);
  const levelLines = useMemo<Line[] | null>(() => {
    if (!farOut || !tree || !geo) return null;
    const out: Line[] = [];
    const bundles = folderBundles(visibleEdges, geo.frameOf, tree);
    // bundles leaving the same box fan out a little so they do not sit on one another
    const lanes = new Map<string, number>();
    const fan = (key: string) => {
      const i = lanes.get(key) ?? 0;
      lanes.set(key, i + 1);
      return (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 7;
    };
    const u = 1 / Math.max(fitZoom, 0.005);
    const add = (from: string, to: string, n: number, cls: string, marker: string, onOpen: () => void) => {
      const a = levelRect(from);
      const b = levelRect(to);
      if (!a || !b) return;
      out.push({
        id: `lv:${cls}:${from}>${to}`,
        d: levelPath(a, b, fan(from), u),
        frames: [from, to],
        className: cls,
        marker,
        width: Math.min(9, 1.5 + Math.log2(n) * 0.9),
        title: `${levelName(from)} → ${levelName(to)}`,
        count: n,
        onOpen,
      });
    };
    const pick = (id: string) => () => {
      if (id.startsWith(DIR)) {
        setSelected(null);
        setFolderSel(id);
      } else setSelected(id);
    };
    // only the heaviest links when nothing is selected, so the map reads as a few strong roads
    const top = bundles.sort((x, y) => y.edges.length - x.edges.length).slice(0, levelAnchor ? 0 : LEVEL_LINES);
    for (const b of top) add(b.from, b.to, b.edges.length, "e-trunk level", "trunk", pick(b.from));
    if (levelAnchor) {
      const deps = groupDeps(levelEdges, geo.frameOf, groupAround(levelAnchor, tree));
      for (const d of deps.uses) add(levelAnchor, d.id, d.count, "e-trunk level hl dir-out", "out", pick(d.id));
      for (const d of deps.usedBy) add(d.id, levelAnchor, d.count, "e-trunk level hl dir-in", "in", pick(d.id));
    }
    return out;
  }, [farOut, tree, geo, visibleEdges, levelEdges, levelAnchor, levelRect, levelName, fitZoom]);
  /** The selected folder's panel: what is inside, and what it depends on and is used by, one level up. */
  const folderInfo = useMemo(() => {
    if (!folderSel || !tree || !geo) return null;
    const path = folderSel.slice(DIR.length);
    return {
      path,
      folders: tree.folders.get(path) ?? [],
      files: (tree.files.get(path) ?? []).slice().sort((a, b) => levelName(a).localeCompare(levelName(b))),
      fileCount: filesUnder(path, tree).length,
      ...groupDeps(levelEdges, geo.frameOf, groupAround(folderSel, tree)),
    };
  }, [folderSel, tree, geo, levelEdges, levelName]);
  /** A selected file's links to other files: the folder panel's question for one file. */
  const fileDeps = useMemo(() => {
    if (!selected || !geo || byId.get(selected)?.kind !== "module") return null;
    return groupDeps(levelEdges, geo.frameOf, (m) => (m === selected ? undefined : m));
  }, [selected, geo, byId, levelEdges]);
  // a card selection replaces a folder selection
  useEffect(() => {
    if (selected) setFolderSel(null);
  }, [selected]);
  /** Fly to a folder box or a file, from the folder panel or a level line. */
  const pickLevel = useCallback(
    (id: string) => {
      if (!id.startsWith(DIR)) {
        setFolderSel(null);
        focusNode(id);
        return;
      }
      setSelected(null);
      setFolderSel(id);
      const r = folderRect.get(id);
      if (!r) return;
      const pane = document.querySelector(".react-flow")?.getBoundingClientRect();
      const W = (pane?.width ?? innerWidth) - 380;
      const H = pane?.height ?? innerHeight;
      const zoom = Math.max(0.01, Math.min(rf.getZoom(), (W * 0.8) / r.w, (H * 0.8) / r.h));
      rf.setCenter(r.x + r.w / 2 + 190 / zoom, r.y + r.h / 2, { zoom, duration: 450 });
    },
    [focusNode, folderRect, rf],
  );
  /** The level buttons jump to the zoom where each level reads best, around the middle of the screen. */
  const level = useStore((st) => (st.transform[2] < folderZoom ? "folders" : st.transform[2] < OVERVIEW_ZOOM ? "files" : "code"));
  const goLevel = useCallback(
    (to: "folders" | "files" | "code") => {
      if (to === "folders") return fitAll(400);
      const { x, y, zoom } = rf.getViewport();
      const pane = document.querySelector(".react-flow")?.getBoundingClientRect();
      const cx = ((pane?.width ?? innerWidth) / 2 - x) / zoom;
      const cy = ((pane?.height ?? innerHeight) / 2 - y) / zoom;
      const z = to === "files" ? Math.max(folderZoom * 1.15, Math.min(OVERVIEW_ZOOM * 0.8, Math.sqrt(folderZoom * OVERVIEW_ZOOM))) : Math.max(0.6, CODE_ZOOM * 1.3);
      rf.setCenter(cx, cy, { zoom: z, duration: 400 });
    },
    [fitAll, rf, folderZoom],
  );

  const lines = useMemo(() => {
    const moduleFocus = focus && byId.get(focus)?.kind === "module" ? focus : null;
    const out: Line[] = [];
    const hl: Line[] = [];
    for (const l of baseLines) {
      if (!l.frames.some((f) => shown.has(f))) continue;
      if (dragging !== null && l.frames.includes(dragging)) continue;
      if (moduleFocus !== null && l.className === "e-trunk" && l.frames.includes(moduleFocus)) {
        const dir = l.frames[0] === moduleFocus ? "out" : "in";
        hl.push({ ...l, className: `${l.className} hl dir-${dir}`, marker: dir });
      }
      else out.push(l);
    }
    return [...out, ...hl, ...storyLines, ...focusLines];
  }, [baseLines, focusLines, storyLines, focus, dragging, byId, shown]);
  const drawn = storyFar ? [...storyFiles, ...storyLines] : levelLines ?? lines;

  // mark where the focused item is used inside every connected card ----------------------------------
  useEffect(() => {
    const next = new Map<string, Mark>();
    const f = focus ? byId.get(focus) : undefined;
    if (graph && f && f.kind !== "module") {
      const add = (id: string, line: number | null, name: string) => {
        const n = byId.get(id);
        if (!n || n.kind === "module" || n.kind === "class" || n.kind === "missing") return;
        const m = next.get(id) ?? next.set(id, { lines: [], names: [] }).get(id)!;
        if (line !== null) {
          const idx = line - n.line;
          if (idx >= 0 && idx <= n.end_line - n.line && !m.lines.includes(idx)) m.lines.push(idx);
        }
        if (name && !m.names.includes(name)) m.names.push(name);
      };
      for (const e of graph.edges) {
        if (e.kind === "imports") continue;
        if (e.target === f.id) {
          // callers: the lines that use the focused item, and its name on them
          for (const l of e.lines) add(e.source, l, f.name);
        } else if (e.source === f.id) {
          const t = byId.get(e.target);
          if (!t) continue;
          // the focused card: where it uses each target
          for (const l of e.lines) add(f.id, l, t.name);
          // the targets: their own name at the definition
          add(e.target, null, t.name);
        }
      }
    }
    setMarks(next);
  }, [focus, graph, byId]);

  useEffect(() => save("cc.kinds.v2", [...kinds]), [kinds]);
  useEffect(() => save("cc.hubs", showHubs), [showHubs]);

  const { incoming, outgoing } = useMemo(() => {
    const inc: GEdge[] = [];
    const out: GEdge[] = [];
    if (graph && selected) {
      for (const e of graph.edges) {
        if (e.target === selected) inc.push(e);
        if (e.source === selected) out.push(e);
      }
    }
    return { incoming: inc, outgoing: out };
  }, [graph, selected]);

  useEffect(() => {
    const hlNodes = new Set<string>();
    if (focus && graph) {
      hlNodes.add(focus);
      for (const e of graph.edges) {
        if (e.kind === "imports") continue;
        if (e.source === focus || e.target === focus) {
          hlNodes.add(e.source);
          hlNodes.add(e.target);
        }
      }
      const focusNodeKind = byId.get(focus)?.kind;
      if (focusNodeKind === "module" || focusNodeKind === "class") {
        for (const [child, c] of layout.container) {
          let p: string | undefined = c;
          while (p && p !== focus) p = layout.container.get(p);
          if (p === focus) hlNodes.add(child);
        }
      }
      for (const id of storyIds) hlNodes.add(id);
      for (const id of [...hlNodes]) {
        let c = layout.container.get(id);
        while (c) {
          hlNodes.add(c);
          c = layout.container.get(c);
        }
      }
    }
    setNodes((nds) =>
      nds.map((n) => {
        const want = n.id === focus ? "hl focus" : hlNodes.has(n.id) ? "hl" : "";
        return (n.className ?? "") === want ? n : { ...n, className: want };
      }),
    );
  }, [focus, graph, byId, layout, nodes.length, setNodes, storyIds]);

  // search ---------------------------------------------------------------------------------------
  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || !graph) return [];
    const scored: [number, GNode][] = [];
    for (const n of graph.nodes) {
      const name = n.name.toLowerCase();
      const qual = `${n.file} ${n.qualname}`.toLowerCase();
      const s = name === q ? 0 : name.startsWith(q) ? 1 : name.includes(q) ? 2 : qual.includes(q) ? 3 : -1;
      if (s >= 0) scored.push([s, n]);
    }
    return scored.sort((a, b) => a[0] - b[0] || a[1].name.length - b[1].name.length).slice(0, 30).map(([, n]) => n);
  }, [query, graph]);

  useEffect(() => setActive(0), [query]);

  /** Fit: the whole repo, or while a story plays, just its files in the room above the dock. */
  const fit = useCallback(() => {
    if (!story || !geo) return fitAll(300);
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const st of story.steps) {
      const f = geo.frameOf.get(st.id);
      const r = f ? geo.abs.get(f) : undefined;
      if (!r) continue;
      x0 = Math.min(x0, r.x);
      y0 = Math.min(y0, r.y);
      x1 = Math.max(x1, r.x + r.w);
      y1 = Math.max(y1, r.y + r.h);
    }
    if (!Number.isFinite(x0)) return fitAll(300);
    const pane = document.querySelector(".react-flow")?.getBoundingClientRect();
    const W = pane?.width ?? innerWidth;
    const H = (pane?.height ?? innerHeight) - (trace ? dockHeight() : 0);
    const zoom = Math.max(0.01, Math.min(1, ((W - 80) * 0.95) / (x1 - x0), ((H - 80) * 0.9) / (y1 - y0)));
    const duration = flyTo(rf, { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 + (trace ? dockHeight() / 2 / zoom : 0), zoom });
    flyingUntil.current = performance.now() + duration + 30;
  }, [fitAll, story, geo, trace, rf]);
  const moveTraceRef = useRef(moveTrace);
  moveTraceRef.current = moveTrace;
  const openTraceRef = useRef(openTrace);
  openTraceRef.current = openTrace;
  const closeTraceRef = useRef(closeTrace);
  closeTraceRef.current = closeTrace;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (mod && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        rf.zoomIn({ duration: 160 });
      } else if (mod && e.key === "-") {
        e.preventDefault();
        rf.zoomOut({ duration: 160 });
      } else if (mod && e.key === "0") {
        e.preventDefault();
        rf.zoomTo(1, { duration: 160 });
      } else if (!typing && e.shiftKey && (e.key === "@" || e.code === "Digit2")) {
        e.preventDefault();
        if (selectedRef.current) rf.fitView({ nodes: [{ id: selectedRef.current }], padding: 0.3, maxZoom: 1.2, duration: 240 });
      } else if (mod && (e.key === "[" || e.key === "]")) {
        e.preventDefault();
        const t = traceRef.current;
        if (t) moveTraceRef.current(t.at + (e.key === "]" ? 1 : -1));
      } else if (!typing && !mod && traceRef.current && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
        e.preventDefault();
        moveTraceRef.current(traceRef.current.at + (e.key === "ArrowRight" ? 1 : -1));
      } else if (!typing && !mod && !e.altKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        togglePeek();
      } else if (!typing && !mod && e.key.toLowerCase() === "t" && selectedRef.current) {
        e.preventDefault();
        openTraceRef.current(selectedRef.current);
      } else if (e.key === "Escape") {
        if (traceRef.current && !typing) {
          closeTraceRef.current();
          return;
        }
        setQuery("");
        setSelected(null);
        setBundle(null);
        setFolderSel(null);
        searchRef.current?.blur();
      } else if (e.key === "Alt" && pointerNode.current) {
        setHovered(pointerNode.current);
      } else if (!typing && e.shiftKey && (e.key === "!" || e.code === "Digit1")) {
        e.preventDefault();
        fit();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Alt") setHovered(null);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", () => setHovered(null));
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [fit, rf, togglePeek]);

  const relayout = useCallback(
    (m: Arrange = modeRef.current) => {
      if (!graph) return;
      modeRef.current = m;
      const placed = arrange(m, graph, layout, hubs);
      setPositions(placed);
      saveLayout(placed);
      window.setTimeout(() => fitAll(300), 50);
    },
    [graph, layout, hubs, rf, saveLayout],
  );

  const miniRects = useMemo(() => {
    const ids: string[] = [];
    const rects: Rect[] = [];
    for (const [id, p] of positions) {
      const size = layout.size.get(id);
      if (!size) continue;
      ids.push(id);
      rects.push({ x: p.x, y: p.y, w: size.w, h: size.h });
    }
    return { ids, rects };
  }, [positions, layout]);

  const stats = graph?.stats.python;
  const resolvedPct = useMemo(() => {
    if (!stats) return null;
    const project = (stats.exact ?? 0) + (stats.self_attr ?? 0) + (stats.unknown ?? 0) + (stats.missing ?? 0);
    return project ? Math.round(((stats.exact ?? 0) * 100) / project) : null;
  }, [stats]);
  const selectedNode = selected ? byId.get(selected) : undefined;
  const bundleTrunk = bundle && routing ? [...routing.trunks.values()].find((t) => t.id === bundle) : undefined;
  const errors = graph?.files.filter((f) => f.error).length ?? 0;

  const pick = (n: GNode) => {
    focusNode(n.id);
    setQuery("");
    searchRef.current?.blur();
  };

  return (
    <div
      className={`app${focus ? " has-focus" : ""}${levelLines && !storyFar ? " folder-level" : ""}${storyFar ? " story-far" : ""}${levelLines && levelAnchor ? " level-focus" : ""}${overview ? " overview" : ""}${outline ? " outline" : ""}`}
      style={{ "--inv-zoom": invZoom } as React.CSSProperties}
    >
      <header className="toolbar">
        <div className="brand">
          <span
            className="logo"
            role="img"
            aria-label={`codecanvas${graph ? `: ${graph.name}` : ""}, ${liveText}`}
            title={`${graph?.name ?? "codecanvas"} · ${liveText}`}
          >
            <svg viewBox="0 0 24 24" aria-hidden>
              <path
                className="logo-fg"
                d="M10 4C7.5 4 7.5 5 7.5 7V9.5C7.5 11 6.5 12 5 12C6.5 12 7.5 13 7.5 14.5V17C7.5 19 7.5 20 10 20"
              />
              <path
                className="logo-acc"
                d="M17 4C14.5 4 14.5 5 14.5 7V9.5C14.5 11 13.5 12 12 12C13.5 12 14.5 13 14.5 14.5V17C14.5 19 14.5 20 17 20"
              />
            </svg>
            <span className={`live-dot ${live}`} aria-hidden />
          </span>
          {live !== "live" && <span className="live-label">{liveText}</span>}
        </div>
        <div className="search">
          <svg className="search-icon" viewBox="0 0 16 16" aria-hidden>
            <circle cx="7" cy="7" r="4.5" />
            <path d="M10.5 10.5 14 14" />
          </svg>
          <input
            ref={searchRef}
            value={query}
            placeholder="Search code"
            aria-label="Search functions, classes and constants"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((i) => Math.min(i + 1, results.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((i) => Math.max(i - 1, 0));
              } else if (e.key === "Enter" && results[active]) {
                pick(results[active]);
              }
            }}
          />
          {!query && <kbd className="search-kbd">⌘K</kbd>}
          {query.trim() && (
            <ul className="results" role="listbox">
              {results.length === 0 && <li className="results-empty">No matches</li>}
              {results.map((n, i) => (
                <li key={n.id} role="option" aria-selected={i === active}>
                  <button
                    className={i === active ? "active" : ""}
                    onMouseMove={() => setActive(i)}
                    onClick={() => pick(n)}
                  >
                    <span className={`kind-dot k-${n.kind}`} aria-hidden />
                    <span className="res-name">{n.qualname}</span>
                    <span className="res-file">
                      <bdi>{n.file}</bdi>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="actions">
          {graph && (
            <span className="stats">
              {graph.files.length.toLocaleString()} files · {graph.nodes.length.toLocaleString()} chunks
              {resolvedPct !== null && (
                <span title="Share of calls into your own code that were linked to their target">
                  {" "}· {resolvedPct}% linked
                </span>
              )}
              {errors > 0 && <span className="err"> · {errors} unparsable</span>}
            </span>
          )}
          <FlowsMenu
            entries={entries}
            stories={stories}
            recording={recording !== null}
            onPlay={playFlow}
            onPlayStory={playStory}
            onRecord={() => {
              if (recording) return saveRecording();
              setStoryName("");
              setRecording(selected && traceable(selected) ? [selected] : []);
            }}
            onDeleteStory={deleteStory}
          />
          {tree && (
            <div className="levels" role="group" aria-label="Zoom level">
              {(["folders", "files", "code"] as const).map((l) => (
                <button
                  key={l}
                  className={`level-btn${level === l ? " on" : ""}`}
                  onClick={() => goLevel(l)}
                  aria-pressed={level === l}
                  title={l === "folders" ? "How folders depend on each other" : l === "files" ? "How files depend on each other" : "Read the code"}
                >
                  {l[0].toUpperCase() + l.slice(1)}
                </button>
              ))}
            </div>
          )}
          <button
            className={`btn peek-btn${peekOn ? " on" : ""}`}
            onClick={togglePeek}
            aria-pressed={peekOn}
            title={`${peekOn ? "Hide" : "Show"} the code under the pointer when code is too small to read (P)`}
          >
            Peek
          </button>
          <ViewMenu onFit={fit} onRelayout={() => relayout()} fitLabel={story ? "Fit the flow" : "Fit everything"} />
          <select
            className="btn arrange"
            value={mode}
            aria-label="Arrange frames by"
            onChange={(e) => {
              const m = e.target.value as Arrange;
              setMode(m);
              save("cc.arrange.v2", m);
              relayout(m);
            }}
          >
            <option value="connections">{narrow ? "Connections" : "Arrange: connections"}</option>
            <option value="folders">{narrow ? "Folders" : "Arrange: folders"}</option>
          </select>
        </div>
      </header>
      <div className="stage">
        <Peek byId={byId} positions={positions} sizes={layout.size} disabled={!peekOn || dragging !== null} />
        <OffscreenPointers focus={focus} edges={graph?.edges ?? EMPTY_EDGES} abs={geo?.abs} byId={byId} disabled={overview} />
        <ReactFlow
          nodes={nodes}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onNodeClick={(_, n) => {
            setBundle(null);
            setSelected(n.id);
          }}
          onNodeMouseEnter={(e, n) => {
            if (n.type === "file" || n.type === "cls") return;
            pointerNode.current = n.id;
            if (e.altKey) setHovered(n.id);
          }}
          onNodeMouseLeave={() => {
            pointerNode.current = null;
            setHovered(null);
          }}
          onPaneClick={() => {
            setSelected(null);
            setFolderSel(null);
            setBundle(null);
          }}
          onNodeDragStart={(_, n) => {
            if (n.type !== "file") return;
            setDragging(n.id);
            setDraggingFrame(n.id);
          }}
          onNodeDragStop={(_, n) => {
            setDragging(null);
            setDraggingFrame(null);
            if (n.type !== "file") return;
            const pos = new Map(positionsRef.current);
            pos.set(n.id, n.position);
            setPositions(pos);
            saveLayout(pos);
          }}
          onInit={() => window.setTimeout(() => fitAll(0), 60)}
          minZoom={0.01}
          maxZoom={2}
          panOnScroll
          panOnScrollMode={PanOnScrollMode.Free}
          zoomOnScroll={false}
          zoomOnPinch
          zoomActivationKeyCode={["Meta", "Control"]}
          panActivationKeyCode="Space"
          panOnDrag={[0, 1]}
          zoomOnDoubleClick={false}
          nodesConnectable={false}
          proOptions={{ hideAttribution: true }}
          colorMode="system"
        >
          <Background variant={BackgroundVariant.Dots} gap={24} size={1} />
          <TileLayer positions={positions} sizes={layout.size} version={thumbVersion} active={outline} />
          <LineLayer lines={drawn} hover={overview} />
          <FolderLabels labels={folderLabels} active={folderSel} onSelect={(path) => pickLevel(DIR + path)} />
          <StepBadges badges={badges} />
          <Panel position="bottom-right">
            <Minimap rects={miniRects.rects} ids={miniRects.ids} active={selected ? byId.get(selected)?.module : null} />
          </Panel>
          <Controls showInteractive={false} showFitView={false}>
            <ControlButton onClick={fit} title="Fit everything (⇧1)" aria-label="Fit everything">
              <svg viewBox="0 0 16 16" aria-hidden>
                <path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" fill="none" stroke="currentColor" strokeWidth="1.6" />
              </svg>
            </ControlButton>
          </Controls>
        </ReactFlow>
        <div className={`legend${legendOpen ? "" : " collapsed"}`} role="group" aria-label="Show connections">
          <button
            className="legend-head"
            aria-expanded={legendOpen}
            onClick={() => {
              setLegendOpen(!legendOpen);
              save("cc.legend", !legendOpen);
            }}
          >
            <span>Connections</span>
            <span className="legend-count">
              {EDGE_KINDS.filter((k) => kinds.has(k)).length + (showHubs ? 1 : 0)}/{EDGE_KINDS.length + 1}
            </span>
            <svg className="chevron" viewBox="0 0 16 16" aria-hidden>
              <path d="M4 6l4 4 4-4" />
            </svg>
          </button>
          {legendOpen && (
            <>
          {EDGE_KINDS.map((k) => (
            <label key={k} className={`legend-item ek-${k}${kinds.has(k) ? " on" : ""}`}>
              <input
                type="checkbox"
                checked={kinds.has(k)}
                onChange={() => {
                  const next = new Set(kinds);
                  next.has(k) ? next.delete(k) : next.add(k);
                  setKinds(next);
                }}
              />
              <span className="swatch" aria-hidden />
              {k.replace("_", " ")}
            </label>
          ))}
          <label className={`legend-item ek-hubs${showHubs ? " on" : ""}`} title="Lines into helpers that most of the code uses">
            <input type="checkbox" checked={showHubs} onChange={() => setShowHubs(!showHubs)} />
            <span className="swatch" aria-hidden />
            shared helpers ({hubs.size})
          </label>
          <p className="legend-hint">
            Click a card to trace it
            <br />
            Hold <kbd>⌥</kbd> and hover to peek
            <br />
            Scroll to pan · pinch or <kbd>⌘</kbd> scroll to zoom
            <br />
            <kbd>⇧1</kbd> fit all · <kbd>⇧2</kbd> fit selection
          </p>
            </>
          )}
        </div>
        {busy && <div className="busy">{busy}</div>}
        <div
          className="toasts"
          aria-live="polite"
          onMouseEnter={() => (toastsHovered.current = true)}
          onMouseLeave={() => (toastsHovered.current = false)}
        >
          {toasts.map((t) => (
            <button
              key={t.id}
              className={`toast ${t.tone}${t.leaving ? " leaving" : ""}`}
              onClick={() => t.target && focusNode(t.target)}
            >
              <span className="toast-dot" aria-hidden />
              {t.text}
            </button>
          ))}
        </div>
        {bundleTrunk && graph && (
          <BundlePanel
            from={byId.get(bundleTrunk.from)}
            to={byId.get(bundleTrunk.to)}
            edges={bundleTrunk.edges}
            byId={byId}
            onSelect={(id) => {
              setBundle(null);
              focusNode(id);
            }}
            onClose={() => setBundle(null)}
          />
        )}
        {trace && byId.get(trace.trail[trace.at]) && (
          <TraceDock
            node={byId.get(trace.trail[trace.at])!}
            byId={byId}
            idx={idx}
            trail={trace.trail}
            at={trace.at}
            onGo={focusNode}
            onMove={moveTrace}
            onClose={closeTrace}
            footer={story ? <StoryBar story={story} at={trace.at} byId={byId} onMove={moveTrace} /> : undefined}
          />
        )}
        {recording && (
          <div className="record-bar" role="status">
            <span className="rec-dot" aria-hidden />
            Recording · {recording.length} {recording.length === 1 ? "card" : "cards"} · click cards in order
            <input
              className="record-name"
              placeholder="Story name"
              value={storyName}
              onChange={(e) => setStoryName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && saveRecording()}
              aria-label="Story name"
            />
            <button className="btn" onClick={saveRecording}>
              Save
            </button>
            <button className="btn" onClick={() => setRecording(null)}>
              Cancel
            </button>
          </div>
        )}
        {!trace && !bundleTrunk && !selectedNode && folderInfo && (
          <FolderPanel {...folderInfo} nameOf={levelName} onPick={pickLevel} onClose={() => setFolderSel(null)} />
        )}
        {!trace && !bundleTrunk && selectedNode && graph && (
          <SidePanel
            node={selectedNode}
            byId={byId}
            incoming={incoming}
            outgoing={outgoing}
            root={graph.root}
            editor={editor}
            onEditor={(v) => {
              setEditor(v);
              save("cc.editor", v);
            }}
            onSelect={focusNode}
            onTrace={() => openTrace(selectedNode.id)}
            fileDeps={fileDeps}
            nameOf={levelName}
            onPick={pickLevel}
            onClose={() => setSelected(null)}
          />
        )}
      </div>
    </div>
  );
}

/** Empty package markers (`__init__.py` with no code) add nothing to the canvas. */
function isHiddenModule(n: GNode, children: Map<string, GNode[]>): boolean {
  return n.name === "__init__.py" && !(children.get(n.id)?.length ?? 0);
}

/** Stable hue per top-level folder pair, so files from one area share a label colour. */
function folderHue(path: string): number {
  const dir = path.split("/").slice(0, -1).slice(0, 2).join("/") || ".";
  let h = 0;
  for (let i = 0; i < dir.length; i++) h = (h * 31 + dir.charCodeAt(i)) | 0;
  return ((h % 360) + 360) % 360;
}

/** Folder-level links drawn when nothing is selected, heaviest first. */
const LEVEL_LINES = 30;
const EMPTY_EDGES: GEdge[] = [];

/** Height of the trace dock; must match .dock in styles.css. */
function dockHeight(): number {
  return Math.min(380, Math.round(window.innerHeight * 0.42));
}

/** The player under the trace dock while a flow or story plays: where we are and how we got here. */
function StoryBar({ story, at, byId, onMove }: { story: Story; at: number; byId: Map<string, GNode>; onMove: (to: number) => void }) {
  const st = story.steps[at];
  const from = st?.from ? byId.get(st.from) : undefined;
  return (
    <footer className="story-bar">
      <span className="story-title">{story.title}</span>
      <span className="story-where">
        {from ? (
          <>
            called by <b>{from.name}</b> at line {st.line}
          </>
        ) : (
          "start"
        )}
        {st?.note ? ` · ${st.note}` : ""}
      </span>
      <span className="story-nav">
        <button className="btn" disabled={at <= 0} onClick={() => onMove(at - 1)} title="Previous step (←)">
          ← Prev
        </button>
        <span className="story-count">
          {at + 1} / {story.steps.length}
        </span>
        <button className="btn" disabled={at >= story.steps.length - 1} onClick={() => onMove(at + 1)} title="Next step (→)">
          Next →
        </button>
      </span>
    </footer>
  );
}
/** Traces with more lines than this get static dashes instead of flowing ones. */
const FLOW_MAX = 40;

function pathsOf(g: Graph): Map<string, string> {
  return new Map(g.files.map((f) => [f.module, f.path]));
}

function visibleModules(nodes: GNode[], lay: FrameLayout): string[] {
  const nonEmpty = new Set(lay.container.values());
  return nodes.filter((n) => n.kind === "module" && (n.name !== "__init__.py" || nonEmpty.has(n.id))).map((n) => n.id);
}

export default function App() {
  return (
    <ReactFlowProvider>
      <Canvas />
    </ReactFlowProvider>
  );
}
