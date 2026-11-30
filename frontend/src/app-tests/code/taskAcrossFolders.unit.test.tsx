import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki } from "../../accept/m3b/fakes";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { CodeApi } from "../../clients/code/codeApi";
import {
  type RootsApi,
  RootsApiError,
  type SessionRootJson,
  type WorktreeJson,
} from "../../clients/code/rootsApi";
import type { WorkbenchProps } from "../../components/Workbench";
import { resetRoots } from "../../state/sessionRoots";
import { fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";
import { openWorkbench } from "../../testWorkbench";

const CODE_ID = "55555555-5555-4555-8555-555555555555";
const OTHER_ID = "66666666-6666-4666-8666-666666666666";
const TREE_ID = "88888888-8888-4888-8888-888888888888";
const OTHER_TREE_ID = "99999999-9999-4999-8999-999999999999";
const GROUP_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const shown: { props: WorkbenchProps | undefined } = { props: undefined };
const connections: ReturnType<typeof fakeViki>[] = [];

vi.mock("../../components/Workbench", () => ({
  Workbench: (props: WorkbenchProps) => {
    shown.props = props;
    return (
      <section>
        <h1>Workbench stub</h1>
        {props.renderBack?.(props.onBack)}
      </section>
    );
  },
}));

beforeEach(() => {
  window.sessionStorage.clear();
  shown.props = undefined;
  resetRoots();
});
afterEach(() => {
  cleanup();
  for (const { viki } of connections.splice(0)) viki.client.close();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  resetRoots();
});

const tree = (worktree_id: string, workspace_id: string): WorktreeJson => ({
  worktree_id,
  workspace_id,
  branch: "feat/across",
  base_oid: "a".repeat(40),
  path: `C:\\area\\${worktree_id.slice(0, 4)}`,
  state: "ready",
  created_at: "2026-11-29T00:00:00Z",
  updated_at: "2026-11-29T00:00:00Z",
});

function rootsApi(startTask: RootsApi["startTask"]) {
  const api: RootsApi = {
    roots: vi.fn(async () => ({ roots: [], truncated: false })),
    worktrees: vi.fn(async () => ({ worktrees: [], truncated: false })),
    record: vi.fn(async (root: SessionRootJson) => root),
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
    ...(startTask ? { startTask } : {}),
  };
  return api;
}

const folders = [
  workspaceFixture({
    workspace_id: CODE_ID,
    kind: "code",
    name: "app code",
    root_physical_id: "1:1",
  }),
  workspaceFixture({
    workspace_id: OTHER_ID,
    kind: "code",
    name: "other code",
    root_physical_id: "1:2",
  }),
];

function mount(api: RootsApi) {
  const fake = fakeViki();
  connections.push(fake);
  const pending = () => new Promise<never>(() => {});
  const groups = JSON.stringify([
    { id: GROUP_ID, name: "Pair", workspace_ids: [CODE_ID, OTHER_ID] },
  ]);
  // The fixture lists only its own keys, so the saved groups join its effective values here.
  const settings = settingsFixture({ "onboarding.completed": true });
  render(
    <App
      viki={fake.viki}
      rest={fakeRest({ sessions: [] })}
      durable={fakeDurable()}
      shell={fakeShellApi({
        settings: {
          ...settings,
          effective: { ...settings.effective, "code.folder_groups": groups },
        },
        capabilities: capabilitiesFixture({
          workspace: {
            chat_only: false,
            shared_scratch: false,
            active: {
              id: CODE_ID,
              kind: "code",
              name: "app code",
              policy: "ordinary",
              layout: "unknown",
              source: "created",
              aliased: false,
              root_available: true,
            },
          },
        }),
        workspaces: { ...listingFixture(folders), active_id: CODE_ID, chat_only: false },
      })}
      organization={{ list: async () => [], patch: vi.fn(), remove: async () => true }}
      codeApi={
        {
          tree: pending,
          file: pending,
          diff: pending,
          changes: pending,
          search: pending,
          save: pending,
        } as CodeApi
      }
      rootsApi={api}
    />,
  );
  act(() => fake.socket.open());
  return fake;
}

const settled = () =>
  act(async () => {
    for (let index = 0; index < 8; index++) await Promise.resolve();
  });
const inCode = () => screen.queryByText("Workbench stub") !== null;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("the Code view gets the saved groups, and no task start without the client's", async () => {
  mount(rootsApi(undefined));
  await settled();
  await openWorkbench();
  expect(shown.props?.groups?.groups).toEqual([
    { id: GROUP_ID, name: "Pair", workspace_ids: [CODE_ID, OTHER_ID] },
  ]);
  expect(shown.props?.roots?.onStartTask).toBeUndefined();
});

test("a task's worktrees and root are recorded before its chat opens", async () => {
  const waiting = deferred<{ root: SessionRootJson; worktrees: WorktreeJson[] }>();
  const startTask = vi.fn<NonNullable<RootsApi["startTask"]>>(() => waiting.promise);
  const fake = mount(rootsApi(startTask));
  const open = vi.spyOn(fake.viki.actions, "newSession");
  await settled();
  await openWorkbench();
  const selected = shown.props?.folders as readonly WorkspaceJson[];
  let result: ReturnType<NonNullable<NonNullable<WorkbenchProps["roots"]>["onStartTask"]>>;
  act(() => {
    result = shown.props?.roots?.onStartTask?.({
      branch: "feat/across",
      folders: selected,
    }) as typeof result;
  });
  const sent = startTask.mock.calls[0]?.[0];
  expect(sent).toEqual({
    session_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
    branch: "feat/across",
    folders: selected.map((folder) => ({
      workspace_id: folder.workspace_id,
      policy_revision: folder.policy_revision,
      root_physical_id: folder.root_physical_id,
    })),
  });
  expect(open).not.toHaveBeenCalled();
  expect(inCode()).toBe(true);

  const id = sent?.session_id ?? "";
  await act(async () => {
    waiting.resolve({
      root: {
        session_id: id,
        workspace_id: CODE_ID,
        worktree_id: TREE_ID,
        additional_workspace_ids: [OTHER_ID],
        additional_worktree_ids: [OTHER_TREE_ID],
      },
      worktrees: [tree(TREE_ID, CODE_ID), tree(OTHER_TREE_ID, OTHER_ID)],
    });
    expect(await result).toBeNull();
  });
  expect(open).toHaveBeenCalledExactlyOnceWith(id);
  expect(inCode()).toBe(false);
  // The noted root and worktree name the chat before any listing is read again.
  expect(
    document.querySelector(".conversation-title")?.parentElement?.querySelector(".root-label")
      ?.textContent,
  ).toBe("app code · other code · feat/across");
  await openWorkbench();
  expect(shown.props?.chatSessionId).toBe(id);
});

test("a refused task keeps Code open and answers the code and the folder it names", async () => {
  const startTask = vi
    .fn<NonNullable<RootsApi["startTask"]>>()
    .mockRejectedValueOnce(new RootsApiError("branch_exists", OTHER_ID))
    .mockRejectedValueOnce(new Error("offline"));
  const fake = mount(rootsApi(startTask));
  const open = vi.spyOn(fake.viki.actions, "newSession");
  await settled();
  await openWorkbench();
  for (const expected of [
    { code: "branch_exists", workspaceId: OTHER_ID },
    { code: "unavailable", workspaceId: null },
  ]) {
    await act(async () => {
      expect(
        await shown.props?.roots?.onStartTask?.({
          branch: "feat/across",
          folders: shown.props?.folders ?? [],
        }),
      ).toEqual(expected);
    });
  }
  expect(startTask).toHaveBeenCalledTimes(2);
  expect(open).not.toHaveBeenCalled();
  expect(inCode()).toBe(true);
});
