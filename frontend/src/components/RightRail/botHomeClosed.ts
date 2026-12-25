/** The Verifier's verdicts of the closed cards Bot Home shows. `useKanbanRead` keeps no body of a
 * done or cancelled card, so this reads them: only while `active` (the Closed group is open on a
 * Home that is on screen), only the refs it is given (the rows drawn), one note at a time, and a
 * body again only when its listed modified time moved. A failed read skips that row only, and the
 * next `cue` tries the rows still without a body. */
import { useEffect, useRef, useState } from "react";
import type { VaultApi } from "../../state/vaultApi";
import { withProofKeys } from "../Kanban/cardChecks";
import { type CardRead, readCard } from "../Kanban/kanbanBody";

export interface ClosedBodiesInput {
  api: Partial<Pick<VaultApi, "note">>;
  workspaceId: string;
  refs: readonly string[];
  /** The listing's modified time by ref. */
  modified: ReadonlyMap<string, number>;
  active: boolean;
  /** A refresh cue: a new value starts a pass, which reads the rows that have no body yet. */
  cue?: string;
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
  cue,
}: ClosedBodiesInput): ReadonlyMap<string, CardRead> {
  const [shown, setShown] = useState<{
    workspaceId: string;
    bodies: ReadonlyMap<string, Held>;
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

  // biome-ignore lint/correctness/useExhaustiveDependencies: refsKey and timesKey stand for the lists, and cue only restarts a pass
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
        cache.delete(ref);
        let raw: Record<string, unknown>;
        try {
          raw = await note(workspaceId, ref, signal);
        } catch {
          continue; // this row has no verdict until a later pass; the others still read
        }
        const read = readCard(raw);
        if (signal.aborted) return;
        if (read === null) continue;
        const keyed = await withProofKeys(read);
        if (signal.aborted) return;
        cache.set(ref, { at, read: keyed });
        setShown({
          workspaceId,
          bodies: new Map(cache),
        });
      }
    })();
    return () => controller.abort();
  }, [active, note, workspaceId, refsKey, timesKey, cue]);

  if (shown?.workspaceId !== workspaceId) return NONE;
  const current = new Map<string, CardRead>();
  for (const ref of refs) {
    const row = shown.bodies.get(ref);
    if (row && row.at === modified.get(ref)) current.set(ref, row.read);
  }
  return current;
}
