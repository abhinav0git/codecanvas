import { Handle, Position, useStore, ViewportPortal, type Node, type NodeProps } from "@xyflow/react";
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import { cachedHighlight, CODE_CHAR_W, CODE_LINE_H, codeShape, codeZoom, escape, highlightLater, queueDraw } from "./code";
import { markNames, useMark } from "./marks";
import { cardCode } from "./layout";
import { thumbItems } from "./thumbs";
import { useDraggingFrame } from "./tiles";
import type { GFile, GNode } from "./types";

export type FileData = { node: GNode; file?: GFile; counts: string; pulse: boolean; hue?: number; detailed?: boolean };
export type CardData = { node: GNode; pulse: boolean; label?: string; uses?: string[]; usedBy?: number; body?: string };

/** Short kind word shown on cards whose preview does not already say what they are. */
const KIND_WORD: Record<string, string> = {
  constant: "const",
  variable: "var",
  main: "script",
};

const SHOWN_TAGS = ["entrypoint", "async", "property", "staticmethod", "classmethod"];
const TAG_WORD: Record<string, string> = { entrypoint: "entry", staticmethod: "static", classmethod: "classmethod" };

function Handles() {
  return (
    <>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </>
  );
}

function Meta({ n, usedBy }: { n: GNode; usedBy?: number }) {
  const tags = SHOWN_TAGS.filter((t) => n.tags.includes(t));
  const word = KIND_WORD[n.kind];
  if (!tags.length && !word && !usedBy) return null;
  return (
    <span className="card-meta">
      {usedBy ? <span className="meta-hub" title="Shared helper: its lines are hidden by default">used by {usedBy}</span> : null}
      {tags.map((t) => (
        <span key={t} className={`meta-${t}`}>
          {TAG_WORD[t] ?? t}
        </span>
      ))}
      {!tags.length && word && <span>{word}</span>}
    </span>
  );
}

/** Zoom below which no cards are mounted and each file is drawn as one picture; must match App. */
export const OVERVIEW_ZOOM = 0.2;
/** Longest side of a file picture, in canvas pixels. */
const THUMB_MAX_PX = 4096;
const THUMB_SCALE = [0.05, 0.14, 0.3];

/**
 * The whole file drawn once on a small canvas: card boxes and the shape of their code. Used only for the file being
 * dragged at outline zooms; every other file is drawn by the shared tiles.
 */
