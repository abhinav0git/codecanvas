import type { FrameLayout } from "./layout";
import { CLEAR, FrameRouter, laneOffset, normal, nudge, roundedPath, sidePoint, trunkPath, type Pt, type Side } from "./route";
import type { GEdge, GNode, Rect, XY } from "./types";

const FILE_HEADER = 46;
const CLASS_HEADER = 42;
const PORT_MARGIN = 28;

export type Geometry = {
  /** absolute rect of every card, class and file frame */
  abs: Map<string, Rect>;
  /** file frame id for every node drawn on the canvas */
  frameOf: Map<string, string>;
  /** ids of class nodes */
  classes: Set<string>;
  /** header height (class line + body code) of each class frame */
  classHead: Map<string, number>;
};

export type Port = { pt: Pt; side: Side };

export type Trunk = {
  id: string;
  from: string;
  to: string;
  edges: GEdge[];
  pa: Port;
  pb: Port;
  /** routed path around other frames */
  d: string;
};

/** Clearance kept between bundles and frames. */
const FRAME_CLEAR = 18;

const OPPOSITE: Record<Side, Side> = { l: "r", r: "l", t: "b", b: "t" };

/** Absolute rects for frames, classes and cards from frame positions plus each item's offset in its container. */
export function geometry(nodes: GNode[], layout: FrameLayout, positions: Map<string, XY>): Geometry {
  const abs = new Map<string, Rect>();
  const frameOf = new Map<string, string>();
  const classes = new Set<string>();
  for (const [id, p] of positions) {
    const s = layout.size.get(id);
    if (s) {
      abs.set(id, { x: p.x, y: p.y, w: s.w, h: s.h });
      frameOf.set(id, id);
    }
  }
  for (const n of nodes) {
    if (n.kind === "module" || n.kind === "missing") continue;
    const s = layout.size.get(n.id);
    if (!s) continue;
    let x = 0;
    let y = 0;
    let cur: string | undefined = n.id;
    while (cur && layout.container.has(cur)) {
      const r = layout.rel.get(cur)!;
      x += r.x;
      y += r.y;
      cur = layout.container.get(cur);
    }
    const frame = cur ? positions.get(cur) : undefined;
    if (!cur || !frame) continue;
    abs.set(n.id, { x: frame.x + x, y: frame.y + y, w: s.w, h: s.h });
    frameOf.set(n.id, cur);
    if (n.kind === "class") classes.add(n.id);
  }
  return { abs, frameOf, classes, classHead: layout.classHead };
}

