import { CODE_CHAR_W, CODE_LINE_H, dedent } from "./code";
import type { GEdge, GNode, Rect, XY } from "./types";

/** Gaps wide enough for routed lines to pass between cards. */
const GAP_X = 32;
const GAP_Y = 16;
const PAD = 16;
const FILE_HEAD = 54;
const CLASS_HEAD = 40;
const FILE_COL_H = 1600;
/** Tallest column in a big file; columns grow up to this so the frame stays roughly screen-shaped. */
const FILE_COL_MAX = 6400;
const FRAME_ASPECT = 1.6;
const CLASS_COL_H = 1400;
const FRAME_MARGIN = 48;

export const CARD_MIN_W = 300;
export const CARD_MAX_W = 720;
const CARD_PAD_X = 24;
const CARD_HEAD_H = 8 + 22 + 6;
const CARD_PAD_B = 10;

/** Longest code shown on a canvas card; the side panel always has the whole source. */
export const MAX_CARD_LINES = 160;
/** Constants and module variables are mostly data: a short preview says enough. */
const MAX_DATA_LINES = 24;
const MORE_H = 20;

/** Code shown on a card: the chunk's source, dedented and cut to a readable length, plus how many lines were cut. */
export function cardCode(n: GNode): { code: string; more: number } {
  const lines = dedent(n.source || n.signature || n.qualname).split("\n");
  const max = n.kind === "constant" || n.kind === "variable" ? MAX_DATA_LINES : MAX_CARD_LINES;
  if (lines.length <= max) return { code: lines.join("\n"), more: 0 };
  return { code: lines.slice(0, max).join("\n"), more: lines.length - max };
}

/** Card size from its code: width follows the longest line (clamped), height fits every shown line. */
export function cardSize(n: GNode, note = false): { w: number; h: number } {
  const { code, more } = cardCode(n);
  const lines = code.split("\n");
  const longest = lines.reduce((m, l) => Math.max(m, l.length), 0);
  const w = Math.round(Math.min(CARD_MAX_W, Math.max(CARD_MIN_W, longest * CODE_CHAR_W + CARD_PAD_X)));
  const h = CARD_HEAD_H + lines.length * CODE_LINE_H + CARD_PAD_B + (note ? 18 : 0) + (more ? MORE_H : 0);
  return { w, h };
}

/**
 * Middle of the row that shows file line `line` on a card drawn at `rect`, or null when that line is not on the card
 * (before the definition, or cut off by the shown-lines limit). Lines start where the card's code starts.
 */
export function cardRowY(n: GNode, rect: { y: number }, line: number): number | null {
  const k = line - n.line;
  if (k < 0) return null;
  const shown = cardCode(n).code.split("\n").length;
  if (k >= shown) return null;
  return rect.y + CARD_HEAD_H + k * CODE_LINE_H + CODE_LINE_H / 2;
}

/** Width of a card without layout context (missing references, fallbacks). */
export const CARD_W = CARD_MIN_W;

/** Id of the module or class frame that a node is drawn inside. */
export function frameParent(n: GNode, byId: Map<string, GNode>): string | null {
  let p = n.parent;
  while (p) {
    const pn = byId.get(p);
    if (!pn) return null;
    if (pn.kind === "module" || pn.kind === "class") return p;
    p = pn.parent;
  }
  return byId.has(n.module) ? n.module : null;
}

