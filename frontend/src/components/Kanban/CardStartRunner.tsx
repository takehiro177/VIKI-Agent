/**
 * CardStartRunner: the window-side card starter. Renders nothing. It
 * reads the vault's Kanban with its own `useKanbanRead` and acts only on a ready read that is
 * neither `reading` nor `stale` and whose listing is complete (not `partial`, nothing `omitted`):
 * it asks `startActions` which never-started todo cards to start (the card's project tag maps to a project
 * in `autoIds`, or it has no project tag and `autoVault` is on, at most `MAX_AUTO_CARDS` at once) and hands one at a time to `launch` (App's
 * claim, then task thread). Nothing starts while the window is offline.
 *
 * Each attempt, a card's start under one key (`attemptId`: workspace, ref and start key, the key null
 * for a first start without the hand-off marker), is remembered for the window's life in a
 * module-level map keyed by the `botsApi` object (as `CardCheckRunner` does), so a remount does not
 * ask again. A `busy` answer is dropped from it instead and tried again on the next read (a new
 * listing) or `START_RETRY_MS` later on the same read while that read is still ready, whichever
 * comes first: one retry timer at most, dropped on unmount and on a new read. A `refused` or
 * `failed` attempt is never asked again in this window, but a card handed on again has a new state
 * text, so a new key and a new attempt. A busy attempt on the current read and a refused or failed
 * one are both passed over before the cap, so neither holds one of its slots. A `held` answer (a
 * hold or a full cap that every card would get) is kept like `busy`, and also stops the pass for
 * that listing: no further card is asked on it, only on the next read or after the same
 * `START_RETRY_MS`. Unmounting aborts the in-flight launch's signal, and the runner starts nothing
 * after that; a launch that settles after it with anything but `started` counts as busy (the claim
 * may have landed), so the next window mount asks again with the same session id. The server's
 * claim, key rule, cap and budget are what bound starts across windows and reloads; this memory
 * only keeps one window from asking twice.
 *
 * A card with the hand-off marker starts under `keyedSession` of the SHA-256 of its state text
 * (`stateText`); `useStartKeys` hashes each state text and each waited review card's Handoff text once
 * (one cache for both) and derives each keyed session once, and the runner renders again when one lands. A
 * card starts only once its key and session are derived.
 *
 * The session id an attempt used is kept with that memory, with its message, and passed again on a
 * retry after `busy` (a lost answer included), so the server can replay that session's own claim
 * instead of refusing the card as already started; the card's kept sessions are dropped once the
 * card settles any other way. A kept card is offered again even when the Bots list already shows
 * its claim (a live automatic task run is the claim that session made, and does not count against
 * the cap it replays into); once its newest run is anything else, the session id is dropped on that
 * read.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { type CardCheckItem, MAX_CHECK_CARDS } from "../../clients/code/cardLineApi";
import type { BotsApi } from "../../clients/messaging/botsApi";
import {
  attemptId,
  isLiveAutoClaim,
  type KeptStart,
  type StartAction,
  type StartMessage,
  startActions,
  startChecks,
  stateText,
} from "./cardStarts";
import { cardsByName, cardWaits, handOffSeat, handoffKeyText } from "./kanbanBody";
import { cardRuns, type KanbanListing, kanbanLanes } from "./kanbanCards";
import { type UseKanbanReadOptions, useKanbanRead } from "./useKanbanRead";
import { useStartKeys } from "./useStartKeys";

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
  /** Vault cards whose last automatic claim or dry run asked for the owner's Start. */
  awaitingStart?: ReadonlySet<string> | undefined;
  /** Absent while Kanban asks for itself. Where the server's own runner starts the cards, this
   * runner starts nothing: it only asks, with the read-only dry run, which vault cards still wait
   * for the owner's first Start, so the badge and Bot home show them without Kanban open. */
  onCheckStarts?: ((cards: CardCheckItem[]) => Promise<void>) | undefined;
  /** Claims `action`'s run for `sessionId` (with `auto: true`), then starts its task thread under
   * that id; `signal` aborts once this unmounts. `sessionId` is fresh for a card's first try (the
   * keyed session of `action.startKey` when it has one) and the same one again for a retry after
   * `busy`. */
  launch: (
    action: StartAction,
    signal: AbortSignal,
    sessionId: string,
  ) => Promise<StartLaunchResult>;
}

