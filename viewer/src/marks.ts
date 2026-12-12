import { useSyncExternalStore } from "react";

/** What to mark inside one card's code: line indexes (0-based, relative to the card) and names. */
export type Mark = { lines: number[]; names: string[] };

const marks = new Map<string, Mark>();
const listeners = new Map<string, Set<() => void>>();

/** Replaces all marks and notifies only the cards whose marks changed. */
export function setMarks(next: Map<string, Mark>) {
  const touched = new Set<string>([...marks.keys(), ...next.keys()]);
  marks.clear();
  next.forEach((v, k) => marks.set(k, v));
  touched.forEach((id) => listeners.get(id)?.forEach((l) => l()));
}

/** Marks for one card; the card re-renders only when its own marks change. */
export function useMark(id: string): Mark | undefined {
  return useSyncExternalStore(
    (cb) => {
      const set = listeners.get(id) ?? listeners.set(id, new Set()).get(id)!;
      set.add(cb);
      return () => set.delete(cb);
    },
    () => marks.get(id),
  );
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Wraps whole-word occurrences of the names in highlighted HTML with <mark>, touching text only (never tags). */
export function markNames(html: string, names: string[]): string {
  const words = names.filter((n) => /^\w+$/.test(n));
  if (!words.length) return html;
  const re = new RegExp(`\\b(${words.map(escapeRe).join("|")})\\b`, "g");
  return html
    .split(/(<[^>]+>)/)
    .map((part) => (part.startsWith("<") ? part : part.replace(re, '<mark class="use">$1</mark>')))
    .join("");
}
