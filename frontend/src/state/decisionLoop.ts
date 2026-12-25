/**
 * Keeps the launcher's view fresh: `useDecisionLauncher(api, {visible})` reads GET `launcher`
 * once whenever the launcher is or becomes visible and every `POLL_MS` after that while it
 * stays visible; `open()` re-checks through POST `launcher/open` before the panel shows
 * anything, holding `checking` true until it settles; `feedback()` answers one item, from the
 * launcher unless its caller says the Decision page; `observe()` posts an impression/open/act best effort.
 *
 * Rules:
 * - Every plain read and every `open()` call claims the next number off one shared counter. A
 *   response only replaces `view` while its own number is still the newest one claimed, so a
 *   slow plain read started before `open()` can never overwrite the re-check it raced — the
 *   newer call's own answer always wins, whichever settles first. `checking` instead follows
 *   the latest `open()` controller and any refresh requested by a write during the re-check.
 * - A background read skips a tick while a plain read or a re-check is in flight. Otherwise
 *   a visibility change or heartbeat can supersede an explicit re-check with older data.
 *   Refreshes after writes during pending reads share a new GET after those reads settle.
 *   `open()` carries no such guard — it always runs, concurrently with whatever plain read happens
 *   to be going.
 * - A failed read clears stale suggestions. The draft stays editable while the user retries.
 * - Pending feedback hides just its target in the latest server view. On failure, removing
 *   that filter restores the item in order if it still exists. A confirmed dismissal hides
 *   only that episode in reads already in flight. The next fresh view is authoritative.
 * - `observe()` never throws and is never retried; a "shown" key already posted for the view
 *   currently on screen is dropped, and the de-dup resets the moment a new view replaces it.
 * - No timer runs while `visible` is false. Becoming visible (including already being visible at
 *   mount) fires one immediate read; the 15 s interval restarts counting from that same moment.
 * - Unmounting aborts every plain read and `open()` call still in flight. `feedback`/`observe`
 *   offer the wire no signal to abort; their completions are simply dropped once unmounted.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type DecisionLoopApi,
  DecisionLoopApiError,
  type FeedbackBody,
  type FeedbackReason,
  type FeedbackValue,
  type ItemView,
  LAUNCHER_LEVELS,
  type LauncherLevel,
  type LauncherView,
  type ObserveEvent,
} from "../clients/decisionLoop/types";

/** How often the launcher re-reads while visible. */
export const POLL_MS = 15_000;

export interface UseDecisionLauncherOptions {
  /** Whether the launcher (its icon, badge or open panel) is on screen right now. The caller
   * decides this (typically from `document.visibilityState`); the hook never reads `document`
   * itself, so it needs no real DOM visibility state to test. */
  visible: boolean;
}

/** `feedback()`'s own target: a shown item by its key, or a held-back row by its episode. */
export type FeedbackTarget = { item_key: string } | { episode_id: string };

interface HiddenItem {
  target: FeedbackTarget;
  /** Last request that could have read this episode before feedback committed. */
  through?: number;
}

function matches(item: ItemView, target: FeedbackTarget): boolean {
  return "item_key" in target
    ? item.item_key === target.item_key
    : item.episode_id === target.episode_id;
}

/** Keep the ring and counts consistent with the filtered list (wire.launcher_view). */
function visibleItems(view: LauncherView, hidden: HiddenItem[]): LauncherView {
  const items = view.items.filter((item) => !hidden.some((row) => matches(item, row.target)));
  if (items.length === view.items.length) return view;
  let level: LauncherLevel = "idle";
  let count = 0;
  for (const item of items) {
    if (item.level === "silent") continue;
    if (item.level !== "list") count++;
    const next = item.level === "badge" && item.kind === "ask" ? "question" : item.level;
    if (LAUNCHER_LEVELS.indexOf(next) > LAUNCHER_LEVELS.indexOf(level)) level = next;
  }
  return { ...view, items, level, count, open: items.length };
}

export interface UseDecisionLauncherResult {
  /** The latest applied view, or `null` while loading initially or after a failed read. */
  view: LauncherView | null;
  /** The latest failure's code (`DecisionLoopApiError.code`), cleared by the next successful
   * read, re-check or feedback call. */
  error: string | null;
  /** True from an `open()` call until its own re-check settles. */
  checking: boolean;
  /** Re-checks through `launcher/open`; see the module doc. */
  open(): void;
  /** Answers one item (or held-back episode) with source "launcher"; see the module doc. */
  feedback(
    target: FeedbackTarget,
    value: FeedbackValue,
    reason?: FeedbackReason,
    source?: "launcher" | "page",
  ): void;
  /** Posts an observation best effort; never throws, never retried. */
  observe(event: ObserveEvent, keys: string[]): void;
  /** Forces a plain read now (folded with whatever plain-read discipline already applies). */
  refresh(): void;
}

function codeOf(error: unknown): string {
  return error instanceof DecisionLoopApiError ? error.code : "failed";
}

