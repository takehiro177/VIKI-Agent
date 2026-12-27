import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki } from "../../accept/m3b/fakes";
import type { DecisionJson, WorktreeJson } from "../../clients/code/rootsApi";
import { t } from "../../i18n/t";
import { resetRoots } from "../../state/sessionRoots";
import { fakeDurable } from "../../testDurable";
import { fakeShellApi, listingFixture, settingsFixture, workspaceFixture } from "../../testShell";
import { emptyRootsApi, openProjects } from "../projects/testProjects";

beforeEach(() => {
  sessionStorage.clear();
  resetRoots();
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
  resetRoots();
});

const worktree: WorktreeJson = {
  worktree_id: "77777777-7777-4777-8777-777777777777",
  workspace_id: "55555555-5555-4555-8555-555555555555",
  branch: "viki/fix-login",
  name: "fix-login",
  base_oid: "a".repeat(40),
  path: "area/fix-login",
  state: "ready",
  created_at: "2026-10-03T00:00:00Z",
  updated_at: "2026-10-03T00:00:00Z",
};
const pending = () => new Promise<never>(() => {});
const click = async (element: Element) => act(async () => void fireEvent.click(element));

async function mount(reason: DecisionJson["reason"]) {
  const code = workspaceFixture({
    workspace_id: worktree.workspace_id,
    kind: "code",
    name: "app",
    root: "C:/code/app",
    root_physical_id: "12:34",
  });
  const shell = fakeShellApi({
    settings: settingsFixture({ "onboarding.completed": true }),
    workspaces: listingFixture([workspaceFixture(), code]),
  });
  const decision: DecisionJson = {
    worktree_id: worktree.worktree_id,
    action: "remove",
    reason,
    idle_since: null,
    eligible_at: null,
    bytes: null,
  };
  const roots = emptyRootsApi();
  roots.worktrees = async () => ({ worktrees: [worktree], truncated: false });
  roots.cleanup = async () => [decision];
  roots.done = vi.fn(async () => decision);
  roots.remove = vi.fn(async () => ({
    outcome: "kept" as const,
    worktree,
    reason: "in_progress" as const,
    changes: null,
  }));
  const { viki, socket } = fakeViki();
  render(
    <App
      viki={viki}
      rest={fakeRest({ sessions: [] })}
      durable={fakeDurable()}
      shell={shell}
      rootsApi={roots}
      reviewApi={{
        review: pending,
        view: pending,
        commit: pending,
        integrate: pending,
        push: pending,
        check: pending,
      }}
      codeApi={{
        tree: pending,
        file: pending,
        search: pending,
        changes: pending,
        diff: pending,
        save: pending,
      }}
    />,
  );
  await act(async () => socket.open());
  await openProjects();
  const tree = within(screen.getByRole("navigation", { name: "Projects" }));
  return { tree, roots };
}

test("the Projects tree removes a worktree whose folder is gone without asking", async () => {
  const { tree, roots } = await mount("missing");
  await click(tree.getByRole("button", { name: "Remove from list" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(roots.done).toHaveBeenCalledExactlyOnceWith(worktree.worktree_id);
});

test("the Projects tree asks before finishing a merged worktree", async () => {
  const { tree, roots } = await mount("merged");
  const action = () => tree.getByRole("button", { name: "Clean up" });
  await click(action());
  expect(roots.done).not.toHaveBeenCalled();
  const dialog = () => screen.getByRole("alertdialog", { name: "Clean up fix-login?" });
  expect(dialog().textContent).toContain(worktree.branch);
  expect(dialog().textContent).toContain("git-ignored files");
  const cancel = within(dialog()).getByRole("button", { name: "Cancel" });
  expect(document.activeElement).toBe(cancel);
  await click(cancel);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(roots.done).not.toHaveBeenCalled();

  await click(action());
  await click(within(dialog()).getByRole("button", { name: "Clean up" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(roots.done).toHaveBeenCalledExactlyOnceWith(worktree.worktree_id);
  expect(roots.remove).not.toHaveBeenCalled();
  expect(screen.getByText(/^The worktree and its ignored files are removed\./)).toBeTruthy();
});

test("Remove worktree explains the operation that kept the worktree", async () => {
  const { tree, roots } = await mount("not_merged");
  await click(tree.getByRole("button", { name: "fix-login" }));
  // As in the Projects menu tests, keep jsdom's focus out of the inert menu behind the dialog.
  const focus = HTMLElement.prototype.focus;
  vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (
    this: HTMLElement,
    ...args: Parameters<HTMLElement["focus"]>
  ) {
    if (!this.closest("[inert]")) focus.apply(this, args);
  });
  await click(screen.getByRole("button", { name: "More" }));
  await click(screen.getByRole("menuitem", { name: "Remove worktree…" }));
  await click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }));
  expect(roots.remove).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("alert").textContent).toBe(
    "Kept the worktree. A merge, rebase, cherry-pick or revert is in progress.",
  );
});

test("Remove worktree with no answer says so and reads the worktrees again", async () => {
  const { tree, roots } = await mount("not_merged");
  await click(tree.getByRole("button", { name: "fix-login" }));
  const focus = HTMLElement.prototype.focus;
  vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (
    this: HTMLElement,
    ...args: Parameters<HTMLElement["focus"]>
  ) {
    if (!this.closest("[inert]")) focus.apply(this, args);
  });
  await click(screen.getByRole("button", { name: "More" }));
  await click(screen.getByRole("menuitem", { name: "Remove worktree…" }));
  // The folder is gone by the time the request fails.
  roots.remove = vi.fn(async () => {
    throw new Error("connection lost");
  });
  const reread = vi.fn(async () => ({ worktrees: [], truncated: false }));
  roots.worktrees = reread;
  await click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }));
  expect(screen.getByRole("alert").textContent).toBe(t("projects.done.no_answer"));
  expect(reread).toHaveBeenCalled();
  expect(tree.queryByRole("button", { name: "fix-login" })).toBeNull();
});
