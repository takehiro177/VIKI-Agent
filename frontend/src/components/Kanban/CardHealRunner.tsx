/**
 * CardHealRunner: the window-side card healer. Renders nothing. It reads the vault's Kanban with its
 * own `useKanbanRead` and acts only on a ready read, as `CardStartRunner` does (neither `reading` nor
 * `stale`, listing complete): it asks `cardHeals` which stopped cards to retry (`retryActions`) and
 * which troubled cards to deliver to the Ops Bot (`opsActions`) and hands one at a time to `retry` or
 * `ops` (App's claim, then thread). Retries go before Ops. Nothing starts while the window is offline.
 *
 * Each attempt, one card's retry or Ops delivery under one key, is remembered for the window's life
 * in a module-level map keyed by the `botsApi` object (as `CardCheckRunner` does), under
 * `healAttemptId` (workspace, ref, kind and key; the id is only compared, never parsed). The memory
 * is `HealMemory` of `cardHeals`: `tried` (asked, not answered busy), `used` (answered `used`),
 * `dead` (answered `refused` or `failed`), `spent` (a card whose start budget answered `spent`,
 * by `spentId`), `stopped` and `started` (answered `started`, with the time it was asked). The session of an attempt is the keyed session of its key, so a retry after a lost
 * answer asks again with the same id and the server replays its own claim.
 *
 * Answers: `started` keeps the attempt as tried. `busy` and `held` drop it from `tried` and pass it
 * over on the same read; it is asked again on the next read or `START_RETRY_MS` later, whichever
 * comes first. `held` (an `auto_held`, `auto_full`, `ops_busy` or `ops_capped` that every card of its
 * kind would get) also stops that kind for the listing, so a held Ops delivery does not hold back the
 * retries and the other way round; a kind stays in `HealInput.held` from its `held` answer until the
 * next answer for that kind (not per read), so the cards waiting on it stay in Needs you without
 * flicker while the hold lasts. `unready` is asked again like `busy`, but its card alone goes back to
 * Needs you until another answer, as nothing clears it before the owner repairs the profile. `used` makes a retry's card `stalled` and an Ops attempt not asked
 * again; `spent` makes the card `spent` (the server's start budget is the truth); `refused` and
 * `failed` are never asked again in this window (a retry then counts as used, a delivery as
 * `ops_failed`). `stopped` adds W's session (`workerSession`) to `memory.stopped`, so the card
 * stays in Needs you with no further retry or Ops; with no W session it counts as `refused`. A busy attempt on the current read and a refused or failed one hold no slot of the
 * `MAX_AUTO_CARDS` cap: `cardHeals` passes them over before it.
 *
 * One wake timer is armed for the earliest of the retry deciders' and Ops decider's `nextAtMs` (a
 * retry falling due, a `seat_locked` card turning troubled) and the busy attempts' retry. It is
 * dropped on unmount. Unmounting aborts the in-flight signal and starts nothing after that; an answer
 * that settles after it with anything but `started` counts as busy, as the claim may have landed.
 *
 * `useStartKeys` hashes every text `healKeyTexts` asks for; a trouble found once its first texts are
 * hashed asks for its Ops text on the next pass, so the asked texts follow the read until nothing
 * new is asked. After each ready pass `onHeal` gets `healView` of the input when it differs from the
 * last one sent (null while offline), and null on unmount.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { type CardStartRunnerProps, START_RETRY_MS } from "./CardStartRunner";
import {
  type HealInput,
  type HealKind,
  type HealView,
  healAttemptId,
  healKeyTexts,
  healView,
  type OpsAction,
  opsActions,
  type RetryAction,
  retryActions,
  spentId,
  workerSession,
} from "./cardHeals";
import { type KanbanListing, kanbanLanes } from "./kanbanCards";
import { useKanbanRead } from "./useKanbanRead";
import { type SessionFor, useStartKeys } from "./useStartKeys";

/** What a launch answers: `started`; `busy` and `held` (asked again later); `unready` (asked again
 * later too, but the Bot's profile needs the owner's repair first); `used` (the key was
 * used before); `spent` (the card's start budget is spent); `stopped` (the owner stopped W's run);
 * `unapproved` (the owner must start it first); `refused` and `failed` (never again). */
export type HealLaunchResult =
  | "started"
  | "busy"
  | "held"
  | "unready"
  | "used"
  | "spent"
  | "unapproved"
  | "stopped"
  | "refused"
  | "failed";

