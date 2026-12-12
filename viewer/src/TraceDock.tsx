import { memo, useEffect, useMemo, useRef, useState } from "react";
import { dedent, escape, highlightLater } from "./code";
import { callsInOrder, type EdgeIndex } from "./story";
import type { GEdge, GNode } from "./types";

const LINE_H = 18;
const VERB: Record<string, string> = {
  calls: "calls",
  instantiates: "creates",
  references: "reads",
  inherits: "extends",
  decorated_by: "decorates",
};

/** The source line `line` (a file line number) of a node, trimmed. */
function lineOf(n: GNode | undefined, line: number): string {
  if (!n?.source) return "";
  return (n.source.split("\n")[line - n.line] ?? "").trim();
}

/** A line of code with `name` marked where it appears. */
function Snippet({ text, name }: { text: string; name: string }) {
  const at = name ? text.indexOf(name) : -1;
  if (at < 0) return <code className="dock-snippet">{text}</code>;
  return (
    <code className="dock-snippet">
      {text.slice(0, at)}
      <mark>{name}</mark>
      {text.slice(at + name.length)}
    </code>
  );
}

/**
 * Read one scope at a time: who calls the selected function (with the exact line), its own code with every call
 * numbered in source order, and what it runs in that order. Clicking anything steps to it; back and forward walk
 * the trail. This is the storyline view of a single function.
 */
