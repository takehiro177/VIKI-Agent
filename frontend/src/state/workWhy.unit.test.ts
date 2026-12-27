import { expect, test } from "vitest";
import type { PrPull } from "./pullFacts";
import type { ProjectFacts } from "./stage";
import { workWhy } from "./workWhy";

const facts = (over: Partial<ProjectFacts> = {}): ProjectFacts => ({
  trusted: true,
  phase: "made",
  missing: false,
  merged: false,
  chats: { count: 0, waitingId: null, runningId: null },
  git: null,
  ...over,
});
const pull = (over: Partial<NonNullable<Parameters<typeof workWhy>[2]>> = {}) => ({
  state: "OPEN" as const,
  number: 42,
  failed: 0,
  decision: null,
  ...over,
});

test("failed checks on an open pull request name the count and the number", () => {
  expect(workWhy(facts(), "needs_you", pull({ failed: 3 }))).toBe(
    "3 checks failed on pull request #42.",
  );
  expect(workWhy(facts(), "needs_you", pull({ failed: 1 }))).toBe(
    "1 check failed on pull request #42.",
  );
});

test("a requested change names the pull request", () => {
  expect(workWhy(facts(), "needs_you", pull({ decision: "CHANGES_REQUESTED" }))).toBe(
    "Changes were requested on pull request #42.",
  );
});

test("the count and the number also replace the lines of the worktree's own pull request facts", () => {
  const pr = (over: Partial<PrPull>): Partial<ProjectFacts> => ({
    pr: {
      read: "ok",
      pull: {
        number: 42,
        state: "open",
        draft: false,
        headMatches: true,
        headOid: "1".repeat(40),
        title: "x",
        base: "main",
        checks: "passed",
        review: "none",
        mergeable: "yes",
        mergeState: "clean",
        url: "https://github.com/o/r/pull/42",
        ...over,
      },
    },
  });
  expect(workWhy(facts(pr({ checks: "failed" })), "needs_you", pull({ failed: 2 }))).toBe(
    "2 checks failed on pull request #42.",
  );
  expect(
    workWhy(
      facts(pr({ review: "changes_requested" })),
      "needs_you",
      pull({ decision: "CHANGES_REQUESTED" }),
    ),
  ).toBe("Changes were requested on pull request #42.");
  expect(workWhy(facts(pr({ mergeState: "behind" })), "needs_you", pull())).toBe(
    "The pull request is behind its base.",
  );
});

test("failed checks come before a requested change", () => {
  expect(workWhy(facts(), "needs_you", pull({ failed: 2, decision: "CHANGES_REQUESTED" }))).toBe(
    "2 checks failed on pull request #42.",
  );
});

test("everything else keeps the worktree page's words", () => {
  const waiting = facts({ chats: { count: 1, waitingId: "s1", runningId: null } });
  const stopped = facts({
    git: {
      changes: 0,
      committable: false,
      ahead: 0,
      remote: false,
      fastForward: false,
      base: "main",
      conflicts: 1,
      operation: "merge",
    },
  });
  const sameWords = "A card waits in a chat here.";
  expect(workWhy(waiting, "needs_you", pull({ failed: 3 }))).toBe(sameWords);
  expect(workWhy(stopped, "needs_you", pull({ failed: 3 }))).toBe(
    "A merge stopped with 1 conflict.",
  );
  expect(workWhy(facts(), "needs_you", pull({ state: "MERGED", failed: 3 }))).toBe(sameWords);
  expect(workWhy(facts(), "needs_you", pull())).toBe(sameWords);
  expect(workWhy(facts(), "needs_you", null)).toBe(sameWords);
  expect(workWhy(facts(), "working", pull({ failed: 3 }))).toBe(
    "A reply is running in a chat here.",
  );
  expect(workWhy(facts({ trusted: false }), "needs_you", pull({ failed: 3 }))).toBe(
    "Trust this project to work in it.",
  );
});
