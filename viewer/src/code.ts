import hljs from "highlight.js/lib/core";
import python from "highlight.js/lib/languages/python";

hljs.registerLanguage("python", python);

/** Card code metrics; must match `.card-code` in styles.css. */
export const CODE_LINE_H = 16;
export const CODE_CHAR_W = 6.95;

/** Removes the indentation shared by every non-blank line and expands tabs. */
export function dedent(text: string): string {
  const lines = text.replace(/\t/g, "    ").split("\n");
  const indents = lines.filter((l) => l.trim()).map((l) => l.match(/^ */)![0].length);
  const cut = indents.length ? Math.min(...indents) : 0;
  return cut ? lines.map((l) => l.slice(cut)).join("\n") : lines.join("\n");
}

export function escape(text: string): string {
  return text.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
}

const cache = new Map<string, string>();

/** Already-highlighted HTML for a snippet, if it was highlighted before. */
export function cachedHighlight(source: string): string | undefined {
  return cache.get(source);
}

/** Syntax-highlighted HTML for a snippet, cached by source text. */
export function highlight(source: string): string {
  const hit = cache.get(source);
  if (hit !== undefined) return hit;
  let html: string;
  try {
    html = hljs.highlight(source, { language: "python", ignoreIllegals: true }).value;
  } catch {
    html = escape(source);
  }
  if (cache.size > 4000) cache.clear();
  cache.set(source, html);
  return html;
}

let worker: Worker | null | undefined;
let nextId = 0;
const pending = new Map<number, { code: string; done: (html: string) => void }[]>();
const inFlight = new Map<string, number>();

function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = new Worker(new URL("./hl.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (ev: MessageEvent<{ id: number; html: string }>) => {
      const waiters = pending.get(ev.data.id) ?? [];
      pending.delete(ev.data.id);
      if (!waiters.length) return;
      inFlight.delete(waiters[0].code);
      if (cache.size > 4000) cache.clear();
      cache.set(waiters[0].code, ev.data.html);
      for (const w of waiters) w.done(ev.data.html);
    };
    worker.onerror = () => {
      worker = null;
    };
  } catch {
    worker = null;
  }
  return worker;
}

/**
 * Highlighted HTML for a snippet, computed in a worker; calls `done` once it is ready (at once if cached).
 * Returns a cancel function. Falls back to highlighting on the main thread when workers are unavailable.
 */
export function highlightLater(source: string, done: (html: string) => void): () => void {
  const hit = cache.get(source);
  if (hit !== undefined) {
    done(hit);
    return () => undefined;
  }
  const w = getWorker();
  if (!w) return queueDraw(() => done(highlight(source)));
  let cancelled = false;
  const waiter = { code: source, done: (html: string) => !cancelled && done(html) };
  const id = inFlight.get(source);
  if (id !== undefined) pending.get(id)!.push(waiter);
  else {
    const nid = ++nextId;
    inFlight.set(source, nid);
    pending.set(nid, [waiter]);
    w.postMessage({ id: nid, code: source });
  }
  return () => {
    cancelled = true;
  };
}

/** Zoom at which card code is drawn as real text: small text stays legible longer on high-density screens. */
export function codeZoom(): number {
  const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
  return Math.min(0.4, Math.max(0.25, 0.55 / dpr));
}

type Shape = { indent: number; len: number; kind: "kw" | "str" | "com" | "dec" | "plain" };

/** Per-line outline of a snippet: indentation, length and the dominant kind of the line. */
export function codeShape(code: string): Shape[] {
  return code.split("\n").map((line) => {
    const indent = line.length - line.trimStart().length;
    const t = line.trim();
    let kind: Shape["kind"] = "plain";
    if (t.startsWith("#")) kind = "com";
    else if (t.startsWith("@")) kind = "dec";
    else if (/^(def|async|class|return|if|elif|else|for|while|try|except|finally|with|raise|import|from)\b/.test(t)) kind = "kw";
    else if (/^[rbfu]*["']/.test(t)) kind = "str";
    return { indent, len: t.length, kind };
  });
}

const urgentQueue: (() => void)[] = [];
const drawQueue: (() => void)[] = [];
let drawScheduled = false;

/**
 * Runs small jobs a few milliseconds per frame, so mounting or restyling many cards never blocks panning.
 * Urgent jobs (things on screen) run before the rest.
 */
export function queueDraw(job: () => void, urgent = false): () => void {
  let cancelled = false;
  (urgent ? urgentQueue : drawQueue).push(() => {
    if (!cancelled) job();
  });
  if (!drawScheduled) {
    drawScheduled = true;
    requestAnimationFrame(function flush() {
      const until = performance.now() + 6;
      while ((urgentQueue.length || drawQueue.length) && performance.now() < until) (urgentQueue.shift() ?? drawQueue.shift())!();
      if (urgentQueue.length || drawQueue.length) requestAnimationFrame(flush);
      else drawScheduled = false;
    });
  }
  return () => {
    cancelled = true;
  };
}
