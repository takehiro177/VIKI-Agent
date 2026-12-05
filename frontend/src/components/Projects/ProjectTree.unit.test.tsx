import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import {
  type HealthRead,
  type PendingCreation,
  type ProjectGroup,
  projectRows,
  projectsSummary,
} from "../../state/projects";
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
