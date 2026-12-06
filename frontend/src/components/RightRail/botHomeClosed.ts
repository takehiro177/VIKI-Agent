/** The Checker's verdicts of the closed cards Bot Home shows. `useKanbanRead` keeps no body of a
 * done or cancelled card, so this reads them: only while `active` (the Closed group is open on a
 * Home that is on screen), only the refs it is given (the rows drawn), one note at a time, and a
 * body again only when its listed modified time moved. */
import { useEffect, useRef, useState } from "react";
import type { VaultApi } from "../../state/vaultApi";
import { type CardRead, readCard } from "../Kanban/kanbanBody";

export interface ClosedBodiesInput {
  api: Partial<Pick<VaultApi, "note">>;
  workspaceId: string;
  /** The closed rows on screen, in order. */
  refs: readonly string[];
  /** The listing's modified time by ref. */
  modified: ReadonlyMap<string, number>;
  active: boolean;
}

interface Held {
  at: number | undefined;
  read: CardRead;
}

const NONE: ReadonlyMap<string, CardRead> = new Map();

export function useClosedBodies({
  api,
  workspaceId,
  refs,
  modified,
  active,
}: ClosedBodiesInput): ReadonlyMap<string, CardRead> {
  const [shown, setShown] = useState<{
    workspaceId: string;
    bodies: ReadonlyMap<string, CardRead>;
  } | null>(null);
  const held = useRef<{ workspaceId: string; map: Map<string, Held> }>({
    workspaceId,
    map: new Map(),
  });
  // The caller's list and map are new objects on every render; only their content may restart a pass.
  const latest = useRef({ refs, modified });
  latest.current = { refs, modified };
  const refsKey = refs.join("\n");
  const timesKey = refs.map((ref) => modified.get(ref) ?? "").join(",");
  const { note } = api;

  // biome-ignore lint/correctness/useExhaustiveDependencies: refsKey and timesKey stand for the lists
  useEffect(() => {
    if (!active || !note) return;
    if (held.current.workspaceId !== workspaceId) {
      held.current = { workspaceId, map: new Map() };
    }
    const cache = held.current.map;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      for (const ref of latest.current.refs) {
        const at = latest.current.modified.get(ref);
        const have = cache.get(ref);
        if (have && have.at === at) continue;
        let raw: Record<string, unknown>;
        try {
          raw = await note(workspaceId, ref, signal);
        } catch {
          return;
        }
        const read = readCard(raw);
        if (signal.aborted || read === null) return;
        cache.set(ref, { at, read });
        setShown({
          workspaceId,
          bodies: new Map([...cache].map(([key, value]) => [key, value.read])),
        });
      }
    })();
    return () => controller.abort();
  }, [active, note, workspaceId, refsKey, timesKey]);

  return shown?.workspaceId === workspaceId ? shown.bodies : NONE;
}
