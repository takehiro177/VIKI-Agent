import { expect, test } from "vitest";
import { type PrimaryAction, primaryAction } from "./primaryAction";
import type { PrFacts, PrPull } from "./pullFacts";
import { type GitFacts, isMerged, type ProjectFacts, stage } from "./stage";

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
const COMPARE = "https://github.com/o/r/compare/main...viki/fix-login?quick_pull=1";
const named = { branch: "viki/fix-login", title: "Fix login" };
const pr = (patch: Partial<PrPull> | null): PrFacts => ({
  read: "ok",
  pull: patch === null ? null : { ...pull, ...patch },
});
/** Pushed and in sync with its remote branch, two commits past the base, a pull request read. */
const pushed = (read: PrFacts | undefined, rest: Partial<ProjectFacts> = {}) => ({
  ...withGit({ ahead: 2, remote: true, upstream: { ahead: 0, behind: 0 } }),
  ...named,
  pr: read,
  ...rest,
});
const never = (read: PrFacts | undefined, rest: Partial<ProjectFacts> = {}) => ({
  ...withGit({ ahead: 2, remote: true, upstream: null }),
  ...named,
  pr: read,
  ...rest,
});
const open = (patch: Partial<PrPull> = {}, rest: Partial<ProjectFacts> = {}) =>
  pushed(pr(patch), rest);
