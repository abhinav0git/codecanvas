import type { GEdge, GNode, XY } from "./types";

/** Edge kinds that say how strongly two files belong together, and how much each one counts. */
const AFFINITY: Record<string, number> = {
  calls: 1,
  instantiates: 1,
  inherits: 1,
  references: 0.25,
  decorated_by: 0.25,
  imports: 0.5,
};

const HUB_QUANTILE = 0.97;
const HUB_MIN_INCOMING = 12;

/** Targets with an unusually high number of incoming connections (shared helpers, db getters, collection names). */
export function computeHubs(nodes: GNode[], edges: GEdge[]): Map<string, number> {
  const incoming = new Map<string, number>();
  for (const e of edges) {
    if (e.kind === "imports" || e.resolution === "missing") continue;
    incoming.set(e.target, (incoming.get(e.target) ?? 0) + 1);
  }
  const values = [...incoming.values()].sort((a, b) => a - b);
  if (!values.length) return new Map();
  const q = values[Math.min(values.length - 1, Math.floor(values.length * HUB_QUANTILE))];
  const threshold = Math.max(HUB_MIN_INCOMING, q);
  const kinds = new Map(nodes.map((n) => [n.id, n.kind]));
  const hubs = new Map<string, number>();
  for (const [id, count] of incoming) {
    const kind = kinds.get(id);
    if (count >= threshold && kind && kind !== "module" && kind !== "class") hubs.set(id, count);
  }
  return hubs;
}

/** Weighted, directed file-to-file affinity (hub targets excluded so they do not glue everything together). */
export function fileAffinity(nodes: GNode[], edges: GEdge[], hubs: Map<string, number>): Map<string, Map<string, number>> {
  const fileOf = new Map(nodes.filter((n) => n.kind !== "missing").map((n) => [n.id, n.module]));
  const out = new Map<string, Map<string, number>>();
  for (const e of edges) {
    if (hubs.has(e.target)) continue;
    const a = fileOf.get(e.source);
    const b = fileOf.get(e.target);
    if (!a || !b || a === b) continue;
    const w = AFFINITY[e.kind] ?? 0.25;
    if (!out.has(a)) out.set(a, new Map());
    out.get(a)!.set(b, (out.get(a)!.get(b) ?? 0) + w);
  }
  return out;
}

/** Undirected copy of a directed weight map, restricted to the given ids. */
function undirected(directed: Map<string, Map<string, number>>, ids: Set<string>): Map<string, Map<string, number>> {
  const g = new Map<string, Map<string, number>>();
  for (const id of ids) g.set(id, new Map());
  for (const [a, m] of directed) {
    if (!ids.has(a)) continue;
    for (const [b, w] of m) {
      if (!ids.has(b)) continue;
      g.get(a)!.set(b, (g.get(a)!.get(b) ?? 0) + w);
      g.get(b)!.set(a, (g.get(b)!.get(a) ?? 0) + w);
    }
  }
  return g;
}

/** Louvain community detection; deterministic because nodes are visited in sorted order. */
export function louvain(graph: Map<string, Map<string, number>>): Map<string, number> {
  let ids = [...graph.keys()].sort();
  let adj = graph;
  // member[i] = original ids folded into aggregated node i
  let members = new Map(ids.map((id) => [id, [id]]));
  for (let level = 0; level < 10; level++) {
    const degree = new Map<string, number>();
    let total = 0;
    for (const id of ids) {
      let d = 0;
      for (const w of adj.get(id)!.values()) d += w;
      degree.set(id, d);
      total += d;
    }
    if (total === 0) break;
    const m2 = total; // sum of degrees = 2m
    const comm = new Map(ids.map((id) => [id, id]));
    const tot = new Map(ids.map((id) => [id, degree.get(id)!]));
    let moved = true;
    let anyMove = false;
    for (let pass = 0; moved && pass < 20; pass++) {
      moved = false;
      for (const id of ids) {
        const ki = degree.get(id)!;
        const own = comm.get(id)!;
        const links = new Map<string, number>();
        for (const [nb, w] of adj.get(id)!) {
          if (nb === id) continue;
          const c = comm.get(nb)!;
          links.set(c, (links.get(c) ?? 0) + w);
        }
        tot.set(own, tot.get(own)! - ki);
        let best = own;
        let bestGain = (links.get(own) ?? 0) - (tot.get(own)! * ki) / m2;
        for (const [c, kin] of [...links].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
          const gain = kin - (tot.get(c)! * ki) / m2;
          if (gain > bestGain + 1e-9) {
            bestGain = gain;
            best = c;
          }
        }
        tot.set(best, tot.get(best)! + ki);
        if (best !== own) {
          comm.set(id, best);
          moved = true;
          anyMove = true;
        }
      }
    }
    if (!anyMove) break;
    // aggregate communities into single nodes
    const nextMembers = new Map<string, string[]>();
    for (const id of ids) {
      const c = comm.get(id)!;
      if (!nextMembers.has(c)) nextMembers.set(c, []);
      nextMembers.get(c)!.push(...members.get(id)!);
    }
    const nextAdj = new Map<string, Map<string, number>>();
    for (const c of nextMembers.keys()) nextAdj.set(c, new Map());
    for (const id of ids) {
      const a = comm.get(id)!;
      for (const [nb, w] of adj.get(id)!) {
        const b = comm.get(nb)!;
        if (a === b) continue;
        nextAdj.get(a)!.set(b, (nextAdj.get(a)!.get(b) ?? 0) + w);
      }
    }
    ids = [...nextMembers.keys()].sort();
    adj = nextAdj;
    members = nextMembers;
  }
  const out = new Map<string, number>();
  ids.forEach((id, i) => members.get(id)!.forEach((m) => out.set(m, i)));
  return out;
}

