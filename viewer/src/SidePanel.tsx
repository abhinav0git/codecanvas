import { useMemo } from "react";
import { DepList, type NameOf } from "./GroupPanel";
import type { Dep } from "./levels";
import type { GEdge, GNode } from "./types";


type Props = {
  node: GNode;
  byId: Map<string, GNode>;
  incoming: GEdge[];
  outgoing: GEdge[];
  root: string;
  editor: string;
  onEditor: (editor: string) => void;
  onSelect: (id: string) => void;
  onTrace: () => void;
  onClose: () => void;
  /** For a file: the other files it depends on and that depend on it. */
  fileDeps?: { uses: Dep[]; usedBy: Dep[] } | null;
  nameOf?: NameOf;
  onPick?: (id: string) => void;
};

const EDITORS: [string, string][] = [
  ["vscode", "VS Code"],
  ["cursor", "Cursor"],
  ["windsurf", "Windsurf"],
];

const KIND_NAME: Record<string, string> = {
  function: "Function",
  method: "Method",
  class: "Class",
  constant: "Constant",
  variable: "Variable",
  imports: "Imports",
  main: "Script entry",
  module: "File",
  missing: "Missing reference",
};

const VERB: Record<string, string> = {
  calls: "calls",
  instantiates: "creates",
  references: "reads",
  inherits: "extends",
  decorated_by: "decorator",
  imports: "imports",
};