const chatBusy = { count: 1, waitingId: null, runningId: null };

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
  [
    "row 5 a MERGED pull request at the head",
    pushed(pr({ state: "merged" })),
    { kind: "clean_up" },
  ],
  [
    "row 5 a MERGED pull request beats a waiting card",
    pushed(pr({ state: "merged" }), { chats: { count: 1, waitingId: "a", runningId: null } }),
    { kind: "clean_up" },
  ],
  [
    "row 11 no pull request, nothing ahead",
    { ...withGit({ upstream: { ahead: 0, behind: 0 } }), ...named, pr: pr(null) },
    { kind: "start_chat" },
  ],
  ["row 12 open, conflicting", open({ mergeable: "conflicting" }), { kind: "update_from_base" }],
  ["row 12 open, behind", open({ mergeState: "behind" }), { kind: "update_from_base" }],
  [
    "row 12 a draft that conflicts",
    open({ draft: true, mergeable: "conflicting" }),
    { kind: "update_from_base" },
  ],
  [
    "row 12 beats row 18 push",
    pushed(pr({ mergeable: "conflicting" }), {
      ...withGit({ ahead: 2, remote: true, upstream: { ahead: 1, behind: 0 } }),
    }),
    { kind: "update_from_base" },
  ],
  [
    "row 12 beats row 21",
    open({ mergeable: "conflicting", checks: "failed" }),
    { kind: "update_from_base" },
  ],
  ["row 12 beats row 26", open({ mergeState: "behind" }), { kind: "update_from_base" }],
  [
    "row 6 beats row 12",
    open({ mergeable: "conflicting" }, withGit({ conflicts: 1, remote: true, ahead: 2 })),
    { kind: "fix_conflicts" },
  ],
  [
    "row 7 beats row 12",
    open({ mergeable: "conflicting" }, { chats: { count: 1, waitingId: "a", runningId: null } }),
    { kind: "answer_in_chat" },
  ],
  [
    "row 9 beats row 12",
    open(
      { mergeable: "conflicting" },
      withGit({ changes: 1, ahead: 2, remote: true, upstream: { ahead: 0, behind: 0 } }),
    ),
    { kind: "commit" },
  ],
  [
    "row 15 never pushed, gh answered no pull request",
    never(pr(null)),
    { kind: "publish", via: "gh", branch: "viki/fix-login", base: "main", title: "Fix login" },
  ],
  [
    "row 15 carries the base of the git facts",
    never(pr(null), withGit({ ahead: 2, remote: true, upstream: null, base: "develop" })),
    { kind: "publish", via: "gh", branch: "viki/fix-login", base: "develop", title: "Fix login" },
  ],
  [
    "row 15 gh missing, with a compare link",
    never({ read: "gh_missing", compareUrl: COMPARE }),
    { kind: "publish", via: "page", reason: "gh_missing", compareUrl: COMPARE },
  ],
  [
    "row 15 gh signed out, with a compare link",
    never({ read: "gh_signed_out", compareUrl: COMPARE }),
    { kind: "publish", via: "page", reason: "gh_signed_out", compareUrl: COMPARE },
  ],
  [
    "row 15 gh missing, no compare link: chat",
    never({ read: "gh_missing", compareUrl: null }, { chats: chatBusy }),
    { kind: "open_chat" },
  ],
  ["row 15 unread: chat", never({ read: "unread" }, { chats: chatBusy }), { kind: "open_chat" }],
  ["row 15 not GitHub: chat", never({ read: "not_github" }), { kind: "start_chat" }],
  ["row 15 pull request facts absent: chat", never(undefined), { kind: "start_chat" }],
  ["row 15 no branch name: chat", never(pr(null), { branch: undefined }), { kind: "start_chat" }],
  ["row 15 empty branch name: chat", never(pr(null), { branch: "" }), { kind: "start_chat" }],
  ["row 15 no title: chat", never(pr(null), { title: undefined }), { kind: "start_chat" }],
  ["row 15 empty title: chat", never(pr(null), { title: "" }), { kind: "start_chat" }],
  [
    "row 15 the page link needs no title",
    never({ read: "gh_missing", compareUrl: COMPARE }, { title: undefined }),
    { kind: "publish", via: "page", reason: "gh_missing", compareUrl: COMPARE },
  ],
  [
    "row 15 a MERGED pull request of an older head counts as none",
    never(pr({ state: "merged", headMatches: false })),
    { kind: "publish", via: "gh", branch: "viki/fix-login", base: "main", title: "Fix login" },
  ],
  [
    "row 19 pushed, no pull request",
    pushed(pr(null)),
    { kind: "open_draft", via: "gh", branch: "viki/fix-login", base: "main", title: "Fix login" },
  ],
  [
    "row 19 gh missing, with a compare link",
    pushed({ read: "gh_missing", compareUrl: COMPARE }),
    { kind: "open_draft", via: "page", reason: "gh_missing", compareUrl: COMPARE },
  ],
  [
    "row 19 gh signed out, with a compare link",
    pushed({ read: "gh_signed_out", compareUrl: COMPARE }),
    { kind: "open_draft", via: "page", reason: "gh_signed_out", compareUrl: COMPARE },
  ],
  [
    "row 19 gh signed out, no compare link: chat",
    pushed({ read: "gh_signed_out", compareUrl: null }),
    { kind: "start_chat" },
  ],
  ["row 19 unread: chat", pushed({ read: "unread" }), { kind: "start_chat" }],
  ["row 19 not GitHub: chat", pushed({ read: "not_github" }), { kind: "start_chat" }],
  ["row 19 pull request facts absent: chat", pushed(undefined), { kind: "start_chat" }],
  ["row 19 no title: chat", pushed(pr(null), { title: undefined }), { kind: "start_chat" }],
  [
    "row 19 a MERGED pull request of an older head counts as none",
    pushed(pr({ state: "merged", headMatches: false })),
    { kind: "open_draft", via: "gh", branch: "viki/fix-login", base: "main", title: "Fix login" },
  ],
  [
    "row 18 beats row 19",
    pushed(pr(null), withGit({ ahead: 2, remote: true, upstream: { ahead: 2, behind: 0 } })),
    { kind: "push", count: 2 },
  ],
  [
    "row 17 beats row 26",
    open({}, withGit({ ahead: 2, remote: true, upstream: { ahead: 0, behind: 1 } })),
    { kind: "pull" },
  ],
  [
    "row 16 beats row 20",
    open(
      { state: "closed" },
      withGit({ ahead: 2, remote: true, upstream: { ahead: 1, behind: 1 } }),
    ),
    { kind: "sync" },
  ],
  ["row 20 closed without merge", open({ state: "closed" }), { kind: "remove_worktree" }],
  ["row 20 beats row 21", open({ state: "closed", checks: "failed" }), { kind: "remove_worktree" }],
  [
    "row 20 with nothing ahead of the base",
    {
      ...withGit({ ahead: 0, remote: true, upstream: { ahead: 0, behind: 0 } }),
      pr: pr({ state: "closed" }),
    },
    { kind: "remove_worktree" },
  ],
  ["row 21 checks failed", open({ checks: "failed" }), { kind: "send_failures", number: 41 }],
  [
    "row 21 beats row 22",
    open({ checks: "failed", review: "changes_requested" }),
    { kind: "send_failures", number: 41 },
  ],
  [
    "row 21 beats row 23",
    open({ checks: "failed", draft: true }),
    { kind: "send_failures", number: 41 },
  ],
  [
    "row 22 changes requested",
    open({ review: "changes_requested" }),
    { kind: "send_review", number: 41 },
  ],
  [
    "row 22 beats row 23",
    open({ review: "changes_requested", draft: true }),
    { kind: "send_review", number: 41 },
  ],
  ["row 23 a draft", open({ draft: true }), { kind: "mark_ready", number: 41 }],
  [
    "row 23 beats row 24",
    open({ draft: true, checks: "pending" }),
    { kind: "mark_ready", number: 41 },
  ],
  ["row 24 checks pending", open({ checks: "pending" }), { kind: "waiting_checks" }],
  [
    "row 24 beats row 25",
    open({ checks: "pending", review: "required" }),
    { kind: "waiting_checks" },
  ],
  ["row 25 review required", open({ review: "required" }), { kind: "waiting_review" }],
  ["row 25 head differs", open({ headMatches: false }), { kind: "waiting_review" }],
  ["row 25 GitHub blocks it", open({ mergeState: "blocked" }), { kind: "waiting_review" }],
  ["row 26 merge", open(), { kind: "merge", number: 41, headOid: "a".repeat(40) }],
  [
    "row 26 no review rule",
    open({ review: "none", number: 7, headOid: "b".repeat(40) }),
    { kind: "merge", number: 7, headOid: "b".repeat(40) },
  ],
  [
    "row 26 mergeable unknown still merges",
    open({ mergeable: "unknown", mergeState: "other" }),
    { kind: "merge", number: 41, headOid: "a".repeat(40) },
  ],
  [
    "row 26 needs no title or branch name",
    open({}, { branch: undefined, title: undefined }),
    { kind: "merge", number: 41, headOid: "a".repeat(40) },
  ],
  [
    "a pull request row stays chat while the pull request read is unread",
    pushed({ read: "unread" }, { chats: chatBusy }),
    { kind: "open_chat" },
  ],
  [
    "a pull request with the upstream unread reaches the pull request rows",
    {
      ...withGit({ ahead: 2, remote: true }),
      ...named,
      pr: pr({ draft: true }),
    },
    { kind: "mark_ready", number: 41 },
  ],
  [
    "a pull request with no remote stays on rows 13 and 14",
    { ...withGit({ ahead: 2, fastForward: true }), ...named, pr: pr({}) },
    { kind: "integrate", base: "main" },
  ],
  [
    "a Bot worktree with a ready pull request gets no Merge",
    open({}, { bot: true }),
    { kind: "start_chat" },
  ],
  [
    "a Bot worktree with a conflicting pull request gets no Update from base",
    open({ mergeable: "conflicting" }, { bot: true }),
    { kind: "start_chat" },
  ],
  [
    "a Bot worktree, pushed, no pull request, gets no Open draft PR",
    pushed(pr(null), { bot: true }),
    { kind: "start_chat" },
  ],
  [
    "a Bot worktree never pushed gets no Publish",
    never(pr(null), { bot: true }),
    { kind: "start_chat" },
  ],
  [
    "a Bot worktree with a closed pull request gets no Remove worktree",
    open({ state: "closed" }, { bot: true }),
    { kind: "start_chat" },
  ],
  [
    "a Bot worktree with a MERGED pull request still cleans up",
    pushed(pr({ state: "merged" }), { bot: true }),
    { kind: "clean_up" },
  ],
  ["git unknown with a pull request", { pr: pr({}) }, { kind: "start_chat" }],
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