export interface CardHealRunnerProps extends Omit<CardStartRunnerProps, "launch"> {
  /** Claims `action`'s retry for `sessionId` (a keyed Start with `retry: true`), then starts its
   * task thread under that id; `signal` aborts once this unmounts. */
  retry: (action: RetryAction, signal: AbortSignal, sessionId: string) => Promise<HealLaunchResult>;
  /** Claims `action`'s Ops delivery for `sessionId`, then starts the Ops Bot's task thread. */
  ops: (action: OpsAction, signal: AbortSignal, sessionId: string) => Promise<HealLaunchResult>;
  /** The heal view after each ready pass when it changed; null on unmount (and while offline). */
  onHeal?: (view: HealView | null) => void;
}

interface Memory {
  tried: Set<string>;
  used: Set<string>;
  dead: Set<string>;
  spent: Set<string>;
  stopped: Set<string>;
  unready: Set<string>;
  started: Map<string, number>;
}

// In-memory only, keyed by the botsApi object, for the window's life: a fresh client, or a
// reload, starts empty.
const healMemory = new WeakMap<object, Memory>();

function memoryFor(botsApi: object): Memory {
  let memory = healMemory.get(botsApi);
  if (!memory) {
    memory = {
      tried: new Set(),
      used: new Set(),
      dead: new Set(),
      spent: new Set(),
      stopped: new Set(),
      unready: new Set(),
      started: new Map(),
    };
    healMemory.set(botsApi, memory);
  }
  return memory;
}

interface Asked {
  texts: ReadonlySet<string>;
  sessionFor: readonly SessionFor[];
}

const sessionKey = ({ ref, text }: SessionFor): string => JSON.stringify([ref, text]);

function sameAsked(a: Asked, b: Asked): boolean {
  if (a.texts.size !== b.texts.size) return false;
  for (const text of b.texts) if (!a.texts.has(text)) return false;
  const have = new Set(a.sessionFor.map(sessionKey));
  return have.size === b.sessionFor.length && b.sessionFor.every((s) => have.has(sessionKey(s)));
}

/** A string that is equal for equal views, or null for no view. */
function viewKey(view: HealView | null): string | null {
  if (view === null) return null;
  return JSON.stringify([
    view.workspaceId,
    [...view.stopped].sort(),
    [...view.away].sort(),
    [...view.chips].sort(),
  ]);
}

function earliest(times: readonly (number | null)[]): number | null {
  const set = times.filter((time): time is number => time !== null);
  return set.length === 0 ? null : Math.min(...set);
}

type Held = Record<HealKind, KanbanListing | null>;