function EdgeList({ title, edges, side, here, byId, onSelect }: {
  title: string;
  edges: GEdge[];
  side: "source" | "target";
  here: string;
  byId: Map<string, GNode>;
  onSelect: (id: string) => void;
}) {
  if (!edges.length) return null;
  const sorted = edges.slice().sort((a, b) => a.kind.localeCompare(b.kind) || a[side].localeCompare(b[side]));
  return (
    <section>
      <h4>
        <span className={`dir-key dir-${side === "source" ? "in" : "out"}`} aria-hidden />
        {title} <span className="count">{edges.length}</span>
      </h4>
      <ul className="edge-list">
        {sorted.map((e) => {
          const other = byId.get(e[side]);
          return (
            <li key={e.id}>
              <button onClick={() => onSelect(e[side])} className={e.resolution === "missing" ? "missing" : ""}>
                <span className={`ek ek-${e.kind}`}>{VERB[e.kind] ?? e.kind}</span>
                <span className="edge-name">{other ? other.qualname : e[side]}</span>
                {e.lines.length > 0 && e.lines[0] > 0 && (
                  <span className="edge-line" title={`line ${e.lines.join(", ")}`}>
                    :{e.lines[0]}
                    {e.lines.length > 1 ? ` +${e.lines.length - 1}` : ""}
                  </span>
                )}
                {other?.file && other.file !== here && (
                  <span className="edge-file">
                    <bdi>{other.file}</bdi>
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function SidePanel({ node, byId, incoming, outgoing, root, editor, onEditor, onSelect, onTrace, onClose, fileDeps, nameOf, onPick }: Props) {
  const contents = useMemo(
    () =>
      node.kind === "module" || node.kind === "class"
        ? [...byId.values()].filter((n) => n.parent === node.id).sort((a, b) => a.line - b.line)
        : [],
    [node, byId],
  );
  const url = editor !== "none" && node.file ? `${editor}://file${root}/${node.file}:${node.line}` : null;
  const visibleIn = incoming.filter((e) => e.kind !== "imports");
  const visibleOut = outgoing.filter((e) => e.kind !== "imports");

  return (
    <aside className="panel" aria-label={`Details for ${node.qualname}`}>
      <header className="panel-head">
        <div className="panel-title">
          <div className="panel-kind">
            <span className={`kind-dot k-${node.kind}`} aria-hidden />
            {KIND_NAME[node.kind] ?? node.kind}
            {node.tags.length > 0 && <span className="panel-tags">{node.tags.join(" · ")}</span>}
          </div>
          <h3>{node.kind === "module" ? node.file : node.qualname}</h3>
          {node.file && (
            <div className="panel-loc">
              <span>
                {node.file}:{node.line}
              </span>
              {url && (
                <a href={url} className="open-link">
                  Open in
                </a>
              )}
              <select value={editor} onChange={(e) => onEditor(e.target.value)} aria-label="Editor">
                {EDITORS.map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
                <option value="none">No editor</option>
              </select>
            </div>
          )}
        </div>
        {node.kind !== "module" && (
          <button className="btn trace-btn" onClick={onTrace} title="Read it with its callers and what it runs, step by step (T)">
            Trace
          </button>
        )}
        <button className="icon-btn" onClick={onClose} aria-label="Close details">
          <svg viewBox="0 0 16 16" aria-hidden>
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </header>
      <div className="panel-body">
        {fileDeps && nameOf && onPick && (
          <>
            <DepList title="Files that use it" deps={fileDeps.usedBy} dir="in" nameOf={nameOf} onPick={onPick} />
            <DepList title="Files it depends on" deps={fileDeps.uses} dir="out" nameOf={nameOf} onPick={onPick} />
          </>
        )}
        {contents.length > 0 && (
          <section>
            <h4>
              Contents <span className="count">{contents.length}</span>
            </h4>
            <ul className="edge-list">
              {contents.map((c) => (
                <li key={c.id}>
                  <button onClick={() => onSelect(c.id)}>
                    <span className={`kind-dot k-${c.kind}`} aria-hidden />
                    <span className="edge-name">{c.name}</span>
                    <span className="edge-line">{c.line}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        <EdgeList title="Used by" edges={visibleIn} side="source" here={node.file} byId={byId} onSelect={onSelect} />
        <EdgeList title="Uses" edges={visibleOut} side="target" here={node.file} byId={byId} onSelect={onSelect} />
        {node.external.length > 0 && (
          <section>
            <h4>
              Library calls <span className="count">{node.external.length}</span>
            </h4>
            <div className="ext-list">
              {node.external.map((x) => (
                <code key={x}>{x}</code>
              ))}
            </div>
          </section>
        )}
        {node.unresolved > 0 && (
          <p className="note">
            {node.unresolved} {node.unresolved === 1 ? "call isn’t" : "calls aren’t"} linked yet. They go through
            attributes or variables whose type isn’t known.
          </p>
        )}
      </div>
    </aside>
  );
}

/** File path for whole-file nodes, qualified name for everything else. */
function displayName(n: GNode | undefined, id: string): string {
  if (!n) return id;
  return n.kind === "module" ? n.file : n.qualname;
}

/** Lists every connection carried by one file-to-file bundle. */
export function BundlePanel({ from, to, edges, byId, onSelect, onClose }: {
  from?: GNode;
  to?: GNode;
  edges: GEdge[];
  byId: Map<string, GNode>;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const sorted = edges.slice().sort((a, b) => a.source.localeCompare(b.source) || a.target.localeCompare(b.target));
  return (
    <aside className="panel" aria-label="Connections between two files">
      <header className="panel-head">
        <div className="panel-title">
          <div className="panel-kind">Connections between files</div>
          <h3>
            {from?.file ?? "?"} → {to?.file ?? "?"}
          </h3>
        </div>
        <button className="icon-btn" onClick={onClose} aria-label="Close">
          <svg viewBox="0 0 16 16" aria-hidden>
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </header>
      <div className="panel-body">
        <section>
          <h4>
            Connections <span className="count">{edges.length}</span>
          </h4>
          <ul className="bundle-list">
            {sorted.map((e) => {
              const s = byId.get(e.source);
              const t = byId.get(e.target);
              return (
                <li key={e.id}>
                  <button onClick={() => onSelect(e.source)}>{displayName(s, e.source)}</button>
                  <span className={`ek ek-${e.kind}`}>{VERB[e.kind] ?? e.kind}</span>
                  <button onClick={() => onSelect(e.target)}>{displayName(t, e.target)}</button>
                </li>
              );
            })}
          </ul>
        </section>
      </div>
    </aside>
  );
}
