import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  type HealthBaseJson,
  type HealthJson,
  type HealthWorktreeJson,
  type SyncApi,
  SyncApiError,
} from "../../clients/code/syncApi";
import { gitFactsOf } from "../../state/projects";
import type { PrPull } from "../../state/pullFacts";
import type { GitFacts, ProjectFacts, Stage } from "../../state/stage";
import {
  type GitRead,
  refusedKeepWords,
  stageWhy,
  useHealth,
  WorktreeFacts,
  whyText,
} from "./WorktreeFacts";

afterEach(cleanup);

const W = "00000000-0000-4000-8000-0000000000a1";
const T = "00000000-0000-4000-8000-0000000000b1";

const row = (over: Partial<HealthWorktreeJson> = {}): HealthWorktreeJson => ({
  worktree_id: T,
  branch: "viki/fix-login",
  head_oid: "1".repeat(40),
  changes: 0,
  truncated: false,
  conflicts: 0,
  operation: null,
  base_ahead: 0,
  base_behind: 0,
  remote: { name: null, state: "none", ahead: null, behind: null },
  ...over,
});

const LOCAL: HealthBaseJson = { name: "main", oid: "2".repeat(40), remote: null };
const REMOTE: HealthBaseJson = { name: "origin/main", oid: "2".repeat(40), remote: "origin" };

const ready = (r: HealthWorktreeJson, base: HealthBaseJson | null): GitRead => ({
  status: "ready",
  facts: gitFactsOf(r, base),
  health: r,
  base,
});

test("a truncated change count reads as a floor on the facts line", () => {
  const capped = row({ changes: 500, truncated: true });
  render(
    <WorktreeFacts
      branch="viki/x"
      git={{ status: "ready", facts: gitFactsOf(capped, LOCAL), health: capped, base: LOCAL }}
      onRefresh={vi.fn()}
    />,
  );
  expect(screen.getByText("viki/x from main · 500+ changed")).toBeTruthy();
});

describe("gitFactsOf", () => {
  test("a clean row with a local base has no changes, nothing ahead or behind and may fast-forward", () => {
    expect(gitFactsOf(row(), LOCAL)).toEqual({
      changes: 0,
      committable: true,
      truncated: false,
      ahead: 0,
      behind: 0,
      remote: false,
      fastForward: true,
      uncounted: false,
      base: "main",
      baseCopy: "local",
      conflicts: 0,
      operation: null,
      upstream: null,
    });
  });

  test("counts changes, ahead and behind the base, and names the base", () => {
    const facts = gitFactsOf(row({ changes: 2, base_ahead: 3, base_behind: 1 }), REMOTE);
    expect(facts).toMatchObject({
      changes: 2,
      ahead: 3,
      behind: 1,
      base: "origin/main",
      fastForward: false,
    });
  });

  test("a local base the branch is behind is not a fast-forward", () => {
    expect(gitFactsOf(row({ base_ahead: 1, base_behind: 2 }), LOCAL).fastForward).toBe(false);
  });

  test("a base with no copy from its remote goes by its local name and says it is unpushed", () => {
    const unpushed: HealthBaseJson = { name: "origin/feature", oid: null, remote: "origin" };
    expect(gitFactsOf(row({ base_ahead: 3 }), unpushed)).toMatchObject({
      ahead: 3,
      base: "feature",
      baseCopy: "unpushed",
      fastForward: false,
    });
    expect(gitFactsOf(row(), REMOTE)).toMatchObject({ base: "origin/main", baseCopy: "remote" });
  });

  test("no base means uncounted and no fast-forward", () => {
    const facts = gitFactsOf(row({ base_ahead: null, base_behind: null }), null);
    expect(facts).toMatchObject({ uncounted: true, base: "", fastForward: false });
  });

  test.each([
    ["an operation in progress", { operation: "merge" as const }],
    ["a truncated change list", { truncated: true }],
  ])("%s is not committable here", (_name, over) => {
    expect(gitFactsOf(row({ changes: 1, ...over }), LOCAL).committable).toBe(false);
  });

  test("conflicts and the operation carry over", () => {
    expect(gitFactsOf(row({ conflicts: 2, operation: "merge" }), LOCAL)).toMatchObject({
      conflicts: 2,
      operation: "merge",
    });
  });

  test("a ready remote gives its counts as upstream; unsupported, none or never pushed give null", () => {
    const ready = { name: "origin", state: "ready" as const, ahead: 2, behind: 1 };
    expect(gitFactsOf(row({ remote: ready }), LOCAL)).toMatchObject({
      remote: true,
      upstream: { ahead: 2, behind: 1 },
    });
    expect(
      gitFactsOf(row({ remote: { ...ready, ahead: null, behind: null } }), LOCAL),
    ).toMatchObject({ remote: true, upstream: null });
    expect(
      gitFactsOf(
        row({ remote: { name: "origin", state: "unsupported", ahead: null, behind: null } }),
        LOCAL,
      ),
    ).toMatchObject({ remote: false, upstream: null });
  });
});

