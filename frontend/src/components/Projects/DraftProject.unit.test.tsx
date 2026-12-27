import { act, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import { type RootsApi, RootsApiError } from "../../clients/code/rootsApi";
import { useDraftProjects } from "./DraftProject";
import { refusalText } from "./WorktreeTable";

const folder = {
  workspace_id: "00000000-0000-4000-8000-0000000000a1",
  kind: "code",
  name: "viki-agent",
  policy: "ordinary",
  policy_revision: 3,
  root_physical_id: "1:2",
  root: "C:/code/viki-agent",
  root_available: true,
  persistent: true,
} as WorkspaceJson;
const KEY = "00000000-0000-4000-8000-0000000000c1";

test("a draft whose project was changed since the pick says what to do, not 'Try again'", async () => {
  const startTask = vi.fn();
  const api = { startTask } as unknown as RootsApi;
  const { result } = renderHook(() => useDraftProjects());
  act(() => result.current.choose(KEY, folder));
  // The project's trust or revision changed: the listing no longer matches the pick.
  const changed = { ...folder, policy_revision: 4 } as WorkspaceJson;
  let words = "";
  await act(async () => {
    try {
      await result.current.prepare(KEY, api, [changed]);
    } catch (error) {
      words = refusalText((error as { code: string }).code);
    }
  });
  expect(words).toBe("Project changed. Choose again.");
  expect(startTask).not.toHaveBeenCalled();
});

/** A draft whose first send got no answer; `trees` is what the server then lists. */
async function resend(trees: { workspace_id: string; name: string }[], second: Promise<unknown>) {
  const startTask = vi
    .fn()
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockReturnValueOnce(second);
  const api = {
    startTask,
    roots: async () => ({ roots: [], truncated: false }),
    worktrees: async () => ({ worktrees: trees, truncated: false }),
  } as unknown as RootsApi;
  const { result } = renderHook(() => useDraftProjects());
  act(() => result.current.choose(KEY, folder));
  let failure: unknown = null;
  for (let send = 0; send < 2; send += 1) {
    failure = null;
    await act(async () => {
      await result.current.prepare(KEY, api, [folder]).catch((error: unknown) => {
        failure = error;
      });
    });
  }
  return { startTask, failure, choice: result.current.choices.get(KEY) };
}

test("a send that never reached the server is sent again with the same session and name", async () => {
  const { startTask, failure, choice } = await resend(
    [],
    Promise.resolve({
      root: { session_id: KEY, workspace_id: folder.workspace_id, worktree_id: "t" },
      worktrees: [],
    }),
  );
  expect(failure).toBeNull();
  expect(choice).toBeUndefined();
  expect(startTask).toHaveBeenCalledTimes(2);
  expect(startTask.mock.calls[1]).toEqual(startTask.mock.calls[0]);
});

test("an unconfirmed send whose project then changed frees the pick once nothing was made", async () => {
  const startTask = vi.fn().mockRejectedValue(new Error("connection lost"));
  const api = {
    startTask,
    roots: vi.fn(async () => ({ roots: [] })),
    worktrees: vi.fn(async () => ({ worktrees: [] })),
  } as unknown as RootsApi;
  const { result } = renderHook(() => useDraftProjects());
  act(() => result.current.choose(KEY, folder));
  const send = (projects: readonly (typeof folder)[]) =>
    act(async () => {
      await result.current.prepare(KEY, api, projects).catch(() => {});
    });
  await send([folder]);
  expect(result.current.choices.get(KEY)?.status).toBe("unknown");
  await send([{ ...folder, policy_revision: folder.policy_revision + 1 }]);
  expect(startTask).toHaveBeenCalledTimes(1);
  expect(result.current.choices.get(KEY)?.status).toBe("chosen");
});

test("a worktree of the draft's name without its chat stays unconfirmed and makes no second one", async () => {
  const { startTask, choice } = await resend(
    [{ workspace_id: folder.workspace_id, name: "chat-000000000000" }],
    Promise.resolve(null),
  );
  expect(startTask).toHaveBeenCalledTimes(1);
  expect(choice?.status).toBe("unknown");
});

test("a second send that finds the name taken by the first stays unconfirmed", async () => {
  const taken = Promise.reject(new RootsApiError("name_taken"));
  taken.catch(() => {});
  const { failure, choice } = await resend([], taken);
  expect((failure as Error).message).toBe("Unconfirmed worktree");
  expect(choice?.status).toBe("unknown");
});
