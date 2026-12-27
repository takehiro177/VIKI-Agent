/**
 * CardCheckRunner: the window-side Verifier launcher. Renders
 * nothing. It reads the vault's Kanban with its own `useKanbanRead` and acts only on a ready read
 * that is neither `reading` nor `stale` and whose listing is complete (not `partial`, nothing
 * `omitted`): it hashes each review card's Handoff lines (`reviewKey` of `handoffKeyText`, cached
 * by that text), asks `checkActions` what to start, and hands one action at a time to `launch`
 * (App's claim, then task thread). Nothing starts while the window is offline or while no Bot in
 * that read holds the `verifier` seat (`teamRoster`), a send-back included.
 *
 * Checks also include the Verifier id so a replacement can take up an unfinished handoff.
 * Each attempt is remembered for the window's life in a module-level map
 * keyed by the `botsApi` object (as `state/vaultOverview.ts` keys its memory by api), so a
 * remount does not ask again. A `busy` answer is dropped from it instead and tried again on the
 * next read (a new listing) or `CHECK_RETRY_MS` later on the same read while that read is still
 * ready, whichever comes first: one retry timer at most, dropped on unmount and on a new read.
 * Unmounting aborts the in-flight launch's signal, and the runner starts nothing after that; a
 * launch that settles `failed` after it counts as busy, so the next mount asks again. The
 * server's claim is what bounds starts across windows and reloads; this memory only keeps one
 * window from asking twice.
 *
 * With the optional `publish` prop (the projects switched to Bots work on their own, the card
 * copies, and a launch that publishes), the passed cards `publishActions` names are asked after
 * the check and fix ones, through the same one-launch-at-a-time pass and the same memory, under
 * the attempt id `[workspace, ref, review key, "publish"]`: a `refused`, `failed` or `started`
 * publish is not asked again for that review key, and a `busy` one is handled as above. A `held`
 * answer (`auto_held`) is kept like `busy` and also stops the publishes for that listing: none is
 * asked on it, only on the next read or after the same `CHECK_RETRY_MS`; checks and fixes go on.
 * Without `publish` the runner does what it did before.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { BotsApi } from "../../clients/messaging/botsApi";
import { teamRoster } from "../Bots/team";
import { type CardCheckEntry, type CheckAction, checkActions, reviewKey } from "./cardChecks";
import { type CardCopyState, type PublishAction, publishActions } from "./cardPublishes";
import { handoffKeyText } from "./kanbanBody";
import { type KanbanListing, kanbanLanes } from "./kanbanCards";
import { type UseKanbanReadOptions, useKanbanRead } from "./useKanbanRead";

export type CheckLaunchResult = "started" | "busy" | "unapproved" | "refused" | "failed";

/** `held` is a busy answer that holds for every card (`auto_held`): it is kept like `busy` and
 * also stops the publishes for that listing. */
export type PublishLaunchResult = "started" | "busy" | "held" | "refused" | "failed";

/** How long after the first busy answer on a read its busy actions are tried again, when no newer
 * read comes first (a full Bot, settings not loaded yet, a claim that got no answer). */
export const CHECK_RETRY_MS = 60_000;

export interface CardCheckRunnerProps {
  api: UseKanbanReadOptions["api"];
  workspaceId: string;
  botsApi: Pick<BotsApi, "list">;
  /** Bumped by the caller for each `kanban.changed` frame naming this workspace. */
  changes: number;
  online: boolean;
  /** An unapproved check or fix waits here for the owner's Start, with no retry timer. */
  awaitingStart?: ReadonlySet<string> | undefined;
  /** Claims the action's run, then starts its task thread; `signal` aborts once this unmounts. */
  launch: (action: CheckAction, signal: AbortSignal) => Promise<CheckLaunchResult>;
  /** Absent: no card is published by itself. */
  publish?: {
    /** Workspace ids of the projects switched to Bots work on their own. */
    autoIds: ReadonlySet<string>;
    copyOf: (ref: string) => CardCopyState | null;
    /** Publishes `action`'s card (with `auto: true`); `signal` aborts once this unmounts. */
    launch: (action: PublishAction, signal: AbortSignal) => Promise<PublishLaunchResult>;
  };
}

// In-memory only, keyed by the botsApi object, for the window's life: a fresh client, or a
// reload, starts empty.
const triedChecks = new WeakMap<object, Set<string>>();

function triedFor(botsApi: object): Set<string> {
  let tried = triedChecks.get(botsApi);
  if (!tried) {
    tried = new Set();
    triedChecks.set(botsApi, tried);
  }
  return tried;
}

function attemptId(workspaceId: string, action: CheckAction | PublishAction): string {
  const key = [workspaceId, action.ref, action.reviewKey, action.kind];
  if (action.kind === "check") key.push(action.bot.bot_id);
  return JSON.stringify(key);
}