const facts = (over: Partial<ProjectFacts> = {}): ProjectFacts => ({
  trusted: true,
  phase: "made",
  missing: false,
  merged: false,
  chats: { count: 0, waitingId: null, runningId: null },
  git: null,
  ...over,
});

describe("whyText", () => {
  test.each<[string, ProjectFacts, Stage, string]>([
    ["untrusted", facts({ trusted: false }), "idle", "Trust this project to work in it."],
    [
      "missing",
      facts({ missing: true }),
      "missing",
      "The folder is gone. Remove it from the list.",
    ],
    ["setting up", facts({ phase: "setting_up" }), "setting_up", "Creating the worktree…"],
    ["failed", facts({ phase: "failed" }), "needs_you", "The worktree could not be created."],
    ["merged", facts({ merged: true }), "merged", "Its work is merged. Clean up to remove it."],
    [
      "a card waits",
      facts({ chats: { count: 1, waitingId: "s1", runningId: null } }),
      "needs_you",
      "A card waits in a chat here.",
    ],
    [
      "a reply runs",
      facts({ chats: { count: 1, waitingId: null, runningId: "s1" } }),
      "working",
      "A reply is running in a chat here.",
    ],
    ["idle", facts(), "idle", "Nothing is running here."],
    [
      "ready to merge",
      facts(),
      "ready_to_merge",
      "Checks passed and the pull request is ready to merge.",
    ],
    [
      "in review",
      facts(),
      "in_review",
      "The pull request is open and waiting on checks or review.",
    ],
  ])("%s", (_name, f, s, words) => {
    expect(whyText(f, s)).toBe(words);
  });
});

describe("whyText in review says which wait it is", () => {
  const pull = (
    checks: "passed" | "failed" | "pending",
    review: "required" | "approved" | "none",
    noChecks = false,
  ) =>
    facts({
      branch: "b",
      pr: {
        read: "ok",
        pull: {
          number: 41,
          state: "open",
          draft: false,
          headMatches: true,
          headOid: "4".repeat(40),
          title: "Fix",
          base: "main",
          checks,
          ...(noChecks ? { noChecks: true as const } : {}),
          review,
          mergeable: "yes",
          mergeState: "clean",
          url: "https://github.com/o/r/pull/41",
        },
      },
    });

  test.each<[string, ProjectFacts, string]>([
    [
      "checks passed, review required",
      pull("passed", "required"),
      "Checks passed; waiting on review.",
    ],
    ["no checks, review required", pull("passed", "required", true), "Waiting on review."],
    ["checks pending, review approved", pull("pending", "approved"), "Waiting on checks."],
    ["checks pending, no review", pull("pending", "none"), "Waiting on checks."],
    [
      "checks pending, review required",
      pull("pending", "required"),
      "The pull request is open and waiting on checks or review.",
    ],
    ["nothing known", facts(), "The pull request is open and waiting on checks or review."],
  ])("%s", (_name, f, words) => {
    expect(whyText(f, "in_review")).toBe(words);
  });

  test("ready to merge without checks does not say that checks passed", () => {
    expect(whyText(pull("passed", "approved", true), "ready_to_merge")).toBe(
      "The pull request is ready to merge.",
    );
  });
});

