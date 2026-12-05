import { expect, test } from "vitest";
import { type PrimaryAction, primaryAction } from "./primaryAction";
import type { GitFacts, ProjectFacts } from "./stage";

const git: GitFacts = {
  changes: 0,
  committable: true,
  ahead: 0,
  remote: false,
  fastForward: false,
  base: "main",
};

const base: ProjectFacts = {
  trusted: true,
  phase: "made",
  missing: false,
  merged: false,
  chats: { count: 0, waitingId: null, runningId: null },
  git: null,
};

const withGit = (g: Partial<GitFacts>, chats = base.chats): Partial<ProjectFacts> => ({
  git: { ...git, ...g },
  chats,
});

const rows: [string, Partial<ProjectFacts>, PrimaryAction][] = [
  ["row 1 not trusted", { trusted: false }, { kind: "trust" }],
  ["row 1 beats setting up", { trusted: false, phase: "setting_up" }, { kind: "trust" }],
  ["row 2 setting up", { phase: "setting_up" }, { kind: "none" }],
  ["row 3 creation failed", { phase: "failed" }, { kind: "retry" }],
  ["row 4 folder gone", { missing: true }, { kind: "remove_from_list" }],
  ["row 5 merged", { merged: true }, { kind: "clean_up" }],
  [
    "row 5 beats a waiting card",
    { merged: true, chats: { count: 1, waitingId: "a", runningId: null } },
    { kind: "clean_up" },
  ],
  ["row 6 conflicts", withGit({ conflicts: 2 }), { kind: "fix_conflicts" }],
  ["row 6 merge in progress", withGit({ operation: "merge" }), { kind: "fix_conflicts" }],
  [
    "row 6 beats a waiting card",
    withGit({ conflicts: 1 }, { count: 1, waitingId: "a", runningId: null }),
    { kind: "fix_conflicts" },
  ],
  ["row 6 beats changes", withGit({ conflicts: 1, changes: 3 }), { kind: "fix_conflicts" }],
  ["row 5 beats row 6", { merged: true, ...withGit({ conflicts: 1 }) }, { kind: "clean_up" }],
  [
    "row 7 a card waits",
    { chats: { count: 1, waitingId: "a", runningId: null } },
    { kind: "answer_in_chat" },
  ],
  [
    "row 8 a reply runs",
    { chats: { count: 1, waitingId: null, runningId: "b" } },
    { kind: "open_chat" },
  ],
  ["row 9 changes, committable", withGit({ changes: 3 }), { kind: "commit" }],
  [
    "row 10 changes, not committable",
    withGit({ changes: 3, committable: false }),
    { kind: "commit_in_chat" },
  ],
  ["row 11 nothing ahead, no chats", withGit({}), { kind: "start_chat" }],
  [
    "row 11 nothing ahead, has chats",
    withGit({}, { count: 2, waitingId: null, runningId: null }),
    { kind: "open_chat" },
  ],
  [
    "row 13 no remote, fast-forward",
    withGit({ ahead: 2, fastForward: true, base: "develop" }),
    { kind: "integrate", base: "develop" },
  ],
  [
    "row 14 no remote, not fast-forward",
    withGit({ ahead: 2, behind: 1 }),
    { kind: "update_from_base" },
  ],
  [
    "row 13 beats row 14",
    withGit({ ahead: 2, behind: 0, fastForward: true }),
    { kind: "integrate", base: "main" },
  ],
  [
    "row 16 behind and ahead of its remote",
    withGit({ ahead: 2, remote: true, upstream: { ahead: 1, behind: 3 } }),
    { kind: "sync" },
  ],
  [
    "row 17 behind its remote",
    withGit({ ahead: 2, remote: true, upstream: { ahead: 0, behind: 3 } }),
    { kind: "pull" },
  ],
  [
    "row 17 behind its remote, nothing ahead of base",
    withGit({ ahead: 0, remote: true, upstream: { ahead: 0, behind: 2 } }),
    { kind: "pull" },
  ],
  [
    "row 18 ahead of its remote",
    withGit({ ahead: 2, remote: true, upstream: { ahead: 2, behind: 0 } }),
    { kind: "push", count: 2 },
  ],
  [
    "row 15 stays chat: never pushed",
    withGit(
      { ahead: 2, remote: true, upstream: null },
      { count: 1, waitingId: null, runningId: null },
    ),
    { kind: "open_chat" },
  ],
  [
    "remote in sync stays chat",
    withGit({ ahead: 2, remote: true, upstream: { ahead: 0, behind: 0 } }),
    { kind: "start_chat" },
  ],
  [
    "row 10 beats row 18",
    withGit({ changes: 1, remote: true, ahead: 2, upstream: { ahead: 2, behind: 0 } }),
    { kind: "commit" },
  ],
  [
    "stand-in: no remote, not fast-forward, base not ahead",
    withGit({ ahead: 2 }),
    { kind: "start_chat" },
  ],
  [
    "stand-in: remote, ahead",
    withGit(
      { ahead: 2, remote: true, fastForward: true },
      { count: 1, waitingId: null, runningId: null },
    ),
    { kind: "open_chat" },
  ],
  [
    "a Bot worktree ahead of its remote gets no push",
    { bot: true, ...withGit({ ahead: 2, remote: true, upstream: { ahead: 2, behind: 0 } }) },
    { kind: "start_chat" },
  ],
  [
    "a Bot worktree behind and ahead of its remote gets no sync",
    {
      bot: true,
      ...withGit(
        { ahead: 2, remote: true, upstream: { ahead: 1, behind: 3 } },
        { count: 1, waitingId: null, runningId: null },
      ),
    },
    { kind: "open_chat" },
  ],
  [
    "a Bot worktree behind its remote gets no pull",
    { bot: true, ...withGit({ remote: true, upstream: { ahead: 0, behind: 3 } }) },
    { kind: "start_chat" },
  ],
  [
    "a Bot worktree mid-merge gets no Fix conflicts",
    { bot: true, ...withGit({ conflicts: 2, operation: "merge" }) },
    { kind: "start_chat" },
  ],
  [
    "a Bot worktree with no remote, behind its base, gets no Update from base",
    { bot: true, ...withGit({ ahead: 2, behind: 1 }) },
    { kind: "start_chat" },
  ],
  [
    "a Bot worktree still gets Commit and Integrate",
    { bot: true, ...withGit({ changes: 2 }) },
    { kind: "commit" },
  ],
  ["git unknown, no chats", {}, { kind: "start_chat" }],
  [
    "git unknown, has chats",
    { chats: { count: 1, waitingId: null, runningId: null } },
    { kind: "open_chat" },
  ],
];

