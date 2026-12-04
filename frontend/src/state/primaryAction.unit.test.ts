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
  ["stand-in: no remote, not fast-forward", withGit({ ahead: 2 }), { kind: "start_chat" }],
  [
    "stand-in: remote, ahead",
    withGit(
      { ahead: 2, remote: true, fastForward: true },
      { count: 1, waitingId: null, runningId: null },
    ),
    { kind: "open_chat" },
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
