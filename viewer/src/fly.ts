import type { ReactFlowInstance } from "@xyflow/react";

/** Target of a flight: the canvas point to centre and the zoom to end at. */
export type FlyTarget = { cx: number; cy: number; zoom: number };

/** How much the camera pulls back on long flights (van Wijk and Nuij's rho; higher pulls back more). */
const RHO = 1.4;
const MIN_MS = 380;
const MAX_MS = 1300;

/**
 * Smooth zoom-and-pan between two views (van Wijk and Nuij, "Smooth and efficient zooming and panning"): the camera
 * pulls back just enough to keep both places in view, glides, and comes back in, so a jump across the map reads as
 * one continuous move instead of a cut. Views are [centre x, centre y, visible width] in canvas units.
 */
function zoomPath(p0: [number, number, number], p1: [number, number, number]) {
  const [ux0, uy0, w0] = p0;
  const [ux1, uy1, w1] = p1;
  const dx = ux1 - ux0;
  const dy = uy1 - uy0;
  const d2 = dx * dx + dy * dy;
  const r2 = RHO * RHO;
  if (d2 < 1e-6) {
    // same place: only the zoom changes
    const S = Math.log(w1 / w0) / RHO;
    return { S: Math.abs(S), at: (t: number) => [ux0, uy0, w0 * Math.exp(RHO * t * S)] as const };
  }
  const d1 = Math.sqrt(d2);
  const b0 = (w1 * w1 - w0 * w0 + r2 * r2 * d2) / (2 * w0 * r2 * d1);
  const b1 = (w1 * w1 - w0 * w0 - r2 * r2 * d2) / (2 * w1 * r2 * d1);
  const r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0);
  const r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1);
  const S = (r1 - r0) / RHO;
  return {
    S,
    at: (t: number) => {
      const s = t * S;
      const c0 = Math.cosh(r0);
      const u = (w0 / (r2 * d1)) * (c0 * Math.tanh(RHO * s + r0) - Math.sinh(r0));
      return [ux0 + u * dx, uy0 + u * dy, (w0 * c0) / Math.cosh(RHO * s + r0)] as const;
    },
  };
}

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

let running = 0;
let stopListening: (() => void) | null = null;

/**
 * Flies the camera to `target` and returns how long the flight takes in ms. A new flight, a wheel turn or a press on
 * the canvas stops the current one where it is.
 */
export function flyTo(rf: ReactFlowInstance, target: FlyTarget): number {
  cancelFlight();
  const pane = document.querySelector(".react-flow")?.getBoundingClientRect();
  const W = pane?.width ?? window.innerWidth;
  const H = pane?.height ?? window.innerHeight;
  const vp = rf.getViewport();
  const from: [number, number, number] = [(W / 2 - vp.x) / vp.zoom, (H / 2 - vp.y) / vp.zoom, W / vp.zoom];
  const to: [number, number, number] = [target.cx, target.cy, W / target.zoom];
  const path = zoomPath(from, to);
  const duration = Math.round(Math.min(MAX_MS, Math.max(MIN_MS, path.S * 520)));
  const t0 = performance.now();
  // only the user grabbing the canvas stops a flight, not clicks on buttons or the dock
  const stop = (e: Event) => {
    if (e.target instanceof Element && e.target.closest(".react-flow")) cancelFlight();
  };
  window.addEventListener("wheel", stop, { passive: true });
  window.addEventListener("pointerdown", stop);
  stopListening = () => {
    window.removeEventListener("wheel", stop);
    window.removeEventListener("pointerdown", stop);
  };
  const frame = (now: number) => {
    const t = Math.min(1, (now - t0) / duration);
    const [ux, uy, w] = t < 1 ? path.at(ease(t)) : to;
    const zoom = W / w;
    rf.setViewport({ x: W / 2 - ux * zoom, y: H / 2 - uy * zoom, zoom });
    if (t < 1) running = requestAnimationFrame(frame);
    else cancelFlight();
  };
  running = requestAnimationFrame(frame);
  return duration;
}

export function cancelFlight() {
  cancelAnimationFrame(running);
  running = 0;
  stopListening?.();
  stopListening = null;
}
