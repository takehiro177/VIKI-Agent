import { useEffect, useRef, useState } from "react";
import type { CodeApi } from "../../clients/code/codeApi";
import { FILE_DRAG_TYPE } from "../Panes/paneDrop";
import "./FileTree.css";
import { useDirListing } from "./useDirListing";

const childRef = (parent: string, name: string) => (parent ? `${parent}/${name}` : name);

export function FileTree({
  api,
  workspaceId,
  selected,
  onSelectFile,
  refreshKey = 0,
}: {
  api: CodeApi;
  workspaceId: string;
  selected: string | null;
  onSelectFile: (ref: string) => void;
  /** A change reads the listed folders again; the open ones stay open. */
  refreshKey?: number;
}) {
  const { dirs, load, reload } = useDirListing(api, workspaceId);
  const seenKey = useRef(refreshKey);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new api or workspace starts with every folder closed
  useEffect(() => {
    setOpen(new Set());
  }, [api, workspaceId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new key reads again.
  useEffect(() => {
    if (seenKey.current === refreshKey) return;
    seenKey.current = refreshKey;
    reload(Object.keys(dirs));
  }, [refreshKey]);

  function toggle(ref: string) {
    const expanding = !open.has(ref);
    setOpen((was) => {
      const next = new Set(was);
      if (expanding) next.add(ref);
      else next.delete(ref);
      return next;
    });
    if (expanding && (!dirs[ref] || dirs[ref].phase === "error")) load(ref);
  }

  function renderDir(path: string) {
    const dir = dirs[path];
    if (!dir || dir.phase === "loading") return null;
    if (dir.phase === "error") {
      return (
        <>
          <p role="alert">
            {dir.code === "root_unavailable"
              ? "The folder is not where it was registered."
              : "Couldn't read this folder."}
          </p>
          <button type="button" className="btn txt sm" onClick={() => load(path)}>
            Retry
          </button>
        </>
      );
    }
    return (
      <>
        {dir.entries.length === 0 && <p>Empty folder</p>}
        <ul>
          {dir.entries.map((entry) => {
            const ref = childRef(path, entry.name);
            if (entry.type === "dir") {
              const expanded = open.has(ref);
              return (
                <li key={entry.name}>
                  <button
                    type="button"
                    className="file-tree-row"
                    aria-expanded={expanded}
                    aria-current={selected === ref ? "true" : undefined}
                    onClick={() => toggle(ref)}
                  >
                    <svg
                      className="ico"
                      width="16"
                      height="16"
                      viewBox="0 0 16 16"
                      aria-hidden="true"
                      focusable="false"
                    >
                      <path
                        d={expanded ? "M2 7V3h5l2 2h5v2 M2 7h13l-2 7H2z" : "M2 3h5l2 2h5v9H2z"}
                      />
                    </svg>
                    {entry.name}
                  </button>
                  {expanded && renderDir(ref)}
                </li>
              );
            }
            if (entry.type === "file") {
              return (
                <li key={entry.name}>
                  <button
                    type="button"
                    className="file-tree-row"
                    aria-current={selected === ref ? "true" : undefined}
                    draggable
                    onDragStart={(event) =>
                      event.dataTransfer.setData(
                        FILE_DRAG_TYPE,
                        JSON.stringify({ workspace_id: workspaceId, ref }),
                      )
                    }
                    onClick={() => onSelectFile(ref)}
                  >
                    <svg
                      className="ico"
                      width="16"
                      height="16"
                      viewBox="0 0 16 16"
                      aria-hidden="true"
                      focusable="false"
                    >
                      <path d="M3 2h6l4 4v8H3z M9 2v4h4" />
                    </svg>
                    {entry.name}
                  </button>
                </li>
              );
            }
            return <li key={entry.name}>{entry.name}</li>;
          })}
        </ul>
        {dir.truncated && <p>Showing the first 2,000 entries.</p>}
      </>
    );
  }

  return <div className="workbench-tree">{renderDir("")}</div>;
}
