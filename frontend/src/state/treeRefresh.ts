/**
 * When the Work tab's branch tree asks the store for fresh facts. Nothing here reads or waits: the
 * hook calls `nudge(projectId)` (the store's health read, which has its own gap) and then
 * `askPulls?.(projectId)` (the pull-request read, passed only where nothing else reads them).
 *
 * - `active` is the caller's "Work tab shown and a project known"; a null project is inactive too.
 * - It asks when `active` turns true, when `projectId` changes while active and when `cue` changes
 *   while active. A cue that moved while inactive reads once on showing, not before.
 */

import { useEffect, useRef } from "react";

export interface TreeRefreshInput {
  active: boolean;
  projectId: string | null;
  /** App's `${selectedId}:${replyLanded}`: changes on a chat switch or a landed reply. */
  cue: string;
  nudge: (projectId: string) => void;
  askPulls?: (projectId: string) => void;
}

export function useTreeRefresh({
  active,
  projectId,
  cue,
  nudge,
  askPulls,
}: TreeRefreshInput): void {
  const on = active && projectId !== null;
  // The callbacks are new objects on every render; only the three triggers below may ask.
  const latest = useRef({ nudge, askPulls });
  latest.current = { nudge, askPulls };

  // biome-ignore lint/correctness/useExhaustiveDependencies: `cue` is a trigger, not a value read.
  useEffect(() => {
    if (!on || projectId === null) return;
    latest.current.nudge(projectId);
    latest.current.askPulls?.(projectId);
  }, [on, projectId, cue]);
}
