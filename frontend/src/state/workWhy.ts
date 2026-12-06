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

/** The Work card's reason line. It differs from `whyText` in one case: Needs you with no chat
 * waiting and git not stopped, where an open pull request with failed checks or a requested change
 * is the cause the owner should read. */
export function workWhy(f: ProjectFacts, s: Stage, pull: WhyPull | null): string {
  const base = whyText(f, s);
  // Only the plain "a card waits" answer is replaced: every other line names a more direct cause.
  if (s !== "needs_you" || base !== t("projects.why.needs_you") || f.chats.waitingId !== null) {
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
