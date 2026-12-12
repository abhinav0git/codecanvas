import { useStore, useStoreApi } from "@xyflow/react";
import { memo, useEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { CODE_CHAR_W, CODE_LINE_H, codeShape, queueDraw } from "./code";
import { thumbItems } from "./thumbs";
import type { XY } from "./types";

/** Canvas pixels per tile side. */
const TILE_PX = 1024;
/** Tiles kept in memory, drawn or not on screen. */
const CACHE_MAX = 160;
/** Extra tiles drawn around the viewport, as a fraction of its size. */
const MARGIN = 0.25;

/** Picture sharpness (canvas px per canvas unit) for a zoom: a few fixed steps, so tiles are reused while zooming. */
function scaleFor(zoom: number): number {
  return zoom < 0.05 ? 0.04 : zoom < 0.12 ? 0.1 : 0.25;
}

// the frame being dragged is drawn by its own frame, not by the tiles, so it can move freely
let dragging: string | null = null;
const dragListeners = new Set<() => void>();
export function setDraggingFrame(id: string | null) {
  dragging = id;
  dragListeners.forEach((l) => l());
}
export function useDraggingFrame(): string | null {
  return useSyncExternalStore(
    (cb) => {
      dragListeners.add(cb);
      return () => dragListeners.delete(cb);
    },
    () => dragging,
  );
}

type Frame = { id: string; x: number; y: number; w: number; h: number };
type Colours = Record<string, string>;

function colours(el: Element): Colours {
  const css = getComputedStyle(el);
  const get = (v: string) => css.getPropertyValue(v).trim();
  return {
    frame: get("--frame"),
    frameLine: get("--frame-line"),
    surface: get("--surface"),
    line: get("--line"),
    clsBg: get("--class-bg"),
    clsLine: get("--class-line"),
    kw: get("--shape-kw"),
    str: get("--shape-str"),
    com: get("--shape-com"),
    dec: get("--shape-dec"),
    plain: get("--shape-plain"),
  };
}

function drawTile(ctx: CanvasRenderingContext2D, frames: Frame[], ox: number, oy: number, s: number, c: Colours, skip: string | null) {
  ctx.setTransform(s, 0, 0, s, -ox * s, -oy * s);
  const world = TILE_PX / s;
  const lw = Math.max(1, 1 / s);
  for (const f of frames) {
    if (f.id === skip || f.x > ox + world || f.y > oy + world || f.x + f.w < ox || f.y + f.h < oy) continue;
    ctx.fillStyle = c.frame;
    ctx.strokeStyle = c.frameLine;
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.roundRect(f.x, f.y, f.w, f.h, 14);
    ctx.fill();
    ctx.stroke();
    for (const it of thumbItems(f.id) ?? []) {
      const x = f.x + it.x;
      const y = f.y + it.y;
      if (x > ox + world || y > oy + world || x + it.w < ox || y + it.h < oy) continue;
      ctx.fillStyle = it.kind === "cls" ? c.clsBg : c.surface;
      ctx.strokeStyle = it.kind === "cls" ? c.clsLine : c.line;
      ctx.beginPath();
      ctx.roundRect(x, y, it.w, it.h, it.kind === "cls" ? 12 : 9);
      ctx.fill();
      ctx.stroke();
      if (!it.code || it.h * s < 3) continue;
      const top = y + it.top;
      const lines = codeShape(it.code);
      // far out a bar per line is finer than a pixel: draw every few lines instead
      const step = Math.max(1, Math.floor(1.5 / (CODE_LINE_H * s)));
      for (let i = 0; i < lines.length; i += step) {
        const l = lines[i];
        if (!l.len || top + (i + 1) * CODE_LINE_H > y + it.h) continue;
        ctx.fillStyle = c[l.kind];
        ctx.fillRect(x + 12 + l.indent * CODE_CHAR_W, top + i * CODE_LINE_H + 4, Math.min(l.len * CODE_CHAR_W, it.w - 24), 8 * step);
      }
    }
  }
}

/**
 * Below the zoom where code is readable, every file is drawn into map-style tiles: a few dozen fixed-size canvases
 * cover the screen however many files there are, drawn a few at a time and reused while panning and zooming.
 * Sits under the file frames, which turn see-through at these zooms.
 */
export const TileLayer = memo(function TileLayer({
  positions,
  sizes,
  version,
  active,
}: {
  positions: Map<string, XY>;
  sizes: Map<string, { w: number; h: number }>;
  version: unknown;
  active: boolean;
}) {
  const store = useStoreApi();
  const host = useRef<HTMLDivElement>(null);
  const skip = useDraggingFrame();
  const tier = useStore((s) => scaleFor(s.transform[2]));

  useEffect(() => {
    const el = host.current;
    if (!el || !active) {
      if (el) el.replaceChildren();
      return;
    }
    const frames: Frame[] = [];
    for (const [id, p] of positions) {
      const sz = sizes.get(id);
      if (sz) frames.push({ id, x: p.x, y: p.y, ...sz });
    }
    const c = colours(el);
    const cache = new Map<string, { canvas: HTMLCanvasElement; drawn: boolean; cancel?: () => void }>();
    const s = tier;
    const world = TILE_PX / s;

    const sync = () => {
      const { transform, width, height } = store.getState();
      const [tx, ty, z] = transform;
      const vx0 = -tx / z;
      const vy0 = -ty / z;
      const vw = width / z;
      const vh = height / z;
      const x0 = Math.floor((vx0 - vw * MARGIN) / world);
      const y0 = Math.floor((vy0 - vh * MARGIN) / world);
      const x1 = Math.floor((vx0 + vw * (1 + MARGIN)) / world);
      const y1 = Math.floor((vy0 + vh * (1 + MARGIN)) / world);
      const want = new Set<string>();
      for (let gx = x0; gx <= x1; gx++)
        for (let gy = y0; gy <= y1; gy++) {
          const key = `${gx},${gy}`;
          want.add(key);
          let t = cache.get(key);
          if (!t) {
            const canvas = document.createElement("canvas");
            canvas.width = TILE_PX;
            canvas.height = TILE_PX;
            canvas.className = "tile";
            canvas.style.transform = `translate(${gx * world}px, ${gy * world}px)`;
            canvas.style.width = `${world}px`;
            canvas.style.height = `${world}px`;
            t = { canvas, drawn: false };
            cache.set(key, t);
          }
          if (!t.drawn && !t.cancel) {
            const tile = t;
            const onScreen = gx * world < vx0 + vw && (gx + 1) * world > vx0 && gy * world < vy0 + vh && (gy + 1) * world > vy0;
            tile.cancel = queueDraw(() => {
              const ctx = tile.canvas.getContext("2d")!;
              drawTile(ctx, frames, gx * world, gy * world, s, c, skip);
              tile.drawn = true;
              tile.cancel = undefined;
            }, onScreen);
          }
          if (!t.canvas.isConnected) el.appendChild(t.canvas);
        }
      for (const [key, t] of cache) {
        if (want.has(key)) continue;
        if (t.canvas.isConnected) t.canvas.remove();
        t.cancel?.();
        t.cancel = undefined;
      }
      if (cache.size > CACHE_MAX)
        for (const key of [...cache.keys()]) {
          if (cache.size <= CACHE_MAX) break;
          if (!want.has(key)) cache.delete(key);
        }
    };
    sync();
    let frame = 0;
    const unsub = store.subscribe((st, prev) => {
      if (st.transform === prev.transform && st.width === prev.width && st.height === prev.height) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(sync);
    });
    return () => {
      unsub();
      cancelAnimationFrame(frame);
      for (const t of cache.values()) t.cancel?.();
      el.replaceChildren();
    };
  }, [positions, sizes, version, active, tier, skip, store]);

  // inside the viewport, between the folder boxes and the file frames (React Flow stacks nodes by z-index there)
  const viewport = useStore((s) => s.domNode?.querySelector(".react-flow__viewport") ?? null);
  return viewport ? createPortal(<div ref={host} className="tile-layer" aria-hidden />, viewport) : null;
});
