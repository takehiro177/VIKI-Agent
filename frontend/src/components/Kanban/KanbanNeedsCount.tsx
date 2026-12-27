import { useEffect, useMemo, useRef } from "react";
import type { BotRow } from "../../clients/messaging/botsApi";
import type { VaultApi } from "../../state/vaultApi";
import type { CardNeed } from "../../state/waitingRows";
import type { HealView } from "./cardHeals";
import { cardNeeds } from "./cardNeeds";
import { cardRuns, cardsAwaitingStart, kanbanLanes, needsYouSet } from "./kanbanCards";
import { type CardCopyFacts, reviewPlaces } from "./reviewRoute";
import { type UseKanbanReadOptions, useKanbanRead, useLandingTime } from "./useKanbanRead";

export interface CardTitles {
  workspaceId: string;
  titles: ReadonlyMap<string, string>;
}

export interface KanbanNeedsCountProps {
  api: Pick<VaultApi, "entries" | "metadata"> & Partial<Pick<VaultApi, "note">>;
  workspaceId: string;
  /** The rail's Bots: their `card_runs` stand in for the Bots list `KanbanView` reads itself. */
  bots: readonly BotRow[];
  /** Session ids of the chats waiting on the owner; a card whose live run is one counts. */
  asking?: ReadonlySet<string>;
  awaitingStart?: ReadonlySet<string> | undefined;
  /** Each card's worktree copy in this vault, so the badge follows its pull request as Kanban does. */
  copies?: ReadonlyMap<string, CardCopyFacts> | undefined;
  /** `autoSlugs`, as Kanban reads it. */
  autoProjects?: ReadonlySet<string> | undefined;
  changes: UseKanbanReadOptions["changes"];
  online: UseKanbanReadOptions["online"];
  /** The heal runner's view: a stopped card it is healing is not listed; without it, today's rule. */
  heal?: HealView | null;
  /** The cards that need the owner, called when they change; `null` until the read is ready for
   * this workspace and again on unmount. */
  onNeeds(cards: readonly CardNeed[] | null): void;
  onTitles?(cards: CardTitles | null): void;
}

/** Renders nothing: reports the cards that need the owner in a workspace's Kanban (the same
 * `needsYouSet` rule `KanbanView` lists) for Live now, whatever view is on screen. It reads the
 * listing, metadata and the card bodies `useKanbanRead` holds, so a hand-off or wait keeps a todo
 * card from counting as stopped here too. */
export function KanbanNeedsCount({
  api,
  workspaceId,
  bots,
  asking,
  awaitingStart,
  copies,
  autoProjects,
  changes,
  online,
  heal,
  onNeeds,
  onTitles,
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
  const { state } = useKanbanRead({ api: readApi, workspaceId, changes, online, readDone: false });

  // Reuse the badge's metadata pass for Bot task labels, without another vault read.
  useEffect(() => {
    if (!onTitles || state.phase !== "ready" || state.workspaceId !== workspaceId || state.stale)
      return;
    const titles = new Map<string, string>();
    for (const [ref, item] of state.items) {
      const title = item.display_metadata?.display_title;
      if (title) titles.set(ref, title);
    }
    onTitles({ workspaceId, titles });
    return () => onTitles(null);
  }, [state, workspaceId, onTitles]);

  const landingTime = useLandingTime(bots, workspaceId);
  const needs = useMemo(() => {
    if (state.phase !== "ready" || state.workspaceId !== workspaceId) return null;
    const lanes = kanbanLanes(state.listing, state.items, Date.now());
    const runs = cardRuns(bots, workspaceId);
    const set = needsYouSet(
      lanes,
      state.listing,
      runs,
      state.waitingSince,
      asking,
      state.bodies,
      heal?.workspaceId === workspaceId ? heal : undefined,
      landingTime,
      reviewPlaces(
        lanes.flatMap((lane) => lane.cards),
        state.bodies,
        state.listing.modified,
        bots,
        workspaceId,
        landingTime,
        (ref) => copies?.get(ref) ?? null,
        autoProjects,
      ),
    );
    const starts = cardsAwaitingStart(lanes, runs, awaitingStart, bots, workspaceId);
    return cardNeeds(set, runs, state.waitingSince, state.bodies, starts);
  }, [state, bots, workspaceId, asking, heal, awaitingStart, landingTime, copies, autoProjects]);

  const onNeedsRef = useRef(onNeeds);
  onNeedsRef.current = onNeeds;
  // Compared by content: every read of an unchanged Kanban makes a new array.
  const reported = useRef<string | undefined>(undefined);
  useEffect(() => {
    const text = JSON.stringify(needs);
    if (reported.current === text) return;
    reported.current = text;
    onNeedsRef.current(needs);
  }, [needs]);
  useEffect(
    () => () => {
      reported.current = undefined;
      onNeedsRef.current(null);
    },
    [],
  );
  return null;
}
