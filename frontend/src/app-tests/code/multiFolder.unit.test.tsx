/**
 * Starting a chat in a worktree from Projects, as App guards it, and the durable folder snapshots
 * a restored chat keeps on its rail row, tab and header. The Projects pages and the roots client
 * have their own suites; here the real `App` drives them with fake clients.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, sessionRow } from "../../accept/m3b/fakes";
import type { CodeApi } from "../../clients/code/codeApi";
import {
  type RootsApi,
  RootsApiError,
  type SessionRootJson,
  type WorktreeJson,
} from "../../clients/code/rootsApi";
import type { SessionRow } from "../../protocol";
import { resetRoots } from "../../state/sessionRoots";
import { setUnsavedWork } from "../../state/unsavedWork";
import { fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";
import { openProjects } from "../projects/testProjects";

const CODE_ID = "55555555-5555-4555-8555-555555555555";
const OTHER_ID = "66666666-6666-4666-8666-666666666666";
const THIRD_ID = "77777777-7777-4777-8777-777777777777";
const WORKTREE_ID = "88888888-8888-4888-8888-888888888888";
const SECOND_WORKTREE_ID = "99999999-9999-4999-8999-999999999999";
const NEW_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const SOURCE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FORK_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const AT = "2026-12-04T00:00:00Z";
const PERMISSIONS =
  "Selected folders provide conversation context. Claude may ask before accessing them; selection does not grant tool permissions.";
const connections: ReturnType<typeof fakeViki>[] = [];

beforeEach(() => {
  window.sessionStorage.clear();
  resetRoots();
});
afterEach(() => {
  cleanup();
  for (const { viki } of connections.splice(0)) viki.client.close();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  resetRoots();
});

const worktree = (id: string, name: string): WorktreeJson => ({
  worktree_id: id,
  workspace_id: CODE_ID,
  branch: `viki/${name}`,
  base_oid: "a".repeat(40),
  path: `C:/home/me/work/app/${name}`,
  state: "ready",
  created_at: AT,
  updated_at: AT,
  origin: "ui",
  name,
  purpose: "",
  pinned: false,
  card: null,
});

function rootsApi(seed: SessionRootJson[] = [], record?: RootsApi["record"]) {
  const rows = [...seed];
  const trees = [worktree(WORKTREE_ID, "first"), worktree(SECOND_WORKTREE_ID, "second")];
  const api: RootsApi & { rows: SessionRootJson[] } = {
    rows,
    roots: vi.fn(async () => ({ roots: [...rows], truncated: false })),
    worktrees: vi.fn(async () => ({ worktrees: [...trees], truncated: false })),
    record:
      record ??
      vi.fn(async (root: SessionRootJson) => {
        rows.push(root);
        return root;
      }),
    create: vi.fn(async (workspaceId: string, body: { name?: string }) => {
      const made = { ...worktree(NEW_ID, body.name ?? ""), workspace_id: workspaceId };
      trees.push(made);
      return made;
    }) as RootsApi["create"],
    remove: vi.fn(),
    archives: vi.fn(async () => ({ enabled: false, archives: [] })),
    cleanup: vi.fn(async () => {
      throw new RootsApiError("unavailable");
    }),
    restore: vi.fn(async () => {
      throw new RootsApiError("unavailable");
    }),
  };
  return api;
}

function mount(api: RootsApi, sessions: SessionRow[] = []) {
  const fake = fakeViki();
  connections.push(fake);
  const folders = [
    workspaceFixture({
      workspace_id: CODE_ID,
      kind: "code",
      name: "app code",
      root_physical_id: "12:34",
    }),
    workspaceFixture({ workspace_id: OTHER_ID, kind: "code", name: "other code" }),
    workspaceFixture({ workspace_id: THIRD_ID, kind: "code", name: "third code" }),
  ];
  const pending = () => new Promise<never>(() => {});
  const view = render(
    <App
      viki={fake.viki}
      rest={fakeRest({ sessions })}
      durable={fakeDurable()}
      shell={fakeShellApi({
        settings: settingsFixture({ "onboarding.completed": true }),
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
  return { ...fake, ...view };
}

const settled = () =>
  act(async () => {
    for (let index = 0; index < 12; index++) await Promise.resolve();
  });
const inProjects = () => screen.queryByRole("heading", { name: "Projects", level: 1 }) !== null;

async function click(element: Element): Promise<void> {
  await act(async () => {
    fireEvent.click(element);
  });
  await settled();
}

/** The Start chat buttons on "app code"'s page, one per worktree without a chat. */
async function pageStarts(): Promise<HTMLElement[]> {
  await openProjects();
  const tree = screen.getByRole("navigation", { name: "Projects" });
  await click(within(tree).getByRole("button", { name: "app code" }));
  return within(screen.getByRole("tabpanel")).getAllByRole("button", { name: "Start chat" });
}

