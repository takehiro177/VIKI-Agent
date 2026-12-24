import { act, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { RootsApi } from "../../clients/code/rootsApi";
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
  expect(words).toBe("Project changed — choose again");
  expect(startTask).not.toHaveBeenCalled();
});
