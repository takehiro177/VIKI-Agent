import { expect, test } from "vitest";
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

const rows: [string, Partial<ProjectFacts>, Stage][] = [
  ["row 1 missing", { missing: true }, "missing"],
  ["row 1 beats setting up", { missing: true, phase: "setting_up" }, "missing"],
  ["row 2 setting up", { phase: "setting_up" }, "setting_up"],
  ["row 3 creation failed", { phase: "failed" }, "needs_you"],
  ["row 4 merged", { merged: true }, "merged"],
  [
    "row 4 beats a waiting card",
    { merged: true, chats: { count: 1, waitingId: "a", runningId: null } },
    "merged",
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
  ["row 10 idle", {}, "idle"],
  ["row 10 idle with chats", { chats: { count: 2, waitingId: null, runningId: null } }, "idle"],
];

test.each(rows)("stage %s", (_id, patch, want) => {
  expect(stage({ ...base, ...patch })).toBe(want);
});

test("sort order is needs_you, merged, working, setting_up, idle, missing", () => {
  expect([...STAGE_ORDER]).toEqual([
    "needs_you",
    "merged",
    "working",
    "setting_up",
    "idle",
    "missing",
  ]);
  const shuffled: Stage[] = ["idle", "missing", "working", "needs_you", "setting_up", "merged"];
  expect([...shuffled].sort((a, b) => stageRank(a) - stageRank(b))).toEqual([...STAGE_ORDER]);
});
