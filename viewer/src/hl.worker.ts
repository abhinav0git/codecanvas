/// <reference lib="webworker" />
import hljs from "highlight.js/lib/core";
import python from "highlight.js/lib/languages/python";

hljs.registerLanguage("python", python);

function escape(text: string): string {
  return text.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
}

/** Highlights card code off the main thread, so colouring many cards never stalls panning. */
self.onmessage = (ev: MessageEvent<{ id: number; code: string }>) => {
  const { id, code } = ev.data;
  let html: string;
  try {
    html = hljs.highlight(code, { language: "python", ignoreIllegals: true }).value;
  } catch {
    html = escape(code);
  }
  (self as unknown as Worker).postMessage({ id, html });
};
