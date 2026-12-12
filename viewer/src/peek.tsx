import { useReactFlow, useStore } from "@xyflow/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CODE_LINE_H, dedent, escape, highlightLater } from "./code";
import { CODE_ZOOM, OVERVIEW_ZOOM } from "./nodes";
import { thumbItems } from "./thumbs";
import type { GNode, XY } from "./types";

/** How long the pointer rests before the peek opens. */
const REST_MS = 220;
/** Lines shown above and below the line under the pointer. */
const AROUND = 11;
const PEEK_LINE_H = 18;
const PEEK_W = 600;

type Hit = { node: GNode; line: number; at: XY };

/**
 * A readable view of the code under the pointer when cards draw their code as outline bars: it opens after a short
 * rest, shows the lines around the pointer at full size, and follows the pointer down the card. Off when the code is
 * readable on the card itself, and off far out where whole files are pictures.
 */
export function Peek({
  byId,
  positions,
  sizes,
  disabled,
}: {
  byId: Map<string, GNode>;
  positions: Map<string, XY>;
  sizes: Map<string, { w: number; h: number }>;
  disabled: boolean;
}) {
  const rf = useReactFlow();
  const small = useStore((s) => s.transform[2] < CODE_ZOOM && s.transform[2] >= OVERVIEW_ZOOM);
  const [hit, setHit] = useState<Hit | null>(null);
  const timer = useRef<number>();
  const frame = useRef(0);
  const shown = useRef(false);
  shown.current = hit !== null;

  useEffect(() => {
    if (!small || disabled) {
      setHit(null);
      return;
    }
    const pane = document.querySelector(".react-flow__pane")?.parentElement;
    if (!pane) return;
    const find = (cx: number, cy: number): Hit | null => {
      const p = rf.screenToFlowPosition({ x: cx, y: cy });
      for (const [mid, fp] of positions) {
        const s = sizes.get(mid);
        if (!s || p.x < fp.x || p.y < fp.y || p.x > fp.x + s.w || p.y > fp.y + s.h) continue;
        const items = thumbItems(mid) ?? [];
        // innermost box under the pointer that has code (cards come after their class in the list)
        for (let i = items.length - 1; i >= 0; i--) {
          const it = items[i];
          const x = p.x - fp.x;
          const y = p.y - fp.y;
          if (!it.id || x < it.x || y < it.y || x > it.x + it.w || y > it.y + it.h) continue;
          const node = byId.get(it.id);
          if (!node) return null;
          const line = Math.max(0, Math.floor((y - it.y - it.top) / CODE_LINE_H));
          return { node, line, at: { x: cx, y: cy } };
        }
        return null;
      }
      return null;
    };
    const onMove = (e: PointerEvent) => {
      if (e.buttons) {
        window.clearTimeout(timer.current);
        setHit(null);
        return;
      }
      const { clientX, clientY } = e;
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(() => {
        const h = find(clientX, clientY);
        if (shown.current) {
          // already open: follow the pointer, close when it leaves code
          setHit(h);
          return;
        }
        window.clearTimeout(timer.current);
        if (h) timer.current = window.setTimeout(() => setHit(find(clientX, clientY)), REST_MS);
      });
    };
    const close = () => {
      window.clearTimeout(timer.current);
      setHit(null);
    };
    pane.addEventListener("pointermove", onMove);
    pane.addEventListener("pointerleave", close);
    pane.addEventListener("wheel", close, { passive: true });
    pane.addEventListener("pointerdown", close);
    window.addEventListener("keydown", close);
    return () => {
      pane.removeEventListener("pointermove", onMove);
      pane.removeEventListener("pointerleave", close);
      pane.removeEventListener("wheel", close);
      pane.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", close);
      window.clearTimeout(timer.current);
      cancelAnimationFrame(frame.current);
    };
  }, [small, disabled, rf, positions, sizes, byId]);

  return hit ? <PeekPanel hit={hit} /> : null;
}

/**
 * Splits highlighted HTML into one string per source line. Spans that run across a line break (docstrings, long
 * strings) are closed at the end of the line and reopened on the next, so each line is valid HTML on its own.
 */
function htmlLines(html: string): string[] {
  const out: string[] = [];
  const open: string[] = [];
  let cur = "";
  const re = /<span\b[^>]*>|<\/span>|\n|[^<\n]+|</g;
  for (const m of html.match(re) ?? []) {
    if (m === "\n") {
      out.push(cur + "</span>".repeat(open.length));
      cur = open.join("");
    } else {
      if (m.startsWith("<span")) open.push(m);
      else if (m === "</span>") open.pop();
      cur += m;
    }
  }
  out.push(cur + "</span>".repeat(open.length));
  return out;
}

function PeekPanel({ hit }: { hit: Hit }) {
  const { node, line, at } = hit;
  const code = useMemo(() => dedent(node.source || node.signature || node.qualname), [node]);
  const total = useMemo(() => code.split("\n").length, [code]);
  const [html, setHtml] = useState(() => escape(code));
  useEffect(() => {
    setHtml(escape(code));
    return highlightLater(code, setHtml);
  }, [code]);
  const lines = useMemo(() => htmlLines(html), [html]);
  // a wrapped line continues a little right of its own indent, so it still reads as part of that line
  const hang = useMemo(() => code.split("\n").map((l) => l.length - l.trimStart().length + 4), [code]);
  const focus = Math.min(line, total - 1);
  const first = Math.max(0, Math.min(focus - AROUND, total - (2 * AROUND + 1)));
  const rows = Math.min(total, 2 * AROUND + 1);
  // beside the pointer, flipped to stay on screen; long lines wrap, so the height is measured once drawn
  const ref = useRef<HTMLDivElement>(null);
  const [panelH, setPanelH] = useState(rows * PEEK_LINE_H + 52);
  useLayoutEffect(() => {
    const h = ref.current?.offsetHeight;
    if (h && h !== panelH) setPanelH(h);
  });
  const left = at.x + 24 + PEEK_W > window.innerWidth ? Math.max(8, at.x - 24 - PEEK_W) : at.x + 24;
  const top = Math.max(56, Math.min(at.y - panelH / 2, window.innerHeight - panelH - 8));
  return (
    <div className="peek" ref={ref} style={{ left, top, width: PEEK_W }} aria-hidden>
      <div className="peek-head">
        <span className={`kind-dot k-${node.kind}`} />
        <span className="peek-name">{node.qualname}</span>
        <span className="peek-where">
          {node.file}:{node.line + focus}
        </span>
      </div>
      <div className="peek-body">
        {lines.slice(first, first + rows).map((l, i) => (
          <div key={first + i} className={`peek-row${first + i === focus ? " here" : ""}`}>
            <span className="peek-num">{node.line + first + i}</span>
            <code
              style={{ paddingLeft: `${hang[first + i]}ch`, textIndent: `-${hang[first + i]}ch` }}
              dangerouslySetInnerHTML={{ __html: l || " " }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