/** Longest-path layers along the dominant direction of each link; cycles broken by fewest incoming links. */
function layers(ids: string[], directed: Map<string, Map<string, number>>): Map<string, number> {
  const set = new Set(ids);
  const succ = new Map(ids.map((id) => [id, [] as string[]]));
  const indeg = new Map(ids.map((id) => [id, 0]));
  for (const a of ids) {
    for (const [b, w] of directed.get(a) ?? []) {
      if (!set.has(b) || a === b) continue;
      const back = directed.get(b)?.get(a) ?? 0;
      if (w > back || (w === back && a < b)) {
        succ.get(a)!.push(b);
        indeg.set(b, indeg.get(b)! + 1);
      }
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

type Size = { w: number; h: number };
type Block = { w: number; h: number; rel: Map<string, XY> };

const FRAME_GAP_X = 140;
const FRAME_GAP_Y = 48;
const ISLAND_GAP = 280;
const MAX_COLUMN_H = 2600;

/** Lays out one group of files in caller -> callee columns, ordering each column by its neighbours. */
function islandBlock(ids: string[], sizes: Map<string, Size>, directed: Map<string, Map<string, number>>): Block {
  const rank = layers(ids, directed);
  const columns = new Map<number, string[]>();
  for (const id of ids) {
    const r = rank.get(id)!;
    if (!columns.has(r)) columns.set(r, []);
    columns.get(r)!.push(id);
  }
  const order = [...columns.keys()].sort((a, b) => a - b);
  const slot = new Map<string, number>();
  const neighbours = (id: string) => {
    const out: [string, number][] = [];
    for (const [b, w] of directed.get(id) ?? []) out.push([b, w]);
    for (const [a, m] of directed) if (m.has(id)) out.push([a, m.get(id)!]);
    return out;
  };
  // first build each column (frames stacked, ordered by neighbours), then wrap columns into bands
  const built: { ids: string[]; w: number; h: number; offsets: number[] }[] = [];
  for (const r of order) {
    const col = columns.get(r)!;
    // barycenter of already-placed neighbours keeps connected frames level with each other
    const bary = (id: string) => {
      let s = 0;
      let wsum = 0;
      for (const [nb, w] of neighbours(id)) {
        const p = slot.get(nb);
        if (p === undefined) continue;
        s += p * w;
        wsum += w;
      }
      return wsum ? s / wsum : Number.POSITIVE_INFINITY;
    };
    col.sort((a, b) => bary(a) - bary(b) || a.localeCompare(b));
    // long columns split into several narrower ones
    let cur: { ids: string[]; w: number; h: number; offsets: number[] } = { ids: [], w: 0, h: 0, offsets: [] };
    for (const id of col) {
      const s = sizes.get(id)!;
      if (cur.ids.length && cur.h + s.h > MAX_COLUMN_H) {
        built.push(cur);
        cur = { ids: [], w: 0, h: 0, offsets: [] };
      }
      cur.offsets.push(cur.h);
      cur.ids.push(id);
      slot.set(id, cur.h + s.h / 2);
      cur.h += s.h + FRAME_GAP_Y;
      cur.w = Math.max(cur.w, s.w);
    }
    if (cur.ids.length) built.push(cur);
  }
  const area = built.reduce((acc, c) => acc + (c.w + FRAME_GAP_X) * c.h, 0);
  const widest = built.reduce((acc, c) => Math.max(acc, c.w), 0);
  const bandW = Math.max(widest, Math.sqrt(area) * 1.3);
  const rel = new Map<string, XY>();
  let x = 0;
  let y = 0;
  let bandH = 0;
  let maxW = 0;
  for (const c of built) {
    if (x > 0 && x + c.w > bandW) {
      x = 0;
      y += bandH + FRAME_GAP_X;
      bandH = 0;
    }
    c.ids.forEach((id, i) => rel.set(id, { x, y: y + c.offsets[i] }));
    x += c.w + FRAME_GAP_X;
    bandH = Math.max(bandH, c.h - FRAME_GAP_Y);
    maxW = Math.max(maxW, x - FRAME_GAP_X);
  }
  return { w: maxW, h: y + bandH, rel };
}

/** Packs a list of frames into a roughly square grid block (for unconnected files and the shared lane). */
function gridBlock(ids: string[], sizes: Map<string, Size>, maxW: number): Block {
  const rel = new Map<string, XY>();
  let x = 0;
  let y = 0;
  let rowH = 0;
  let w = 0;
  for (const id of ids) {
    const s = sizes.get(id)!;
    if (x > 0 && x + s.w > maxW) {
      x = 0;
      y += rowH + FRAME_GAP_Y;
      rowH = 0;
    }
    rel.set(id, { x, y });
    x += s.w + FRAME_GAP_Y;
    rowH = Math.max(rowH, s.h);
    w = Math.max(w, x - FRAME_GAP_Y);
  }
  return { w, h: y + rowH, rel };
}

/** Files that much of the repo depends on (contain a hub, or are used by many other files). */
export function sharedFiles(
  modules: string[],
  nodes: GNode[],
  directed: Map<string, Map<string, number>>,
  hubs: Map<string, number>,
): Set<string> {
  const callers = new Map<string, Set<string>>();
  for (const [a, m] of directed) for (const b of m.keys()) (callers.get(b) ?? callers.set(b, new Set()).get(b)!).add(a);
  const minCallers = Math.max(6, Math.ceil(modules.length * 0.08));
  const hubFiles = new Set(nodes.filter((n) => hubs.has(n.id)).map((n) => n.module));
  return new Set(modules.filter((m) => hubFiles.has(m) || (callers.get(m)?.size ?? 0) >= minCallers));
}

/**
 * Arranges file frames by connection: groups of files that mostly talk to each other become islands
 * (callers left, callees right); files everyone uses sit in a shared lane on the right; unconnected files go last.
 */
export function arrangeByConnections(
  sizes: Map<string, Size>,
  nodes: GNode[],
  edges: GEdge[],
  hubs: Map<string, number>,
): Map<string, XY> {
  const modules = [...sizes.keys()].sort();
  const directed = fileAffinity(nodes, edges, hubs);
  const shared = sharedFiles(modules, nodes, directed, hubs);
  const core = modules.filter((m) => !shared.has(m));
  const coreSet = new Set(core);
  const und = undirected(directed, coreSet);
  const connected = core.filter((m) => (und.get(m)?.size ?? 0) > 0);
  const lonely = core.filter((m) => (und.get(m)?.size ?? 0) === 0);
  const comm = louvain(new Map(connected.map((m) => [m, und.get(m)!])));

  const groups = new Map<number, string[]>();
  for (const m of connected) {
    const c = comm.get(m)!;
    if (!groups.has(c)) groups.set(c, []);
    groups.get(c)!.push(m);
  }
  const islands = [...groups.values()].map((ids) => islandBlock(ids, sizes, directed));
  islands.sort((a, b) => b.w * b.h - a.w * a.h);

  // shelf-pack islands into rows
  const area = islands.reduce((s, b) => s + (b.w + ISLAND_GAP) * (b.h + ISLAND_GAP), 0);
  const widest = islands.reduce((s, b) => Math.max(s, b.w), 0);
  const rowW = Math.max(widest, Math.sqrt(area) * 1.5);
  const pos = new Map<string, XY>();
  let x = 0;
  let y = 0;
  let rowH = 0;
  let totalW = 0;
  for (const b of islands) {
    if (x > 0 && x + b.w > rowW) {
      x = 0;
      y += rowH + ISLAND_GAP;
      rowH = 0;
    }
    for (const [id, p] of b.rel) pos.set(id, { x: x + p.x, y: y + p.y });
    x += b.w + ISLAND_GAP;
    rowH = Math.max(rowH, b.h);
    totalW = Math.max(totalW, x - ISLAND_GAP);
  }
  const islandsH = y + rowH;

  // shared lane to the right, as tall as the islands
  if (shared.size) {
    const ids = [...shared].sort();
    // columns no taller than the islands
    let cx = totalW + ISLAND_GAP * 1.5;
    let cy = 0;
    let colW = 0;
    const limit = Math.max(islandsH, 2000);
    for (const id of ids) {
      const s = sizes.get(id)!;
      if (cy > 0 && cy + s.h > limit) {
        cx += colW + FRAME_GAP_X;
        cy = 0;
        colW = 0;
      }
      pos.set(id, { x: cx, y: cy });
      cy += s.h + FRAME_GAP_Y;
      colW = Math.max(colW, s.w);
    }
    totalW = cx + colW;
  }

  // unconnected files below everything
  if (lonely.length) {
    const block = gridBlock(lonely, sizes, Math.max(totalW, 3000));
    const top = islandsH + ISLAND_GAP * 1.5;
    for (const [id, p] of block.rel) pos.set(id, { x: p.x, y: top + p.y });
  }
  return pos;
}

/** Ids of every node whose card should show "uses …" notes, mapped to the hub names it uses. */
export function hubUses(edges: GEdge[], hubs: Map<string, number>, byId: Map<string, GNode>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const e of edges) {
    if (!hubs.has(e.target) || e.kind === "imports") continue;
    const name = byId.get(e.target)?.name;
    if (!name) continue;
    const list = out.get(e.source) ?? out.set(e.source, []).get(e.source)!;
    if (!list.includes(name)) list.push(name);
  }
  return out;
}
