import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { WorktreeJson } from "../../clients/code/rootsApi";
import {
  type HealthRead,
  type PendingCreation,
  type ProjectGroup,
  projectRows,
  projectsSummary,
} from "../../state/projects";
import type { PrFacts, PrPull } from "../../state/pullFacts";
import { ProjectTree } from "./ProjectTree";

afterEach(cleanup);

const W = "00000000-0000-4000-8000-0000000000a1";
const folder = {
  workspace_id: W,
  kind: "code",
  name: "Alpha",
  policy: "ordinary",
  policy_revision: 3,
  root_physical_id: "1:2",
  root: "C:/code/alpha",
  root_available: true,
} as WorkspaceJson;

const pending = (over: Partial<PendingCreation> = {}): PendingCreation => ({
  id: "pending-1",
  workspaceId: W,
  target: { workspaceId: W, policyRevision: 3, rootPhysicalId: "1:2" },
  form: { name: "login" },
  phase: "setting_up",
  error: null,
  ...over,
});

function groupsOf(entries: PendingCreation[], read?: HealthRead): ProjectGroup[] {
  return projectRows({
    folders: [folder],
    roots: { roots: new Map(), worktrees: [], loaded: true, rootsComplete: true },
    activity: new Map(),
    pending: entries,
    decisions: new Map(),
    ...(read ? { health: new Map([[W, read]]) } : {}),
  });
}

function show(groups: ProjectGroup[]) {
  const handlers = {
    onSelect: vi.fn(),
    onAction: vi.fn(),
    onRetry: vi.fn(),
    onDismiss: vi.fn(),
    onRefresh: vi.fn(),
    onNewWorktree: vi.fn(),
    onAddProject: vi.fn(),
  };
  render(
    <ProjectTree
      groups={groups}
      summary={projectsSummary(groups)}
      loaded
      failed={false}
      selection={null}
      {...handlers}
    />,
  );
  return handlers;
}

const OK = (main: HealthRead["main"]): HealthRead => ({
  status: "ok",
  base: { name: "origin/main", oid: null, remote: "origin" },
  main,
  byWorktree: new Map(),
});

test("the project line shows the main checkout's branch and changes, or clean", () => {
  show(groupsOf([], OK({ branch: "main", changes: 2, truncated: false })));
  expect(screen.getByText("Main checkout · main · 2 changed")).toBeTruthy();
  cleanup();
  show(groupsOf([], OK({ branch: "main", changes: 0, truncated: false })));
  expect(screen.getByText("Main checkout · main · clean")).toBeTruthy();
});

test("no main line before a good health read", () => {
  show(groupsOf([]));
  expect(screen.queryByText(/Main checkout/)).toBeNull();
});

