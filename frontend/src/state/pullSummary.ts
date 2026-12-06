import type { PullJson } from "../clients/code/pullsApi";
import { t } from "../i18n/t";
import { FAILED } from "./pullFacts";

export interface PullSummary {
  /** "Open", "Draft" or "Merged", then " · " and the review decision when GitHub gave one. */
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
  const state = pull.is_draft ? t("pulls.is_draft") : t(`pulls.state.${pull.state}`);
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
      check.conclusion === "PENDING" ||
      check.conclusion === "EXPECTED" ||
      (check.conclusion === null && check.status !== "COMPLETED")
    )
      running += 1;
  }
  return { stateLine, passed, failed: failedNames.length, running, failedNames };
}
