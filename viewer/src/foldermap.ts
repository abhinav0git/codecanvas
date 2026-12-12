import type { GEdge, GNode, Rect, XY } from "./types";

/**
 * Folder map: the repo laid out like its file tree, so a file is always found inside its folder.
 *
 * - every folder is a labelled box holding its files and subfolders
 * - inside a folder, things that call come before (left/top of) the things they call, so following a call
 *   usually means moving right or down to a neighbour
 * - boxes are packed tightly (skyline packing) into a block about the shape of a screen
 */

type Size = { w: number; h: number };
type Item = { id: string; w: number; h: number; folder?: string };

/** Gap between files and boxes inside a folder: room for routed lines to pass. */
const GAP = 72;
/** Padding inside a folder box. */
export const FOLDER_PAD = 40;
/** Folder label strip at the top of a folder box. */
export const FOLDER_HEAD = 72;
/** Shape the packed blocks aim for (width / height); a little wider than tall, like a screen. */
const ASPECT = 1.6;

const AFFINITY: Record<string, number> = { calls: 1, instantiates: 1, inherits: 1, references: 0.3, decorated_by: 0.3, imports: 0.2 };

export function dirOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

/** Folder tree with single-child chains merged ("app" holding only "app/api" becomes one box "app/api"). */
export type FolderTree = {
  /** folder id ("" for the repo root) -> child folder ids */
  folders: Map<string, string[]>;
  /** folder id -> file module ids directly inside */
  files: Map<string, string[]>;
  /** module id -> the folder box it is drawn in */
  folderOf: Map<string, string>;
  /** folder id -> parent folder id */
  parent: Map<string, string>;
};

export function folderTree(modules: string[], pathOf: Map<string, string>): FolderTree {
  // raw tree from every path prefix
  const rawFiles = new Map<string, string[]>();
  const rawKids = new Map<string, Set<string>>();
  const ensure = (d: string) => {
    if (!rawKids.has(d)) rawKids.set(d, new Set());
    if (!rawFiles.has(d)) rawFiles.set(d, []);
  };
  ensure("");
  for (const m of modules) {
    const dir = dirOf(pathOf.get(m) ?? m);
    ensure(dir);
    rawFiles.get(dir)!.push(m);
    let d = dir;
    while (d) {
      const up = dirOf(d);
      ensure(up);
      rawKids.get(up)!.add(d);
      d = up;
    }
  }
  // merge chains: a folder with no files and exactly one subfolder is replaced by that subfolder
  const folders = new Map<string, string[]>();
  const files = new Map<string, string[]>();
  const parent = new Map<string, string>();
  const folderOf = new Map<string, string>();
  const collapse = (d: string): string => {
    let cur = d;
    while (cur !== "" && rawFiles.get(cur)!.length === 0 && rawKids.get(cur)!.size === 1) cur = [...rawKids.get(cur)!][0];
    return cur;
  };
  const walk = (d: string) => {
    const kids = [...rawKids.get(d)!].map(collapse).sort();
    folders.set(d, kids);
    files.set(d, rawFiles.get(d)!.slice());
    for (const m of rawFiles.get(d)!) folderOf.set(m, d);
    for (const k of kids) {
      parent.set(k, d);
      walk(k);
    }
  };
  walk(collapse(""));
  if (collapse("") !== "") {
    // the whole repo sits in one folder: keep a root that holds it
    folders.set("", [collapse("")]);
    files.set("", []);
    parent.set(collapse(""), "");
  }
  return { folders, files, folderOf, parent };
}

/** Longest-path ranks along the dominant direction of each link (cycles broken by fewest incoming links). */
function ranks(ids: string[], w: Map<string, Map<string, number>>): Map<string, number> {
  const set = new Set(ids);
  const succ = new Map(ids.map((id) => [id, [] as string[]]));
  const indeg = new Map(ids.map((id) => [id, 0]));
  for (const a of ids)
    for (const [b, v] of w.get(a) ?? []) {
      if (!set.has(b) || a === b) continue;
      const back = w.get(b)?.get(a) ?? 0;
      if (v > back || (v === back && a < b)) {
        succ.get(a)!.push(b);
        indeg.set(b, indeg.get(b)! + 1);
      }
    }
  const rank = new Map(ids.map((id) => [id, 0]));
  const done = new Set<string>();
  while (done.size < ids.length) {
    let pick = ids.filter((id) => !done.has(id) && indeg.get(id) === 0);
    if (!pick.length) {
      const rest = ids.filter((id) => !done.has(id));
      const min = Math.min(...rest.map((id) => indeg.get(id)!));
      pick = [rest.find((id) => indeg.get(id) === min)!];
    }
    for (const id of pick) {
      done.add(id);
      for (const b of succ.get(id)!) {
        if (done.has(b)) continue;
        rank.set(b, Math.max(rank.get(b)!, rank.get(id)! + 1));
        indeg.set(b, indeg.get(b)! - 1);
      }
    }
  }
  return rank;
}