const PR_KINDS = new Set([
  "publish",
  "open_draft",
  "mark_ready",
  "merge",
  "remove_worktree",
  "send_failures",
  "send_review",
  "waiting_checks",
  "waiting_review",
]);

function* pullVariants(): Generator<PrFacts | undefined> {
  yield undefined;
  yield { read: "unread" };
  yield { read: "not_github" };
  yield { read: "gh_missing", compareUrl: COMPARE };
  yield { read: "gh_missing", compareUrl: null };
  yield { read: "gh_signed_out", compareUrl: COMPARE };
  yield pr(null);
  for (const state of ["open", "closed", "merged"] as const)
    for (const draft of [false, true])
      for (const headMatches of [false, true])
        for (const checks of ["passed", "failed", "pending"] as const)
          for (const review of ["approved", "changes_requested", "required", "none"] as const)
            for (const mergeable of ["yes", "conflicting", "unknown"] as const)
              for (const mergeState of ["behind", "blocked", "clean", "other"] as const)
                yield pr({ state, draft, headMatches, checks, review, mergeable, mergeState });
}

function* prFacts(): Generator<ProjectFacts> {
  const gits: (GitFacts | null)[] = [
    null,
    { ...git, changes: 2 },
    { ...git, ahead: 2, conflicts: 1, remote: true },
    { ...git, ahead: 2, remote: true, fastForward: true },
    { ...git, ahead: 2, remote: true, upstream: null },
    { ...git, ahead: 2, remote: true },
    { ...git, ahead: 2, remote: true, upstream: { ahead: 0, behind: 0 } },
    { ...git, ahead: 0, remote: true, upstream: { ahead: 0, behind: 0 } },
    { ...git, ahead: 2, remote: true, upstream: { ahead: 1, behind: 0 } },
    { ...git, ahead: 2, remote: true, upstream: { ahead: 0, behind: 2 } },
  ];
  const chats = [
    base.chats,
    { count: 1, waitingId: "a", runningId: null },
    { count: 1, waitingId: null, runningId: "b" },
  ];
  for (const readOfPr of pullVariants())
    for (const g of gits)
      for (const c of chats)
        for (const bot of [false, true])
          for (const merged of [false, true])
            yield { ...base, ...named, git: g, chats: c, bot, merged, pr: readOfPr };
}

