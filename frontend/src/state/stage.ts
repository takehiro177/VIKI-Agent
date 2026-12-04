/** Facts about a worktree's git state (B1 reads these from Review; tree rows and the Work tab pass null). */
export type GitFacts = {
  changes: number;
  /** No operation in progress and the change list is not truncated. */
  committable: boolean;
  ahead: number;
  remote: boolean;
  fastForward: boolean;
  base: string;
};

export type ProjectFacts = {
  trusted: boolean;
  phase: "setting_up" | "failed" | "made";
  missing: boolean;
  merged: boolean;
  chats: { count: number; waitingId: string | null; runningId: string | null };
  git: GitFacts | null;
};

export type Stage = "missing" | "setting_up" | "needs_you" | "merged" | "working" | "idle";

/** First match wins: missing, setting up, failed, merged, a card waits, a reply runs, idle. */
export function stage(f: ProjectFacts): Stage {
  if (f.missing) return "missing";
  if (f.phase === "setting_up") return "setting_up";
  if (f.phase === "failed") return "needs_you";
  if (f.merged) return "merged";
  if (f.chats.waitingId !== null) return "needs_you";
  if (f.chats.runningId !== null) return "working";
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