describe("whyText when the GitHub CLI cannot open the pull request", () => {
  const COMPARE = "https://github.com/o/r/compare/main...viki/fix-login?quick_pull=1";
  const unpublished = (pr: ProjectFacts["pr"]): ProjectFacts =>
    facts({
      branch: "viki/fix-login",
      title: "Fix login",
      pr,
      git: {
        changes: 0,
        committable: true,
        ahead: 1,
        behind: 0,
        remote: true,
        fastForward: false,
        base: "origin/main",
        upstream: null,
      },
    });

  test("gh missing says to install it", () => {
    const f = unpublished({ read: "gh_missing", compareUrl: COMPARE });
    expect(whyText(f, "idle")).toBe("Install the GitHub CLI (gh) to open pull requests from here.");
  });

  test("gh signed out says to sign in or open GitHub", () => {
    const f = unpublished({ read: "gh_signed_out", compareUrl: COMPARE });
    expect(whyText(f, "idle")).toBe(
      "The GitHub CLI (gh) isn't signed in. Run gh auth login in a terminal, or open the pull request on GitHub.",
    );
  });

  test("with no compare link the button is the chat's, so the line stays the idle one", () => {
    const f = unpublished({ read: "gh_missing", compareUrl: null });
    expect(whyText(f, "idle")).toBe("Nothing is running here.");
  });

  test("a base GitHub may not have says to push it first, only while commits wait for it", () => {
    const f = unpublished({ read: "ok", pull: null });
    const git = { ...(f.git as GitFacts), base: "feature", baseCopy: "unpushed" as const };
    const words =
      "VIKI Agent sees no copy of feature on GitHub. Push feature first (git push -u) to open a pull request from here.";
    expect(whyText({ ...f, git }, "idle")).toBe(words);
    expect(whyText({ ...f, git: { ...git, baseCopy: "local" } }, "idle")).toBe(words);
    expect(whyText({ ...f, git: { ...git, ahead: 0 } }, "idle")).toBe("Nothing is running here.");
    expect(whyText({ ...f, git, pr: { read: "not_github" } }, "idle")).toBe(
      "Nothing is running here.",
    );
  });

  test("a read that worked says nothing about gh", () => {
    expect(whyText(unpublished({ read: "ok", pull: null }), "idle")).toBe(
      "Nothing is running here.",
    );
  });

  test("another stage keeps its own words", () => {
    const f = unpublished({ read: "gh_missing", compareUrl: COMPARE });
    expect(whyText(f, "working")).toBe("A reply is running in a chat here.");
  });
});