test("exhaustive pull request facts: Merge only at Ready to merge, Clean up only at Merged, no Bot PR kind", () => {
  const violations: string[] = [];
  let n = 0;
  let merges = 0;
  for (const f of prFacts()) {
    n += 1;
    const a = primaryAction(f);
    const s = stage(f);
    const why = () => `${JSON.stringify(f)} -> ${JSON.stringify(a)} at ${s}`;
    if (a.kind === "merge") {
      merges += 1;
      if (s !== "ready_to_merge") violations.push(`merge outside ready_to_merge: ${why()}`);
      const p = f.pr?.read === "ok" ? f.pr.pull : null;
      if (p === null || a.number !== p.number || a.headOid !== p.headOid) {
        violations.push(`merge names the wrong pull request: ${why()}`);
      }
    }
    if ((a.kind === "clean_up") !== (s === "merged")) {
      violations.push(`clean_up and merged differ: ${why()}`);
    }
    if (isMerged(f) !== (s === "merged")) violations.push(`isMerged and stage differ: ${why()}`);
    if (f.bot && PR_KINDS.has(a.kind)) {
      violations.push(`Bot row with a pull request kind: ${why()}`);
    }
    if (violations.length > 5) break;
  }
  expect(violations).toEqual([]);
  expect(n).toBeGreaterThan(100_000);
  expect(merges).toBeGreaterThan(30);
});
