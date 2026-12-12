import { useStore, ViewportPortal } from "@xyflow/react";
import { memo, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Pt, Side } from "./route";

export type TrunkLabel = { at: Pt; side: Side; text: string; count: number };

/** A connection drawn from a precomputed path in canvas coordinates (routing is done outside React Flow). */
export type Line = {
  id: string;
  d: string;
  className: string;
  /** frames the line belongs to: it is drawn while any of them is rendered */
  frames: string[];
  /** arrowhead marker key, see MARKERS */
  marker?: string;
  width?: number;
  /** bundles carry a label where they leave and where they arrive */
  labels?: [TrunkLabel, TrunkLabel];
  onOpen?: () => void;
  /** bundles: shown on hover when zoomed far out, e.g. "server.py → graph.py" */
  title?: string;
  count?: number;
};

/** Labels only appear once text is readable. */
const LABEL_ZOOM = 0.45;

const MARKERS = ["calls", "instantiates", "references", "inherits", "decorated_by", "imports", "missing", "trunk", "in", "out"];

const ANCHOR: Record<Side, string> = {
  r: "translate(8px, -50%)",
  l: "translate(calc(-100% - 8px), -50%)",
  t: "translate(-50%, calc(-100% - 6px))",
  b: "translate(-50%, 6px)",
};

/** Length of one dash plus gap in the flowing trace (styles.css `.hl.flow`). */
const DASH_PERIOD = 16;

const Path = memo(function Path({ line }: { line: Line }) {
  // lines into the traced card share their last stretch: line the dashes up from the end, or two overlapping
  // dashed lines with different phases fill each other's gaps and read as one solid line
  const ref = useRef<SVGPathElement>(null);
  const alignEnd = line.className.includes(" flow") && line.className.includes("dir-in");
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!alignEnd) return void el.style.removeProperty("--dash-start");
    const len = el.getTotalLength();
    el.style.setProperty("--dash-start", `${DASH_PERIOD - (len % DASH_PERIOD)}px`);
  }, [alignEnd, line.d]);
  return (
    <g className={`react-flow__edge ${line.className}`}>
      <path
        ref={ref}
        className="react-flow__edge-path"
        d={line.d}
        fill="none"
        // the canvas scales with a CSS transform, which vector-effect cannot undo: far out, widths are multiplied back
        style={line.width ? { strokeWidth: `calc(${line.width}px * var(--inv-zoom, 1))` } : undefined}
        markerEnd={line.marker ? `url(#cc-m-${line.marker})` : undefined}
      />
    </g>
  );
});

const Labels = memo(function Labels({ line }: { line: Line }) {
  return (
    <>
      {line.labels!.map((l, i) => (
        <button
          key={i}
          className="trunk-label nodrag nopan"
          style={{ transform: `translate(${l.at.x}px, ${l.at.y}px) ${ANCHOR[l.side]}` }}
          onClick={line.onOpen}
        >
          {l.text}
          <span className="trunk-count">{l.count}</span>
        </button>
      ))}
    </>
  );
});

/**
 * Every connection line in one SVG inside the canvas viewport. The paths are precomputed, so drawing them
 * outside React Flow's edge system keeps them steady while cards mount and unmount, and costs one element per line.
 */
export const LineLayer = memo(function LineLayer({ lines, hover }: { lines: Line[]; hover: boolean }) {
  const showLabels = useStore((s) => s.transform[2] >= LABEL_ZOOM);
  const [over, setOver] = useState<{ line: Line; x: number; y: number } | null>(null);
  const active = hover && over ? over.line.id : null;
  return (
    <ViewportPortal>
      <svg className="line-layer" aria-hidden>
        <defs>
          {MARKERS.map((k) => (
            <marker
              key={k}
              id={`cc-m-${k}`}
              viewBox="-10 -10 20 20"
              markerWidth={k === "trunk" || k === "missing" ? 14 : 12}
              markerHeight={k === "trunk" || k === "missing" ? 14 : 12}
              markerUnits="userSpaceOnUse"
              orient="auto-start-reverse"
              refX={0}
              refY={0}
            >
              <polyline points="-5,-4 0,0 -5,4 -5,-4" style={{ fill: `var(--e-${k})`, stroke: `var(--e-${k})` }} strokeLinejoin="round" strokeWidth={1} />
            </marker>
          ))}
        </defs>
        {lines.map((l) => (
          <Path key={l.id} line={l.id === active ? { ...l, className: `${l.className} hover` } : l} />
        ))}
        {hover && (
          <g className="trunk-hits">
            {lines.map((l) =>
              l.title ? (
                <path
                  key={l.id}
                  d={l.d}
                  onPointerMove={(e) => setOver({ line: l, x: e.clientX, y: e.clientY })}
                  onPointerLeave={() => setOver(null)}
                  onClick={l.onOpen}
                />
              ) : null,
            )}
          </g>
        )}
      </svg>
      {hover &&
        over &&
        createPortal(
          <div className="trunk-hover" style={{ left: over.x, top: over.y }}>
            {over.line.title}
            <span className="count">
              {over.line.count} {over.line.count === 1 ? "connection" : "connections"}
            </span>
          </div>,
          document.body,
        )}
      {showLabels && lines.map((l) => (l.labels ? <Labels key={l.id} line={l} /> : null))}
    </ViewportPortal>
  );
});
