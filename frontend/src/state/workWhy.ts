import type { PullState, ReviewDecision } from "../clients/code/pullsApi";
import { whyText } from "../components/Projects/WorktreeFacts";
import { t, tf } from "../i18n/t";
import type { ProjectFacts, Stage } from "./stage";

/** What the Work tab knows of the worktree's pull request: only numbers and enums, never GitHub's
 * own text, so nothing a stranger wrote reaches the sentence. */
export interface WhyPull {
  state: PullState;
  number: number;
  failed: number;
  decision: ReviewDecision | null;
}

// The lines that a counted or numbered one replaces: every other line names a more direct cause.
const REPLACED = [
  "projects.why.needs_you",
  "projects.why.pull_failed",
  "projects.why.pull_changes",
] as const;

/** The Work card's reason line. It differs from `whyText` in one case: Needs you with no chat
 * waiting and git not stopped, where it says how many checks failed on which pull request, or
 * which one has a requested change. */
export function workWhy(f: ProjectFacts, s: Stage, pull: WhyPull | null): string | null {
  const base = whyText(f, s);
  if (s !== "needs_you" || f.chats.waitingId !== null || !REPLACED.some((key) => base === t(key))) {
    return base;
  }
  if (pull === null || pull.state !== "OPEN") return base;
  if (pull.failed > 0) {
    return pull.failed === 1
      ? tf("work_tab.why.failed_one", { number: pull.number })
      : tf("work_tab.why.failed", { count: pull.failed, number: pull.number });
  }
  if (pull.decision === "CHANGES_REQUESTED") {
    return tf("work_tab.why.changes_requested", { number: pull.number });
  }
  return base;
}
