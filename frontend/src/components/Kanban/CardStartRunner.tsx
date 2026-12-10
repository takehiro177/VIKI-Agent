/**
 * CardStartRunner: the window-side card starter. Renders nothing. It
 * reads the vault's Kanban with its own `useKanbanRead` and acts only on a ready read that is
 * neither `reading` nor `stale` and whose listing is complete (not `partial`, nothing `omitted`):
 * it asks `startActions` which never-started todo cards to start (the card's project tag maps to a project
 * in `autoIds`, or it has no project tag and `autoVault` is on, at most `MAX_AUTO_CARDS` at once) and hands one at a time to `launch` (App's
 * claim, then task thread). Nothing starts while the window is offline.
 *
 * Each tried card is remembered for the window's life in a module-level map keyed by the
 * `botsApi` object (as `CardCheckRunner` does), so a remount does not ask again. A `busy` answer
 * is dropped from it instead and tried again on the next read (a new listing) or `START_RETRY_MS`
 * later on the same read while that read is still ready, whichever comes first: one retry timer
 * at most, dropped on unmount and on a new read. A `refused` or `failed` card is never asked
 * again in this window. A busy card on the current read and a refused or failed card are both
 * passed over before the cap, so neither holds one of its slots. A `held` answer (a hold or a full
 * cap that every card would get) is kept like `busy`, and also stops the pass for that listing: no
 * further card is asked on it, only on the next read or after the same `START_RETRY_MS`.
 * Unmounting aborts the in-flight
 * launch's signal, and the runner starts nothing after that; a launch that settles after it with
 * anything but `started` counts as busy (the claim may have landed), so the next window mount
 * asks again with the same session id. The server's claim, first-start rule and cap are what bound
 * starts across windows and reloads; this memory only keeps one window from asking twice.
 *
 * The session id a card's start used is kept with that memory and passed again on a retry after
 * `busy` (a lost answer included), so the server can replay that session's own claim instead of
 * refusing the card as already started; it is dropped once the card settles any other way. A kept
 * card is offered again even when the Bots list already shows its claim (a live automatic task run
 * is the claim that session made, and does not count against the cap it replays into); once its
 * newest run is anything else, the session id is dropped on that read.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { BotsApi } from "../../clients/messaging/botsApi";
import { isLiveAutoClaim, type StartAction, startActions } from "./cardStarts";
import { cardRuns, type KanbanListing, kanbanLanes } from "./kanbanCards";
import { type UseKanbanReadOptions, useKanbanRead } from "./useKanbanRead";

/** `held` is a busy answer that holds for every card (`auto_held`, `auto_full`): it keeps the
 * session id like `busy` and also stops the pass for that listing. */
export type StartLaunchResult = "started" | "busy" | "held" | "refused" | "failed";

/** How long after the first busy answer on a read its busy cards are tried again, when no newer
 * read comes first (a full Bot, a held start, a claim that got no answer). */
export const START_RETRY_MS = 60_000;

export interface CardStartRunnerProps {
  api: UseKanbanReadOptions["api"];
  workspaceId: string;
  botsApi: Pick<BotsApi, "list">;
  /** Bumped by the caller for each `kanban.changed` frame naming this workspace. */
  changes: number;
  online: boolean;
  /** Workspace ids of the projects switched to Bots work on their own; empty starts nothing. */
  autoIds: ReadonlySet<string>;
  /** Whether this vault is switched to Bots work on their own: plain cards start only then. */
  autoVault?: boolean;
  /** Claims `action`'s run for `sessionId` (with `auto: true`), then starts its task thread under
   * that id; `signal` aborts once this unmounts. `sessionId` is fresh for a card's first try and
   * the same one again for a retry after `busy`. */
  launch: (
    action: StartAction,
    signal: AbortSignal,
    sessionId: string,
  ) => Promise<StartLaunchResult>;
}

interface StartMemory {
  /** Attempt ids asked of the server and not answered `busy`. */
  tried: Set<string>;
  /** Per workspace, the refs answered `refused` or `failed`. */
  dead: Map<string, Set<string>>;
  /** The session id of each attempt that was answered `busy`. */
  sessions: Map<string, string>;
}

// In-memory only, keyed by the botsApi object, for the window's life: a fresh client, or a
// reload, starts empty.
const startMemory = new WeakMap<object, StartMemory>();

function memoryFor(botsApi: object): StartMemory {
  let memory = startMemory.get(botsApi);
  if (!memory) {
    memory = { tried: new Set(), dead: new Map(), sessions: new Map() };
    startMemory.set(botsApi, memory);
  }
  return memory;
}

function attemptId(workspaceId: string, action: StartAction): string {
  return JSON.stringify([workspaceId, action.ref]);
}