/**
 * Skyline (bottom-left) packing at a fixed width, in the given order: each box goes where it sits highest,
 * leftmost on ties. Keeps the order readable (left to right, top to bottom) while filling gaps under short boxes.
 */
function skyline(items: Item[], width: number): { pos: Map<string, XY>; w: number; h: number } {
  // skyline as sorted segments [x, y, w]
  let sky: [number, number, number][] = [[0, 0, width]];
  const pos = new Map<string, XY>();
  let usedW = 0;
  let usedH = 0;
  for (const it of items) {
    const w = it.w + GAP;
    let best: { x: number; y: number } | null = null;
    for (let i = 0; i < sky.length; i++) {
      const x = sky[i][0];
      if (x + it.w > width && x > 0) break;
      // highest skyline under [x, x + w)
      let y = 0;
      let reach = 0;
      for (let j = i; j < sky.length && reach < w; j++) {
        y = Math.max(y, sky[j][1]);
        reach = sky[j][0] + sky[j][2] - x;
      }
      if (!best || y < best.y - 1) best = { x, y };
    }
    const { x, y } = best ?? { x: 0, y: usedH };
    pos.set(it.id, { x, y });
    usedW = Math.max(usedW, x + it.w);
    usedH = Math.max(usedH, y + it.h);
    // raise the skyline over [x, x + w)
    const top = y + it.h + GAP;
    const next: [number, number, number][] = [];
    for (const [sx, sy, sw] of sky) {
      const ex = sx + sw;
      if (ex <= x || sx >= x + w) next.push([sx, sy, sw]);
      else {
        if (sx < x) next.push([sx, sy, x - sx]);
        if (ex > x + w) next.push([x + w, sy, ex - x - w]);
      }
    }
    next.push([x, top, w]);
    next.sort((a, b) => a[0] - b[0]);
    // merge neighbours at the same height
    sky = [];
    for (const s of next) {
      const last = sky[sky.length - 1];
      if (last && last[1] === s[1] && last[0] + last[2] === s[0]) last[2] += s[2];
      else sky.push([...s]);
    }
  }
  return { pos, w: usedW, h: usedH };
}

/** Packs items at a few widths and keeps the most compact block near the target shape. */
function pack(items: Item[], aspect: number, shapeWeight: number): { pos: Map<string, XY>; w: number; h: number } {
  if (!items.length) return { pos: new Map(), w: 0, h: 0 };
  const area = items.reduce((s, it) => s + (it.w + GAP) * (it.h + GAP), 0);
  const widest = Math.max(...items.map((it) => it.w));
  let best: ReturnType<typeof skyline> | null = null;
  let bestScore = Infinity;
  for (let f = 0.55; f <= 2.2; f *= 1.08) {
    const width = Math.max(widest, Math.sqrt(area * aspect) * f);
    const r = skyline(items, width);
    // compact first, then close to the wanted shape
    const shape = Math.abs(Math.log(r.w / Math.max(1, r.h) / aspect));
    const score = r.w * r.h * (1 + shapeWeight * shape);
    if (score < bestScore) {
      bestScore = score;
      best = r;
    }
  }
  return best!;
}

export type FolderMap = {
  /** top-left of every file frame */
  frames: Map<string, XY>;
  tree: FolderTree;
};

