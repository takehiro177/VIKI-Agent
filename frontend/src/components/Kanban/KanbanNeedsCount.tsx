import { useEffect, useMemo, useRef } from "react";
import type { BotRow } from "../../clients/messaging/botsApi";
import type { VaultApi } from "../../state/vaultApi";
import { cardRuns, kanbanLanes, needsYouSet } from "./kanbanCards";
import { type UseKanbanReadOptions, useKanbanRead } from "./useKanbanRead";

export interface KanbanNeedsCountProps {
  api: Pick<VaultApi, "entries" | "metadata"> & Partial<Pick<VaultApi, "note">>;
  workspaceId: string;
  /** The rail's Bots: their `card_runs` stand in for the Bots list `KanbanView` reads itself. */
  bots: readonly BotRow[];
  /** Session ids of the chats waiting on the owner; a card whose live run is one counts. */
  asking?: ReadonlySet<string>;
  changes: UseKanbanReadOptions["changes"];
  online: UseKanbanReadOptions["online"];
  /** `null` until the read is ready for this workspace and again on unmount. */
  onCount(count: number | null): void;
}

/** Renders nothing: counts what needs the owner in a workspace's Kanban (the same `needsYouSet`
 * rule `KanbanView` lists) for a badge outside the Kanban view. It reads the listing, metadata
 * and the card bodies `useKanbanRead` holds, so a hand-off or wait keeps a todo card from
 * counting as stopped here too. */
export function KanbanNeedsCount({
  api,
  workspaceId,
  bots,
  asking,
  changes,
  online,
  onCount,
}: KanbanNeedsCountProps): null {
  const { entries, metadata, note } = api;
  // `useKanbanRead` restarts its runner whenever the api identity changes, so this stays stable
  // while the three calls do, even when the caller passes a fresh `api` literal each render.
  const readApi = useMemo(() => {
    const wrapped: NonNullable<UseKanbanReadOptions["api"]> = {
      entries: (id, q, signal) => entries(id, q, signal),
    };
    if (metadata) wrapped.metadata = (id, refs, signal) => metadata(id, refs, signal);
    if (note) wrapped.note = (id, ref, signal) => note(id, ref, signal);
    return wrapped;
  }, [entries, metadata, note]);
  const { state } = useKanbanRead({ api: readApi, workspaceId, changes, online });

  const count = useMemo(() => {
    if (state.phase !== "ready" || state.workspaceId !== workspaceId) return null;
    const lanes = kanbanLanes(state.listing, state.items, Date.now());
    const set = needsYouSet(
      lanes,
      state.listing,
      cardRuns(bots, workspaceId),
      state.waitingSince,
      asking,
      state.bodies,
    );
    return set.cards.length + set.stopped.length + set.asking.length;
  }, [state, bots, workspaceId, asking]);

  const onCountRef = useRef(onCount);
  onCountRef.current = onCount;
  const reported = useRef<number | null | undefined>(undefined);
  useEffect(() => {
    if (reported.current === count) return;
    reported.current = count;
    onCountRef.current(count);
  }, [count]);
  useEffect(
    () => () => {
      reported.current = undefined;
      onCountRef.current(null);
    },
    [],
  );
  return null;
}