test.each(rows)("primaryAction %s", (_id, patch, want) => {
  expect(primaryAction({ ...base, ...patch })).toEqual(want);
});

function* allFacts(): Generator<ProjectFacts> {
  const bools = [false, true];
  const ids = [null, "x"];
  for (const trusted of bools)
    for (const phase of ["setting_up", "failed", "made"] as const)
      for (const missing of bools)
        for (const merged of bools)
          for (const count of [0, 1])
            for (const waitingId of ids)
              for (const runningId of ids)
                for (const g of [
                  null,
                  ...[0, 1].flatMap((conflicts) =>
                    ["merge", null].flatMap((operation) =>
                      [null, { ahead: 2, behind: 3 }].map((upstream) => ({
                        changes: 0,
                        ahead: 2,
                        committable: true,
                        remote: true,
                        fastForward: false,
                        base: "main",
                        behind: 1,
                        conflicts,
                        operation: operation as "merge" | null,
                        upstream,
                      })),
                    ),
                  ),
                  ...[0, 2].flatMap((changes) =>
                    [0, 2].flatMap((ahead) =>
                      bools.flatMap((committable) =>
                        bools.flatMap((remote) =>
                          bools.map((fastForward) => ({
                            changes,
                            ahead,
                            committable,
                            remote,
                            fastForward,
                            base: "main",
                          })),
                        ),
                      ),
                    ),
                  ),
                ])
                  yield {
                    trusted,
                    phase,
                    missing,
                    merged,
                    chats: { count, waitingId, runningId },
                    git: g,
                  };
}

test("no input yields Merge, and Clean up appears only at merged", () => {
  let n = 0;
  for (const f of allFacts()) {
    n += 1;
    const kind: string = primaryAction(f).kind;
    expect(kind).not.toBe("merge");
    if (kind === "clean_up") {
      expect(f.merged && f.trusted && f.phase === "made" && !f.missing).toBe(true);
    }
    if (f.merged && f.trusted && f.phase === "made" && !f.missing) expect(kind).toBe("clean_up");
  }
  expect(n).toBeGreaterThan(1000);
});
