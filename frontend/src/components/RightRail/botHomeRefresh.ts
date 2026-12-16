/**
 * When Bot Home asks the store for fresh facts about the projects its cards' worktrees live in.
 * Nothing here reads or waits by itself: the hook calls `refreshRoots()`, `nudge(ids)` (the store's
 * health read, which has its own gap) and `askPulls?.(id)` (the pull-request read, one `gh` each),
 * and watches each project's `PullRead` settle. It is `state/pullRefresh.ts`'s rule over several
 * projects, so the back-off is that file's `backoff`.
 *
 * - `active` is the caller's "this Bot's Home is on screen"; while it is false nothing is asked,
 *   no roots read runs and no timer is armed.
 * - `refreshRoots` runs when `active` turns true and when `rootsKey` (Kanban's change count) moves
 *   while active, never on a timer: a new card worktree shows up through the roots.
 * - `nudge` and `askPulls` run, each id once, when `active` turns true, when the project list
 *   changes and when `cue` changes. Duplicate ids count once; the caller cuts the list.
 * - After a settled read (a new `PullRead` object of an asked project): if any new one failed, add a
 *   failure and arm `backoff(failures)`; else, with no asked project still failed, reset the count
 *   and arm `PULL_OPEN_MS` only while `openIds` is non-empty (no open pull request, no polling).
 *   The timer asks everything once and the next settled read arms the next one.
 * - While failures > 0 the `active` and `cue` asks are skipped (`active` arms the back-off wait
 *   instead); a project list change resets the count and asks.
 */

import { useCallback, useEffect, useRef } from "react";
import { type ProjectsTimers, type PullRead, windowTimers } from "../../state/projects";
import { backoff, PULL_OPEN_MS } from "../../state/pullRefresh";

export interface BotHomeRefreshInput {
  active: boolean;
  /** The projects to ask, in the caller's order (at most four: the caller cuts). */
  projectIds: readonly string[];
  /** The asked projects with an open pull request; any one of them keeps the 60 s timer going. */
  openIds: readonly string[];
  /** The task header shares its project read with the rail, including its own PR poll. */
  taskCopy?: { workspace_id: string; worktree_id: string } | undefined;
  /** App's `${selectedId}:${replyLanded}`: changes on a chat switch or a landed reply. */
  cue: string;
  /** Kanban's change count (or any key that moves when the cards changed). */
  rootsKey: string | number;
  /** The store's pull reads by project id; a new object is one settled read. */
  pulls: ReadonlyMap<string, PullRead> | undefined;
  refreshRoots: () => void;
  nudge: (projectIds: readonly string[]) => void;
  askPulls?: (projectId: string) => void;
  timers?: ProjectsTimers;
}

export function useBotHomeRefresh({
  active,
  projectIds,
  openIds,
  taskCopy,
  cue,
  rootsKey,
  pulls,
  refreshRoots,
  nudge,
  askPulls,
  timers = windowTimers,
}: BotHomeRefreshInput): void {
  const ids = [...new Set(projectIds)];
  const key = ids.join("\n");
  const failures = useRef(0);
  const handle = useRef<number | null>(null);
  // Reads held before this hook asked for anything were settled earlier: only later ones count.
  const seen = useRef(new Map<string, PullRead | undefined>());
  const taskProject = taskCopy?.workspace_id;
  const read = taskProject ? pulls?.get(taskProject) : undefined;
  const row = taskCopy && read?.byWorktree.get(taskCopy.worktree_id);
  // The header stops polling when its own PR closes. A different visible PR in
  // that project still needs the rail's timer, even if its read preceded this mount.
  const pollSibling =
    taskProject !== undefined &&
    read?.status === "ok" &&
    openIds.includes(taskProject) &&
    !(row && "pull" in row && row.pull?.state === "OPEN");
  // The callbacks and lists are new objects on every render; only the triggers below may ask.
  const current = { ids, openIds, refreshRoots, nudge, askPulls, timers, taskProject, pollSibling };
  const latest = useRef(current);
  latest.current = current;

  const disarm = useCallback(() => {
    if (handle.current !== null) latest.current.timers.clear(handle.current);
    handle.current = null;
  }, []);

  const askAll = useCallback((scheduled = false) => {
    const { ids: asked, nudge: doNudge, askPulls: doAsk } = latest.current;
    if (asked.length === 0) return;
    doNudge(asked);
    if (!doAsk) return;
    for (const id of asked) {
      if (id !== latest.current.taskProject || (scheduled && latest.current.pollSibling)) doAsk(id);
    }
  }, []);

  const arm = useCallback(
    (ms: number) => {
      disarm();
      handle.current = latest.current.timers.set(() => {
        handle.current = null;
        askAll(true);
      }, ms);
    },
    [disarm, askAll],
  );

  // The hook's own timer must not outlive it (StrictMode runs this cleanup between its two mounts).
  useEffect(() => disarm, [disarm]);

  // A project list change starts over; the ask below then runs with no failures.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` is the trigger, not a value read.
  useEffect(() => {
    failures.current = 0;
    disarm();
    seen.current = new Map(latest.current.ids.map((id) => [id, pulls?.get(id)]));
  }, [key, disarm]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `rootsKey` is a trigger, not a value read.
  useEffect(() => {
    if (active) latest.current.refreshRoots();
  }, [active, rootsKey]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` and `cue` are triggers, not values read.
  useEffect(() => {
    if (!active) {
      disarm();
      return;
    }
    if (failures.current > 0) {
      if (handle.current === null) arm(backoff(failures.current));
      return;
    }
    disarm();
    askAll();
  }, [active, key, cue, arm, disarm, askAll]);

  // A card can also become visible later, for example by expanding Closed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: key and cue disarm the previous timer above.
  useEffect(() => {
    if (active && pollSibling && failures.current === 0 && handle.current === null)
      arm(PULL_OPEN_MS);
  }, [active, pollSibling, arm, key, cue]);

  useEffect(() => {
    let fresh = false;
    let freshFailed = false;
    let anyFailed = false;
    for (const id of latest.current.ids) {
      const read = pulls?.get(id);
      if (read?.status === "failed") anyFailed = true;
      if (read === seen.current.get(id)) continue;
      seen.current.set(id, read);
      if (read === undefined) continue;
      fresh = true;
      if (read.status === "failed") freshFailed = true;
    }
    if (!fresh) return;
    if (freshFailed) failures.current += 1;
    else if (anyFailed)
      return; // another project is still backing off: its wait stands
    else failures.current = 0;
    if (!active) return;
    if (freshFailed) arm(backoff(failures.current));
    else if (latest.current.openIds.length > 0) arm(PULL_OPEN_MS);
    else disarm();
  }, [pulls, active, arm, disarm]);
}
