import type { PrFacts, PrPull } from "./pullFacts";

/** Facts about a worktree's git state (B1 reads these from Review; tree rows and the Work tab pass null). */
export type GitFacts = {
  changes: number;
  /** No operation in progress and the change list is not truncated. */
  committable: boolean;
  /** The change list was cut at the cap, so `changes` is a lower bound. */
  truncated?: boolean;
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
  /** The pull request read; absent counts as unread. */
  pr?: PrFacts | undefined;
  /** The branch the worktree is on, for a draft pull request (absent: no PR is opened from here). */
  branch?: string | undefined;
  /** The title a draft pull request would carry: the worktree's purpose, else its name. */
  title?: string | undefined;
};

export type Stage =
  | "missing"
  | "setting_up"
  | "needs_you"
  | "merged"
  | "ready_to_merge"
  | "working"
  | "in_review"
  | "idle";

/** The pull request when the read answered and it is open. */
export function openPull(f: ProjectFacts): PrPull | null {
  return f.pr?.read === "ok" && f.pr.pull?.state === "open" ? f.pr.pull : null;
}

/** Merge proof, or a MERGED pull request at this worktree's head. */
export function isMerged(f: ProjectFacts): boolean {
  if (f.merged) return true;
  const pull = f.pr?.read === "ok" ? f.pr.pull : null;
  return pull?.state === "merged" && pull.headMatches;
}

/** Row 7's pull request causes: failed checks, changes requested, a conflict or a branch behind its base. */
function needsYouPull(p: PrPull): boolean {
  return (
    p.checks === "failed" ||
    p.review === "changes_requested" ||
    p.mergeable === "conflicting" ||
    p.mergeState === "behind"
  );
}

/** Row 8: open, not a draft, checks passed, review satisfied, head matches, GitHub not blocking. */
function readyPull(p: PrPull): boolean {
  return (
    !p.draft &&
    p.checks === "passed" &&
    (p.review === "approved" || p.review === "none") &&
    p.headMatches &&
    p.mergeState !== "blocked"
  );
}

/** First match wins: missing, setting up, failed, merged, a card waits, a reply runs, a conflict, an
 * operation or a pull request cause, ready to merge, in review, idle. */
export function stage(f: ProjectFacts): Stage {
  if (f.missing) return "missing";
  if (f.phase === "setting_up") return "setting_up";
  if (f.phase === "failed") return "needs_you";
  if (isMerged(f)) return "merged";
  if (f.chats.waitingId !== null) return "needs_you";
  if (f.chats.runningId !== null) return "working";
  if (f.git !== null && ((f.git.conflicts ?? 0) > 0 || (f.git.operation ?? null) !== null)) {
    return "needs_you";
  }
  const pull = openPull(f);
  if (pull !== null) {
    if (needsYouPull(pull)) return "needs_you";
    return readyPull(pull) ? "ready_to_merge" : "in_review";
  }
  return "idle";
}

/** Tree sort order: needs_you, merged, ready_to_merge, working, in_review, setting_up, idle, missing. */
export const STAGE_ORDER: readonly Stage[] = [
  "needs_you",
  "merged",
  "ready_to_merge",
  "working",
  "in_review",
  "setting_up",
  "idle",
  "missing",
];

export function stageRank(s: Stage): number {
  return STAGE_ORDER.indexOf(s);
}
