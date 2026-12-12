export type GNode = {
  id: string;
  kind: string;
  name: string;
  qualname: string;
  file: string;
  module: string;
  parent: string | null;
  line: number;
  end_line: number;
  signature: string;
  doc: string;
  source: string;
  tags: string[];
  external: string[];
  unresolved: number;
};

export type GEdge = {
  id: string;
  source: string;
  target: string;
  kind: string;
  lines: number[];
  resolution: "exact" | "missing";
};

export type GFile = { path: string; module: string; lang: string; lines: number; error: string | null };

export type Graph = {
  version: number;
  root: string;
  name: string;
  generated_at: string;
  files: GFile[];
  nodes: GNode[];
  edges: GEdge[];
  stats: Record<string, Record<string, number>>;
};

export type Patch = {
  from_version: number;
  version: number;
  files: GFile[];
  stats: Graph["stats"];
  changed_files: string[];
  added_nodes: GNode[];
  removed_nodes: string[];
  changed_nodes: GNode[];
  added_edges: GEdge[];
  removed_edges: string[];
  changed_edges: GEdge[];
};

export type XY = { x: number; y: number };
export type Rect = XY & { w: number; h: number };

export const EDGE_KINDS = ["calls", "instantiates", "references", "inherits", "decorated_by", "imports"] as const;