function FileThumb({ id, w, h }: { id: string; w: number; h: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  // three sharpness steps: far out every file is a few pixels wide and a coarse picture is enough
  const tier = useStore((s) => (s.transform[2] < 0.08 ? 0 : s.transform[2] < OVERVIEW_ZOOM ? 1 : 2));
  useEffect(
    () =>
      queueDraw(() => {
        const el = ref.current;
        const items = thumbItems(id);
        if (!el || !items) return;
        const scale = Math.min(THUMB_SCALE[tier], THUMB_MAX_PX / Math.max(w, h));
        el.width = Math.max(1, Math.round(w * scale));
        el.height = Math.max(1, Math.round(h * scale));
        const ctx = el.getContext("2d")!;
        const css = getComputedStyle(el);
        const col = (v: string) => css.getPropertyValue(v).trim();
        const colour = { kw: col("--shape-kw"), str: col("--shape-str"), com: col("--shape-com"), dec: col("--shape-dec"), plain: col("--shape-plain") };
        ctx.scale(scale, scale);
        for (const it of items) {
          ctx.fillStyle = it.kind === "cls" ? col("--class-bg") : col("--surface");
          ctx.strokeStyle = it.kind === "cls" ? col("--class-line") : col("--line");
          ctx.lineWidth = 1 / scale;
          ctx.beginPath();
          ctx.roundRect(it.x, it.y, it.w, it.h, it.kind === "cls" ? 12 : 9);
          ctx.fill();
          ctx.stroke();
          if (!it.code) continue;
          // card name bar (cards show their own names once mounted), then one bar per line of code
          if (tier < 2 && it.kind === "card") {
            ctx.fillStyle = col("--fg-2");
            ctx.fillRect(it.x + 12, it.y + 13, Math.min(it.w - 24, 140), 10);
          }
          const top = it.y + it.top;
          codeShape(it.code).forEach((l, i) => {
            if (!l.len || top + (i + 1) * CODE_LINE_H > it.y + it.h) return;
            ctx.fillStyle = colour[l.kind];
            ctx.fillRect(it.x + 12 + l.indent * CODE_CHAR_W, top + i * CODE_LINE_H + 4, Math.min(l.len * CODE_CHAR_W, it.w - 24), 8);
          });
        }
      }),
    [id, w, h, tier],
  );
  return <canvas ref={ref} className="file-thumb" aria-hidden />;
}

export const FileFrame = memo(function FileFrame({ data, width, height }: NodeProps<Node<FileData>>) {
  const { node, file, counts, pulse } = data;
  const outline = useStore((s) => s.transform[2] < CODE_ZOOM);
  // the tiles draw every file at these zooms, except the one being dragged, which draws itself
  const dragged = useDraggingFrame() === node.id;
  const slash = node.file.lastIndexOf("/");
  const dir = slash >= 0 ? node.file.slice(0, slash + 1) : "";
  return (
    <div className={`frame file-frame${file?.error ? " has-error" : ""}${pulse ? " pulse" : ""}${data.detailed ? " has-cards" : ""}${dragged ? " dragged" : ""}`}>
      <Handles />
      {outline && dragged && width && height ? <FileThumb id={node.id} w={width} h={height} /> : null}
      <div className="frame-head">
        <div className="frame-title">
          {dir && (
            <span className="folder-pill" style={{ "--hue": data.hue ?? 220 } as CSSProperties}>
              {dir.replace(/\/$/, "")}
            </span>
          )}
          <span className="frame-name">{node.name}</span>
        </div>
        <div className="frame-meta">
          {file?.error ? (
            <span className="frame-error" title={file.error}>
              Can’t parse this file. Showing the last version that parsed.
            </span>
          ) : (
            counts
          )}
        </div>
      </div>
    </div>
  );
});

export const ClassFrame = memo(function ClassFrame({ data }: NodeProps<Node<CardData>>) {
  const { node, pulse, body } = data;
  const bases = node.signature.match(/^class \w+(\(.*\))?$/)?.[1] ?? "";
  return (
    <div className={`frame class-frame${pulse ? " pulse" : ""}`}>
      <Handles />
      <div className="class-head">
        <span className="kw">class</span>
        <span className="class-name">{node.name}</span>
        <span className="class-bases">{bases}</span>
        <Meta n={node} />
      </div>
      {body && (
        <div className="class-body">
          <CodeBlock code={body} id={`${node.id}#body`} />
        </div>
      )}
    </div>
  );
});

export const CODE_ZOOM = codeZoom();
function CodeBlock({ code, id }: { code: string; id: string }) {
  const wantText = useStore((s) => s.transform[2] >= CODE_ZOOM);
  // cards swap between outline and text a few at a time, so crossing the zoom threshold with many cards
  // on screen spreads the work over several frames instead of one long stall
  const [readable, setReadable] = useState(wantText);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (wantText === readable) return;
    const el = ref.current?.getBoundingClientRect();
    const onScreen = !!el && el.bottom > 0 && el.right > 0 && el.top < window.innerHeight && el.left < window.innerWidth;
    return queueDraw(() => flushSync(() => setReadable(wantText)), onScreen);
  }, [wantText, readable]);
  const mark = useMark(id);
  // plain text first, colours a few cards per frame: many big cards appearing at once never block panning
  const [coloured, setColoured] = useState<string | undefined>(() => cachedHighlight(code));
  useEffect(() => {
    const hit = cachedHighlight(code);
    setColoured(hit);
    if (!readable || hit) return;
    return highlightLater(code, setColoured);
  }, [readable, code]);
  const html = useMemo(() => {
    if (!readable) return "";
    const base = coloured ?? escape(code);
    return mark?.names.length ? markNames(base, mark.names) : base;
  }, [readable, code, coloured, mark]);
  // zoomed out, the file picture underneath draws the code; the card is only a box to click and mark
  if (!readable)
    return (
      <div className="card-code-wrap ghost" ref={ref} style={{ height: code.split("\n").length * CODE_LINE_H }}>
        {mark?.lines.map((i) => (
          <div key={i} className="code-line-mark" style={{ top: i * CODE_LINE_H }} aria-hidden />
        ))}
      </div>
    );
  return (
    <div className="card-code-wrap" ref={ref}>
      {mark?.lines.map((i) => (
        <div key={i} className="code-line-mark" style={{ top: i * CODE_LINE_H }} aria-hidden />
      ))}
      <pre className="card-code">
        <code dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
    </div>
  );
}

