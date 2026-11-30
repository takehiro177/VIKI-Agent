import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { CodeApi } from "../../clients/code/codeApi";
import type { ReviewApi, ReviewJson } from "../../clients/code/reviewApi";
import {
  RootsApiError,
  type SessionRootJson,
  type WorktreeJson,
} from "../../clients/code/rootsApi";
import { noteRoot, noteWorktree, resetRoots } from "../../state/sessionRoots";
import { TaskReview, taskFolders } from "./TaskReview";
import { Workbench, type WorkbenchRoots } from "./Workbench";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";
const TA = "00000000-0000-4000-8000-0000000000e1";
const TB = "00000000-0000-4000-8000-0000000000e2";
const TC = "00000000-0000-4000-8000-0000000000e3";
const S = "00000000-0000-4000-8000-0000000000f1";
const PLAIN = "00000000-0000-4000-8000-0000000000f2";
const HEAD = "1".repeat(40);

afterEach(() => {
  cleanup();
  resetRoots();
});

const folder = (id: string, name: string) =>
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
  }) as WorkspaceJson;
const FOLDERS = [folder(A, "Alpha"), folder(B, "Beta"), folder(C, "Gamma")];
const TASK: SessionRootJson = {
  session_id: S,
  workspace_id: A,
  worktree_id: TA,
  additional_workspace_ids: [B, C],
  additional_worktree_ids: [TB, TC],
};
const worktree = (worktree_id: string, workspace_id: string): WorktreeJson => ({
  worktree_id,
  workspace_id,
  branch: "feat/across",
  base_oid: HEAD,
  path: `C:\\area\\${worktree_id.slice(-2)}`,
  state: "ready",
  created_at: "2026-11-29T00:00:00Z",
  updated_at: "2026-11-29T00:00:00Z",
});
const answer = (workspace_id: string, worktree_id: string, paths: string[]): ReviewJson => ({
  workspace_id,
  worktree_id,
  branch: "feat/across",
  head_oid: HEAD,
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

/** A review API whose answers wait until the test releases them, one call at a time. */
function reviewApi() {
  const waiting: { args: [string, string | null]; resolve(): void }[] = [];
  const files: Record<string, string[]> = { [A]: ["api/a.ts"], [B]: [], [C]: ["web/c.ts"] };
  const api = {
    review: vi.fn(
      (workspaceId: string, worktreeId: string | null) =>
        new Promise<ReviewJson>((resolve) => {
          waiting.push({
            args: [workspaceId, worktreeId],
            resolve: () => resolve(answer(workspaceId, worktreeId ?? "", files[workspaceId] ?? [])),
          });
        }),
    ),
    view: vi.fn(async (_: string, path: string) => ({
      path,
      diff: `diff --git a/${path} b/${path}\n`,
      content: null,
      reason: null,
    })),
  } as unknown as ReviewApi & { review: ReturnType<typeof vi.fn>; view: ReturnType<typeof vi.fn> };
  return { api, waiting };
}

const settle = () => act(async () => {});

test("taskFolders pairs each folder with its worktree, primary first", () => {
  expect(taskFolders(TASK)).toEqual([
    { workspaceId: A, worktreeId: TA },
    { workspaceId: B, worktreeId: TB },
    { workspaceId: C, worktreeId: TC },
  ]);
  expect(taskFolders({ session_id: S, workspace_id: A, worktree_id: null })).toEqual([]);
});

test("This task lists every folder, reading each worktree's review one after another", async () => {
  const { api, waiting } = reviewApi();
  const onReviewFolder = vi.fn();
  render(<TaskReview api={api} task={TASK} folders={FOLDERS} onReviewFolder={onReviewFolder} />);
  await settle();
  expect(api.review).toHaveBeenCalledTimes(1);
  expect(api.review.mock.calls[0]?.slice(0, 2)).toEqual([A, TA]);
  for (const expected of [
    [B, TB],
    [C, TC],
  ]) {
    await act(async () => waiting.at(-1)?.resolve());
    expect(api.review.mock.calls.at(-1)?.slice(0, 2)).toEqual(expected);
  }
  await act(async () => waiting.at(-1)?.resolve());
  expect(api.review).toHaveBeenCalledTimes(3);

  const alpha = screen.getByRole("region", { name: "Alpha" });
  expect(within(alpha).getByText("Worktree on feat/across")).toBeTruthy();
  expect(within(alpha).getByRole("button", { name: "api/a.ts" })).toBeTruthy();
  expect(
    within(screen.getByRole("region", { name: "Beta" })).getByText("No changes."),
  ).toBeTruthy();
  const gamma = screen.getByRole("region", { name: "Gamma" });
  expect(within(gamma).getByRole("button", { name: "web/c.ts" })).toBeTruthy();

  fireEvent.click(within(gamma).getByRole("button", { name: "Review Gamma on its own" }));
  expect(onReviewFolder).toHaveBeenCalledExactlyOnceWith(C, TC);

  fireEvent.click(within(gamma).getByRole("button", { name: "web/c.ts" }));
  await settle();
  expect(api.view).toHaveBeenCalledExactlyOnceWith(
    C,
    "web/c.ts",
    { worktreeId: TC, integration: false },
    expect.any(AbortSignal),
  );
  expect(screen.getByText("web/c.ts")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Back to the task" }));
  expect(screen.getByRole("region", { name: "Alpha" })).toBeTruthy();
});

test("a folder whose review is refused says why and the others still load", async () => {
  const { api } = reviewApi();
  api.review.mockImplementation(async (workspaceId: string, worktreeId: string) => {
    if (workspaceId === B) throw new RootsApiError("worktree_not_ready");
    return answer(workspaceId, worktreeId, ["x.ts"]);
  });
  render(<TaskReview api={api} task={TASK} folders={FOLDERS} onReviewFolder={vi.fn()} />);
  await settle();
  await settle();
  expect(api.review).toHaveBeenCalledTimes(3);
  expect(within(screen.getByRole("region", { name: "Beta" })).getByRole("alert")).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Gamma" })).getByText("x.ts")).toBeTruthy();
});

function workbench(chatSessionId: string | null, api: ReviewApi) {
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
  };
  render(
    <Workbench
      api={
        {
          tree: vi.fn().mockResolvedValue({ path: "", entries: [], truncated: false }),
        } as unknown as CodeApi
      }
      folders={FOLDERS}
      activeId={A}
      onQuote={vi.fn()}
      onOpenInEditor={vi.fn()}
      onOpenSettings={vi.fn()}
      onBack={vi.fn()}
      fontSize={13}
      lineWrap={false}
      roots={roots}
      review={{ api, onOpenUrl: vi.fn() }}
      chatSessionId={chatSessionId}
    />,
  );
}

test("Review offers This task only for a task chat, and a folder link opens its own Review", async () => {
  for (const row of [worktree(TA, A), worktree(TB, B), worktree(TC, C)]) noteWorktree(row);
  noteRoot(TASK);
  noteRoot({ session_id: PLAIN, workspace_id: A, worktree_id: TA });
  const { api } = reviewApi();
  api.review.mockImplementation(async (workspaceId: string, worktreeId: string | null) =>
    answer(workspaceId, worktreeId ?? "", []),
  );

  workbench(PLAIN, api);
  fireEvent.click(screen.getByRole("tab", { name: "Review" }));
  await settle();
  expect(screen.queryByRole("button", { name: "This task" })).toBeNull();
  cleanup();

  workbench(S, api);
  fireEvent.click(screen.getByRole("tab", { name: "Review" }));
  await settle();
  const mode = screen.getByRole("group", { name: "Review" });
  expect(
    within(mode).getByRole("button", { name: "One folder" }).getAttribute("aria-pressed"),
  ).toBe("true");
  api.review.mockClear();
  fireEvent.click(within(mode).getByRole("button", { name: "This task" }));
  await settle();
  await settle();
  expect(api.review.mock.calls.map((call) => call.slice(0, 2))).toEqual([
    [A, TA],
    [B, TB],
    [C, TC],
  ]);
  api.review.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Review Beta on its own" }));
  await settle();
  expect((screen.getByLabelText("Code folder") as HTMLSelectElement).value).toBe(B);
  expect(
    within(mode).getByRole("button", { name: "One folder" }).getAttribute("aria-pressed"),
  ).toBe("true");
  expect(api.review).toHaveBeenCalledWith(B, TB, expect.any(AbortSignal));
  expect((screen.getByLabelText("Checkout") as HTMLSelectElement).value).toBe(TB);
});