export function useDecisionLauncher(
  api: DecisionLoopApi,
  options: UseDecisionLauncherOptions,
): UseDecisionLauncherResult {
  const { visible } = options;

  const [received, setReceived] = useState<LauncherView | null>(null);
  const [hidden, setHidden] = useState<HiddenItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const view = useMemo(
    () => (received && hidden.length ? visibleItems(received, hidden) : received),
    [received, hidden],
  );

  const isMountedRef = useRef(true);
  // Reads and feedback share request order, so an old poll can't undo feedback.
  const seqRef = useRef(0);
  const appliedRef = useRef(0);
  // `open()` calls race only against each other for `checking`, never against a plain read.
  const openRef = useRef<AbortController | null>(null);
  const plainInFlightRef = useRef<AbortController | null>(null);
  const refreshPending = useRef(false);
  // "shown" de-dup, reset to empty every time `view` is replaced (one epoch per view).
  const shownRef = useRef<Set<string>>(new Set());
  // Every AbortController for a plain read or an `open()` call still outstanding; unmount aborts
  // and clears all of them.
  const controllersRef = useRef<Set<AbortController>>(new Set());

  const applyView = useCallback(
    (seq: number, next: LauncherView | null, error: string | null = null) => {
      if (seq < appliedRef.current) return;
      appliedRef.current = seq;
      setReceived(next);
      setHidden((rows) => rows.filter((row) => row.through === undefined || seq <= row.through));
      setError(error);
      shownRef.current = new Set();
    },
    [],
  );

  const readLauncher = useCallback(
    async function read(mode: "poll" | "refresh" | "open"): Promise<void> {
      if (!isMountedRef.current) return;
      const opening = mode === "open";
      if (!opening && (plainInFlightRef.current || openRef.current)) {
        if (mode === "refresh") refreshPending.current = true;
        return;
      }
      // A newly started request includes the changes from any earlier write.
      refreshPending.current = false;
      const controller = new AbortController();
      const owner = opening ? openRef : plainInFlightRef;
      owner.current = controller;
      if (opening) setChecking(true);
      controllersRef.current.add(controller);
      const mySeq = ++seqRef.current;
      try {
        const result = opening
          ? await api.openLauncher(controller.signal)
          : await api.launcher(controller.signal);
        if (!controller.signal.aborted && mySeq === seqRef.current) applyView(mySeq, result);
      } catch (err) {
        if (!controller.signal.aborted && mySeq === seqRef.current)
          applyView(mySeq, null, codeOf(err));
      } finally {
        controllersRef.current.delete(controller);
        if (owner.current === controller) {
          owner.current = null;
          if (!openRef.current) {
            if (refreshPending.current) {
              if (!plainInFlightRef.current) void read("refresh");
            } else {
              setChecking(false);
            }
          }
        }
      }
    },
    [api, applyView],
  );

  const open = useCallback(() => readLauncher("open"), [readLauncher]);

  const feedback = useCallback(
    async (
      target: FeedbackTarget,
      value: FeedbackValue,
      reason?: FeedbackReason,
      source: "launcher" | "page" = "launcher",
    ): Promise<void> => {
      const mySeq = ++seqRef.current;
      const entry = { target };
      const episode = received?.items.find((item) => matches(item, target))?.episode_id;
      setHidden((rows) => [...rows, entry]);

      const body: FeedbackBody =
        "item_key" in target
          ? {
              item_key: target.item_key,
              episode_id: null,
              value,
              reason: reason ?? null,
              source,
            }
          : {
              item_key: null,
              episode_id: target.episode_id,
              value,
              reason: reason ?? null,
              source,
            };

      let confirmed: HiddenItem | undefined;
      try {
        const result = await api.feedback(body);
        if (!isMountedRef.current) return;
        // Another request may already have read the old list, in either response order.
        // A useful label can leave an item open, so only hide a confirmed removal.
        if (
          episode &&
          seqRef.current > mySeq &&
          !result.items.some((item) => item.episode_id === episode)
        ) {
          confirmed = { target: { episode_id: episode }, through: seqRef.current };
        }
        applyView(mySeq, result);
      } catch (err) {
        if (!isMountedRef.current) return;
        setError(codeOf(err));
      } finally {
        if (isMountedRef.current)
          setHidden((rows) => {
            const rest = rows.filter((row) => row !== entry);
            return confirmed ? [...rest, confirmed] : rest;
          });
      }
    },
    [api, applyView, received],
  );

  const observe = useCallback(
    (event: ObserveEvent, keys: string[]): void => {
      let toSend = keys;
      if (event === "shown") {
        const fresh = keys.filter((key) => !shownRef.current.has(key));
        for (const key of fresh) shownRef.current.add(key);
        toSend = fresh;
      }
      if (toSend.length === 0) return;
      void api.observe(event, toSend).catch(() => {});
    },
    [api],
  );

  const refresh = useCallback((): void => {
    void readLauncher("refresh");
  }, [readLauncher]);

  // Unmount: abort every plain read and `open()` call still outstanding.
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      for (const controller of controllersRef.current) controller.abort();
      controllersRef.current.clear();
      refreshPending.current = false;
      openRef.current = null;
      plainInFlightRef.current = null;
    };
  }, []);

  // Reads once whenever the launcher is or becomes visible (mount included, when already visible
  // then); a transition to hidden fires nothing of its own.
  useEffect(() => {
    if (visible) void readLauncher("poll");
  }, [visible, readLauncher]);

  // The 15 s heartbeat: only ticks while visible, and restarts counting from scratch every time
  // visibility resumes.
  useEffect(() => {
    if (!visible) return;
    const id = setInterval(() => void readLauncher("poll"), POLL_MS);
    return () => clearInterval(id);
  }, [visible, readLauncher]);

  return { view, error, checking, open, feedback, observe, refresh };
}