export function CardStartRunner({
  api,
  workspaceId,
  botsApi,
  changes,
  online,
  autoIds,
  autoVault,
  launch,
}: CardStartRunnerProps): null {
  const { state, bots, projects } = useKanbanRead({ api, workspaceId, botsApi, changes, online });
  // Bumped when a launch settles, so the next action of the same read can start.
  const [, setSettled] = useState(0);
  const launchRef = useRef(launch);
  launchRef.current = launch;
  const signalRef = useRef<AbortSignal | null>(null);
  const inFlight = useRef(false);
  // A busy card's ref, with the listing it was decided from: tried again once a newer read lands.
  const busy = useRef(new Map<string, KanbanListing>());
  // The listing a `held` answer stopped the pass on; asked again on a newer read or the retry.
  const held = useRef<KanbanListing | null>(null);
  // The one pending retry of busy attempts, with the listing of the read it was armed on.
  const retry = useRef<{ timer: ReturnType<typeof setTimeout>; listing: KanbanListing } | null>(
    null,
  );

  useEffect(() => {
    const controller = new AbortController();
    signalRef.current = controller.signal;
    return () => {
      controller.abort();
      if (retry.current) clearTimeout(retry.current.timer);
      retry.current = null;
    };
  }, []);

  const ready =
    state.phase === "ready" &&
    state.workspaceId === workspaceId &&
    !state.reading &&
    !state.stale &&
    !state.listing.partial &&
    state.listing.omitted === 0
      ? state
      : null;
  // Recomputed per read, not on each render of the parent.
  const lanes = useMemo(
    () => (ready && online ? kanbanLanes(ready.listing, ready.items, Date.now()) : null),
    [ready, online],
  );

  // At most one launch in flight; the first card not tried yet. Cards that are dead or busy on this
  // same read are passed over before the cap, so they do not hold one of its slots.
  useEffect(() => {
    // A new read tries busy attempts again by itself, so a retry armed on an older one goes.
    if (
      retry.current &&
      retry.current.listing !== (state.phase === "ready" ? state.listing : null)
    ) {
      clearTimeout(retry.current.timer);
      retry.current = null;
    }
    const signal = signalRef.current;
    if (!ready || !lanes || !signal || signal.aborted || inFlight.current) return;
    const memory = memoryFor(botsApi);
    const { listing } = ready;
    if (held.current === listing) return;
    // A kept session is for replaying a claim that landed, so it lasts while the card has no run yet
    // or its newest run is that live automatic claim; any other run (the claim window ended, an
    // owner's Start) drops it.
    const runs = cardRuns(bots, workspaceId);
    const kept = new Set<string>();
    for (const key of [...memory.sessions.keys()]) {
      const [keptWorkspace, ref] = JSON.parse(key) as [string, string];
      if (keptWorkspace !== workspaceId) continue;
      const newest = runs.get(ref)?.run;
      if (newest && !isLiveAutoClaim(newest)) memory.sessions.delete(key);
      else kept.add(ref);
    }
    const skip = new Set(memory.dead.get(workspaceId));
    for (const [ref, decidedOn] of busy.current) if (decidedOn === listing) skip.add(ref);
    const action = startActions({
      workspaceId,
      bots,
      projects,
      lanes,
      listing,
      autoIds,
      autoVault,
      skip,
      kept,
    }).find((candidate) => !memory.tried.has(attemptId(workspaceId, candidate)));
    if (!action) return;
    const id = attemptId(workspaceId, action);
    const sessionId = memory.sessions.get(id) ?? crypto.randomUUID();
    memory.tried.add(id);
    inFlight.current = true;
    void (async () => {
      let result: StartLaunchResult;
      try {
        result = await launchRef.current(action, signal, sessionId);
      } catch {
        result = "failed";
      }
      inFlight.current = false;
      // A launch that settles after an unmount may have claimed the card before the abort, and the
      // server replays that claim for the same session id: anything but a start counts as busy.
      if (signal.aborted && result !== "started") result = "busy";
      if (result === "busy" || result === "held") {
        memory.tried.delete(id);
        memory.sessions.set(id, sessionId);
        busy.current.set(action.ref, listing);
        if (result === "held") held.current = listing;
        if (!signal.aborted && !retry.current) {
          const timer = setTimeout(() => {
            retry.current = null;
            busy.current.clear();
            held.current = null;
            setSettled((count) => count + 1);
          }, START_RETRY_MS);
          retry.current = { timer, listing };
        }
      } else {
        busy.current.delete(action.ref);
        memory.sessions.delete(id);
        if (result !== "started") {
          const refs = memory.dead.get(workspaceId) ?? new Set<string>();
          refs.add(action.ref);
          memory.dead.set(workspaceId, refs);
        }
      }
      if (!signal.aborted) setSettled((count) => count + 1);
    })();
  });

  return null;
}
