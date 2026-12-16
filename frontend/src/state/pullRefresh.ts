/**
 * When the Work tab asks the store for a worktree's pull request again. Nothing here reads: the
 * hook calls `ask(workspaceId)` (the store's `prChanged`) and watches the project's `PullRead`
 * settle, because each read runs `gh`.
 *
 * - `active` is the caller's "Work tab selected, sidebar on screen, document visible, chat in a
 *   worktree"; while it is false nothing is asked and no timer is armed.
 * - It asks when `active` turns true, when `cue` changes, when the worktree changes, when the timer
 *   fires and on `retry()`.
 * - After each settled read (a new `PullRead` object): an ok one resets the failure count and arms
 *   `PULL_OPEN_MS` only while this worktree's pull request is OPEN (a merged, closed or absent one,
 *   a refusal and a row error need no polling); a failed one adds a failure and arms
 *   `min(PULL_OPEN_MS * 2^failures, PULL_MAX_MS)`.
 * - While failures > 0 the `active` and `cue` asks are skipped (`active` arms the back-off wait
 *   instead); a worktree change and `retry()` reset the count and ask.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { type ProjectsTimers, type PullRead, windowTimers } from "./projects";

export const PULL_OPEN_MS = 60_000;
export const PULL_MAX_MS = 600_000;

export interface PullRefreshInput {
  active: boolean;
  workspaceId: string;
  worktreeId: string | null;
  /** App's `${selectedId}:${replyLanded}`: changes when a reply lands in the chat in front. */
  cue: string;
  /** The project's read from the store; a new object is one settled read. */
  read: PullRead | undefined;
  ask: (workspaceId: string) => void;
  timers?: ProjectsTimers;
}

/** The wait after `failures` failed reads in a row: 120, 240, 480, then 600 s. Exported so the Bot
 * Home hook (`RightRail/botHomeRefresh.ts`) keeps one copy of the rule. */
export function backoff(failures: number): number {
  return Math.min(PULL_OPEN_MS * 2 ** failures, PULL_MAX_MS);
}

function openPull(read: PullRead, worktreeId: string | null): boolean {
  const row = worktreeId === null ? undefined : read.byWorktree.get(worktreeId);
  return row !== undefined && !("error" in row) && row.pull?.state === "OPEN";
}

export function usePullRefresh({
  active,
  workspaceId,
  worktreeId,
  cue,
  read,
  ask,
  timers = windowTimers,
}: PullRefreshInput): { retry(): void } {
  return usePullSchedule({
    active: active && worktreeId !== null,
    workspaceId,
    worktreeId,
    cue,
    read,
    open: read !== undefined && openPull(read, worktreeId),
    ask,
    timers,
  });
}

/** Project-wide and single-branch reads follow the same visibility, retry and polling rules. */
export function usePullSchedule({
  active: on,
  workspaceId,
  worktreeId,
  cue,
  read,
  open,
  ask,
  timers = windowTimers,
}: Omit<PullRefreshInput, "read"> & {
  read: Pick<PullRead, "status"> | undefined;
  open: boolean;
}): { retry(): void } {
  const key = `${workspaceId}\n${worktreeId ?? ""}`;
  const failures = useRef(0);
  const handle = useRef<number | null>(null);
  // A read held at mount was settled before this hook asked for anything: only later ones count.
  const seen = useRef(read);
  const latest = useRef({ ask, workspaceId, timers });
  latest.current = { ask, workspaceId, timers };

  const disarm = useCallback(() => {
    if (handle.current !== null) latest.current.timers.clear(handle.current);
    handle.current = null;
  }, []);

  const arm = useCallback(
    (ms: number) => {
      disarm();
      handle.current = latest.current.timers.set(() => {
        handle.current = null;
        latest.current.ask(latest.current.workspaceId);
      }, ms);
    },
    [disarm],
  );

  // The hook's own timer must not outlive it (StrictMode runs this cleanup between its two mounts).
  useEffect(() => disarm, [disarm]);

  // A worktree change starts over; the ask below then runs with no failures.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` is the trigger, not a value read.
  useEffect(() => {
    failures.current = 0;
    disarm();
  }, [key, disarm]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` and `cue` are triggers, not values read.
  useEffect(() => {
    if (!on) {
      disarm();
      return;
    }
    if (failures.current > 0) {
      if (handle.current === null) arm(backoff(failures.current));
      return;
    }
    disarm();
    latest.current.ask(latest.current.workspaceId);
  }, [on, key, cue, arm, disarm]);

  useEffect(() => {
    if (read === seen.current) return;
    seen.current = read;
    if (read === undefined) return;
    failures.current = read.status === "failed" ? failures.current + 1 : 0;
    if (!on) return;
    if (read.status === "failed") arm(backoff(failures.current));
    else if (open) arm(PULL_OPEN_MS);
    else disarm();
  }, [read, on, open, arm, disarm]);

  const retry = useCallback(() => {
    failures.current = 0;
    disarm();
    latest.current.ask(latest.current.workspaceId);
  }, [disarm]);

  return { retry };
}

/** True while the document is visible; the Work tab polls nothing in a hidden window. */
export function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(() => !document.hidden);
  useEffect(() => {
    const update = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", update);
    update();
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return visible;
}
