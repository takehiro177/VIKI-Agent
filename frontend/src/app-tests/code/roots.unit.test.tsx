/**
 * Session roots as App wires them: starting a chat in a worktree from a project's page in
 * Projects, and the folder labels on the rail row, the tab and the header. The roots module, the
 * API client and the Projects pages have their own suites.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow, snapshotData } from "../../accept/m3b/fakes";
import type { CodeApi } from "../../clients/code/codeApi";
import type { OutsideApi } from "../../clients/code/outsideApi";
import {
  type RootsApi,
  RootsApiError,
  type SessionRootJson,
  type WorktreeJson,
} from "../../clients/code/rootsApi";
import type { SessionMetadataApi } from "../../clients/conversations/sessionMetadataApi";
import { refreshRoots, resetRoots } from "../../state/sessionRoots";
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
const WORKTREE_ID = "77777777-7777-4777-8777-777777777777";
const OTHER_SESSION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TREE_SESSION = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const AT = "2026-10-03T00:00:00Z";

beforeEach(() => {
  window.sessionStorage.clear();
  resetRoots();
});

afterEach(() => {
  cleanup();
  delete (window.navigator as { platform?: string }).platform;
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  resetRoots();
});

function codeApi(): CodeApi {
  const pending = () => new Promise<never>(() => {});
  return {
    tree: pending,
    file: pending,
    search: pending,
    changes: pending,
    diff: pending,
    save: pending,
  };
}

function organization(): SessionMetadataApi {
  return {
    list: async () => [],
    patch: async () => {
      throw new Error("unused");
    },
    remove: async () => true,
  };
}

const worktree: WorktreeJson = {
  worktree_id: WORKTREE_ID,
  workspace_id: CODE_ID,
  branch: "viki/a",
  base_oid: "a".repeat(40),
  path: "area/a",
  state: "ready",
  created_at: AT,
  updated_at: AT,
};

/** Nine more ready worktrees of the same folder, each a row with no chat yet to start one in. */
const spares: WorktreeJson[] = Array.from({ length: 9 }, (_, i) => ({
  ...worktree,
  worktree_id: `1111111${i}-1111-4111-8111-111111111111`,
  branch: `viki/spare-${i}`,
  path: `area/spare-${i}`,
}));

/** A roots client that lists what `record` was given, as the server does. */
function rootsApi(
  seed: SessionRootJson[] = [],
  record?: RootsApi["record"],
  many = false,
): RootsApi & { rows: SessionRootJson[] } {
  const rows = [...seed];
  return {
    rows,
    roots: async () => ({ roots: [...rows], truncated: false }),
    worktrees: async () => ({ worktrees: [worktree, ...(many ? spares : [])], truncated: false }),
    record:
      record ??
      (vi.fn(async (root: SessionRootJson) => {
        rows.push(root);
        return root;
      }) as RootsApi["record"]),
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
  };
}

function shellApi() {
  const stored = settingsFixture({ "onboarding.completed": true });
  const code = workspaceFixture({ workspace_id: CODE_ID, kind: "code", name: "app code" });
  const other = workspaceFixture({
    workspace_id: OTHER_ID,
    kind: "code",
    name: "other code",
    root_physical_id: "12:34",
  });
  return fakeShellApi({
    capabilities: capabilitiesFixture({
      workspace: {
        shared_scratch: false,
        chat_only: false,
        active: {
          id: CODE_ID,
          kind: "code",
          name: "app code",
          policy: code.policy,
          layout: "unknown",
          source: "created",
          aliased: false,
          root_available: true,
        },
      },
    }),
    settings: stored,
    workspaces: { ...listingFixture([code, other]), active_id: CODE_ID, chat_only: false },
  });
}

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

function mount(
  roots: RootsApi | undefined,
  options: { listed?: boolean; outside?: OutsideApi } = {},
) {
  const fake = fakeViki();
  const rest = fakeRest(
    options.listed
      ? {
          sessions: [
            sessionRow({ session_id: OTHER_SESSION, title: "Other session" }),
            sessionRow({ session_id: TREE_SESSION, title: "Tree session" }),
          ],
        }
      : {},
  );
  render(
    <App
      viki={fake.viki}
      rest={rest}
      durable={fakeDurable()}
      shell={shellApi()}
      organization={organization()}
      codeApi={codeApi()}
      {...(roots ? { rootsApi: roots } : {})}
      {...(options.outside ? { outsideApi: options.outside } : {})}
    />,
  );
  act(() => fake.socket.open());
  return fake;
}

