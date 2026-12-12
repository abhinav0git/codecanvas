import type { GEdge, GNode } from "./types";

/** Connection kinds that make up a storyline: something running something else. */
const STEP_KINDS = new Set(["calls", "instantiates"]);

/** One outgoing call of a function, with the line it happens on. */
export type Call = { edge: GEdge; target: string; line: number; n: number };

/** Edges indexed both ways, built once per graph. */
export type EdgeIndex = { out: Map<string, GEdge[]>; inc: Map<string, GEdge[]> };

export function indexEdges(edges: GEdge[]): EdgeIndex {
  const out = new Map<string, GEdge[]>();
  const inc = new Map<string, GEdge[]>();
  for (const e of edges) {
    if (e.resolution === "missing" || e.source === e.target) continue;
    (out.get(e.source) ?? out.set(e.source, []).get(e.source)!).push(e);
    (inc.get(e.target) ?? inc.set(e.target, []).get(e.target)!).push(e);
  }
  return { out, inc };
}

const firstLine = (e: GEdge) => (e.lines.length ? Math.min(...e.lines) : Number.MAX_SAFE_INTEGER);

/**
 * What a function runs, numbered in the order the calls appear in its body: the function read as a story.
 * Only calls and instantiations count; reads of constants are listed elsewhere.
 */
export function callsInOrder(id: string, idx: EdgeIndex): Call[] {
  return (idx.out.get(id) ?? [])
    .filter((e) => STEP_KINDS.has(e.kind))
    .sort((a, b) => firstLine(a) - firstLine(b) || a.target.localeCompare(b.target))
    .map((edge, i) => ({ edge, target: edge.target, line: firstLine(edge), n: i + 1 }));
}

/** One step of a flow: a function reached from the entry point, in the order the code runs it. */
export type Step = {
  id: string;
  /** the step that calls this one; null for the entry point */
  from: string | null;
  /** line in `from` where the call happens */
  line: number;
  depth: number;
  note?: string;
};

export type Story = { title: string; steps: Step[]; saved?: boolean };

export const FLOW_DEPTH = 6;
export const FLOW_STEPS = 60;

/**
 * The call tree from an entry point, walked depth first in source order, so the steps read in roughly the order the
 * code runs. Shared helpers (hubs) and steps already visited are left out to keep the story about this flow.
 */
export function buildFlow(entry: string, idx: EdgeIndex, byId: Map<string, GNode>, hubs: Map<string, number>): Step[] {
  const steps: Step[] = [{ id: entry, from: null, line: byId.get(entry)?.line ?? 0, depth: 0 }];
  const seen = new Set([entry]);
  const walk = (id: string, depth: number) => {
    if (depth >= FLOW_DEPTH) return;
    for (const c of callsInOrder(id, idx)) {
      if (steps.length >= FLOW_STEPS) return;
      const t = byId.get(c.target);
      if (!t || seen.has(c.target) || hubs.has(c.target) || t.kind === "module") continue;
      seen.add(c.target);
      steps.push({ id: c.target, from: id, line: c.line, depth: depth + 1 });
      walk(c.target, depth + 1);
    }
  };
  walk(entry, 0);
  return steps;
}

/** Where things start: CLI mains, `if __name__ == "__main__"` blocks, routes and handlers, tests. */
export type Entry = { id: string; label: string; file: string; group: "main" | "route" | "test"; steps: number; line: number };

/** A flow needs more steps than this to be listed: shorter ones are read faster on the card itself. */
export const FLOW_MIN_STEPS = 3;

export function entryPoints(nodes: GNode[], idx: EdgeIndex, byId: Map<string, GNode>, hubs: Map<string, number>): Entry[] {
  const out: Entry[] = [];
  for (const n of nodes) {
    let group: Entry["group"] | null = null;
    if (n.kind === "main" || (n.name === "main" && (n.kind === "function" || n.kind === "method"))) group = "main";
    else if (n.tags.includes("entrypoint")) group = "route";
    else if (n.tags.includes("test") || (n.kind === "function" && n.name.startsWith("test_"))) group = "test";
    if (!group) continue;
    // an entry that runs little has no story to tell
    if (!callsInOrder(n.id, idx).length) continue;
    const steps = buildFlow(n.id, idx, byId, hubs).length;
    if (steps <= FLOW_MIN_STEPS) continue;
    const label = n.kind === "main" ? `${n.file.split("/").pop()} (__main__)` : n.qualname;
    out.push({ id: n.id, label, file: n.file, group, steps, line: n.line });
  }
  const rank = { main: 0, route: 1, test: 2 };
  // by file, then in the order they appear in that file
  return out.sort((a, b) => rank[a.group] - rank[b.group] || a.file.localeCompare(b.file) || a.line - b.line);
}