/** New worktree from the Projects tree, with the name given; the chat it opens starts from the
 * app, only while the user is still on this view. */
async function createWorktree(name: string): Promise<void> {
  await openProjects();
  await click(screen.getAllByRole("button", { name: "New worktree" })[0] as Element);
  const dialog = screen.getByRole("dialog", { name: "New worktree" });
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: name } });
  await click(within(dialog).getByRole("button", { name: "Create worktree" }));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("a worktree start records its root before opening, with the exact legacy body", async () => {
  const waiting = deferred<SessionRootJson>();
  const record = vi.fn<RootsApi["record"]>(() => waiting.promise);
  const api = rootsApi([], record);
  const fake = mount(api);
  const open = vi.spyOn(fake.viki.actions, "newSession");
  await settled();
  const [first] = await pageStarts();
  await click(first as Element);
  expect(record).toHaveBeenCalledExactlyOnceWith({
    session_id: expect.any(String),
    workspace_id: CODE_ID,
    worktree_id: WORKTREE_ID,
  });
  expect(open).not.toHaveBeenCalled();
  expect(fake.socket.sent.filter((message) => message.type === "session.open")).toEqual([]);
  expect(inProjects()).toBe(true);

  const sent = record.mock.calls[0]?.[0] as SessionRootJson;
  await act(async () => {
    waiting.resolve(sent);
  });
  await settled();
  expect(open).toHaveBeenCalledExactlyOnceWith(sent.session_id);
  expect(fake.socket.sent.filter((message) => message.type === "session.open")).toHaveLength(1);
  expect(inProjects()).toBe(false);
  expect(screen.queryByText(PERMISSIONS)).toBeNull();
});

test("a restored three-folder chat keeps its folders on the row and the header, record untouched", async () => {
  const id = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const api = rootsApi([
    {
      session_id: id,
      workspace_id: CODE_ID,
      worktree_id: null,
      additional_workspace_ids: [OTHER_ID, THIRD_ID],
    },
  ]);
  const restored = mount(api, [sessionRow({ session_id: id, title: "Restored conversation" })]);
  await settled();
  expect(document.querySelector(`.sess[data-session-id="${id}"] .root-label`)?.textContent).toBe(
    "app code · other code · third code",
  );
  await act(async () => {
    fireEvent.click(document.querySelector(`.sess[data-session-id="${id}"]`) as HTMLElement);
  });
  expect(
    document.querySelector(".conversation-title")?.parentElement?.querySelector(".root-label")
      ?.textContent,
  ).toBe("app code · other code · third code");
  expect(screen.getByText(PERMISSIONS)).toBeTruthy();
  expect(restored.socket.sent.filter((message) => message.type === "session.open")).toHaveLength(1);
  expect(api.record).not.toHaveBeenCalled();
});

test("a start refusal keeps Projects open and clears the starter guard for another attempt", async () => {
  const record = vi
    .fn<RootsApi["record"]>()
    .mockRejectedValueOnce(new RootsApiError("trust_required"))
    .mockRejectedValueOnce(new Error("offline"));
  const fake = mount(rootsApi([], record));
  const open = vi.spyOn(fake.viki.actions, "newSession");
  await settled();
  const [first] = await pageStarts();
  await click(first as Element);
  expect(screen.getByText("Trust this project first.")).toBeTruthy();
  await click(first as Element);
  expect(screen.getByText("That did not work. Try again.")).toBeTruthy();
  expect(record).toHaveBeenCalledTimes(2);
  expect(inProjects()).toBe(true);
  expect(open).not.toHaveBeenCalled();
  expect(fake.socket.sent.filter((message) => message.type === "session.open")).toEqual([]);
});

