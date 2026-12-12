import { DIR, type Dep } from "./levels";

/** Name to show for a folder (DIR-prefixed) or file module id. */
export type NameOf = (id: string) => string;

/** "Depends on" / "Used by" for a file or folder, grouped one level up; the same question the card panel answers. */
export function DepList({ title, deps, dir, nameOf, onPick }: {
  title: string;
  deps: Dep[];
  dir: "in" | "out";
  nameOf: NameOf;
  onPick: (id: string) => void;
}) {
  if (!deps.length) return null;
  const total = deps.reduce((a, d) => a + d.count, 0);
  const max = deps[0].count;
  return (
    <section>
      <h4>
        <span className={`dir-key dir-${dir}`} aria-hidden />
        {title}{" "}
        <span className="count dep-total">
          {total} {total === 1 ? "link" : "links"}
        </span>
      </h4>
      <ul className="edge-list dep-list">
        {deps.map((d) => (
          <li key={d.id}>
            <button onClick={() => onPick(d.id)}>
              <span className={d.id.startsWith(DIR) ? "dep-icon folder" : "dep-icon file"} aria-hidden />
              <span className="edge-name">
                <bdi>{nameOf(d.id)}</bdi>
              </span>
              <span className="dep-bar" style={{ width: `${Math.max(6, (d.count / max) * 48)}px` }} aria-hidden />
              <span className="edge-line">{d.count}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Details for a folder: what is inside, what it depends on and what depends on it. */
export function FolderPanel({ path, folders, files, fileCount, uses, usedBy, nameOf, onPick, onClose }: {
  path: string;
  folders: string[];
  files: string[];
  fileCount: number;
  uses: Dep[];
  usedBy: Dep[];
  nameOf: NameOf;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <aside className="panel" aria-label={`Details for folder ${path}`}>
      <header className="panel-head">
        <div className="panel-title">
          <div className="panel-kind">
            <span className="dep-icon folder" aria-hidden />
            Folder
            <span className="panel-tags">
              {fileCount} {fileCount === 1 ? "file" : "files"}
            </span>
          </div>
          <h3>{path}/</h3>
        </div>
        <button className="icon-btn" onClick={onClose} aria-label="Close details">
          <svg viewBox="0 0 16 16" aria-hidden>
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </header>
      <div className="panel-body">
        <DepList title="Used by" deps={usedBy} dir="in" nameOf={nameOf} onPick={onPick} />
        <DepList title="Depends on" deps={uses} dir="out" nameOf={nameOf} onPick={onPick} />
        {!uses.length && !usedBy.length && <p className="note">Nothing outside this folder calls into it, and it calls nothing outside.</p>}
        {folders.length + files.length > 0 && (
          <section>
            <h4>
              Contents <span className="count">{folders.length + files.length}</span>
            </h4>
            <ul className="edge-list">
              {[...folders.map((f) => DIR + f), ...files].map((id) => (
                <li key={id}>
                  <button onClick={() => onPick(id)}>
                    <span className={id.startsWith(DIR) ? "dep-icon folder" : "dep-icon file"} aria-hidden />
                    <span className="edge-name">
                      <bdi>{nameOf(id)}</bdi>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </aside>
  );
}
