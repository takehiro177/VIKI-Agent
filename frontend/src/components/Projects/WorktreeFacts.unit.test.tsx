import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ReviewApi, ReviewJson } from "../../clients/code/reviewApi";
import type { ProjectFacts, Stage } from "../../state/stage";
import { gitFacts, useGitFacts, WorktreeFacts, whyText } from "./WorktreeFacts";

afterEach(cleanup);

const W = "00000000-0000-4000-8000-0000000000a1";
const T = "00000000-0000-4000-8000-0000000000b1";

const review = (over: Partial<ReviewJson> = {}): ReviewJson => ({
  workspace_id: W,
  worktree_id: T,
  branch: "viki/fix-login",
  head_oid: "1".repeat(40),
  in_progress: false,
  entries: [],
  truncated: false,
  remote: null,
  remote_state: "none",
  remote_oid: null,
  pull_request_url: null,
  integration: null,
  ...over,
});

const integration = (over: Partial<NonNullable<ReviewJson["integration"]>> = {}) => ({
  target_branch: "main",
  target_oid: "2".repeat(40),
  merge_base: "3".repeat(40),
  fast_forward: true,
  ahead: 3,
  behind: 0,
  commits: [],
  commits_truncated: false,
  paths: [],
  paths_truncated: false,
  ...over,
});

const entry = (path: string) => ({ path, change: "modified" as const, kind: "text" as const });

describe("gitFacts", () => {
  test("a clean review with no integration has no changes, nothing ahead and no base", () => {
    expect(gitFacts(review())).toEqual({
      changes: 0,
      committable: true,
      ahead: 0,
      remote: false,
      fastForward: false,
      base: "",
    });
  });

  test("counts the entries and reads ahead, fast-forward and base from integration", () => {
    expect(
      gitFacts(
        review({
          entries: [entry("a.ts"), entry("b.ts")],
          integration: integration({ ahead: 3, fast_forward: true, target_branch: "main" }),
        }),
      ),
    ).toEqual({
      changes: 2,
      committable: true,
      ahead: 3,
      remote: false,
      fastForward: true,
      base: "main",
    });
  });

  test.each([
    ["an operation in progress", { in_progress: true }],
    ["a truncated change list", { truncated: true }],
  ])("%s is not committable here", (_name, over) => {
    expect(gitFacts(review({ entries: [entry("a.ts")], ...over })).committable).toBe(false);
  });

  test("a remote name means a remote", () => {
    expect(gitFacts(review({ remote: "origin", remote_state: "ready" })).remote).toBe(true);
  });

  test("a fast-forward with no target branch is not an integration target", () => {
    const facts = gitFacts(
      review({ integration: integration({ target_branch: null, fast_forward: true }) }),
    );
    expect(facts.fastForward).toBe(false);
    expect(facts.base).toBe("");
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
  ])("%s", (_name, f, s, words) => {
    expect(whyText(f, s)).toBe(words);
  });
});

const apiOf = (answer: () => Promise<ReviewJson>) => {
  const read = vi.fn((_ws: string, _wt: string | null, _signal?: AbortSignal) => answer());
  return { api: { review: read } as unknown as ReviewApi, read };
};
const flush = () => act(async () => {});

describe("useGitFacts", () => {
  test("reads the worktree's review and holds its facts", async () => {
    const { api, read } = apiOf(() => Promise.resolve(review({ entries: [entry("a.ts")] })));
    const { result } = renderHook(() => useGitFacts(api, W, T, true, "0"));
    expect(result.current.status).toBe("loading");
    await flush();
    expect(read).toHaveBeenCalledWith(W, T, expect.anything());
    expect(result.current.status).toBe("ready");
    expect(result.current.facts?.changes).toBe(1);
  });

  test("a failed read is unknown, with no facts", async () => {
    const { api } = apiOf(() => Promise.reject(new Error("boom")));
    const { result } = renderHook(() => useGitFacts(api, W, T, true, "0"));
    await flush();
    expect(result.current.status).toBe("unknown");
    expect(result.current.facts).toBeNull();
  });

  test("disabled reads nothing", async () => {
    const { api, read } = apiOf(() => Promise.resolve(review()));
    const { result } = renderHook(() => useGitFacts(api, W, T, false, "0"));
    await flush();
    expect(read).not.toHaveBeenCalled();
    expect(result.current).toEqual({ status: "idle", facts: null });
  });

  test("a new stamp reads again", async () => {
    const { api, read } = apiOf(() => Promise.resolve(review()));
    const { rerender } = renderHook(({ stamp }) => useGitFacts(api, W, T, true, stamp), {
      initialProps: { stamp: "0" },
    });
    await flush();
    rerender({ stamp: "1" });
    await flush();
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe("WorktreeFacts", () => {
  test("shows the branch from its base, the changes and what is ahead", () => {
    render(
      <WorktreeFacts
        branch="viki/fix-login"
        git={{
          status: "ready",
          facts: {
            changes: 2,
            committable: true,
            ahead: 3,
            remote: false,
            fastForward: true,
            base: "main",
          },
        }}
        onRefresh={vi.fn()}
      />,
    );
    expect(screen.getByText("viki/fix-login from main · 2 changed · ↑3")).toBeTruthy();
  });

  test("a clean worktree says clean and shows no arrow when nothing is ahead", () => {
    render(
      <WorktreeFacts
        branch="viki/x"
        git={{
          status: "ready",
          facts: {
            changes: 0,
            committable: true,
            ahead: 0,
            remote: false,
            fastForward: false,
            base: "main",
          },
        }}
        onRefresh={vi.fn()}
      />,
    );
    expect(screen.getByText("viki/x from main · clean")).toBeTruthy();
  });

  test("without a base the branch stands alone", () => {
    render(
      <WorktreeFacts
        branch="viki/x"
        git={{
          status: "ready",
          facts: {
            changes: 1,
            committable: true,
            ahead: 0,
            remote: false,
            fastForward: false,
            base: "",
          },
        }}
        onRefresh={vi.fn()}
      />,
    );
    expect(screen.getByText("viki/x · 1 changed")).toBeTruthy();
  });

  test("unreadable git says so and offers Refresh", () => {
    const onRefresh = vi.fn();
    render(
      <WorktreeFacts
        branch="viki/x"
        git={{ status: "unknown", facts: null }}
        onRefresh={onRefresh}
      />,
    );
    expect(screen.getByText("Git status unknown.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  test("while loading or idle only the branch shows", () => {
    const { container, rerender } = render(
      <WorktreeFacts
        branch="viki/x"
        git={{ status: "loading", facts: null }}
        onRefresh={vi.fn()}
      />,
    );
    expect(container.textContent).toBe("viki/x");
    rerender(
      <WorktreeFacts branch="viki/x" git={{ status: "idle", facts: null }} onRefresh={vi.fn()} />,
    );
    expect(container.textContent).toBe("viki/x");
    expect(screen.queryByRole("button")).toBeNull();
  });
});
