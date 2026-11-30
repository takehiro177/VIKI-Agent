/**
 * CardCheckRunner: the window-side Checker launcher (SN section 4, "Checker launcher"). Renders
 * nothing. It reads the vault's Kanban with its own `useKanbanRead` and acts only on a ready read
 * that is neither `reading` nor `stale` and whose listing is complete (not `partial`, nothing
 * `omitted`): it hashes each review card's Handoff lines (`reviewKey` of `handoffKeyText`, cached
 * by that text), asks `checkActions` what to start, and hands one action at a time to `launch`
 * (App's claim, then task thread). Nothing starts while the window is offline or while no Bot in
 * that read holds the `checker` seat (`teamRoster`), a send-back included.
 *
 * Each tried `(ref, review key, kind)` is remembered for the window's life in a module-level map
 * keyed by the `botsApi` object (as `state/vaultOverview.ts` keys its memory by api), so a
 * remount does not ask again. A `busy` answer is dropped from it instead and tried again on the
 * next read (a new listing) or `CHECK_RETRY_MS` later on the same read while that read is still
 * ready, whichever comes first: one retry timer at most, dropped on unmount and on a new read.
 * Unmounting aborts the in-flight launch's signal, and the runner starts nothing after that. The
 * server's claim is what bounds starts across windows and reloads; this memory only keeps one
 * window from asking twice.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { BotsApi } from "../../clients/messaging/botsApi";
import { teamRoster } from "../Bots/team";
import { type CardCheckEntry, type CheckAction, checkActions, reviewKey } from "./cardChecks";
import { handoffKeyText } from "./kanbanBody";
import { type KanbanListing, kanbanLanes } from "./kanbanCards";
import { type UseKanbanReadOptions, useKanbanRead } from "./useKanbanRead";

export type CheckLaunchResult = "started" | "busy" | "refused" | "failed";

/** How long after the first busy answer on a read its busy actions are tried again, when no newer
 * read comes first (a full Bot, settings not loaded yet, a claim that got no answer). */
export const CHECK_RETRY_MS = 60_000;

export interface CardCheckRunnerProps {
  api: UseKanbanReadOptions["api"];
  workspaceId: string;
  botsApi: Pick<BotsApi, "list">;
  /** Bumped by the caller for each `kanban.changed` frame naming this workspace. */
  changes: number;
  /** Whether the window socket is open. */
  online: boolean;
  /** Claims the action's run, then starts its task thread; `signal` aborts once this unmounts. */
  launch: (action: CheckAction, signal: AbortSignal) => Promise<CheckLaunchResult>;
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

function attemptId(workspaceId: string, action: CheckAction): string {
  return JSON.stringify([workspaceId, action.ref, action.reviewKey, action.kind]);
}

export function CardCheckRunner({
  api,
  workspaceId,
  botsApi,
  changes,
  online,
  launch,
}: CardCheckRunnerProps): null {
  const { state, bots } = useKanbanRead({ api, workspaceId, botsApi, changes, online });
  const [keys, setKeys] = useState<ReadonlyMap<string, string>>(new Map());
  // Bumped when a launch settles, so the next action of the same read can start.
  const [, setSettled] = useState(0);
  const hashing = useRef(new Set<string>());
  const launchRef = useRef(launch);
  launchRef.current = launch;
  const signalRef = useRef<AbortSignal | null>(null);
  const inFlight = useRef(false);
  // A busy attempt's id, with the listing it was decided from: tried again once a newer read lands.
  const busy = useRef(new Map<string, KanbanListing>());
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
  // Recomputed per read, hash or Bots list, not on each render of the parent.
  const { texts, actions } = useMemo(() => {
    const texts = new Set<string>();
    const cards: CardCheckEntry[] = [];
    if (!ready) return { texts, actions: [] };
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
      ({ seat, bot }) => seat.seat === "checker" && bot !== null,
    );
    return { texts, actions: online && seated ? checkActions({ workspaceId, bots, cards }) : [] };
  }, [ready, keys, bots, online, workspaceId]);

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
      const id = attemptId(workspaceId, candidate);
      return !tried.has(id) && busy.current.get(id) !== listing;
    });
    if (!action) return;
    const id = attemptId(workspaceId, action);
    tried.add(id);
    inFlight.current = true;
    void (async () => {
      let result: CheckLaunchResult;
      try {
        result = await launchRef.current(action, signal);
      } catch {
        result = "failed";
      }
      inFlight.current = false;
      if (result === "busy") {
        tried.delete(id);
        busy.current.set(id, listing);
        if (!signal.aborted && !retry.current) {
          const timer = setTimeout(() => {
            retry.current = null;
            busy.current.clear();
            setSettled((count) => count + 1);
          }, CHECK_RETRY_MS);
          retry.current = { timer, listing };
        }
      } else busy.current.delete(id);
      if (!signal.aborted) setSettled((count) => count + 1);
    })();
  });

  return null;
}
