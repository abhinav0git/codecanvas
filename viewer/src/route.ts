import type { Rect } from "./types";

export type Side = "l" | "r" | "t" | "b";
export type Pt = { x: number; y: number };

/** Clearance kept between a line and any card. */
export const CLEAR = 7;
const BEND_COST = 40;
/** Search budget per route; beyond it a simple fallback path is used instead of freezing the page. */
const MAX_EXPANSIONS = 40000;
const DIRS: Pt[] = [
  { x: 1, y: 0 },
  { x: -1, y: 0 },
  { x: 0, y: 1 },
  { x: 0, y: -1 },
];
const SIDE_DIR: Record<Side, number> = { r: 0, l: 1, b: 2, t: 3 };

export function normal(side: Side): Pt {
  return DIRS[SIDE_DIR[side]];
}

export function sidePoint(r: Rect, side: Side, along = 0.5): Pt {
  if (side === "l") return { x: r.x, y: r.y + r.h * along };
  if (side === "r") return { x: r.x + r.w, y: r.y + r.h * along };
  if (side === "t") return { x: r.x + r.w * along, y: r.y };
  return { x: r.x + r.w * along, y: r.y + r.h };
}

function uniqSorted(values: number[], lo: number, hi: number): number[] {
  const out = [...new Set(values.map((v) => Math.round(v * 2) / 2))].filter((v) => v >= lo && v <= hi);
  return out.sort((a, b) => a - b);
}

