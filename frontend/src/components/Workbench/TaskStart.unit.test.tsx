import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { CodeApi } from "../../clients/code/codeApi";
import { RootsApiError } from "../../clients/code/rootsApi";
import { resetRoots } from "../../state/sessionRoots";
import { needsNewBranch } from "./TaskStart";
import { Workbench, type WorkbenchRoots } from "./Workbench";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";
const UNKNOWN = "00000000-0000-4000-8000-00000000000d";

afterEach(() => {
  cleanup();
  resetRoots();
});

const folder = (id: string, name: string, over: Partial<WorkspaceJson> = {}) =>
  ({
    workspace_id: id,
    kind: "code",
    name,
    root: `C:/projects/${name}`,
    root_available: true,
    root_physical_id: `p-${name}`,
    policy: "ordinary",
    policy_revision: 3,
    persistent: true,
    ...over,
  }) as WorkspaceJson;
const FOLDERS = [folder(A, "Alpha"), folder(B, "Beta"), folder(C, "Gamma")];

function setup(onStartTask: WorkbenchRoots["onStartTask"], folders = FOLDERS) {
  const roots: WorkbenchRoots = {
    api: {
      roots: vi.fn().mockResolvedValue({ roots: [], truncated: false }),
      worktrees: vi.fn().mockResolvedValue({ worktrees: [], truncated: false }),
      record: vi.fn(),
      create: vi.fn(),
      remove: vi.fn(),
      archives: vi.fn(async () => {
        throw new RootsApiError("unavailable");
      }),
      cleanup: vi.fn(async () => {
        throw new RootsApiError("unavailable");
      }),
      restore: vi.fn(async () => {
        throw new RootsApiError("unavailable");
      }),
    },
    onStartSession: vi.fn().mockResolvedValue(null),
    ...(onStartTask ? { onStartTask } : {}),
    onRaiseLimit: vi.fn(),
  };
  render(
    <Workbench
      api={
        {
          tree: vi.fn().mockResolvedValue({ path: "", entries: [], truncated: false }),
        } as unknown as CodeApi
      }
      folders={folders}
      activeId={A}
      onQuote={vi.fn()}
      onOpenInEditor={vi.fn()}
      onOpenSettings={vi.fn()}
      onBack={vi.fn()}
      fontSize={13}
      lineWrap={false}
      roots={roots}
    />,
  );
  return roots;
}

const settle = () => act(async () => {});
const taskBox = () => screen.getByRole("group", { name: "Task across folders" });
const startTask = () => within(taskBox()).getByRole("button", { name: "New task across folders" });
const branchField = () => within(taskBox()).getByLabelText("Branch name for the task");
const tick = (name: string) =>
  fireEvent.click(screen.getByRole("checkbox", { name: `${name} C:/projects/${name}` }));

test("no task start is offered without the client's task start", () => {
  setup(undefined);
  expect(screen.queryByRole("group", { name: "Task across folders" })).toBeNull();
});

test("a task needs at least 2 folders", async () => {
  const onStartTask = vi.fn().mockResolvedValue(null);
  setup(onStartTask);
  expect(startTask().getAttribute("aria-disabled")).toBe("true");
  expect(within(taskBox()).getByText("Select 2 to 8 trusted folders for a task.")).toBeTruthy();
  fireEvent.click(startTask());
  await settle();
  expect(onStartTask).not.toHaveBeenCalled();
});

test("the task starts with the selected folders in order and the branch name", async () => {
  const onStartTask = vi.fn().mockResolvedValue(null);
  setup(onStartTask);
  tick("Gamma");
  tick("Beta");
  expect((branchField() as HTMLInputElement).value).toMatch(/^viki\/\d{8}-[0-9a-f]{4}$/);
  fireEvent.change(branchField(), { target: { value: "feat/across" } });
  fireEvent.click(startTask());
  await settle();
  expect(onStartTask).toHaveBeenCalledExactlyOnceWith({
    branch: "feat/across",
    folders: [FOLDERS[0], FOLDERS[2], FOLDERS[1]],
  });
});

