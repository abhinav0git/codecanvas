import { useReactFlow, useStore } from "@xyflow/react";
import { useEffect, useMemo, useRef, type PointerEvent } from "react";
import type { Rect } from "./types";

const W = 200;
const H = 132;
const PAD = 8;

type Props = { rects: Rect[]; active?: string | null; ids: string[] };

/**
 * Canvas minimap: file frames are drawn once per layout change; panning only moves the viewport box.
 */
export function Minimap({ rects, ids, active }: Props) {
  const rf = useReactFlow();
  const canvas = useRef<HTMLCanvasElement>(null);
  const dragging = useRef(false);
  const [tx, ty, zoom] = useStore((s) => s.transform);
  const vw = useStore((s) => s.width);
  const vh = useStore((s) => s.height);

  const fit = useMemo(() => {
    if (!rects.length) return { minX: 0, minY: 0, scale: 1, ox: 0, oy: 0 };
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const r of rects) {
      minX = Math.min(minX, r.x);
      minY = Math.min(minY, r.y);
      maxX = Math.max(maxX, r.x + r.w);
      maxY = Math.max(maxY, r.y + r.h);
    }
    const scale = Math.min((W - PAD * 2) / (maxX - minX || 1), (H - PAD * 2) / (maxY - minY || 1));
    const ox = (W - (maxX - minX) * scale) / 2;
    const oy = (H - (maxY - minY) * scale) / 2;
    return { minX, minY, scale, ox, oy };
  }, [rects]);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      el.width = W * dpr;
      el.height = H * dpr;
      const ctx = el.getContext("2d")!;
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, W, H);
      const css = getComputedStyle(el);
      const fill = css.getPropertyValue("--mm-frame").trim() || "#999";
      const hot = css.getPropertyValue("--accent").trim() || "#36f";
      rects.forEach((r, i) => {
        ctx.fillStyle = ids[i] === active ? hot : fill;
        ctx.fillRect(
          fit.ox + (r.x - fit.minX) * fit.scale,
          fit.oy + (r.y - fit.minY) * fit.scale,
          Math.max(1, r.w * fit.scale),
          Math.max(1, r.h * fit.scale),
        );
      });
    };
    draw();
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", draw);
    return () => mq.removeEventListener("change", draw);
  }, [rects, ids, active, fit]);

  const view = {
    x: fit.ox + (-tx / zoom - fit.minX) * fit.scale,
    y: fit.oy + (-ty / zoom - fit.minY) * fit.scale,
    w: (vw / zoom) * fit.scale,
    h: (vh / zoom) * fit.scale,
  };

  const moveTo = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const fx = (e.clientX - box.left - fit.ox) / fit.scale + fit.minX;
    const fy = (e.clientY - box.top - fit.oy) / fit.scale + fit.minY;
    rf.setCenter(fx, fy, { zoom });
  };

  return (
    <div
      className="minimap"
      role="presentation"
      onPointerDown={(e) => {
        dragging.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        moveTo(e);
      }}
      onPointerMove={(e) => dragging.current && moveTo(e)}
      onPointerUp={() => (dragging.current = false)}
      onPointerCancel={() => (dragging.current = false)}
    >
      <canvas ref={canvas} style={{ width: W, height: H }} />
      <div
        className="minimap-view"
        style={{ transform: `translate(${view.x}px, ${view.y}px)`, width: view.w, height: view.h }}
      />
    </div>
  );
}