export function CardHealRunner({
  api,
  workspaceId,
  botsApi,
  changes,
  online,
  autoIds,
  autoVault,
  awaitingStart,
  retry,
  ops,
  onHeal,
}: CardHealRunnerProps): null {
  const { state, botsRead, serverRunner, bots, projects } = useKanbanRead({
    api,
    workspaceId,
    botsApi,
    changes,
    online,
  });
  // Bumped when a launch settles or the wake timer fires, so the next pass can run.
  const [, setSettled] = useState(0);
  const retryRef = useRef(retry);
  retryRef.current = retry;
  const opsRef = useRef(ops);
  opsRef.current = ops;
  const onHealRef = useRef(onHeal);
  onHealRef.current = onHeal;
  const signalRef = useRef<AbortSignal | null>(null);
  const inFlight = useRef(false);
  // A busy attempt's id, with the listing it was decided from: tried again once a newer read lands.
  const busy = useRef(new Map<string, KanbanListing>());
  // The listing a `held` answer of each kind stopped that kind on.
  const held = useRef<Held>({ retry: null, ops: null });
  // The kinds whose last answer was `held`, kept across reads and timers until another answer for
  // the kind arrives, so the view does not flip back while the next ask is pending.
  const heldKinds = useRef(new Set<HealKind>());
  // When the busy attempts are tried again on the read they were answered on.
  const busyRetry = useRef<{ atMs: number; listing: KanbanListing } | null>(null);
  // The one wake timer, with the time (epoch ms) it was armed for.
  const wake = useRef<{ timer: ReturnType<typeof setTimeout>; atMs: number } | null>(null);
  const lastSent = useRef<string | null>(null);
  const [asked, setAsked] = useState<Asked>({ texts: new Set(), sessionFor: [] });

  useEffect(() => {
    const controller = new AbortController();
    signalRef.current = controller.signal;
    return () => {
      controller.abort();
      if (wake.current) clearTimeout(wake.current.timer);
      wake.current = null;
      lastSent.current = null;
      onHealRef.current?.(null);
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
    () => (ready ? kanbanLanes(ready.listing, ready.items, Date.now()) : null),
    [ready],
  );

  // SHA-256 of each asked text, and the keyed session of each attempt id.
  const { hashes, derived } = useStartKeys(workspaceId, asked.texts, asked.sessionFor);

  // At most one launch in flight; a retry before an Ops delivery; attempts that are busy on this
  // same read are passed over before the cap, so they hold no slot.
  useEffect(() => {
    // A new read tries busy attempts again by itself, so a retry armed on an older one goes.
    if (
      busyRetry.current &&
      busyRetry.current.listing !== (state.phase === "ready" ? state.listing : null)
    ) {
      busyRetry.current = null;
    }
    const signal = signalRef.current;
    if (!ready || !lanes || !signal || signal.aborted) return;
    const memory = memoryFor(botsApi);
    const { listing } = ready;
    const skip = new Set<string>();
    for (const [id, decidedOn] of busy.current) if (decidedOn === listing) skip.add(id);
    const input: HealInput = {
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
      nowMs: Date.now(),
      memory,
      skip,
      held: new Set(heldKinds.current),
    };
    const want = healKeyTexts(input);
    if (!sameAsked(asked, want)) setAsked(want);
    const view = online ? healView(input) : null;
    const sent = viewKey(view);
    if (sent !== lastSent.current) {
      lastSent.current = sent;
      onHealRef.current?.(view);
    }
    if (!online || !botsRead || serverRunner || inFlight.current) return;

    const retries = retryActions(input);
    const delivery = opsActions(input);
    const at = earliest([retries.nextAtMs, delivery.nextAtMs, busyRetry.current?.atMs ?? null]);
    if (wake.current && wake.current.atMs !== at) {
      clearTimeout(wake.current.timer);
      wake.current = null;
    }
    if (at !== null && !wake.current) {
      const timer = setTimeout(
        () => {
          wake.current = null;
          if (busyRetry.current && busyRetry.current.atMs <= at) {
            busyRetry.current = null;
            busy.current.clear();
            held.current = { retry: null, ops: null };
          }
          setSettled((count) => count + 1);
        },
        // A browser runs a timer of over 24.8 days at once; an early one only looks again.
        Math.min(86_400_000, Math.max(0, at - Date.now())),
      );
      wake.current = { timer, atMs: at };
    }

    const retryAction = held.current.retry === listing ? undefined : retries.actions[0];
    const opsAction = held.current.ops === listing ? undefined : delivery.actions[0];
    const next = retryAction
      ? ({ kind: "retry", action: retryAction } as const)
      : opsAction
        ? ({ kind: "ops", action: opsAction } as const)
        : null;
    if (!next) return;
    const { kind, action } = next;
    const id = healAttemptId(workspaceId, action.ref, kind, action.key);
    const askedAt = Date.now();
    memory.tried.add(id);
    inFlight.current = true;
    void (async () => {
      let result: HealLaunchResult;
      try {
        result =
          next.kind === "retry"
            ? await retryRef.current(next.action, signal, next.action.sessionId)
            : await opsRef.current(next.action, signal, next.action.sessionId);
      } catch {
        result = "failed";
      }
      inFlight.current = false;
      // A launch that settles after an unmount may have claimed the card before the abort, and the
      // server replays that claim for the same session id: anything but a start counts as busy.
      if (signal.aborted && result !== "started") result = "busy";
      if (result === "held") heldKinds.current.add(kind);
      else heldKinds.current.delete(kind);
      if (result === "unready") memory.unready.add(id);
      else memory.unready.delete(id);
      if (result === "busy" || result === "held" || result === "unready") {
        memory.tried.delete(id);
        busy.current.set(id, listing);
        if (result === "held") held.current[kind] = listing;
        if (!signal.aborted && !busyRetry.current) {
          busyRetry.current = { atMs: Date.now() + START_RETRY_MS, listing };
        }
      } else {
        busy.current.delete(id);
        if (result === "started") memory.started.set(id, askedAt);
        else if (result === "used") memory.used.add(id);
        else if (result === "spent") memory.spent.add(spentId(workspaceId, action.ref));
        else if (result === "stopped") {
          // The owner stopped W: remember its session; with no W session it is refused.
          const session = workerSession(input, action.ref);
          if (session === null) memory.dead.add(id);
          else memory.stopped.add(session);
        } else if (result !== "unapproved") memory.dead.add(id);
        // A first Start still waiting on the owner stays tried. Marking it dead would send
        // the previous run to Ops as stalled as soon as the owner starts the new run.
      }
      if (!signal.aborted) setSettled((count) => count + 1);
    })();
  });

  return null;
}