async function click(element: Element): Promise<void> {
  await act(async () => {
    fireEvent.click(element);
  });
  await settled();
}

/** Opens the project page of "app code" and presses the worktree's Start chat there. Answers
 * once the press has been handled; the page's own refusal line is read from the screen. */
async function startFromPage(): Promise<void> {
  await openProjects();
  const tree = screen.getByRole("navigation", { name: "Projects" });
  await click(within(tree).getByRole("button", { name: "app code" }));
  const [first] = within(screen.getByRole("tabpanel")).getAllByRole("button", {
    name: "Start chat",
  });
  await click(first as Element);
}

/** What a reload leaves: the vault names these sessions live, the App reopens each and every one
 * reports itself, so the live count is `ids.length` with no chat started in this window. */
function seedLive(fake: ReturnType<typeof mount>, ids: string[]): void {
  act(() =>
    fake.socket.receive({
      v: 2,
      generation: GENERATION,
      request_id: "",
      type: "vault.sessions",
      session_id: "",
      seq: 1,
      data: { others: [], live: ids },
    }),
  );
  for (const id of ids) {
    act(() =>
      fake.socket.receive({
        v: 2,
        generation: GENERATION,
        request_id: "",
        type: "session.started",
        session_id: id,
        seq: 2,
        data: {
          model: "sonnet",
          mode: "auto",
          effort: "low",
          commands: [],
          agents: [],
          models: [],
          cli_version: "2.1.259",
          resumed: true,
        },
      }),
    );
  }
}

const inProjects = () => screen.queryByRole("heading", { name: "Projects", level: 1 }) !== null;

test("the outside client App is given reaches the project page's roots", async () => {
  const outside: OutsideApi = {
    list: vi.fn(async () => ({ rows: [], claudeCount: 0, base: ["main"] })),
    remove: vi.fn(),
    adopt: vi.fn(),
    move: vi.fn(),
  };
  mount(rootsApi(), { outside });
  await settled();
  await openProjects();
  const tree = screen.getByRole("navigation", { name: "Projects" });
  await click(within(tree).getByRole("button", { name: "app code" }));
  expect(outside.list).toHaveBeenCalled();
});

test("without an outside client the project page reads no outside list", async () => {
  mount(rootsApi());
  await settled();
  await openProjects();
  const tree = screen.getByRole("navigation", { name: "Projects" });
  await click(within(tree).getByRole("button", { name: "app code" }));
  expect(screen.getByRole("tabpanel")).toBeTruthy();
});

test("starting in a worktree records the root before opening the session", async () => {
  let settle: (root: SessionRootJson) => void = () => {};
  const api = rootsApi(
    [],
    vi.fn(
      () =>
        new Promise<SessionRootJson>((resolve) => {
          settle = resolve;
        }),
    ),
  );
  Object.defineProperty(window.navigator, "platform", { value: "Win32", configurable: true });
  const fake = mount(api);
  const newSession = vi.spyOn(fake.viki.actions, "newSession");
  await settled();
  await startFromPage();

  const record = vi.mocked(api.record);
  expect(record).toHaveBeenCalledTimes(1);
  const sent = record.mock.calls[0]?.[0];
  expect(Object.keys(sent ?? {}).sort()).toEqual(["session_id", "workspace_id", "worktree_id"]);
  expect(sent).toMatchObject({ workspace_id: CODE_ID, worktree_id: WORKTREE_ID });
  // Nothing opens until the server has recorded the root.
  expect(newSession).not.toHaveBeenCalled();
  expect(inProjects()).toBe(true);

  const id = sent?.session_id ?? "";
  await act(async () => {
    settle({ session_id: id, workspace_id: CODE_ID, worktree_id: WORKTREE_ID });
    await Promise.resolve();
  });
  await settled();
  expect(newSession).toHaveBeenCalledTimes(1);
  expect(newSession).toHaveBeenCalledWith(id);
  expect(inProjects()).toBe(false);
  expect(screen.getByLabelText("Message")).toBeTruthy();
  const tab = document.querySelector('.session-tab-select[aria-selected="true"]');
  expect(tab?.id).toBe(`session-tab-${id}`);
  expect(document.querySelector(".conversation-title")?.parentElement?.textContent).toContain(
    "app code › viki/a",
  );
});

