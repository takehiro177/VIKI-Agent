import type { PullJson } from "../clients/code/pullsApi";
import { t } from "../i18n/t";
import { FAILED, PENDING } from "./pullFacts";

export interface PullSummary {
  /** "Open", "Draft", "Merged" or "Closed", then " · " and the review decision when there is one. */
  stateLine: string;
  passed: number;
  failed: number;
  running: number;
  /** Every failed check's name, in GitHub's order; the card decides how many to show. */
  failedNames: string[];
}

/** The card's words and counts for one pull request. A check counts as running when it has no
 * conclusion and has not completed, or when its conclusion says it is still waiting. */
export function pullSummary(pull: PullJson): PullSummary {
  // GitHub keeps the draft mark on a pull request that was closed as a draft.
  const draft = pull.is_draft && pull.state === "OPEN";
  const state = draft ? t("pulls.is_draft") : t(`pulls.state.${pull.state}`);
  const stateLine =
    pull.review_decision === null
      ? state
      : `${state} · ${t(`pulls.decision.${pull.review_decision}`)}`;
  let passed = 0;
  let running = 0;
  const failedNames: string[] = [];
  for (const check of pull.checks) {
    if (check.conclusion === "SUCCESS") passed += 1;
    else if (check.conclusion !== null && FAILED.has(check.conclusion))
      failedNames.push(check.name);
    else if (
      check.conclusion === null ? check.status !== "COMPLETED" : PENDING.has(check.conclusion)
    )
      running += 1;
  }
  return { stateLine, passed, failed: failedNames.length, running, failedNames };
}