export const Card = memo(function Card({ data }: NodeProps<Node<CardData>>) {
  const { node, pulse, label, uses, usedBy } = data;
  const { code, more } = useMemo(() => cardCode(node), [node]);
  return (
    <div className="card-wrap">
      <div className={`card kind-${node.kind}${node.tags.includes("entrypoint") ? " entry" : ""}`}>
        <Handles />
        <div className="card-head">
          <span className="kind-dot" aria-hidden />
          <span className="card-name" title={node.qualname}>
            {label ?? node.name}
          </span>
          <Meta n={node} usedBy={usedBy} />
        </div>
        <CodeBlock code={code} id={node.id} />
        {more > 0 && <div className="card-more">… {more.toLocaleString()} more lines · click to read all</div>}
        {uses && uses.length > 0 && (
          <div className="card-uses" title={`Shared helpers used here: ${uses.join(", ")}`}>
            uses {uses.slice(0, 3).join(" · ")}
            {uses.length > 3 && ` +${uses.length - 3}`}
          </div>
        )}
      </div>
      {pulse && <span className="pulse-ring" aria-hidden />}
    </div>
  );
});

export const MissingCard = memo(function MissingCard({ data }: NodeProps<Node<CardData>>) {
  const { node } = data;
  return (
    <div className="card-wrap">
      <div className="card kind-missing">
        <Handles />
        <div className="card-head">
          <span className="kind-dot" aria-hidden />
          <span className="card-name">{node.name}</span>
          <span className="card-meta">missing</span>
        </div>
        <pre className="card-sig">{node.qualname}</pre>
        <div className="card-doc">Referenced, but not defined anywhere in the repo.</div>
      </div>
    </div>
  );
});

export type FolderData = { path: string; depth: number; hue: number };

/** A folder box, drawn behind its files; its label is drawn above everything by FolderLabels. */
export const FolderBox = memo(function FolderBox({ data }: NodeProps<Node<FolderData>>) {
  return <div className={`folder-box depth-${Math.min(data.depth, 4)}`} style={{ "--hue": data.hue } as CSSProperties} />;
});

/** x, y: the folder box's top-left corner (x already inset); w: room for the label. */
export type FolderLabel = { id: string; x: number; y: number; w: number; path: string; depth: number; hue: number };

/** Height a folder box keeps free above its files for the label (FOLDER_HEAD in foldermap.ts). */
const LABEL_ROOM = 72;

/**
 * Folder names above the files, never smaller than 13px on screen however far out you zoom.
 * A folder is named once it is wide enough on screen and its name does not cover another, so labels never pile up.
 */
export const FolderLabels = memo(function FolderLabels({ labels, active, onSelect }: {
  labels: FolderLabel[];
  /** The selected folder, DIR-prefixed like the label ids. */
  active?: string | null;
  onSelect?: (path: string) => void;
}) {
  // half steps of 1/zoom: zooming restyles these few labels a handful of times, not every frame
  const k = useStore((s) => Math.max(1, Math.round(2 / s.transform[2]) / 2));
  // a label shows when its folder is wide enough on screen and it does not cover a label already shown
  // (outer folders come first, so they win)
  // the label sits in the box's header strip while it fits there; once it is taller than the strip it moves above
  // the box like a tab, so it never covers the titles of the files inside
  const h = 22 * k;
  const top = (y: number) => (h + 16 <= LABEL_ROOM - 8 ? y + 16 : y - h - 4 * k);
  const visible = useMemo(() => {
    const placed: { x: number; y: number; w: number; h: number }[] = [];
    const out = new Set<string>();
    for (const l of labels) {
      if (l.w / k < 120) continue;
      const box = { x: l.x, y: top(l.y), w: Math.min(l.w, (l.path.length * 7.6 + 18) * k), h };
      if (placed.some((p) => box.x < p.x + p.w + 8 * k && p.x < box.x + box.w + 8 * k && box.y < p.y + p.h + 6 * k && p.y < box.y + box.h + 6 * k)) continue;
      placed.push(box);
      out.add(l.id);
    }
    return out;
  }, [labels, k]);
  return (
    <ViewportPortal>
      <div className="folder-labels" style={{ "--k": k } as CSSProperties}>
        {labels.map((l) => {
          if (!visible.has(l.id)) return null;
          const slash = l.path.lastIndexOf("/");
          return (
            <button
              key={l.id}
              className={`folder-label nopan nodrag${active === l.id ? " active" : ""}`}
              style={{ transform: `translate(${l.x}px, ${top(l.y)}px)`, maxWidth: l.w, "--hue": l.hue } as CSSProperties}
              onClick={() => onSelect?.(l.path)}
              title={`${l.path}/ · what it depends on and what uses it`}
            >
              {slash >= 0 && <span className="folder-parent">{l.path.slice(0, slash + 1)}</span>}
              {l.path.slice(slash + 1)}
            </button>
          );
        })}
      </div>
    </ViewportPortal>
  );
});

export const nodeTypes = { file: FileFrame, cls: ClassFrame, card: Card, missing: MissingCard, folder: FolderBox };