test("an empty branch name is refused before starting", async () => {
  const onStartTask = vi.fn().mockResolvedValue(null);
  setup(onStartTask);
  tick("Beta");
  fireEvent.change(branchField(), { target: { value: "" } });
  fireEvent.click(startTask());
  await settle();
  expect(screen.getByRole("alert").textContent).toBe(
    "Use letters, digits and . _ - / (up to 100).",
  );
  expect(onStartTask).not.toHaveBeenCalled();
});

test("a folder without its root identity can't start a task", () => {
  const { root_physical_id: _, ...beta } = folder(B, "Beta");
  setup(vi.fn(), [FOLDERS[0] as WorkspaceJson, beta as WorkspaceJson]);
  tick("Beta");
  expect(within(taskBox()).getByText("A selected folder can't be changed now.")).toBeTruthy();
});

test("a create-time refusal names its folder and asks for a new branch name", async () => {
  const onStartTask = vi.fn().mockResolvedValue({ code: "branch_exists", workspaceId: B });
  setup(onStartTask);
  tick("Beta");
  fireEvent.click(startTask());
  await settle();
  const alert = within(taskBox()).getByRole("alert");
  expect(alert.textContent).toContain("Beta: A branch with this name exists. Choose another name.");
  expect(alert.textContent).toContain("Try again with a new branch name.");
});

test("a refusal before any worktree names its folder without the retry note", async () => {
  const onStartTask = vi
    .fn()
    .mockResolvedValueOnce({ code: "trust_required", workspaceId: B })
    .mockResolvedValueOnce({ code: "unknown_workspace", workspaceId: UNKNOWN });
  setup(onStartTask);
  tick("Beta");
  fireEvent.click(startTask());
  await settle();
  expect(within(taskBox()).getByRole("alert").textContent).toBe(
    "Beta: Sessions start only in a trusted folder.",
  );
  fireEvent.click(startTask());
  await settle();
  expect(within(taskBox()).getByRole("alert").textContent).toBe(
    "Unknown folder: This folder is no longer registered.",
  );
});

test("the session limit refusal offers to raise the limit", async () => {
  const roots = setup(vi.fn().mockResolvedValue({ code: "too_many_sessions", workspaceId: null }));
  tick("Beta");
  fireEvent.click(startTask());
  await settle();
  const alert = within(taskBox()).getByRole("alert");
  expect(alert.textContent).not.toContain("new branch name");
  fireEvent.click(within(alert).getByRole("button"));
  expect(roots.onRaiseLimit).toHaveBeenCalledTimes(1);
});

test("the folder selection is locked while the worktrees are made", async () => {
  let finish: (value: null) => void = () => {};
  setup(vi.fn(() => new Promise<null>((resolve) => (finish = resolve))));
  tick("Beta");
  fireEvent.click(startTask());
  await settle();
  const button = within(taskBox()).getByRole<HTMLButtonElement>("button", {
    name: "Making worktrees…",
  });
  expect(button.disabled).toBe(true);
  expect((screen.getByLabelText("Code folder") as HTMLSelectElement).disabled).toBe(true);
  await act(async () => finish(null));
  expect(startTask().textContent).toBe("New task across folders");
});

test.each([
  [{ code: "branch_exists", workspaceId: B }, true],
  [{ code: "git_failed", workspaceId: B }, true],
  [{ code: "vault_locked", workspaceId: null }, true],
  [{ code: "trust_required", workspaceId: B }, false],
  [{ code: "root_unavailable", workspaceId: B }, false],
  [{ code: "worktree_limit", workspaceId: null }, false],
  [{ code: "session_exists", workspaceId: null }, false],
  [{ code: "unavailable", workspaceId: null }, false],
])("needsNewBranch(%o) is %s", (refusal, expected) => {
  expect(needsNewBranch(refusal)).toBe(expected);
});
