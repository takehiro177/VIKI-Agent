import { useEffect, useMemo, useRef } from "react";
import type { BotRow } from "../../clients/messaging/botsApi";
import type { VaultApi } from "../../state/vaultApi";
import { cardRuns, kanbanLanes, needsYouSet } from "./kanbanCards";
import { type UseKanbanReadOptions, useKanbanRead } from "./useKanbanRead";

export interface KanbanNeedsCountProps {
  api: Pick<VaultApi, "entries" | "metadata">;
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
 * rule `KanbanView` lists) for a badge outside the Kanban view. It reads listing and metadata
 * only, no card body, so a window with Bots pays little for it. */
export function KanbanNeedsCount({
  api,
  workspaceId,
  bots,
  asking,
  changes,
  online,
  onCount,
}: KanbanNeedsCountProps): null {
  const { entries, metadata } = api;
  // `useKanbanRead` restarts its runner whenever the api identity changes, so this stays stable
  // while the two calls do, even when the caller passes a fresh `api` literal each render.
  // Wrapping only these two keeps `note` out of the read's reach: with no `note` it reads no body.
  const readApi = useMemo(() => {
    const wrapped: Pick<VaultApi, "entries" | "metadata"> = {
      entries: (id, q, signal) => entries(id, q, signal),
    };
    if (metadata) wrapped.metadata = (id, refs, signal) => metadata(id, refs, signal);
    return wrapped;
  }, [entries, metadata]);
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