interface StartMemory {
  /** Attempt ids asked of the server and not answered `busy`. */
  tried: Set<string>;
  /** The attempt ids answered `refused` or `failed`. */
  dead: Set<string>;
  /** The session id and message of each attempt that was answered `busy`, by attempt id. */
  sessions: Map<string, { sessionId: string; message: StartMessage }>;
}

// In-memory only, keyed by the botsApi object, for the window's life: a fresh client, or a
// reload, starts empty.
const startMemory = new WeakMap<object, StartMemory>();

function memoryFor(botsApi: object): StartMemory {
  let memory = startMemory.get(botsApi);
  if (!memory) {
    memory = { tried: new Set(), dead: new Set(), sessions: new Map() };
    startMemory.set(botsApi, memory);
  }
  return memory;
}

/** Forgets every kept session of one card, whatever its key. */
function dropSessions(memory: StartMemory, workspaceId: string, ref: string): void {
  for (const id of [...memory.sessions.keys()]) {
    const [keptWorkspace, keptRef] = JSON.parse(id) as [string, string, string | null];
    if (keptWorkspace === workspaceId && keptRef === ref) memory.sessions.delete(id);
  }
}

export function CardStartRunner({
  api,
  workspaceId,
  botsApi,
  changes,
  online,
  autoIds,
  autoVault,
  awaitingStart,
  onCheckStarts,
  launch,
}: CardStartRunnerProps): null {
  const { state, botsRead, serverRunner, bots, projects } = useKanbanRead({
    api,
    workspaceId,
    botsApi,
    changes,
    online,
  });
  // Bumped when a launch settles, so the next action of the same read can start.
  const [, setSettled] = useState(0);
  const launchRef = useRef(launch);
  launchRef.current = launch;
  const asks = onCheckStarts !== undefined;
  const askRef = useRef<{ call: typeof onCheckStarts; cards: CardCheckItem[] }>({
    call: undefined,
    cards: [],
  });
  const askFlight = useRef({ busy: false, again: false });
  const signalRef = useRef<AbortSignal | null>(null);
  const inFlight = useRef(false);
  // A busy attempt's id, with the listing it was decided from: tried again once a newer read lands.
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
    botsRead &&
    (!serverRunner || asks) &&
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
  // The texts to hash on this read: a todo card's state text when it carries the hand-off marker
  // (with the ref its keyed session is for), and the Handoff text of each review card it waits on.
  const { texts, sessionFor } = useMemo(() => {
    const texts = new Set<string>();
    const sessionFor: { ref: string; text: string }[] = [];
    if (!ready || !lanes) return { texts, sessionFor };
    const cards = cardsByName(lanes.flatMap((lane) => lane.cards));
    for (const card of lanes.find((lane) => lane.id === "todo")?.cards ?? []) {
      const read = ready.bodies.get(card.ref);
      if (!read) continue;
      if (handOffSeat(read.source) !== null) {
        const text = stateText(card, read.source);
        texts.add(text);
        sessionFor.push({ ref: card.ref, text });
      }
      for (const name of cardWaits(read.source)) {
        const waited = cards.get(name);
        const waitedRead = waited?.status === "review" ? ready.bodies.get(waited.ref) : undefined;
        const text = waitedRead && handoffKeyText(waitedRead.source);
        if (text) texts.add(text);
      }
    }
    return { texts, sessionFor };
  }, [ready, lanes]);

  // SHA-256 of each state text and waited review text, and the keyed session of each attempt id.
  const { hashes, derived } = useStartKeys(workspaceId, texts, sessionFor);

  askRef.current = {
    call: onCheckStarts,
    cards:
      serverRunner && ready && lanes && autoVault === true
        ? startChecks({
            workspaceId,
            bots,
            projects,
            lanes: lanes
              .filter((lane) => lane.id === "todo")
              .map((lane) => ({
                ...lane,
                cards: lane.cards.filter((card) => card.project === undefined),
              })),
            bodies: ready.bodies,
            hashes,
            autoIds,
            autoVault,
          })
        : [],
  };
  // One ask at a time, as the server answers one; a read that lands meanwhile asks again after it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `hashes` and `autoVault` only trigger the re-ask
  useEffect(() => {
    if (!serverRunner || !ready || !asks) return;
    const flight = askFlight.current;
    if (flight.busy) {
      flight.again = true;
      return;
    }
    flight.busy = true;
    void (async () => {
      do {
        flight.again = false;
        const { cards } = askRef.current;
        for (let at = 0; at < cards.length && !flight.again; at += MAX_CHECK_CARDS) {
          const { call } = askRef.current;
          if (!call || signalRef.current?.aborted) break;
          await call(cards.slice(at, at + MAX_CHECK_CARDS)).catch(() => {});
        }
      } while (flight.again && !signalRef.current?.aborted);
      flight.busy = false;
    })();
  }, [serverRunner, ready, asks, hashes, autoVault]);

  // At most one launch in flight; the first attempt not tried yet. Attempts that are dead or busy on
  // this same read are passed over before the cap, so they do not hold one of its slots.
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
    if (serverRunner || !ready || !lanes || !signal || signal.aborted || inFlight.current) return;
    const memory = memoryFor(botsApi);
    const { listing } = ready;
    if (held.current === listing) return;
    // A kept session is for replaying a claim that landed, so it lasts while the card has no run yet
    // or its newest run is that live automatic claim; any other run (the claim window ended, an
    // owner's Start) drops it.
    const runs = cardRuns(bots, workspaceId);
    const kept = new Map<string, KeptStart>();
    for (const [id, held] of [...memory.sessions]) {
      const [keptWorkspace, ref, startKey] = JSON.parse(id) as [string, string, string | null];
      if (keptWorkspace !== workspaceId) continue;
      const newest = runs.get(ref)?.run;
      if (newest && !isLiveAutoClaim(newest)) memory.sessions.delete(id);
      else kept.set(ref, { startKey, message: held.message });
    }
    const skip = new Set(memory.dead);
    for (const [id, decidedOn] of busy.current) if (decidedOn === listing) skip.add(id);
    const action = startActions({
      workspaceId,
      bots,
      projects,
      lanes,
      listing,
      bodies: ready.bodies,
      archive: ready.archive,
      hashes,
      sessions: derived,
      autoIds,
      autoVault,
      awaitingStart,
      skip,
      kept,
    }).find(
      (candidate) => !memory.tried.has(attemptId(workspaceId, candidate.ref, candidate.startKey)),
    );
    if (!action) return;
    const id = attemptId(workspaceId, action.ref, action.startKey);
    // A keyed start's session was derived before the action was offered (row 6), a kept one is the
    // earlier try's; an unkeyed first start has a fresh one.
    const sessionId =
      memory.sessions.get(id)?.sessionId ??
      (action.startKey === null ? crypto.randomUUID() : derived.get(id));
    if (sessionId === undefined) return;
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
        memory.sessions.set(id, { sessionId, message: action.message });
        busy.current.set(id, listing);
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
        busy.current.delete(id);
        dropSessions(memory, workspaceId, action.ref);
        if (result !== "started") memory.dead.add(id);
      }
      if (!signal.aborted) setSettled((count) => count + 1);
    })();
  });

  return null;
}