/** Class body shown at the top of a class frame: everything except the `class` line and its methods. */
export function classBody(cls: GNode, members: GNode[]): string {
  const lines = cls.source.split("\n");
  const skip = new Set<number>();
  for (const m of members) for (let l = m.line; l <= m.end_line; l++) skip.add(l - cls.line);
  // drop decorators and the `class X(...):` line itself (possibly spanning several lines)
  let start = 0;
  while (start < lines.length && !/^\s*class\s/.test(lines[start])) start++;
  while (start < lines.length && !lines[start].trimEnd().endsWith(":")) start++;
  const kept = lines.filter((_, i) => i > start && !skip.has(i));
  while (kept.length && !kept[kept.length - 1].trim()) kept.pop();
  while (kept.length && !kept[0].trim()) kept.shift();
  if (kept.length > MAX_DATA_LINES) {
    const more = kept.length - MAX_DATA_LINES;
    kept.length = MAX_DATA_LINES;
    kept.push(`# … ${more} more lines`);
  }
  return dedent(kept.join("\n"));
}

export type FrameLayout = {
  /** header height of each class frame (class line plus its body code) */
  classHead: Map<string, number>;
  /** body code shown in each class frame */
  classCode: Map<string, string>;
  size: Map<string, { w: number; h: number }>;
  rel: Map<string, XY>;
  container: Map<string, string>;
};

/** Flows each frame's members top-to-bottom in source order, wrapping into columns; sizes cover frames and cards. */
export function layoutFrames(nodes: GNode[], notes: Set<string> = new Set()): FrameLayout {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const children = new Map<string, GNode[]>();
  const container = new Map<string, string>();
  for (const n of nodes) {
    if (n.kind === "module" || n.kind === "missing") continue;
    const c = frameParent(n, byId);
    if (!c) continue;
    container.set(n.id, c);
    if (!children.has(c)) children.set(c, []);
    children.get(c)!.push(n);
  }
  const size = new Map<string, { w: number; h: number }>();
  const rel = new Map<string, XY>();
  const classHead = new Map<string, number>();
  const classCode = new Map<string, string>();

  const lay = (id: string, isFile: boolean): { w: number; h: number } => {
    const items = (children.get(id) ?? []).slice().sort((a, b) => a.line - b.line);
    let head = FILE_HEAD;
    let minW = 0;
    if (!isFile) {
      const cls = byId.get(id)!;
      const code = classBody(cls, items.filter((m) => m.kind !== "class" || m.id !== id));
      const lines = code ? code.split("\n") : [];
      head = CLASS_HEAD + (lines.length ? lines.length * CODE_LINE_H + 8 : 0);
      const longest = lines.reduce((m, l) => Math.max(m, l.length), 0);
      minW = Math.min(CARD_MAX_W + 2 * PAD, longest * CODE_CHAR_W + 2 * PAD);
      classHead.set(id, head);
      classCode.set(id, code);
    }
    // sizes first, so a big file can choose a column height that makes it about screen-shaped
    const sizes = new Map<string, { w: number; h: number }>();
    for (const item of items) sizes.set(item.id, item.kind === "class" ? lay(item.id, false) : cardSize(item, notes.has(item.id)));
    let colMax = isFile ? FILE_COL_H : CLASS_COL_H;
    if (isFile && items.length) {
      let total = 0;
      let widths = 0;
      for (const s of sizes.values()) {
        total += s.h + GAP_Y;
        widths += s.w * (s.h + GAP_Y);
      }
      const avgW = widths / total + GAP_X;
      colMax = Math.min(FILE_COL_MAX, Math.max(FILE_COL_H, Math.sqrt((total * avgW) / FRAME_ASPECT)));
    }
    let x = 0;
    let colY = 0;
    let colW = 0;
    let maxH = 0;
    let column: string[] = [];
    // cards in one column share its width: aligned edges look tidier and keep the line router's grid small
    const closeColumn = () => {
      for (const cid of column) size.set(cid, { w: colW, h: size.get(cid)!.h });
      column = [];
    };
    for (const item of items) {
      const s = sizes.get(item.id)!;
      if (item.kind !== "class") size.set(item.id, s);
      if (colY > 0 && colY + s.h > colMax) {
        closeColumn();
        x += colW + GAP_X;
        colY = 0;
        colW = 0;
      }
      rel.set(item.id, { x: PAD + x, y: head + colY });
      if (item.kind !== "class") column.push(item.id);
      colY += s.h + GAP_Y;
      colW = Math.max(colW, s.w);
      maxH = Math.max(maxH, colY);
    }
    closeColumn();
    const out = items.length
      ? { w: Math.max(minW, PAD * 2 + x + colW), h: head + maxH - GAP_Y + PAD }
      : { w: Math.max(minW, isFile ? 300 : CARD_MIN_W), h: head + (isFile ? 34 : 8) };
    size.set(id, out);
    return out;
  };

  for (const n of nodes) if (n.kind === "module") lay(n.id, true);
  return { size, rel, container, classHead, classCode };
}