test("a fetching creation shows its steps; an offline one has one Retry and Use last fetched", () => {
  const oid = "c".repeat(40);
  const handlers = show(
    groupsOf([
      pending({
        phase: "failed",
        step: "fetch",
        error: "fetch_offline",
        fetch: { base: "origin/main", oid },
      }),
    ]),
  );
  expect(screen.getByText("Fetch origin/main: offline.")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Use last fetched origin/main" }));
  expect(handlers.onRetry).toHaveBeenCalledWith("pending-1", { useLast: true });
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(handlers.onRetry).toHaveBeenLastCalledWith("pending-1");
});

test("a creation fetching its base shows Fetch current and Create worktree waiting", () => {
  show(
    groupsOf([pending({ step: "fetch" })], OK({ branch: "main", changes: 0, truncated: false })),
  );
  expect(screen.getByText("Fetch origin/main").closest("li")?.getAttribute("data-state")).toBe(
    "current",
  );
  expect(screen.getByText("Create worktree").closest("li")?.getAttribute("data-state")).toBe(
    "waiting",
  );
});

test("a create refused after a good fetch shows its refusal, not the steps", () => {
  show(
    groupsOf([
      pending({
        phase: "failed",
        step: "create",
        error: "name_taken",
        fetch: { base: "origin/main", oid: "c".repeat(40) },
      }),
    ]),
  );
  expect(
    screen.getByText("That name was used before in this project. Choose another."),
  ).toBeTruthy();
  expect(screen.queryByText(/Fetch origin\/main/)).toBeNull();
  expect(screen.queryByText("Create worktree")).toBeNull();
});

test("a fetched creation still being made shows its steps", () => {
  show(
    groupsOf([pending({ step: "create", fetch: { base: "origin/main", oid: "c".repeat(40) } })]),
  );
  expect(screen.getByText("Fetch origin/main").closest("li")?.getAttribute("data-state")).toBe(
    "done",
  );
  expect(screen.getByText("Create worktree").closest("li")?.getAttribute("data-state")).toBe(
    "current",
  );
});

const OID = "c".repeat(40);
const wt: WorktreeJson = {
  worktree_id: "10000000-0000-4000-8000-000000000001",
  workspace_id: W,
  branch: "viki/dark-mode",
  base_oid: "a".repeat(40),
  path: "C:/home/me/work/alpha/dark-mode",
  state: "ready",
  created_at: "2026-12-01T00:00:00.000Z",
  updated_at: "2026-12-01T00:00:00.000Z",
  origin: "ui",
};

const prPull = (over: Partial<PrPull> = {}): PrFacts => ({
  read: "ok",
  pull: {
    number: 41,
    state: "open",
    draft: false,
    headMatches: true,
    headOid: OID,
    title: "Dark mode",
    base: "main",
    checks: "passed",
    review: "approved",
    mergeable: "yes",
    mergeState: "clean",
    url: "https://github.com/o/r/pull/41",
    ...over,
  },
});

function prGroups(pr: PrFacts | undefined, action: ProjectGroup["rows"][number]["action"]) {
  const [group] = projectRows({
    folders: [folder],
    roots: { roots: new Map(), worktrees: [wt], loaded: true, rootsComplete: true },
    activity: new Map(),
    pending: [],
    decisions: new Map(),
  });
  if (!group) throw new Error("no group");
  return [
    {
      ...group,
      rows: group.rows.map((row) => ({
        ...row,
        facts: { ...row.facts, ...(pr ? { pr } : {}) },
        action,
      })),
    },
  ];
}

test("a row shows PR #41 with a mark for its checks, or draft", () => {
  const cases: [string, string | null, PrFacts][] = [
    ["PR #41", "check", prPull()],
    ["PR #41", "close", prPull({ checks: "failed" })],
    ["PR #41", "statusTodo", prPull({ checks: "pending" })],
    ["PR #41 draft", null, prPull({ draft: true })],
  ];
  for (const [words, icon, pr] of cases) {
    cleanup();
    show(prGroups(pr, { kind: "none" }));
    const line = screen.getByText(words);
    expect(line.querySelector(".ico")?.getAttribute("data-icon") ?? null, words).toBe(icon);
  }
  cleanup();
  show(prGroups(undefined, { kind: "none" }));
  expect(screen.queryByText(/PR #/)).toBeNull();
});

test("a row's Merge #41 reports the merge action with its row", () => {
  const action = { kind: "merge", number: 41, headOid: OID } as const;
  const { onAction } = show(prGroups(prPull(), action));
  fireEvent.click(screen.getByRole("button", { name: "Merge #41" }));
  expect(onAction).toHaveBeenCalledWith(action, {
    workspaceId: W,
    row: expect.objectContaining({ worktreeId: wt.worktree_id }),
  });
});

test("a waiting kind is text on the row, with no button", () => {
  for (const [label, kind] of [
    ["Waiting for checks", "waiting_checks"],
    ["Waiting for review", "waiting_review"],
  ] as const) {
    cleanup();
    show(prGroups(prPull({ checks: "pending" }), { kind }));
    expect(screen.getByText(label)).toBeTruthy();
    expect(screen.queryByRole("button", { name: label })).toBeNull();
  }
});

test("a main checkout count the server cut short reads as a floor", () => {
  show(groupsOf([], OK({ branch: "main", changes: 2000, truncated: true })));
  expect(screen.getByText("Main checkout · main · 2000+ changed")).toBeTruthy();
});
