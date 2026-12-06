import { useCallback, useEffect, useRef, useState } from "react";
import { type CodeApi, CodeApiError, type TreeEntry } from "../../clients/code/codeApi";

export type Dir = {
  phase: "loading" | "ready" | "error";
  entries: TreeEntry[];
  truncated: boolean;
  code: string;
};

const failed = (error: unknown): Dir => ({
  phase: "error",
  entries: [],
  truncated: false,
  code: error instanceof CodeApiError ? error.code : "unavailable",
});

/** Folder listings of one code workspace. `load` shows a loading row and reads one folder;
 * `reload` re-reads folders one at a time and keeps the old entries on screen until each answer,
 * so a refresh adds at most one tree request in flight. `auto` (default) resets and reads the
 * root whenever the api or the workspace changes. */
export function useDirListing(api: CodeApi, workspaceId: string, opts?: { auto?: boolean }) {
  const auto = opts?.auto ?? true;
  const [dirs, setDirs] = useState<Record<string, Dir>>({});
  const controllers = useRef(new Map<string, AbortController>());
  const queue = useRef<{ reading: AbortController | null } | null>(null);

  const load = useCallback(
    (path: string) => {
      const controller = new AbortController();
      controllers.current.get(path)?.abort();
      controllers.current.set(path, controller);
      const current = () => controllers.current.get(path) === controller;
      setDirs((all) => ({
        ...all,
        [path]: { phase: "loading", entries: [], truncated: false, code: "" },
      }));
      api.tree(workspaceId, path, controller.signal).then(
        (tree) => {
          if (!current()) return;
          setDirs((all) => ({
            ...all,
            [path]: { phase: "ready", entries: tree.entries, truncated: tree.truncated, code: "" },
          }));
        },
        (error: unknown) => {
          if (!current() || controller.signal.aborted) return;
          setDirs((all) => ({ ...all, [path]: failed(error) }));
        },
      );
    },
    [api, workspaceId],
  );

  const reload = useCallback(
    (paths: readonly string[]) => {
      // The superseded queue's request is aborted now, not when the new queue reaches its path,
      // so a refresh never leaves two tree requests in flight.
      queue.current?.reading?.abort();
      const token: { reading: AbortController | null } = { reading: null };
      queue.current = token;
      void (async () => {
        for (const path of paths) {
          if (queue.current !== token) return;
          const controller = new AbortController();
          controllers.current.get(path)?.abort();
          controllers.current.set(path, controller);
          token.reading = controller;
          try {
            const tree = await api.tree(workspaceId, path, controller.signal);
            if (queue.current !== token || controllers.current.get(path) !== controller) continue;
            setDirs((all) => ({
              ...all,
              [path]: {
                phase: "ready",
                entries: tree.entries,
                truncated: tree.truncated,
                code: "",
              },
            }));
          } catch (error) {
            if (queue.current !== token || controller.signal.aborted) continue;
            setDirs((all) => ({ ...all, [path]: failed(error) }));
          }
        }
      })();
    },
    [api, workspaceId],
  );

  useEffect(() => {
    const running = controllers.current;
    setDirs({});
    if (auto) load("");
    return () => {
      queue.current = null;
      for (const controller of running.values()) controller.abort();
      running.clear();
    };
  }, [load, auto]);

  return { dirs, load, reload };
}