export function CardCheckRunner({
  api,
  workspaceId,
  botsApi,
  changes,
  online,
  awaitingStart,
  launch,
  publish,
}: CardCheckRunnerProps): null {
  const { state, botsRead, serverRunner, bots } = useKanbanRead({
    api,
    workspaceId,
    botsApi,
    changes,
    online,
    readDone: false,
  });
  const publishAutoIds = publish?.autoIds;
  const publishCopyOf = publish?.copyOf;
  const [keys, setKeys] = useState<ReadonlyMap<string, string>>(new Map());
  // Bumped when a launch settles, so the next action of the same read can start.
  const [, setSettled] = useState(0);
  const hashing = useRef(new Set<string>());
  const launchRef = useRef(launch);
  launchRef.current = launch;
  const publishLaunchRef = useRef(publish?.launch);
  publishLaunchRef.current = publish?.launch;
  const signalRef = useRef<AbortSignal | null>(null);
  const inFlight = useRef(false);
  // A busy attempt's id, with the listing it was decided from: tried again once a newer read lands.
  const busy = useRef(new Map<string, KanbanListing>());
  // The listing a `held` publish stopped the publishes on; asked again on a newer read or the retry.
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
    !serverRunner &&
    state.phase === "ready" &&
    state.workspaceId === workspaceId &&
    !state.reading &&
    !state.stale &&
    !state.listing.partial &&
    state.listing.omitted === 0
      ? state
      : null;
  // Recomputed per read, hash or Bots list, not on each render of the parent.
  const { texts, cards, checks, seated } = useMemo(() => {
    const texts = new Set<string>();
    const cards: CardCheckEntry[] = [];
    if (!ready) return { texts, cards, checks: [], seated: false };
    const review = kanbanLanes(ready.listing, ready.items, Date.now()).find(
      (lane) => lane.id === "review",
    );
    for (const card of review?.cards ?? []) {
      const read = ready.bodies.get(card.ref) ?? null;
      const text = read ? handoffKeyText(read.source) : null;
      if (text !== null) texts.add(text);
      cards.push({
        card,
        read,
        modifiedS: ready.listing.modified.get(card.ref),
        key: text === null ? null : (keys.get(text) ?? null),
      });
    }
    const seated = teamRoster(bots, workspaceId).seats.some(
      ({ seat, bot }) => seat.seat === "verifier" && bot !== null,
    );
    const checks: CheckAction[] =
      online && seated ? checkActions({ workspaceId, bots, cards }) : [];
    return { texts, cards, checks, seated };
  }, [ready, keys, bots, online, workspaceId]);
  // Per render, outside the memo: the copy's pull request answer (`copyOf`) can change with no new
  // read, and the pass is cheap over the memoized entries.
  const actions: (CheckAction | PublishAction)[] = [...checks];
  if (online && seated && publishAutoIds && publishCopyOf)
    actions.push(
      ...publishActions({
        workspaceId,
        bots,
        cards,
        autoIds: publishAutoIds,
        copyOf: publishCopyOf,
      }),
    );

  // One hash per key text not cached or pending yet (the key is async: SHA-256 via crypto.subtle).
  useEffect(() => {
    for (const text of texts) {
      if (keys.has(text) || hashing.current.has(text)) continue;
      hashing.current.add(text);
      void reviewKey(text).then(
        (key) => {
          hashing.current.delete(text);
          if (signalRef.current?.aborted === false)
            setKeys((prev) => (prev.has(text) ? prev : new Map(prev).set(text, key)));
        },
        () => {
          hashing.current.delete(text);
        },
      );
    }
  });

  // At most one launch in flight; the first action not tried yet (nor busy on this same read).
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
    if (!ready || !signal || signal.aborted || inFlight.current) return;
    const tried = triedFor(botsApi);
    const { listing } = ready;
    const action = actions.find((candidate) => {
      if (candidate.kind !== "publish" && awaitingStart?.has(candidate.ref)) return false;
      if (candidate.kind === "publish" && held.current === listing) return false;
      const id = attemptId(workspaceId, candidate);
      return !tried.has(id) && busy.current.get(id) !== listing;
    });
    if (!action) return;
    const id = attemptId(workspaceId, action);
    tried.add(id);
    inFlight.current = true;
    void (async () => {
      let result: PublishLaunchResult | CheckLaunchResult;
      try {
        if (action.kind === "publish") {
          const publishLaunch = publishLaunchRef.current;
          result = publishLaunch ? await publishLaunch(action, signal) : "failed";
        } else result = await launchRef.current(action, signal);
      } catch {
        result = "failed";
      }
      inFlight.current = false;
      // Cut short by the unmount, with its claim given back: the next mount asks again.
      if (signal.aborted && result === "failed") result = "busy";
      if (result === "busy" || result === "held") {
        tried.delete(id);
        busy.current.set(id, listing);
        if (result === "held") held.current = listing;
        if (!signal.aborted && !retry.current) {
          const timer = setTimeout(() => {
            retry.current = null;
            busy.current.clear();
            held.current = null;
            setSettled((count) => count + 1);
          }, CHECK_RETRY_MS);
          retry.current = { timer, listing };
        }
      } else if (result === "unapproved") {
        // Wait for a new read after the owner's Start. The handoff itself may be unchanged.
        tried.delete(id);
        busy.current.set(id, listing);
      } else busy.current.delete(id);
      if (!signal.aborted) setSettled((count) => count + 1);
    })();
  });

  return null;
}