test("two starts share one synchronous guard until the first start settles", async () => {
  const waiting = deferred<SessionRootJson>();
  const record = vi
    .fn<RootsApi["record"]>()
    .mockImplementationOnce(() => waiting.promise)
    .mockImplementation(async (root) => root);
  const fake = mount(rootsApi([], record));
  const open = vi.spyOn(fake.viki.actions, "newSession");
  await settled();
  const [first, second] = await pageStarts();
  await act(async () => {
    fireEvent.click(first as Element);
    fireEvent.click(second as Element);
  });
  await settled();
  expect(screen.getByText("That did not work. Try again.")).toBeTruthy();
  expect(record).toHaveBeenCalledTimes(1);
  const sent = record.mock.calls[0]?.[0] as SessionRootJson;
  await act(async () => {
    waiting.resolve(sent);
  });
  await settled();
  expect(open).toHaveBeenCalledExactlyOnceWith(sent.session_id);
  const [again] = await pageStarts();
  await click(again as Element);
  expect(record.mock.calls[1]?.[0]).toEqual({
    session_id: expect.any(String),
    workspace_id: CODE_ID,
    worktree_id: expect.any(String),
  });
  expect(open).toHaveBeenCalledTimes(2);
});

test.each([false, true])(
  "a pending New worktree start does not open after leaving Projects (return=%s)",
  async (returnToProjects) => {
    const waiting = deferred<SessionRootJson>();
    const record = vi.fn<RootsApi["record"]>(() => waiting.promise);
    const fake = mount(rootsApi([], record));
    const open = vi.spyOn(fake.viki.actions, "newSession");
    await settled();
    await createWorktree("add-search");
    expect(record).toHaveBeenCalledTimes(1);
    await click(screen.getByRole("button", { name: "Back" }));
    expect(inProjects()).toBe(false);
    if (returnToProjects) await openProjects();
    await act(async () => {
      waiting.resolve(record.mock.calls[0]?.[0] as SessionRootJson);
    });
    await settled();
    expect(inProjects()).toBe(returnToProjects);
    if (!returnToProjects) expect(screen.getByLabelText("Message")).toBeTruthy();
    expect(open).not.toHaveBeenCalled();
    expect(fake.socket.sent.filter((message) => message.type === "session.open")).toEqual([]);
  },
);

test("an unmounted App does not open a pending New worktree conversation", async () => {
  const waiting = deferred<SessionRootJson>();
  const record = vi.fn<RootsApi["record"]>(() => waiting.promise);
  const fake = mount(rootsApi([], record));
  const open = vi.spyOn(fake.viki.actions, "newSession");
  await settled();
  await createWorktree("add-search");
  expect(record).toHaveBeenCalledTimes(1);
  fake.unmount();
  await act(async () => {
    waiting.resolve(record.mock.calls[0]?.[0] as SessionRootJson);
  });
  expect(open).not.toHaveBeenCalled();
  expect(fake.socket.sent.filter((message) => message.type === "session.open")).toEqual([]);
});

test("restored source and fork rows use their durable folder snapshots on rows, tabs and headers", async () => {
  const api = rootsApi(
    [SOURCE_ID, FORK_ID].map((session_id) => ({
      session_id,
      workspace_id: CODE_ID,
      worktree_id: null,
      additional_workspace_ids: [OTHER_ID],
    })),
  );
  mount(api, [
    sessionRow({ session_id: SOURCE_ID, title: "Source conversation" }),
    sessionRow({ session_id: FORK_ID, title: "Fork conversation" }),
  ]);
  await settled();
  for (const id of [SOURCE_ID, FORK_ID]) {
    const row = document.querySelector(`.sess[data-session-id="${id}"]`) as HTMLElement;
    expect(row.querySelector(".root-label")?.textContent).toBe("app code · other code");
    await act(async () => fireEvent.click(row));
    expect(
      document.querySelector(".conversation-title")?.parentElement?.querySelector(".root-label")
        ?.textContent,
    ).toBe("app code · other code");
    expect(screen.getByText(PERMISSIONS)).toBeTruthy();
  }
  expect(
    [...document.querySelectorAll(".session-tab .root-label")].map((label) => label.textContent),
  ).toEqual(["app code · other code", "app code · other code"]);
  expect(api.record).not.toHaveBeenCalled();
});

test("declining the unsaved-work prompt leaves a prepared root unused", async () => {
  const api = rootsApi();
  const fake = mount(api);
  const open = vi.spyOn(fake.viki.actions, "newSession");
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  await settled();
  const [first] = await pageStarts();
  act(() => setUnsavedWork("profile", true));
  try {
    await click(first as Element);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(api.record).toHaveBeenCalledTimes(1);
    expect(inProjects()).toBe(true);
    expect(open).not.toHaveBeenCalled();
    expect(fake.socket.sent.filter((message) => message.type === "session.open")).toEqual([]);
  } finally {
    act(() => setUnsavedWork("profile", false));
  }
});
