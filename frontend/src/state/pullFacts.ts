import type { CheckConclusion, PullJson, PullStatusJson } from "../clients/code/pullsApi";

/** What the window knows about a worktree's pull request: a read that did not answer, a read that
 * needs `gh` set up (with the page to open instead, when health had one), or the answer. */
export type PrFacts =
  | { read: "unread" | "not_github" }
  | { read: "gh_missing" | "gh_signed_out"; compareUrl: string | null }
  | { read: "ok"; pull: PrPull | null };

export type PrChecks = "passed" | "failed" | "pending";
export type PrReview = "approved" | "changes_requested" | "required" | "none";

export type PrPull = {
  number: number;
  state: "open" | "closed" | "merged";
  draft: boolean;
  /** The worktree's HEAD is the pull request's head commit. */
  headMatches: boolean;
  headOid: string;
  title: string;
  /** The branch it merges into; null when the server did not say. */
  base: string | null;
  checks: PrChecks;
  /** GitHub lists no check. The rules count that as passed; the words must not. */
  noChecks?: true;
  review: PrReview;
  /** `unknown` also stands for a server that does not report it. */
  mergeable: "yes" | "conflicting" | "unknown";
  /** `other` covers every merge state that neither blocks nor needs an update. */
  mergeState: "behind" | "blocked" | "clean" | "other";
  url: string;
};

/** The conclusions that count as a failed check; Send to chat lists the same ones. */
export const FAILED: ReadonlySet<CheckConclusion> = new Set([
  "FAILURE",
  "TIMED_OUT",
  "CANCELLED",
  "STARTUP_FAILURE",
  "ACTION_REQUIRED",
  "ERROR",
]);
/** The conclusions that count as not settled; a check with no conclusion yet counts too. The
 * Review panel's check rows draw the same ones as pending. */
export const PENDING: ReadonlySet<CheckConclusion> = new Set(["PENDING", "EXPECTED", "STALE"]);

/** Any failed check wins; then any unfinished one; no checks at all counts as passed. */
function checksOf(pull: PullJson): PrChecks {
  const conclusions = pull.checks.map((c) => c.conclusion);
  if (conclusions.some((c) => c !== null && FAILED.has(c))) return "failed";
  if (conclusions.some((c) => c === null || PENDING.has(c))) return "pending";
  return "passed";
}

const REVIEWS = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes_requested",
  REVIEW_REQUIRED: "required",
} as const;

const STATES = { OPEN: "open", CLOSED: "closed", MERGED: "merged" } as const;

const MERGE_STATES: Readonly<Record<string, PrPull["mergeState"]>> = {
  BEHIND: "behind",
  BLOCKED: "blocked",
  CLEAN: "clean",
};

/** The pull route's answer as window facts. The fields an older server leaves out read as unknown. */
export function prFacts(status: PullStatusJson): PrFacts {
  const p = status.pull;
  if (p === null) return { read: "ok", pull: null };
  return {
    read: "ok",
    pull: {
      number: p.number,
      state: STATES[p.state],
      draft: p.is_draft,
      headMatches: status.head_matches,
      headOid: p.head_ref_oid,
      title: p.title,
      base: p.base_ref_name ?? null,
      checks: checksOf(p),
      ...(p.checks.length === 0 ? { noChecks: true as const } : {}),
      review: p.review_decision === null ? "none" : REVIEWS[p.review_decision],
      mergeable:
        p.mergeable === "MERGEABLE"
          ? "yes"
          : p.mergeable === "CONFLICTING"
            ? "conflicting"
            : "unknown",
      mergeState: (p.merge_state && MERGE_STATES[p.merge_state]) || "other",
      url: p.url,
    },
  };
}

/** A refused or failed read as facts: `gh_missing` and `gh_signed_out` keep the page to open
 * instead, `not_github` says the folder is not on GitHub, and any other code reads as unread. */
export function prFactsOfRefusal(code: string, compareUrl: string | null): PrFacts {
  if (code === "gh_missing" || code === "gh_signed_out") return { read: code, compareUrl };
  if (code === "not_github") return { read: "not_github" };
  return { read: "unread" };
}