describe("whyText for git that stopped", () => {
  const git = (over: Partial<GitFacts>): GitFacts => ({
    changes: 0,
    committable: false,
    ahead: 0,
    remote: false,
    fastForward: false,
    base: "main",
    ...over,
  });
  test.each<[string, Partial<GitFacts>, string]>([
    [
      "a merge with conflicts",
      { conflicts: 2, operation: "merge" },
      "A merge stopped with 2 conflicts.",
    ],
    [
      "a merge with one conflict",
      { conflicts: 1, operation: "merge" },
      "A merge stopped with 1 conflict.",
    ],
    ["conflicts and no operation", { conflicts: 3 }, "3 files have conflicts."],
    ["one conflict and no operation", { conflicts: 1 }, "1 file has conflicts."],
    ["a merge without conflicts", { operation: "merge" }, "A merge is in progress."],
    ["a rebase", { conflicts: 2, operation: "rebase" }, "A rebase is in progress."],
    ["a cherry-pick", { operation: "cherry_pick" }, "A cherry-pick is in progress."],
  ])("%s", (_name, over, words) => {
    expect(whyText(facts({ git: git(over) }), "needs_you")).toBe(words);
  });

  test.each<[string, Partial<PrPull>, string]>([
    ["failed checks", { checks: "failed" }, "Checks failed on the pull request."],
    [
      "a requested change",
      { review: "changes_requested" },
      "Changes were requested on the pull request.",
    ],
    ["a conflict", { mergeable: "conflicting" }, "The pull request conflicts with its base."],
    ["a branch behind", { mergeState: "behind" }, "The pull request is behind its base."],
  ])("%s on the pull request", (_name, over, words) => {
    const pull: PrPull = {
      number: 4,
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
      url: "https://github.com/o/r/pull/4",
      ...over,
    };
    const f = facts({ pr: { read: "ok", pull } });
    expect(whyText(f, "needs_you")).toBe(words);
    expect(stageWhy(f, "needs_you")).toBe(words);
    const waiting = { ...f, chats: { count: 1, waitingId: "s1", runningId: null } };
    expect(stageWhy(waiting, "needs_you")).toBe("A card waits in a chat here.");
  });

  test("a waiting card keeps its own words", () => {
    const f = facts({
      chats: { count: 1, waitingId: "s1", runningId: null },
      git: git({ conflicts: 2, operation: "merge" }),
    });
    expect(whyText(f, "needs_you")).toBe("A card waits in a chat here.");
  });
});

const health = (worktrees: HealthJson["worktrees"], base: HealthBaseJson | null = LOCAL) =>
  ({ workspace_id: W, base, main: null, worktrees }) satisfies HealthJson;
const apiOf = (answer: () => Promise<HealthJson>) => {
  const read = vi.fn((_ws: string, _wt?: string | null, _signal?: AbortSignal) => answer());
  return { api: { health: read } as Pick<SyncApi, "health">, read };
};
const flush = () => act(async () => {});