export const TraceDock = memo(function TraceDock({
  node,
  byId,
  idx,
  trail,
  at,
  onGo,
  onMove,
  onClose,
  footer,
}: {
  node: GNode;
  byId: Map<string, GNode>;
  idx: EdgeIndex;
  trail: string[];
  at: number;
  onGo: (id: string) => void;
  onMove: (to: number) => void;
  onClose: () => void;
  footer?: React.ReactNode;
}) {
  const callers = useMemo(
    () =>
      (idx.inc.get(node.id) ?? [])
        .filter((e) => e.kind !== "imports" && byId.has(e.source))
        .sort((a, b) => byId.get(a.source)!.file.localeCompare(byId.get(b.source)!.file) || a.source.localeCompare(b.source)),
    [node.id, idx, byId],
  );
  const calls = useMemo(() => callsInOrder(node.id, idx).filter((c) => byId.has(c.target)), [node.id, idx, byId]);
  const reads = useMemo(
    () => (idx.out.get(node.id) ?? []).filter((e) => e.kind !== "calls" && e.kind !== "instantiates" && e.kind !== "imports" && byId.has(e.target)),
    [node.id, idx, byId],
  );

  const code = useMemo(() => dedent(node.source || node.signature || node.qualname), [node]);
  const [html, setHtml] = useState(() => escape(code));
  useEffect(() => {
    setHtml(escape(code));
    return highlightLater(code, setHtml);
  }, [code]);
  const lineCount = useMemo(() => code.split("\n").length, [code]);
  // numbers on the lines that make calls, several calls on one line share it
  const marks = useMemo(() => {
    const m = new Map<number, number[]>();
    for (const c of calls) if (c.line >= node.line) (m.get(c.line) ?? m.set(c.line, []).get(c.line)!).push(c.n);
    return m;
  }, [calls, node.line]);
  const [hot, setHot] = useState<string | null>(null);
  const hotLine = hot ? calls.find((c) => c.target === hot)?.line ?? null : null;
  const codeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    codeRef.current?.scrollTo({ top: 0 });
  }, [node.id]);
  useEffect(() => {
    if (hotLine === null || !codeRef.current) return;
    const y = (hotLine - node.line) * LINE_H;
    const el = codeRef.current;
    if (y < el.scrollTop || y > el.scrollTop + el.clientHeight - LINE_H * 2) el.scrollTo({ top: Math.max(0, y - el.clientHeight / 3), behavior: "smooth" });
  }, [hotLine, node.line]);

  const nameOf = (id: string) => byId.get(id)?.name ?? id;

  return (
    <section className="dock" aria-label={`Trace of ${node.qualname}`}>
      <header className="dock-head">
        <div className="dock-nav">
          <button className="icon-btn" disabled={at <= 0} onClick={() => onMove(at - 1)} aria-label="Back" title="Back (⌘[)">
            <svg viewBox="0 0 16 16" aria-hidden>
              <path d="M10 3L5 8l5 5" />
            </svg>
          </button>
          <button className="icon-btn" disabled={at >= trail.length - 1} onClick={() => onMove(at + 1)} aria-label="Forward" title="Forward (⌘])">
            <svg viewBox="0 0 16 16" aria-hidden>
              <path d="M6 3l5 5-5 5" />
            </svg>
          </button>
        </div>
        <ol className="dock-trail" aria-label="Trail">
          {trail.map((id, i) => (
            <li key={`${i}-${id}`} className={i === at ? "here" : ""}>
              <button onClick={() => onMove(i)}>{nameOf(id)}</button>
            </li>
          ))}
        </ol>
        <button className="icon-btn" onClick={onClose} aria-label="Close trace" title="Close (Esc)">
          <svg viewBox="0 0 16 16" aria-hidden>
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </header>
      <div className="dock-body">
        <div className="dock-col">
          <h4>
            <span className="dir-key dir-in" aria-hidden />
            Used by <span className="count">{callers.length}</span>
          </h4>
          <ul className="dock-list">
            {callers.map((e: GEdge) => {
              const c = byId.get(e.source)!;
              const line = e.lines[0] ?? c.line;
              return (
                <li key={e.id}>
                  <button onClick={() => onGo(e.source)}>
                    <span className="dock-row">
                      <span className="dock-name">{c.qualname}</span>
                      <span className="dock-where">
                        {c.file.split("/").pop()}:{line}
                      </span>
                    </span>
                    <Snippet text={lineOf(c, line)} name={node.name} />
                  </button>
                </li>
              );
            })}
            {!callers.length && <li className="dock-empty">Nothing in the repo calls this.</li>}
          </ul>
        </div>
        <div className="dock-col dock-main">
          <h4>
            <span className={`kind-dot k-${node.kind}`} aria-hidden />
            <span className="dock-title">{node.qualname}</span>
            <span className="dock-where">
              {node.file}:{node.line}
            </span>
          </h4>
          <div className="dock-code" ref={codeRef}>
            <div className="dock-code-inner" style={{ height: lineCount * LINE_H }}>
              {hotLine !== null && <div className="dock-hot" style={{ top: (hotLine - node.line) * LINE_H }} />}
              <div className="dock-gutter">
                {Array.from({ length: lineCount }, (_, i) => {
                  const ns = marks.get(node.line + i);
                  return (
                    <div key={i}>
                      {ns ? (
                        <span className="step-num" title={`Call ${ns.join(", ")}`}>
                          {ns[0]}
                        </span>
                      ) : (
                        node.line + i
                      )}
                    </div>
                  );
                })}
              </div>
              <pre>
                <code dangerouslySetInnerHTML={{ __html: html }} />
              </pre>
            </div>
          </div>
        </div>
        <div className="dock-col">
          <h4>
            <span className="dir-key dir-out" aria-hidden />
            Runs, in order <span className="count">{calls.length}</span>
          </h4>
          <ol className="dock-list">
            {calls.map((c) => {
              const t = byId.get(c.target)!;
              return (
                <li key={c.edge.id} onPointerEnter={() => setHot(c.target)} onPointerLeave={() => setHot(null)}>
                  <button onClick={() => onGo(c.target)}>
                    <span className="dock-row">
                      <span className="step-num">{c.n}</span>
                      <span className="dock-name">{t.qualname}</span>
                      <span className="dock-where">:{c.line}</span>
                    </span>
                    <code className="dock-snippet">{t.signature || t.kind}</code>
                  </button>
                </li>
              );
            })}
            {reads.map((e) => (
              <li key={e.id}>
                <button onClick={() => onGo(e.target)}>
                  <span className="dock-row">
                    <span className="dock-verb">{VERB[e.kind] ?? e.kind}</span>
                    <span className="dock-name">{byId.get(e.target)!.qualname}</span>
                    <span className="dock-where">:{e.lines[0]}</span>
                  </span>
                </button>
              </li>
            ))}
            {!calls.length && !reads.length && <li className="dock-empty">This runs nothing else in the repo.</li>}
          </ol>
        </div>
      </div>
      {footer}
    </section>
  );
});
