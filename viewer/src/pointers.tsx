import { useReactFlow, useStore } from "@xyflow/react";
import { memo, useMemo } from "react";
import type { GEdge, GNode, Rect } from "./types";

/** Most chips shown at once; the rest are reachable from the side panel. */
const MAX_CHIPS = 24;
/** Distance kept from the canvas edge. */
const INSET = 18;
const CHIP_H = 26;
const CHIP_W = 170;

type Target = { id: string; name: string; dir: "in" | "out" | "both"; rect: Rect };
type Chip = Target & { x: number; y: number; angle: number; edge: "l" | "r" | "t" | "b" };

/**
 * When the traced item connects to cards that are off screen, a chip pins to the canvas edge in the direction of
 * each one, with its name; clicking it flies the camera there. Without this a traced line just runs off the edge.
 */
export const OffscreenPointers = memo(function OffscreenPointers({
  focus,
  edges,
  abs,
  byId,
  disabled,
}: {
  focus: string | null;
  edges: GEdge[];
  abs: Map<string, Rect> | undefined;
  byId: Map<string, GNode>;
  disabled: boolean;
}) {
  const rf = useReactFlow();
  const targets = useMemo<Target[]>(() => {
    if (!focus || !abs || disabled) return [];
    const kind = byId.get(focus)?.kind;
    if (!kind || kind === "module") return [];
    const out = new Map<string, Target>();
    for (const e of edges) {
      if (e.kind === "imports" || e.resolution === "missing" || e.source === e.target) continue;
      const dir = e.source === focus ? "out" : e.target === focus ? "in" : null;
      if (!dir) continue;
      const other = dir === "out" ? e.target : e.source;
      const rect = abs.get(other);
      const node = byId.get(other);
      if (!rect || !node) continue;
      const had = out.get(other);
      if (had) had.dir = had.dir === dir ? dir : "both";
      else out.set(other, { id: other, name: node.name, dir, rect });
    }
    return [...out.values()];
  }, [focus, edges, abs, byId, disabled]);

  const view = useStore((s) => (targets.length ? { t: s.transform, w: s.width, h: s.height } : null), (a, b) =>
    a === b || (!!a && !!b && a.t === b.t && a.w === b.w && a.h === b.h),
  );
  if (!view || !targets.length) return null;
  const [tx, ty, z] = view.t;
  // the details panel covers the right of the canvas: treat its left edge as the canvas edge
  const panel = document.querySelector(".panel")?.getBoundingClientRect();
  const stage = document.querySelector(".stage")?.getBoundingClientRect();
  const right = panel && stage ? Math.min(view.w, panel.left - stage.left) : view.w;
  const W = right;
  // the trace dock covers the bottom: treat its top edge as the canvas edge
  const dock = document.querySelector(".dock")?.getBoundingClientRect();
  const H = dock && stage ? Math.min(view.h, dock.top - stage.top) : view.h;
  const cx = W / 2;
  const cy = H / 2;

  const chips: Chip[] = [];
  let hidden = 0;
  for (const t of targets) {
    const sx = t.rect.x * z + tx;
    const sy = t.rect.y * z + ty;
    const sw = t.rect.w * z;
    const sh = t.rect.h * z;
    if (sx + sw > 0 && sx < W && sy + sh > 0 && sy < H) continue;
    const px = sx + sw / 2;
    const py = sy + sh / 2;
    const dx = px - cx;
    const dy = py - cy;
    // where the ray from the centre toward the card meets the inset canvas border
    const kx = dx === 0 ? Infinity : (dx > 0 ? W - INSET - CHIP_W / 2 - cx : cx - INSET - CHIP_W / 2) / Math.abs(dx);
    const ky = dy === 0 ? Infinity : (dy > 0 ? H - INSET - CHIP_H / 2 - cy : cy - INSET - CHIP_H / 2 - 44) / Math.abs(dy);
    const k = Math.min(kx, ky);
    const edge = kx < ky ? (dx > 0 ? "r" : "l") : dy > 0 ? "b" : "t";
    if (chips.length >= MAX_CHIPS) {
      hidden++;
      continue;
    }
    chips.push({ ...t, x: cx + dx * k, y: cy + dy * k, angle: Math.atan2(dy, dx), edge });
  }
  // spread chips on the same edge so they never overlap
  for (const edge of ["l", "r", "t", "b"] as const) {
    const row = chips.filter((c) => c.edge === edge);
    const vertical = edge === "l" || edge === "r";
    const key = vertical ? "y" : "x";
    const gap = vertical ? CHIP_H + 6 : CHIP_W + 8;
    row.sort((a, b) => a[key] - b[key]);
    // the legend button sits at the top left
    const min = vertical ? INSET + CHIP_H / 2 + (edge === "l" ? 44 : 0) : INSET + CHIP_W / 2 + (edge === "t" ? 150 : 0);
    if (row.length && row[0][key] < min) row[0][key] = min;
    for (let i = 1; i < row.length; i++) if (row[i][key] < row[i - 1][key] + gap) row[i][key] = row[i - 1][key] + gap;
    // pushed past the far end: shift the whole row back
    // the zoom buttons sit at the bottom left
    const max = vertical ? H - INSET - CHIP_H / 2 - (edge === "l" && !dock ? 96 : 0) : W - INSET - CHIP_W / 2;
    const over = row.length ? row[row.length - 1][key] - max : 0;
    if (over > 0) for (const c of row) c[key] -= over;
  }

  return (
    <div className="offscreen-layer">
      {chips.map((c) => (
        <button
          key={c.id}
          className={`offscreen-chip dir-${c.dir}`}
          style={{ transform: `translate(${Math.round(c.x - CHIP_W / 2)}px, ${Math.round(c.y - CHIP_H / 2)}px)` }}
          title={`${c.dir === "in" ? "Used by" : c.dir === "out" ? "Uses" : "Uses and used by"} ${c.name}: click to go there`}
          onClick={() =>
            rf.setCenter(c.rect.x + c.rect.w / 2, c.rect.y + Math.min(c.rect.h / 2, 300), {
              zoom: Math.max(rf.getZoom(), 0.6),
              duration: 450,
            })
          }
        >
          <svg viewBox="-8 -8 16 16" style={{ transform: `rotate(${c.angle}rad)` }} aria-hidden>
            <path d="M-4,-5 L4,0 L-4,5" />
          </svg>
          <span>{c.name}</span>
        </button>
      ))}
      {hidden > 0 && (
        <div className="offscreen-more" style={{ left: W / 2, top: H - 80 }}>
          {hidden} more off screen · listed in the details panel
        </div>
      )}
    </div>
  );
});
