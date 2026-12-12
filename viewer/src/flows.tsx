import { useEffect, useMemo, useRef, useState } from "react";
import type { Entry, Story } from "./story";

const GROUP_NAME: Record<Entry["group"], string> = { main: "Scripts and mains", route: "Routes and handlers", test: "Tests" };

/**
 * The Flows menu: every place a run starts (mains, routes, tests) and the stories saved in the repo. Picking one
 * plays it as a numbered path on the canvas.
 */
export function FlowsMenu({
  entries,
  stories,
  recording,
  onPlay,
  onPlayStory,
  onRecord,
  onDeleteStory,
}: {
  entries: Entry[];
  stories: Story[];
  recording: boolean;
  onPlay: (id: string) => void;
  onPlayStory: (s: Story) => void;
  onRecord: () => void;
  onDeleteStory: (s: Story) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  /** folder: grouped by file in folder order, then source order; steps: longest flows first. */
  const [sort, setSort] = useState<"folder" | "steps">(() => (localStorage.getItem("cc.flowSort") === "steps" ? "steps" : "folder"));
  const pickSort = (v: "folder" | "steps") => {
    setSort(v);
    localStorage.setItem("cc.flowSort", v);
  };
  const [confirming, setConfirming] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);

  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const hit = (s: string) => words.every((w) => s.toLowerCase().includes(w));
    const list = entries.filter((e) => hit(`${e.label} ${e.file}`));
    if (sort === "steps") list.sort((a, b) => b.steps - a.steps || a.file.localeCompare(b.file) || a.line - b.line);
    return list.slice(0, 300);
  }, [entries, q, sort]);
  const groups = (["main", "route", "test"] as const).map((g) => [g, shown.filter((e) => e.group === g)] as const).filter(([, l]) => l.length);
  const savedShown = stories.filter((s) => !q || s.title.toLowerCase().includes(q.toLowerCase()));

  return (
    <div className="flows" ref={box}>
      <button className={`btn${open ? " on" : ""}`} onClick={() => setOpen((o) => !o)} aria-expanded={open} title="Play a flow from where a run starts">
        Flows
      </button>
      {open && (
        <div className="flows-menu" role="dialog" aria-label="Flows">
          <input autoFocus placeholder="Find an entry point or story" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="flows-sort" role="group" aria-label="Sort flows">
            <span>Sort</span>
            {(["folder", "steps"] as const).map((v) => (
              <button key={v} className={`level-btn${sort === v ? " on" : ""}`} aria-pressed={sort === v} onClick={() => pickSort(v)}>
                {v === "folder" ? "By folder" : "Most steps"}
              </button>
            ))}
          </div>
          <div className="flows-scroll">
            <button
              className="flows-record"
              onClick={() => {
                onRecord();
                setOpen(false);
              }}
            >
              {recording ? "Stop recording" : "Record a story: click cards in order"}
            </button>
            {savedShown.length > 0 && (
              <section>
                <h5>Saved stories</h5>
                {savedShown.map((s) => (
                  <div key={s.title} className="flows-item">
                    <button
                      onClick={() => {
                        onPlayStory(s);
                        setOpen(false);
                      }}
                    >
                      <span className="flows-name">{s.title}</span>
                      <span className="flows-file">{s.steps.length} steps</span>
                    </button>
                    {confirming === s.title ? (
                      <button
                        className="flows-del confirm"
                        onClick={() => {
                          onDeleteStory(s);
                          setConfirming(null);
                        }}
                      >
                        Delete
                      </button>
                    ) : (
                      <button className="flows-del" onClick={() => setConfirming(s.title)} aria-label={`Delete story ${s.title}`} title="Delete">
                        ×
                      </button>
                    )}
                  </div>
                ))}
              </section>
            )}
            {groups.map(([g, list]) => (
              <section key={g}>
                <h5>
                  {GROUP_NAME[g]} <span className="count">{list.length}</span>
                </h5>
                {list.map((e, i) => (
                  <div key={e.id}>
                    {sort === "folder" && (i === 0 || list[i - 1].file !== e.file) && <div className="flows-filehead">{e.file}</div>}
                    <div className="flows-item">
                      <button
                        onClick={() => {
                          onPlay(e.id);
                          setOpen(false);
                        }}
                      >
                        <span className="flows-name">{e.label}</span>
                        <span className="flows-file">
                          {sort === "folder" ? `line ${e.line}` : e.file} · {e.steps} steps
                        </span>
                      </button>
                    </div>
                  </div>
                ))}
              </section>
            ))}
            {!groups.length && !savedShown.length && <p className="flows-empty">No entry points match.</p>}
          </div>
        </div>
      )}
    </div>
  );
}