function centre(r: Rect): Pt {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

/**
 * Sides for a line from frame A to frame B. Direction is fixed, like a wiring diagram: lines always leave the
 * caller on its right edge and arrive at the callee on its left edge, so "left = callers, right = what it uses"
 * holds everywhere, whatever the layout.
 */
function facingSides(_a: Rect, _b: Rect): [Side, Side] {
  return ["r", "l"];
}

/** Spreads ports evenly along one frame side, ordered by where their partner frame sits. */
function placePorts(frame: Rect, side: Side, partners: { key: string; at: number }[]): Map<string, Pt> {
  const out = new Map<string, Pt>();
  const sorted = partners.slice().sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
  const vertical = side === "l" || side === "r";
  const lo = vertical ? frame.y + FILE_HEADER + 8 : frame.x + PORT_MARGIN;
  const hi = vertical ? frame.y + frame.h - 16 : frame.x + frame.w - PORT_MARGIN;
  sorted.forEach((p, i) => {
    const t = lo + ((hi - lo) * (i + 1)) / (sorted.length + 1);
    const v = Math.round(t);
    if (side === "l") out.set(p.key, { x: frame.x, y: v });
    else if (side === "r") out.set(p.key, { x: frame.x + frame.w, y: v });
    else if (side === "t") out.set(p.key, { x: v, y: frame.y });
    else out.set(p.key, { x: v, y: frame.y + frame.h });
  });
  return out;
}

/** Groups cross-file edges into one bundle per (source file, target file) and places their ports. */
export function buildTrunks(edges: GEdge[], geo: Geometry, route = true): Map<string, Trunk> {
  const groups = new Map<string, { from: string; to: string; edges: GEdge[] }>();
  for (const e of edges) {
    const fa = geo.frameOf.get(e.source);
    const fb = geo.frameOf.get(e.target);
    if (!fa || !fb || fa === fb) continue;
    const key = `${fa}\u0000${fb}`;
    if (!groups.has(key)) groups.set(key, { from: fa, to: fb, edges: [] });
    groups.get(key)!.edges.push(e);
  }
  const sides = new Map<string, [Side, Side]>();
  const perSide = new Map<string, { key: string; at: number }[]>();
  const want = (frame: string, side: Side, key: string, partner: Rect) => {
    const slot = `${frame}|${side}`;
    const c = centre(partner);
    const at = side === "l" || side === "r" ? c.y : c.x;
    if (!perSide.has(slot)) perSide.set(slot, []);
    perSide.get(slot)!.push({ key, at });
  };
  for (const [key, g] of groups) {
    const a = geo.abs.get(g.from)!;
    const b = geo.abs.get(g.to)!;
    const s = facingSides(a, b);
    sides.set(key, s);
    want(g.from, s[0], `${key}|a`, b);
    want(g.to, s[1], `${key}|b`, a);
  }
  const placed = new Map<string, Pt>();
  for (const [slot, partners] of perSide) {
    const [frame, side] = slot.split("|") as [string, Side];
    for (const [k, pt] of placePorts(geo.abs.get(frame)!, side, partners)) placed.set(k, pt);
  }
  const trunks = new Map<string, Trunk>();
  for (const [key, g] of groups) {
    const [sa, sb] = sides.get(key)!;
    trunks.set(key, {
      id: `trunk|${key}`,
      from: g.from,
      to: g.to,
      edges: g.edges,
      pa: { pt: placed.get(`${key}|a`)!, side: sa },
      pb: { pt: placed.get(`${key}|b`)!, side: sb },
      d: "",
    });
  }
  if (route) routeTrunks(trunks, geo);
  return trunks;
}

/** Canvas-wide router with every file frame as an obstacle, aware of the given ports. */
export function canvasRouter(geo: Geometry, ports: Port[]): FrameRouter {
  const frames: Rect[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [id, f] of geo.frameOf) {
    if (id !== f) continue;
    const r = geo.abs.get(id)!;
    frames.push(r);
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  }
  const pad = 200;
  const bounds = { x: minX - pad, y: minY - pad, w: maxX - minX + pad * 2, h: maxY - minY + pad * 2 };
  const xs: number[] = [];
  const ys: number[] = [];
  for (const p of ports) {
    const n = normal(p.side);
    xs.push(p.pt.x + n.x * FRAME_CLEAR);
    ys.push(p.pt.y + n.y * FRAME_CLEAR);
  }
  return new FrameRouter(bounds, frames, xs, ys, { clear: FRAME_CLEAR, centres: false, greed: 1.2 });
}

/** Routes every bundle around the frames in between (right angles, rounded corners, nudged lanes). */
function routeTrunks(trunks: Map<string, Trunk>, geo: Geometry) {
  const all = [...trunks.values()];
  if (!all.length) return;
  const router = canvasRouter(geo, all.flatMap((t) => [t.pa, t.pb]));
  for (const t of all) {
    const pts = router.route(t.pa.pt, t.pa.side, t.pb.pt, t.pb.side);
    t.d = roundedPath(nudge(pts, laneOffset(t.id, 3)), 14);
  }
}

/** Builds and caches one orthogonal router per frame, aware of that frame's ports. */
export class Routers {
  private cache = new Map<string, FrameRouter>();
  private portsByFrame = new Map<string, Port[]>();
  private members = new Map<string, string[]>();

  constructor(private geo: Geometry, trunks: Iterable<Trunk>) {
    for (const t of trunks) {
      this.addPort(t.from, t.pa);
      this.addPort(t.to, t.pb);
    }
    for (const [id, f] of geo.frameOf) {
      if (id === f) continue;
      if (!this.members.has(f)) this.members.set(f, []);
      this.members.get(f)!.push(id);
    }
  }

  private addPort(frame: string, port: Port) {
    if (!this.portsByFrame.has(frame)) this.portsByFrame.set(frame, []);
    this.portsByFrame.get(frame)!.push(port);
  }

  /** Router for a frame; extra ports force a fresh, uncached router that also knows those points. */
  get(frame: string, extra: Port[] = []): FrameRouter {
    if (!extra.length && this.cache.has(frame)) return this.cache.get(frame)!;
    const f = this.geo.abs.get(frame)!;
    const obstacles: Rect[] = [{ x: f.x, y: f.y, w: f.w, h: FILE_HEADER }];
    // lines just inside the frame edge, so ports added later can be snapped onto the grid
    const xs: number[] = [f.x + CLEAR, f.x + f.w - CLEAR];
    const ys: number[] = [f.y + f.h - CLEAR];
    for (const id of this.members.get(frame) ?? []) {
      const r = this.geo.abs.get(id)!;
      if (this.geo.classes.has(id)) {
        obstacles.push({ x: r.x, y: r.y, w: r.w, h: this.geo.classHead.get(id) ?? CLASS_HEADER });
        xs.push(r.x - CLEAR, r.x + r.w + CLEAR, r.x + r.w / 2);
        ys.push(r.y - CLEAR, r.y + r.h + CLEAR, r.y + r.h / 2);
      } else {
        obstacles.push(r);
      }
    }
    for (const p of [...(this.portsByFrame.get(frame) ?? []), ...extra]) {
      const n = normal(OPPOSITE[p.side]);
      xs.push(p.pt.x, p.pt.x + n.x * CLEAR);
      ys.push(p.pt.y, p.pt.y + n.y * CLEAR);
    }
    const router = new FrameRouter(f, obstacles, xs, ys);
    if (!extra.length) this.cache.set(frame, router);
    return router;
  }
}

/** Sides for a line between two items in the same frame: out on the right, in on the left, as across files. */
function localSides(_s: Rect, _t: Rect): [Side, Side] {
  return ["r", "l"];
}

function contains(outer: Rect, inner: Rect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;
}

/** Orthogonal path for a same-file edge, or null when it cannot be drawn sensibly (e.g. a member pointing at its own class). */
/**
 * Moves a routed line's start from the middle of the card's side to the row `rowY` that uses the target: a short
 * stub out of that row joins the routed path in the card's clearance gap, so the line touches the exact code line.
 */
function fromRow(pts: Pt[], side: Side, rowY: number | undefined): Pt[] {
  if (rowY === undefined || (side !== "l" && side !== "r") || pts.length < 2) return pts;
  return [{ x: pts[0].x, y: rowY }, { x: pts[1].x, y: rowY }, ...pts.slice(1)];
}

/** `rowY`: the y of the source card's row that uses the target, when known (see cardRowY). */
export function localPath(e: GEdge, geo: Geometry, routers: Routers, rowY?: number): string | null {
  const s = geo.abs.get(e.source);
  const t = geo.abs.get(e.target);
  const frame = geo.frameOf.get(e.source);
  if (!s || !t || !frame || e.source === frame || e.target === frame) return null;
  if (contains(s, t) || contains(t, s)) return null;
  const [sa, sb] = localSides(s, t);
  const pts = routers.get(frame).route(sidePoint(s, sa), sa, sidePoint(t, sb), sb);
  return roundedPath(fromRow(nudge(pts, laneOffset(e.target, 2)), sa, rowY));
}

/** A port on a frame side, level with the card it serves, moved onto a grid line the frame's router already has. */
function snapPort(router: FrameRouter, frame: Rect, side: Side, card: Rect): Pt {
  if (side === "l" || side === "r") {
    const want = card.y + card.h / 2;
    const y = router.snap("y", want, frame.y + FILE_HEADER + 8, frame.y + frame.h - 16) ?? Math.round(want);
    return { x: side === "l" ? frame.x : frame.x + frame.w, y };
  }
  const want = card.x + card.w / 2;
  const x = router.snap("x", want, frame.x + PORT_MARGIN, frame.x + frame.w - PORT_MARGIN) ?? Math.round(want);
  return { x, y: side === "t" ? frame.y : frame.y + frame.h };
}

/** Full path for one cross-file edge: card -> own frame port, bundle curve, target frame port -> card. */
export function throughPath(e: GEdge, geo: Geometry, routers: Routers, trunks: Map<string, Trunk>, rowY?: number): string | null {
  const fa = geo.frameOf.get(e.source);
  const fb = geo.frameOf.get(e.target);
  if (!fa || !fb || fa === fb) return null;
  const A = geo.abs.get(fa)!;
  const B = geo.abs.get(fb)!;
  let pa: Port;
  let pb: Port;
  const trunk = trunks.get(`${fa}\u0000${fb}`);
  if (trunk) {
    pa = trunk.pa;
    pb = trunk.pb;
  } else {
    // no bundle for this pair (e.g. a hidden kind): snap one-off ports onto each frame's existing grid
    const [sa, sb] = facingSides(A, B);
    pa = { pt: snapPort(routers.get(fa), A, sa, geo.abs.get(e.source)!), side: sa };
    pb = { pt: snapPort(routers.get(fb), B, sb, geo.abs.get(e.target)!), side: sb };
  }
  const parts: string[] = [];
  const s = geo.abs.get(e.source)!;
  if (e.source !== fa) {
    const side = pa.side;
    parts.push(roundedPath(fromRow(routers.get(fa).route(sidePoint(s, side), side, pa.pt, OPPOSITE[pa.side]), side, rowY)));
  }
  parts.push(trunk && trunk.d ? trunk.d : trunkPath(pa.pt, pa.side, pb.pt, pb.side));
  const t = geo.abs.get(e.target)!;
  if (e.target !== fb) {
    const side = pb.side;
    parts.push(roundedPath(routers.get(fb).route(pb.pt, OPPOSITE[pb.side], sidePoint(t, side), side)));
  }
  return parts.join(" ");
}

/**
 * Routes lines in small time slices so the page never blocks: bundles first, then the lines inside
 * frames, frames on screen before the rest. Paths become available in `trunks[].d` and `local`.
 */
export class RouteStore {
  readonly trunks: Map<string, Trunk>;
  readonly routers: Routers;
  readonly local = new Map<string, { d: string; frame: string }>();
  private pendingTrunks: Trunk[];
  private canvas: FrameRouter | null = null;
  private byFrame = new Map<string, GEdge[]>();
  private order: string[];
  private cursor = new Map<string, number>();

  constructor(private geo: Geometry, visible: GEdge[]) {
    const cross: GEdge[] = [];
    for (const e of visible) {
      const fa = geo.frameOf.get(e.source);
      const fb = geo.frameOf.get(e.target);
      if (!fa || !fb) continue;
      if (fa !== fb) cross.push(e);
      else (this.byFrame.get(fa) ?? this.byFrame.set(fa, []).get(fa)!).push(e);
    }
    this.trunks = buildTrunks(cross, geo, false);
    this.routers = new Routers(geo, this.trunks.values());
    this.pendingTrunks = [...this.trunks.values()];
    this.order = [...this.byFrame.keys()];
  }

  /** Moves these frames to the front of the queue (e.g. the ones on screen). */
  prioritise(frames: Iterable<string>) {
    const first = new Set([...frames].filter((f) => this.byFrame.has(f)));
    this.order = [...first, ...this.order.filter((f) => !first.has(f))];
  }

  get done(): boolean {
    return !this.pendingTrunks.length && this.order.every((f) => (this.cursor.get(f) ?? 0) >= this.byFrame.get(f)!.length);
  }

  /** Does routing work until the given time (performance.now()); returns whether work remains. */
  work(until: number): boolean {
    if (this.pendingTrunks.length) {
      if (!this.canvas) this.canvas = canvasRouter(this.geo, [...this.trunks.values()].flatMap((t) => [t.pa, t.pb]));
      while (this.pendingTrunks.length) {
        const t = this.pendingTrunks.shift()!;
        const pts = this.canvas.route(t.pa.pt, t.pa.side, t.pb.pt, t.pb.side);
        t.d = roundedPath(nudge(pts, laneOffset(t.id, 3)), 14);
        if (performance.now() > until) return true;
      }
    }
    for (const frame of this.order) {
      const edges = this.byFrame.get(frame)!;
      let i = this.cursor.get(frame) ?? 0;
      while (i < edges.length) {
        const e = edges[i++];
        const d = localPath(e, this.geo, this.routers);
        if (d) this.local.set(e.id, { d, frame });
        if (performance.now() > until) {
          this.cursor.set(frame, i);
          return true;
        }
      }
      this.cursor.set(frame, i);
    }
    return false;
  }
}