describe("useHealth", () => {
  test("reads the worktree's health and holds its facts", async () => {
    const { api, read } = apiOf(() => Promise.resolve(health([row({ changes: 1 })], REMOTE)));
    const { result } = renderHook(() => useHealth(api, W, T, true, "0"));
    expect(result.current.status).toBe("loading");
    await flush();
    expect(read).toHaveBeenCalledWith(W, T, expect.anything());
    expect(result.current.status).toBe("ready");
    expect(result.current.facts?.changes).toBe(1);
    expect(result.current.health?.head_oid).toBe("1".repeat(40));
    expect(result.current.base).toEqual(REMOTE);
  });

  test("a failed read, an older server's included, is unknown with no facts", async () => {
    const { api } = apiOf(() => Promise.reject(new Error("boom")));
    const { result } = renderHook(() => useHealth(api, W, T, true, "0"));
    await flush();
    expect(result.current).toEqual({ status: "unknown", facts: null, health: null, base: null });
  });

  test("a row that answers an error code, or no row, is unknown", async () => {
    for (const rows of [[{ worktree_id: T, error: "skipped" as const }], []]) {
      const { api } = apiOf(() => Promise.resolve(health(rows)));
      const { result, unmount } = renderHook(() => useHealth(api, W, T, true, "0"));
      await flush();
      expect(result.current.status).toBe("unknown");
      unmount();
    }
  });

  test("disabled, or without an api, reads nothing", async () => {
    const { api, read } = apiOf(() => Promise.resolve(health([row()])));
    const off = renderHook(() => useHealth(api, W, T, false, "0"));
    const none = renderHook(() => useHealth(undefined, W, T, true, "0"));
    await flush();
    expect(read).not.toHaveBeenCalled();
    expect(off.result.current).toEqual({ status: "idle", facts: null, health: null, base: null });
    expect(none.result.current.status).toBe("idle");
  });

  test("a busy server keeps the last good facts; with none yet it is unknown", async () => {
    let call = 0;
    const { api } = apiOf(() =>
      call++ === 0
        ? Promise.resolve(health([row({ changes: 3 })]))
        : Promise.reject(new SyncApiError("overloaded")),
    );
    const { result, rerender } = renderHook(({ stamp }) => useHealth(api, W, T, true, stamp), {
      initialProps: { stamp: "0" },
    });
    await flush();
    rerender({ stamp: "1" });
    await flush();
    expect(result.current.status).toBe("ready");
    expect(result.current.facts?.changes).toBe(3);
    const busy = apiOf(() => Promise.reject(new SyncApiError("overloaded")));
    const fresh = renderHook(() => useHealth(busy.api, W, T, true, "0"));
    await flush();
    expect(fresh.result.current.status).toBe("unknown");
  });

  test("a new stamp reads again and keeps the last good facts meanwhile", async () => {
    const { api, read } = apiOf(() => Promise.resolve(health([row({ changes: 4 })])));
    const { result, rerender } = renderHook(({ stamp }) => useHealth(api, W, T, true, stamp), {
      initialProps: { stamp: "0" },
    });
    await flush();
    rerender({ stamp: "1" });
    expect(result.current.facts?.changes).toBe(4);
    await flush();
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe("WorktreeFacts", () => {
  const show = (git: GitRead, branch: string | null = "viki/x") =>
    render(<WorktreeFacts branch={branch} git={git} onRefresh={vi.fn()} />);

  test("shows the branch from its base, the changes and the arrows against the base's name", () => {
    show(ready(row({ changes: 2, base_ahead: 3, base_behind: 1 }), REMOTE), "viki/fix-login");
    expect(
      screen.getByText("viki/fix-login from main · 2 changed · ↑3 ↓1 origin/main"),
    ).toBeTruthy();
  });

  test("a local base reads the same words", () => {
    show(ready(row({ changes: 2, base_ahead: 3 }), LOCAL));
    expect(screen.getByText("viki/x from main · 2 changed · ↑3 main")).toBeTruthy();
  });

  test("counts against an unpushed base name the local branch", () => {
    show(ready(row({ base_ahead: 3 }), { name: "origin/feature", oid: null, remote: "origin" }));
    expect(screen.getByText("viki/x from feature · clean · ↑3 feature")).toBeTruthy();
  });

  test("only behind shows only the down arrow", () => {
    show(ready(row({ base_behind: 4 }), REMOTE));
    expect(screen.getByText("viki/x from main · clean · ↓4 origin/main")).toBeTruthy();
  });

  test("a clean worktree says clean and shows no arrow when nothing is ahead or behind", () => {
    show(ready(row(), LOCAL));
    expect(screen.getByText("viki/x from main · clean")).toBeTruthy();
  });

  test("without a base the branch stands alone", () => {
    show(ready(row({ changes: 1, base_ahead: null, base_behind: null }), null));
    expect(screen.getByText("viki/x · 1 changed · ↑? ↓?")).toBeTruthy();
  });

  test("unreadable git says so and offers Refresh", () => {
    const onRefresh = vi.fn();
    render(
      <WorktreeFacts
        branch="viki/x"
        git={{ status: "unknown", facts: null, health: null, base: null }}
        onRefresh={onRefresh}
      />,
    );
    expect(screen.getByText("Git status unknown.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  test("while loading or idle only the branch shows", () => {
    const base = { facts: null, health: null, base: null } as const;
    const { container, rerender } = render(
      <WorktreeFacts branch="viki/x" git={{ status: "loading", ...base }} onRefresh={vi.fn()} />,
    );
    expect(container.textContent).toBe("viki/x");
    rerender(
      <WorktreeFacts branch="viki/x" git={{ status: "idle", ...base }} onRefresh={vi.fn()} />,
    );
    expect(container.textContent).toBe("viki/x");
    expect(screen.queryByRole("button")).toBeNull();
  });
});

test.each([
  ["worktree_in_use", "A session, check or preview is using it."],
  ["in_use", "A program has a file or folder open inside it."],
  ["trust_required", "Its folder isn't trusted now."],
  ["recent", "Changed recently."],
  ["unavailable", null],
])("a Clean up refused with %s reads as the reason that kept the tree", (code, words) => {
  expect(refusedKeepWords(code)).toBe(words);
});
