import { useSyncExternalStore } from "react";

export type Mark = { lines: number[]; names: string[] };

const marks = new Map<string, Mark>();
const listeners = new Map<string, Set<() => void>>();

export function setMarks(next: Map<string, Mark>) {
  const touched = new Set<string>([...marks.keys(), ...next.keys()]);
  marks.clear();
  next.forEach((v, k) => marks.set(k, v));
  touched.forEach((id) => listeners.get(id)?.forEach((l) => l()));
}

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

export function markNames(html: string, names: string[]): string {
  const words = names.filter((n) => /^\w+$/.test(n));
  if (!words.length) return html;
  const re = new RegExp(`\\b(${words.map(escapeRe).join("|")})\\b`, "g");
  return html
    .split(/(<[^>]+>)/)
    .map((part) => (part.startsWith("<") ? part : part.replace(re, '<mark class="use">$1</mark>')))
    .join("");
}
