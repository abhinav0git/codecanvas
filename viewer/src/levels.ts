import type { FolderTree } from "./foldermap";
import type { GEdge, Rect, XY } from "./types";

/** Below this zoom, file-to-file bundles merge into folder-to-folder bundles. */
export const FOLDER_ZOOM = 0.05;

/** Folder ids are prefixed so they never clash with module ids. */
export const DIR = "dir:";

/**
 * The chain from a file or folder up to the repo root: [it, its folder, ..., ""]. Folders carry the DIR prefix;
 * `start` is a module id or a DIR-prefixed folder id.
 */
export function chain(start: string, tree: FolderTree): string[] {
  const out = [start];
  let d = start.startsWith(DIR) ? tree.parent.get(start.slice(DIR.length)) : tree.folderOf.get(start);
  while (d !== undefined) {
    out.push(DIR + d);
    if (d === "") break;
    d = tree.parent.get(d);
  }
  return out;
}

/**
 * Groups the rest of the repo around one file or folder: nearby things stay separate, distant ones merge. A file is
 * grouped under the child of its lowest common folder with `anchor`, so for app/payments a file in app/services
 * counts as app/services and a file in cron_scripts as cron_scripts. Returns undefined for files inside `anchor`.
 */
export function groupAround(anchor: string, tree: FolderTree): (module: string) => string | undefined {
  const above = new Set(chain(anchor, tree));
  const memo = new Map<string, string | undefined>();
  return (m) => {
    if (memo.has(m)) return memo.get(m);
    const c = chain(m, tree);
    const i = c.findIndex((x) => above.has(x));
    const g = i <= 0 || c[i] === anchor ? undefined : c[i - 1];
    memo.set(m, g);
    return g;
  };
}

export type LevelBundle = { from: string; to: string; edges: GEdge[] };

/**
 * One bundle per pair of siblings: an edge between two files is drawn between the two children of their lowest common
 * folder that contain them, so far out the map shows how folders (and loose files) depend on each other.
 */
export function folderBundles(edges: GEdge[], frameOf: Map<string, string>, tree: FolderTree): LevelBundle[] {
  const chains = new Map<string, string[]>();
  const chainOf = (m: string) => chains.get(m) ?? chains.set(m, chain(m, tree)).get(m)!;
  const out = new Map<string, LevelBundle>();
  for (const e of edges) {
    const ma = frameOf.get(e.source);
    const mb = frameOf.get(e.target);
    if (!ma || !mb || ma === mb) continue;
    const ca = chainOf(ma);
    const cb = chainOf(mb);
    const inB = new Set(cb);
    const i = ca.findIndex((x) => inB.has(x));
    if (i <= 0) continue;
    const j = cb.indexOf(ca[i]);
    const from = ca[i - 1];
    const to = cb[j - 1];
    if (!from || !to || from === to) continue;
    const key = `${from}\u0000${to}`;
    (out.get(key) ?? out.set(key, { from, to, edges: [] }).get(key)!).edges.push(e);
  }
  return [...out.values()];
}

export type Dep = { id: string; count: number };

/** Every file inside a folder box, at any depth. */
export function filesUnder(path: string, tree: FolderTree): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    out.push(...(tree.files.get(d) ?? []));
    for (const k of tree.folders.get(d) ?? []) walk(k);
  };
  walk(path);
  return out;
}

/**
 * What a file or folder depends on and what depends on it, with the other ends grouped by `groupOf` (undefined means
 * "inside"): the same question as for a function, asked one level up.
 */
export function groupDeps(
  edges: GEdge[],
  frameOf: Map<string, string>,
  groupOf: (module: string) => string | undefined,
): { uses: Dep[]; usedBy: Dep[] } {
  const uses = new Map<string, number>();
  const usedBy = new Map<string, number>();
  for (const e of edges) {
    if (e.kind === "imports" || e.resolution === "missing") continue;
    const ma = frameOf.get(e.source);
    const mb = frameOf.get(e.target);
    if (!ma || !mb || ma === mb) continue;
    const ga = groupOf(ma);
    const gb = groupOf(mb);
    if ((ga === undefined) === (gb === undefined)) continue;
    if (ga === undefined) uses.set(gb!, (uses.get(gb!) ?? 0) + 1);
    else usedBy.set(ga, (usedBy.get(ga) ?? 0) + 1);
  }
  const sorted = (m: Map<string, number>) => [...m].map(([id, count]) => ({ id, count })).sort((x, y) => y.count - x.count || x.id.localeCompare(y.id));
  return { uses: sorted(uses), usedBy: sorted(usedBy) };
}

/**
 * Right-angle path between the middles of two boxes, one step through the halfway line. Packed folder boxes touch, so
 * side-to-side links would be stubs; centre to centre the link crosses the (dimmed) code and reads as a road between
 * the two places. `lane` (screen pixels) shifts parallel links apart; `u` is canvas units per screen pixel.
 */
export function levelPath(a: Rect, b: Rect, lane: number, u: number): string {
  const off = lane * u;
  const ax = a.x + a.w / 2;
  const ay = a.y + a.h / 2;
  const bx = b.x + b.w / 2;
  const by = b.y + b.h / 2;
  const pts: XY[] =
    Math.abs(bx - ax) >= Math.abs(by - ay)
      ? [{ x: ax, y: ay + off }, { x: (ax + bx) / 2 + off, y: ay + off }, { x: (ax + bx) / 2 + off, y: by + off }, { x: bx, y: by + off }]
      : [{ x: ax + off, y: ay }, { x: ax + off, y: (ay + by) / 2 + off }, { x: bx + off, y: (ay + by) / 2 + off }, { x: bx + off, y: by }];
  return rounded(pts, 12 * u);
}

/** A polyline with rounded corners. */
function rounded(pts: XY[], r: number): string {
  let d = `M${pts[0].x},${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i - 1];
    const c = pts[i];
    const n = pts[i + 1];
    const k = Math.min(r, Math.hypot(c.x - p.x, c.y - p.y) / 2, Math.hypot(n.x - c.x, n.y - c.y) / 2);
    const ux = Math.sign(c.x - p.x);
    const uy = Math.sign(c.y - p.y);
    const vx = Math.sign(n.x - c.x);
    const vy = Math.sign(n.y - c.y);
    d += ` L${c.x - ux * k},${c.y - uy * k} Q${c.x},${c.y} ${c.x + vx * k},${c.y + vy * k}`;
  }
  const last = pts[pts.length - 1];
  return `${d} L${last.x},${last.y}`;
}
