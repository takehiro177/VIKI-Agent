// @vitest-environment node
import { expect, test } from "vitest";
import type { PrFacts, PrPull } from "./pullFacts";
import {
  type GitFacts,
  type ProjectFacts,
  STAGE_ORDER,
  type Stage,
  stage,
  stageRank,
} from "./stage";

const base: ProjectFacts = {
  trusted: true,
  phase: "made",
  missing: false,
  merged: false,
  chats: { count: 0, waitingId: null, runningId: null },
  git: null,
};

const git: GitFacts = {
  changes: 0,
  committable: true,
  ahead: 0,
  remote: false,
  fastForward: false,
  base: "main",
};

const pull: PrPull = {
  number: 41,
  state: "open",
  draft: false,
  headMatches: true,
  headOid: "a".repeat(40),
  title: "Fix login",
  base: "main",
  checks: "passed",
  review: "approved",
  mergeable: "yes",
  mergeState: "clean",
  url: "https://github.com/o/r/pull/41",
};
const pr = (patch: Partial<PrPull> | null): PrFacts => ({
  read: "ok",
  pull: patch === null ? null : { ...pull, ...patch },
});
const withPr = (patch: Partial<PrPull> | null, rest: Partial<ProjectFacts> = {}) => ({
  git,
  ...rest,
  pr: pr(patch),
});

const rows: [string, Partial<ProjectFacts>, Stage][] = [
  ["row 1 missing", { missing: true }, "missing"],
  ["row 1 beats setting up", { missing: true, phase: "setting_up" }, "missing"],
  ["row 2 setting up", { phase: "setting_up" }, "setting_up"],
  ["row 3 creation failed", { phase: "failed" }, "needs_you"],
  ["row 4 merged", { merged: true }, "merged"],
  [
    "a waiting card beats merged",
    { merged: true, chats: { count: 1, waitingId: "a", runningId: null } },
    "needs_you",
  ],
  [
    "a running reply beats merged",
    { merged: true, chats: { count: 1, waitingId: null, runningId: "b" } },
    "working",
  ],
  ["row 5 a card waits", { chats: { count: 1, waitingId: "a", runningId: null } }, "needs_you"],
  ["row 5 beats running", { chats: { count: 2, waitingId: "a", runningId: "b" } }, "needs_you"],
  ["row 6 a reply runs", { chats: { count: 1, waitingId: null, runningId: "b" } }, "working"],
  ["row 7 conflicts", { git: { ...git, conflicts: 2 } }, "needs_you"],
  ["row 7 merge in progress", { git: { ...git, operation: "merge" } }, "needs_you"],
  ["row 7 rebase in progress", { git: { ...git, operation: "rebase" } }, "needs_you"],
  [
    "row 6 beats row 7",
    { git: { ...git, conflicts: 1 }, chats: { count: 1, waitingId: null, runningId: "b" } },
    "working",
  ],
  ["row 4 beats row 7", { merged: true, git: { ...git, conflicts: 1 } }, "merged"],
  ["row 10 no operation, no conflicts", { git: { ...git, conflicts: 0, operation: null } }, "idle"],
  ["row 4 a MERGED pull request at the head", withPr({ state: "merged" }), "merged"],
  [
    "a waiting card beats a MERGED pull request",
    withPr({ state: "merged" }, { chats: { count: 1, waitingId: "a", runningId: null } }),
    "needs_you",
  ],
  [
    "a MERGED pull request not at the head is not merged",
    withPr({ state: "merged", headMatches: false }),
    "idle",
  ],
  [
    "row 3 beats a merged pull request",
    withPr({ state: "merged" }, { phase: "failed" }),
    "needs_you",
  ],
  ["row 1 beats a merged pull request", withPr({ state: "merged" }, { missing: true }), "missing"],
  ["row 7 checks failed", withPr({ checks: "failed" }), "needs_you"],
  ["row 7 changes requested", withPr({ review: "changes_requested" }), "needs_you"],
  ["row 7 not mergeable, conflicting", withPr({ mergeable: "conflicting" }), "needs_you"],
  ["row 7 not mergeable, behind", withPr({ mergeState: "behind" }), "needs_you"],
  ["row 7 a draft with failed checks", withPr({ draft: true, checks: "failed" }), "needs_you"],
  [
    "row 6 beats row 7 PR causes",
    withPr({ checks: "failed" }, { chats: { count: 1, waitingId: null, runningId: "b" } }),
    "working",
  ],
  [
    "row 5 beats row 8",
    withPr({}, { chats: { count: 1, waitingId: "a", runningId: null } }),
    "needs_you",
  ],
  ["row 8 ready to merge", withPr({}), "ready_to_merge"],
  ["row 8 no review rule", withPr({ review: "none" }), "ready_to_merge"],
  ["row 8 mergeable unknown does not block", withPr({ mergeable: "unknown" }), "ready_to_merge"],
  ["row 8 other merge state does not block", withPr({ mergeState: "other" }), "ready_to_merge"],
  ["row 8 beats row 9", withPr({ review: "approved", checks: "passed" }), "ready_to_merge"],
  ["row 9 a draft", withPr({ draft: true }), "in_review"],
  ["row 9 checks pending", withPr({ checks: "pending" }), "in_review"],
  ["row 9 review required", withPr({ review: "required" }), "in_review"],
  ["row 9 head differs", withPr({ headMatches: false }), "in_review"],
  ["row 9 blocked", withPr({ mergeState: "blocked" }), "in_review"],
  ["row 10 a closed pull request", withPr({ state: "closed" }), "idle"],
  ["row 10 no pull request", { git, pr: pr(null) }, "idle"],
  ["row 10 unread", { git, pr: { read: "unread" } }, "idle"],
  ["row 10 not on GitHub", { git, pr: { read: "not_github" } }, "idle"],
  [
    "row 10 gh missing",
    { git, pr: { read: "gh_missing", compareUrl: "https://github.com/o/r/compare/a...b" } },
    "idle",
  ],
  [
    "row 7 beats row 8: conflict in the tree",
    withPr({}, { git: { ...git, conflicts: 1 } }),
    "needs_you",
  ],
  ["row 10 idle", {}, "idle"],
  ["row 10 idle with chats", { chats: { count: 2, waitingId: null, runningId: null } }, "idle"],
];

test.each(rows)("stage %s", (_id, patch, want) => {
  expect(stage({ ...base, ...patch })).toBe(want);
});

test("sort order is needs_you, merged, ready_to_merge, working, in_review, setting_up, idle, missing", () => {
  expect([...STAGE_ORDER]).toEqual([
    "needs_you",
    "merged",
    "ready_to_merge",
    "working",
    "in_review",
    "setting_up",
    "idle",
    "missing",
  ]);
  const shuffled: Stage[] = [
    "idle",
    "in_review",
    "missing",
    "working",
    "ready_to_merge",
    "needs_you",
    "setting_up",
    "merged",
  ];
  expect([...shuffled].sort((a, b) => stageRank(a) - stageRank(b))).toEqual([...STAGE_ORDER]);
});