/** Lays out every file frame inside nested folder boxes. */
export function folderMap(sizes: Map<string, Size>, pathOf: Map<string, string>, nodes: GNode[], edges: GEdge[]): FolderMap {
  const modules = [...sizes.keys()];
  const tree = folderTree(modules, pathOf);
  const moduleOf = new Map(nodes.filter((n) => n.kind !== "missing").map((n) => [n.id, n.module]));

  // file -> file affinity, lifted to whichever siblings contain each end
  const fileW = new Map<string, Map<string, number>>();
  for (const e of edges) {
    const a = moduleOf.get(e.source);
    const b = moduleOf.get(e.target);
    if (!a || !b || a === b || !sizes.has(a) || !sizes.has(b)) continue;
    const m = fileW.get(a) ?? fileW.set(a, new Map()).get(a)!;
    m.set(b, (m.get(b) ?? 0) + (AFFINITY[e.kind] ?? 0.3));
  }
  /** the child of `folder` (a file or a subfolder) that contains module m, or null */
  const childOf = (m: string, folder: string): string | null => {
    let f = tree.folderOf.get(m);
    if (f === folder) return m;
    while (f !== undefined && f !== "") {
      const up = tree.parent.get(f);
      if (up === folder) return `dir:${f}`;
      f = up;
    }
    return null;
  };

  const rel = new Map<string, XY>(); // item id -> position inside its parent folder's content box
  const boxSize = new Map<string, Size>(); // "dir:x" -> size of the folder box
  const layFolder = (dir: string, aspect: number): Size => {
    const items: Item[] = [];
    for (const sub of tree.folders.get(dir) ?? []) {
      const s = layFolder(sub, ASPECT);
      items.push({ id: `dir:${sub}`, ...s, folder: sub });
    }
    for (const m of tree.files.get(dir) ?? []) items.push({ id: m, ...sizes.get(m)! });
    // order: callers first; within a level bigger boxes first, then by name
    const ids = items.map((it) => it.id);
    const local = new Map<string, Map<string, number>>();
    for (const [a, m] of fileW) {
      const ca = childOf(a, dir);
      if (!ca) continue;
      for (const [b, v] of m) {
        const cb = childOf(b, dir);
        if (!cb || cb === ca) continue;
        const row = local.get(ca) ?? local.set(ca, new Map()).get(ca)!;
        row.set(cb, (row.get(cb) ?? 0) + v);
      }
    }
    const rank = ranks(ids, local);
    const label = (id: string) => (id.startsWith("dir:") ? id.slice(4) : pathOf.get(id) ?? id);
    // much smaller boxes go after the big ones so they fill gaps instead of pushing a big box down
    const largest = Math.max(...items.map((it) => it.w * it.h));
    const small = (it: Item) => (it.w * it.h * 10 < largest ? 1 : 0);
    const big = (it: Item) => Math.round(Math.log2(it.w * it.h));
    items.sort(
      (a, b) =>
        small(a) - small(b) || rank.get(a.id)! - rank.get(b.id)! || big(b) - big(a) || label(a.id).localeCompare(label(b.id)),
    );
    // the repo as a whole should fit a screen; folders inside may take whatever shape packs tightest
    const packed = pack(items, aspect, dir === "" ? 0.8 : 0.25);
    for (const [id, p] of packed.pos) rel.set(id, p);
    const size = dir === "" ? { w: packed.w, h: packed.h } : { w: packed.w + 2 * FOLDER_PAD, h: packed.h + FOLDER_HEAD + FOLDER_PAD };
    boxSize.set(`dir:${dir}`, size);
    return size;
  };
  layFolder("", ASPECT);

  // absolute positions, top-down
  const frames = new Map<string, XY>();
  const place = (dir: string, ox: number, oy: number) => {
    const cx = dir === "" ? ox : ox + FOLDER_PAD;
    const cy = dir === "" ? oy : oy + FOLDER_HEAD;
    for (const sub of tree.folders.get(dir) ?? []) {
      const p = rel.get(`dir:${sub}`)!;
      place(sub, cx + p.x, cy + p.y);
    }
    for (const m of tree.files.get(dir) ?? []) {
      const p = rel.get(m)!;
      frames.set(m, { x: cx + p.x, y: cy + p.y });
    }
  };
  place("", 0, 0);
  return { frames, tree };
}

/**
 * Folder boxes around wherever the files are now (they follow dragged files), innermost last so they draw on top.
 * The root is not drawn.
 */
export function folderRects(tree: FolderTree, rects: Map<string, Rect>): { id: string; rect: Rect; depth: number }[] {
  const out: { id: string; rect: Rect; depth: number }[] = [];
  const walk = (dir: string, depth: number): Rect | null => {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    const add = (r: Rect) => {
      x0 = Math.min(x0, r.x);
      y0 = Math.min(y0, r.y);
      x1 = Math.max(x1, r.x + r.w);
      y1 = Math.max(y1, r.y + r.h);
    };
    const mine = out.length;
    for (const sub of tree.folders.get(dir) ?? []) {
      const r = walk(sub, depth + 1);
      if (r) add(r);
    }
    for (const m of tree.files.get(dir) ?? []) {
      const r = rects.get(m);
      if (r) add(r);
    }
    if (!Number.isFinite(x0)) return null;
    if (dir === "") return null;
    const rect = { x: x0 - FOLDER_PAD, y: y0 - FOLDER_HEAD, w: x1 - x0 + 2 * FOLDER_PAD, h: y1 - y0 + FOLDER_HEAD + FOLDER_PAD };
    out.splice(mine, 0, { id: dir, rect, depth });
    return rect;
  };
  walk("", 0);
  return out;
}
