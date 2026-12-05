/** Facts about a worktree's git state (B1 reads these from Review; tree rows and the Work tab pass null). */
export type GitFacts = {
  changes: number;
  /** No operation in progress and the change list is not truncated. */
  committable: boolean;
  ahead: number;
  remote: boolean;
  fastForward: boolean;
  base: string;
  /** Commits the base has that this branch lacks (B2 health); absent counts as 0. */
  behind?: number;
  /** Unmerged files; above 0 the worktree is mid-conflict. */
  conflicts?: number;
  /** A git operation that stopped partway; null or absent when none. */
  operation?: GitOperation | null;
  /** Counts against the branch's own remote copy; null when it was never pushed, absent when unread. */
  upstream?: { ahead: number; behind: number } | null;
};

export type GitOperation = "merge" | "rebase" | "cherry_pick" | "revert";

export type ProjectFacts = {
  trusted: boolean;
  phase: "setting_up" | "failed" | "made";
  missing: boolean;
  merged: boolean;
  chats: { count: number; waitingId: string | null; runningId: string | null };
  git: GitFacts | null;
  /** A Bot's worktree: it changes only through its Bot, so no git action is its main button. */
  bot?: boolean;
};

export type Stage = "missing" | "setting_up" | "needs_you" | "merged" | "working" | "idle";

/** First match wins: missing, setting up, failed, merged, a card waits, a reply runs, a conflict or operation, idle. */
export function stage(f: ProjectFacts): Stage {
  if (f.missing) return "missing";
  if (f.phase === "setting_up") return "setting_up";
  if (f.phase === "failed") return "needs_you";
  if (f.merged) return "merged";
  if (f.chats.waitingId !== null) return "needs_you";
  if (f.chats.runningId !== null) return "working";
  if (f.git !== null && ((f.git.conflicts ?? 0) > 0 || (f.git.operation ?? null) !== null)) {
    return "needs_you";
  }
  return "idle";
}

/** Tree sort order: needs_you, merged, working, setting_up, idle, missing. */
export const STAGE_ORDER: readonly Stage[] = [
  "needs_you",
  "merged",
  "working",
  "setting_up",
  "idle",
  "missing",
];

export function stageRank(s: Stage): number {
  return STAGE_ORDER.indexOf(s);
}