/** Aggregated, weighted file-to-file connections (imports excluded). */
export function fileLinks(nodes: GNode[], edges: GEdge[]): Map<string, number> {
  const fileOf = new Map(nodes.filter((n) => n.kind !== "missing").map((n) => [n.id, n.module]));
  const links = new Map<string, number>();
  for (const e of edges) {
    if (e.kind === "imports") continue;
    const a = fileOf.get(e.source);
    const b = fileOf.get(e.target);
    if (!a || !b || a === b) continue;
    const key = `${a}\u0000${b}`;
    links.set(key, (links.get(key) ?? 0) + 1);
  }
  return links;
}

function overlaps(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.w + FRAME_MARGIN &&
    b.x < a.x + a.w + FRAME_MARGIN &&
    a.y < b.y + b.h + FRAME_MARGIN &&
    b.y < a.y + a.h + FRAME_MARGIN
  );
}

/** Free spot for a new frame: right of its most-connected neighbour, moved down until nothing overlaps. */
export function placeNear(id: string, w: number, h: number, rects: Map<string, Rect>, links: Map<string, number>): XY {
  const weight = new Map<string, number>();
  for (const [k, v] of links) {
    const [a, b] = k.split("\u0000");
    if (a === id && rects.has(b)) weight.set(b, (weight.get(b) ?? 0) + v);
    if (b === id && rects.has(a)) weight.set(a, (weight.get(a) ?? 0) + v);
  }
  let anchor: Rect | undefined;
  let best = 0;
  for (const [other, v] of weight) {
    if (v > best) {
      best = v;
      anchor = rects.get(other);
    }
  }
  if (!anchor) {
    let maxX = 0;
    let minY = Infinity;
    for (const r of rects.values()) {
      maxX = Math.max(maxX, r.x + r.w);
      minY = Math.min(minY, r.y);
    }
    anchor = { x: maxX - 300, y: Number.isFinite(minY) ? minY : 0, w: 300, h: 0 };
  }
  const cand: Rect = { x: anchor.x + anchor.w + 120, y: anchor.y, w, h };
  for (let i = 0; i < 400; i++) {
    const hit = [...rects.values()].find((r) => overlaps(cand, r));
    if (!hit) break;
    cand.y = hit.y + hit.h + FRAME_MARGIN + 1;
    if (i % 40 === 39) {
      cand.x += 420;
      cand.y = anchor.y;
    }
  }
  return { x: cand.x, y: cand.y };
}

/** Pushes frames that overlap a grown frame downward, cascading; returns ids that moved. */
export function resolveOverlaps(rects: Map<string, Rect>, grown: Iterable<string>): Set<string> {
  const moved = new Set<string>();
  const queue = [...grown];
  let guard = 0;
  while (queue.length && guard++ < 2000) {
    const id = queue.shift()!;
    const r = rects.get(id);
    if (!r) continue;
    for (const [oid, o] of rects) {
      if (oid === id || !overlaps(r, o)) continue;
      if (o.y >= r.y) o.y = r.y + r.h + FRAME_MARGIN + 1;
      else o.x = r.x + r.w + FRAME_MARGIN + 1;
      moved.add(oid);
      queue.push(oid);
    }
  }
  return moved;
}