test("a refusal says its words, keeps Projects and opens no session", async () => {
  const refuse = vi.fn(async () => {
    throw new RootsApiError("trust_required");
  });
  const api = rootsApi([], refuse);
  const fake = mount(api);
  const newSession = vi.spyOn(fake.viki.actions, "newSession");
  await settled();
  await startFromPage();

  expect(screen.getByText("Trust this project first.")).toBeTruthy();
  expect(inProjects()).toBe(true);
  expect(newSession).not.toHaveBeenCalled();
  expect(fake.socket.sent.filter((message) => message.type === "session.open")).toEqual([]);

  refuse.mockRejectedValueOnce(new Error("network") as never);
  await click(within(screen.getByRole("tabpanel")).getByRole("button", { name: "Start chat" }));
  expect(screen.getByText("That did not work. Try again.")).toBeTruthy();
  expect(inProjects()).toBe(true);
  expect(newSession).not.toHaveBeenCalled();
});

test("at three live sessions a start answers too_many_sessions and records nothing", async () => {
  const api = rootsApi([], undefined, true);
  const fake = mount(api);
  await settled();
  seedLive(fake, ["s-1", "s-2", "s-3"]);
  await settled();

  await startFromPage();
  expect(api.record).not.toHaveBeenCalled();
  expect(inProjects()).toBe(true);
  expect(screen.getByText(/The most sessions allowed at once are running/)).toBeTruthy();
});

test("a start uses the advertised eight-session limit before recording a root", async () => {
  const api = rootsApi([], undefined, true);
  const fake = mount(api);
  const newSession = vi.spyOn(fake.viki.actions, "newSession");
  const synchronize = fake.socket.synchronize.bind(fake.socket);
  vi.spyOn(fake.socket, "synchronize").mockImplementation(
    (id, generation, seq, data = snapshotData()) => {
      data.state.max_live_sessions = 8;
      synchronize(id, generation, seq, data);
    },
  );
  await settled();
  seedLive(
    fake,
    Array.from({ length: 7 }, (_, i) => `s-${i + 1}`),
  );
  await settled();
  // Seven live is above the default limit of three: this start still succeeds, making eight.
  await startFromPage();
  expect(api.record).toHaveBeenCalledTimes(1);
  expect(newSession).toHaveBeenCalledTimes(1);
  expect(inProjects()).toBe(false);
  await startFromPage();
  expect(api.record).toHaveBeenCalledTimes(1);
  expect(newSession).toHaveBeenCalledTimes(1);
  expect(inProjects()).toBe(true);
});

test("a folder or worktree label reaches the rail row, the tab and the header", async () => {
  const api = rootsApi([
    { session_id: OTHER_SESSION, workspace_id: OTHER_ID, worktree_id: null },
    { session_id: TREE_SESSION, workspace_id: CODE_ID, worktree_id: WORKTREE_ID },
  ]);
  mount(api, { listed: true });
  await settled();

  const row = (id: string) => document.querySelector(`.sess[data-session-id="${id}"]`);
  expect(row(OTHER_SESSION)?.querySelector(".root-label")?.textContent).toBe("other code");
  expect(row(TREE_SESSION)?.querySelector(".root-label")?.textContent).toBe("app code › viki/a");

  await act(async () => {
    fireEvent.click(row(OTHER_SESSION) as Element);
  });
  await act(async () => {
    fireEvent.click(row(TREE_SESSION) as Element);
  });
  const tabs = [...document.querySelectorAll(".session-tab")].map(
    (tab) => tab.querySelector(".root-label")?.textContent,
  );
  expect(tabs).toEqual(["other code", "app code › viki/a"]);
  const header = document.querySelector(".conversation-title")?.parentElement;
  expect(header?.querySelector(".root-label")?.textContent).toBe("app code › viki/a");
});

test("a failing roots read leaves the app as it was", async () => {
  const api = rootsApi();
  api.roots = async () => {
    throw new RootsApiError("unavailable");
  };
  mount(api, { listed: true });
  await settled();
  expect(document.querySelector(".root-label")).toBeNull();
  expect(document.querySelector('[role="alert"]')).toBeNull();
});

test("without a roots client App renders as before: no labels and no Projects destination", async () => {
  // A root held in the store would label both rows if App passed the labels on.
  const api = rootsApi([{ session_id: OTHER_SESSION, workspace_id: OTHER_ID, worktree_id: null }]);
  await refreshRoots(api);
  mount(undefined, { listed: true });
  await settled();
  expect(document.querySelectorAll(".sess").length).toBe(2);
  expect(document.querySelector(".root-label")).toBeNull();
  expect(
    within(screen.getByRole("navigation", { name: "Destinations" })).queryByRole("button", {
      name: "Projects",
    }),
  ).toBeNull();
});
