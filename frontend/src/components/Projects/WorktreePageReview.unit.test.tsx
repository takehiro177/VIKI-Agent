// The page with its real Changes tab: what one of them does, the other shows.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { ReviewApi, ReviewJson } from "../../clients/code/reviewApi";
import type { RootsApi } from "../../clients/code/rootsApi";
import type { HealthJson, HealthWorktreeJson } from "../../clients/code/syncApi";
import { primaryAction } from "../../state/primaryAction";
import type { ProjectRow } from "../../state/projects";
import { noteWorktree, resetRoots } from "../../state/sessionRoots";
import { type ProjectFacts, stage } from "../../state/stage";
import { WorktreePage } from "./WorktreePage";

const W = "00000000-0000-4000-8000-0000000000a1";
const T = "00000000-0000-4000-8000-0000000000b1";
const OID = "1".repeat(40);

afterEach(() => {
  cleanup();
  resetRoots();
});

const folder = {
  workspace_id: W,
  kind: "code",
  name: "viki-agent",
  policy: "ordinary",
  policy_revision: 3,
  root_physical_id: "1:2",
  root: "C:/code/viki-agent",
  root_available: true,
} as WorkspaceJson;

const rowOf = (runningId: string | null): ProjectRow => {
  const facts: ProjectFacts = {
    trusted: true,
    phase: "made",
    missing: false,
    merged: false,
    chats: { count: 1, waitingId: null, runningId },
    git: null,
  };
  return {
    key: T,
    kind: "worktree",
    worktreeId: T,
    pendingId: null,
    workspaceId: W,
    name: "fix-login",
    branch: "viki/fix-login",
    purpose: "",
    pinned: false,
    card: null,
    origin: "ui",
    bot: false,
    facts,
    stage: stage(facts),
    action: primaryAction(facts),
    error: null,
  };
};

const reviewOf = (...paths: string[]): ReviewJson => ({
  workspace_id: W,
  worktree_id: T,
  branch: "viki/fix-login",
  head_oid: OID,
  in_progress: false,
  entries: paths.map((path) => ({
    path,
    change: "modified",
    kind: "text",
    digest: "a".repeat(64),
  })),
  truncated: false,
  remote: null,
  remote_state: "none",
  remote_oid: null,
  pull_request_url: null,
  integration: null,
});

const healthOf = (over: Partial<HealthWorktreeJson>): HealthJson => ({
  workspace_id: W,
  main: null,
  base: { name: "main", oid: "2".repeat(40), remote: null },
  worktrees: [
    {
      worktree_id: T,
      branch: "viki/fix-login",
      head_oid: OID,
      changes: 0,
      truncated: false,
      conflicts: 0,
      operation: null,
      base_ahead: 0,
      base_behind: 0,
      remote: { name: null, state: "none", ahead: null, behind: null },
      ...over,
    },
  ],
});

const settle = () => act(async () => {});

function setup(api: Partial<ReviewApi>, health: () => Promise<HealthJson>) {
  noteWorktree({
    worktree_id: T,
    workspace_id: W,
    branch: "viki/fix-login",
    base_oid: OID,
    path: "C:/work/viki/fix-login",
    state: "ready",
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
  });
  const onGitChanged = vi.fn();
  const page = (runningId: string | null) => (
    <WorktreePage
      row={rowOf(runningId)}
      folder={folder}
      api={{} as RootsApi}
      review={{ api: api as ReviewApi, onOpenUrl: vi.fn() }}
      sync={{ health, update: vi.fn(), abort: vi.fn() }}
      onGitChanged={onGitChanged}
      chats={[]}
      onBack={vi.fn()}
      onOpenChat={vi.fn()}
    />
  );
  const view = render(page(null));
  return { onGitChanged, run: (runningId: string | null) => view.rerender(page(runningId)) };
}

test("after a commit in Changes the page reads its facts again", async () => {
  const health = vi
    .fn<() => Promise<HealthJson>>()
    .mockResolvedValueOnce(healthOf({ changes: 1 }))
    .mockResolvedValue(healthOf({ base_ahead: 1 }));
  const review = vi.fn().mockResolvedValueOnce(reviewOf("a.ts")).mockResolvedValue(reviewOf());
  const commit = vi.fn().mockResolvedValue({
    outcome: "committed",
    head_oid: "3".repeat(40),
    hook_changed: [],
    unexpected: [],
  });
  const { onGitChanged } = setup({ review, commit }, health);
  await settle();
  expect(screen.getByRole("button", { name: "Commit\u2026" })).toBeTruthy();

  fireEvent.click(screen.getByRole("checkbox", { name: "Include a.ts" }));
  fireEvent.change(screen.getByLabelText("Commit message"), { target: { value: "Fix a" } });
  fireEvent.click(screen.getByRole("button", { name: "Commit selected files" }));
  await settle();

  expect(health).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("button", { name: "Commit\u2026" })).toBeNull();
  expect(onGitChanged).toHaveBeenCalledWith(W);
});

test("when a chat's turn ends the list of changes is read again", async () => {
  const review = vi.fn().mockResolvedValueOnce(reviewOf()).mockResolvedValue(reviewOf("new.ts"));
  const { run } = setup({ review }, () => Promise.resolve(healthOf({})));
  await settle();

  run("s1");
  await settle();
  expect(review).toHaveBeenCalledTimes(1);
  run(null);
  await settle();

  expect(review).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("button", { name: "new.ts" })).toBeTruthy();
});
