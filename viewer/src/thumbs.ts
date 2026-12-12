export type ThumbItem = { id: string; x: number; y: number; w: number; h: number; kind: "card" | "cls"; code?: string; top: number };

let source: (moduleId: string) => ThumbItem[] | undefined = () => undefined;

export function setThumbSource(fn: (moduleId: string) => ThumbItem[] | undefined) {
  source = fn;
}

export function thumbItems(moduleId: string): ThumbItem[] | undefined {
  return source(moduleId);
}