class Heap {
  private items: [number, number][] = [];
  get size() {
    return this.items.length;
  }
  push(prio: number, value: number) {
    const a = this.items;
    a.push([prio, value]);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][0] <= a[i][0]) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop(): number {
    const a = this.items;
    const top = a[0][1];
    const last = a.pop()!;
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

export type RouterOptions = {
  /** clearance kept around obstacles */
  clear?: number;
  /** add grid lines through obstacle centres (needed for card side-centre ports) */
  centres?: boolean;
  /** >1 trades optimality for speed on big grids */
  greed?: number;
};

function lowerBound(values: number[], v: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (values[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Orthogonal router: lines run on a sparse grid made of the gaps around obstacles, so they never cross one;
 * A* with a bend penalty keeps them short and simple. Used per frame (cards as obstacles) and for the
 * whole canvas (frames as obstacles).
 */
export class FrameRouter {
  private xs: number[];
  private ys: number[];
  private hOk: Uint8Array;
  private vOk: Uint8Array;
  private clear: number;
  private greed: number;
  private dist: Float64Array;
  private prev: Int32Array;
  private stamp: Int32Array;
  private round = 0;

  constructor(bounds: Rect, obstacles: Rect[], extraXs: number[] = [], extraYs: number[] = [], opts: RouterOptions = {}) {
    const c = (this.clear = opts.clear ?? CLEAR);
    this.greed = opts.greed ?? 1;
    const centres = opts.centres ?? true;
    const xsRaw = [bounds.x, bounds.x + bounds.w, ...extraXs];
    const ysRaw = [bounds.y, bounds.y + bounds.h, ...extraYs];
    for (const o of obstacles) {
      xsRaw.push(o.x - c, o.x + o.w + c);
      ysRaw.push(o.y - c, o.y + o.h + c);
      if (centres) {
        xsRaw.push(o.x + o.w / 2);
        ysRaw.push(o.y + o.h / 2);
      }
    }
    const xs = (this.xs = uniqSorted(xsRaw, bounds.x, bounds.x + bounds.w));
    const ys = (this.ys = uniqSorted(ysRaw, bounds.y, bounds.y + bounds.h));
    const nx = xs.length;
    const ny = ys.length;
    this.hOk = new Uint8Array(nx * ny).fill(1);
    this.vOk = new Uint8Array(nx * ny).fill(1);
    for (let j = 0; j < ny; j++) this.hOk[j * nx + nx - 1] = 0;
    for (let i = 0; i < nx; i++) this.vOk[(ny - 1) * nx + i] = 0;
    // rasterise each (inflated) obstacle onto the grid: block every segment that enters its interior
    for (const o of obstacles) {
      const left = o.x - c + 0.5;
      const right = o.x + o.w + c - 0.5;
      const top = o.y - c + 0.5;
      const bottom = o.y + o.h + c - 0.5;
      const i0 = lowerBound(xs, left);
      const i1 = lowerBound(xs, right) - 1; // xs strictly inside: i0..i1
      const j0 = lowerBound(ys, top);
      const j1 = lowerBound(ys, bottom) - 1;
      // horizontal segments on rows inside the obstacle that overlap it
      for (let j = j0; j <= j1; j++) {
        for (let i = Math.max(0, i0 - 1); i <= i1 && i < nx - 1; i++) this.hOk[j * nx + i] = 0;
      }
      // vertical segments on columns inside the obstacle that overlap it
      for (let i = i0; i <= i1; i++) {
        for (let j = Math.max(0, j0 - 1); j <= j1 && j < ny - 1; j++) this.vOk[j * nx + i] = 0;
      }
    }
    const total = nx * ny * 4;
    this.dist = new Float64Array(total);
    this.prev = new Int32Array(total);
    this.stamp = new Int32Array(total);
  }

  private index(values: number[], v: number): number {
    const r = Math.round(v * 2) / 2;
    const i = lowerBound(values, r);
    return i < values.length && values[i] === r ? i : -1;
  }

  /** Grid coordinate nearest to v within [lo, hi] on one axis (for ports that were not known up front). */
  snap(axis: "x" | "y", v: number, lo: number, hi: number): number | null {
    const values = axis === "x" ? this.xs : this.ys;
    let best: number | null = null;
    for (let i = lowerBound(values, lo); i < values.length && values[i] <= hi; i++) {
      if (best === null || Math.abs(values[i] - v) < Math.abs(best - v)) best = values[i];
    }
    return best;
  }

  /** Route from a point on one obstacle side to a point on another; endpoints must lie on grid lines once stepped out. */
  route(a: Pt, aSide: Side, b: Pt, bSide: Side): Pt[] {
    const c = this.clear;
    const na = normal(aSide);
    const nb = normal(bSide);
    const sa = { x: a.x + na.x * c, y: a.y + na.y * c };
    const sb = { x: b.x + nb.x * c, y: b.y + nb.y * c };
    const fallback = [a, sa, { x: sb.x, y: sa.y }, sb, b];
    const xs = this.xs;
    const ys = this.ys;
    const nx = xs.length;
    const ia = this.index(xs, sa.x);
    const ja = this.index(ys, sa.y);
    const ib = this.index(xs, sb.x);
    const jb = this.index(ys, sb.y);
    if (ia < 0 || ja < 0 || ib < 0 || jb < 0) return fallback;
    const start = ja * nx + ia;
    const goal = jb * nx + ib;
    if (start === goal) return [a, sa, b];
    const startDir = SIDE_DIR[aSide];
    const goalDir = SIDE_DIR[bSide] ^ 1; // arriving towards the obstacle
    const round = ++this.round;
    const { dist, prev, stamp } = this;
    const get = (s: number) => (stamp[s] === round ? dist[s] : Infinity);
    const set = (s: number, v: number, p: number) => {
      stamp[s] = round;
      dist[s] = v;
      prev[s] = p;
    };
    const greed = this.greed;
    const heap = new Heap();
    const h = (k: number) => (Math.abs(xs[k % nx] - sb.x) + Math.abs(ys[(k / nx) | 0] - sb.y)) * greed;
    set(start * 4 + startDir, 0, -1);
    heap.push(h(start), start * 4 + startDir);
    let found = -1;
    let foundCost = Infinity;
    let expansions = 0;
    while (heap.size) {
      if (++expansions > MAX_EXPANSIONS) break;
      const s = heap.pop();
      const k = s >> 2;
      const d = s & 3;
      const cost = get(s);
      if (cost >= foundCost) break;
      if (k === goal) {
        const final = cost + (d === goalDir ? 0 : BEND_COST);
        if (final < foundCost) {
          foundCost = final;
          found = s;
        }
        continue;
      }
      const i = k % nx;
      const j = (k - i) / nx;
      for (let nd = 0; nd < 4; nd++) {
        if (nd === (d ^ 1)) continue; // no U-turns
        let nk = -1;
        let len = 0;
        if (nd === 0) {
          if (!this.hOk[k]) continue;
          nk = k + 1;
          len = xs[i + 1] - xs[i];
        } else if (nd === 1) {
          if (i === 0 || !this.hOk[k - 1]) continue;
          nk = k - 1;
          len = xs[i] - xs[i - 1];
        } else if (nd === 2) {
          if (!this.vOk[k]) continue;
          nk = k + nx;
          len = ys[j + 1] - ys[j];
        } else {
          if (j === 0 || !this.vOk[k - nx]) continue;
          nk = k - nx;
          len = ys[j] - ys[j - 1];
        }
        const ns = nk * 4 + nd;
        const nc = cost + len + (nd === d ? 0 : BEND_COST);
        if (nc < get(ns)) {
          set(ns, nc, s);
          heap.push(nc + h(nk), ns);
        }
      }
    }
    if (found < 0) return fallback;
    const pts: Pt[] = [b];
    for (let s = found; s >= 0; s = prev[s]) {
      const k = s >> 2;
      pts.push({ x: xs[k % nx], y: ys[(k / nx) | 0] });
    }
    pts.push(a);
    return simplify(pts.reverse());
  }
}

/** Drops points that sit in the middle of a straight run. */
export function simplify(pts: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) {
    const n = out.length;
    if (n && out[n - 1].x === p.x && out[n - 1].y === p.y) continue;
    if (n >= 2) {
      const a = out[n - 2];
      const b = out[n - 1];
      if ((a.x === b.x && b.x === p.x) || (a.y === b.y && b.y === p.y)) {
        out[n - 1] = p;
        continue;
      }
    }
    out.push(p);
  }
  return out;
}

/** Shifts the inner segments of a route sideways so parallel lines in one gap do not sit on top of each other. */
export function nudge(pts: Pt[], offset: number): Pt[] {
  if (pts.length < 4 || !offset) return pts;
  const out = pts.map((p) => ({ ...p }));
  for (let i = 1; i < out.length - 2; i++) {
    const a = out[i];
    const b = out[i + 1];
    if (a.x === b.x) {
      a.x += offset;
      b.x += offset;
    }
  }
  for (let i = 1; i < out.length - 2; i++) {
    const a = out[i];
    const b = out[i + 1];
    if (a.y === b.y) {
      a.y += offset;
      b.y += offset;
    }
  }
  return out;
}

/** SVG path through orthogonal points with rounded corners. */
export function roundedPath(pts: Pt[], radius = 8): string {
  if (pts.length < 2) return "";
  let d = `M${pts[0].x},${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i - 1];
    const c = pts[i];
    const n = pts[i + 1];
    const r = Math.min(radius, Math.hypot(c.x - p.x, c.y - p.y) / 2, Math.hypot(n.x - c.x, n.y - c.y) / 2);
    const ax = c.x - Math.sign(c.x - p.x) * r;
    const ay = c.y - Math.sign(c.y - p.y) * r;
    const bx = c.x + Math.sign(n.x - c.x) * r;
    const by = c.y + Math.sign(n.y - c.y) * r;
    d += ` L${ax},${ay} Q${c.x},${c.y} ${bx},${by}`;
  }
  const last = pts[pts.length - 1];
  return `${d} L${last.x},${last.y}`;
}

/** Smooth curve between two frame-edge ports that leaves and enters along each side's normal. */
export function trunkPath(a: Pt, aSide: Side, b: Pt, bSide: Side): string {
  // right angles, like every routed line: out from a, across, then in to b (a stand-in until the bundle is routed)
  const na = normal(aSide);
  const nb = normal(bSide);
  const ax = a.x + na.x * 24;
  const bx = b.x + nb.x * 24;
  const pts: Pt[] =
    ax <= bx
      ? [a, { x: (ax + bx) / 2, y: a.y }, { x: (ax + bx) / 2, y: b.y }, b]
      : [a, { x: ax, y: a.y }, { x: ax, y: (a.y + b.y) / 2 }, { x: bx, y: (a.y + b.y) / 2 }, { x: bx, y: b.y }, b];
  return roundedPath(pts, 14);
}

/** Small deterministic offset in [-2, 2] * step, from a string. */
export function laneOffset(key: string, step = 2.5): number {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0;
  return ((((h % 5) + 5) % 5) - 2) * step;
}
