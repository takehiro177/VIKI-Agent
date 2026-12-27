/**
 * Projects as App wires it: the Projects icon right after Kanban opens the view (AC-1), the right
 * sidebar's Work tab names the chat's worktree or main checkout while Files holds the folder
 * (AC-7), a Kanban card a worktree names carries its chip and the chat's Live now caption says the
 * same (AC-8), and New worktree opens a chat in the new tree with the first message unsent.
 * B1b: Settings › Vault behind Switch vault, the project page's Settings tab and its trust
 * landing, Add project…, Also in, the chat header's place chip, New chat in this worktree and
 * Open in VS Code on a worktree page.
 * B3: a tree row's pull request button opens the worktree page, where Merge, Publish draft PR and
 * Send failures to chat run through the clients main.tsx passes.
 */
// @ts-expect-error no @types/node in this browser-focused tsconfig; Node itself is present
// under Vitest, which runs tests through Node, not a bundled browser.
import { readFileSync } from "node:fs";
// @ts-expect-error see above
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import {
  emptyRails,
  type FakeSocket,
  fakeRest,
  fakeViki,
  GENERATION,
  sessionRow,
} from "../../accept/m3b/fakes";
import type { PolicyInspection, WorkspaceJson } from "../../clients/app/shellApi";
import type { CodeApi } from "../../clients/code/codeApi";
import type { IssuesApi } from "../../clients/code/issuesApi";
import type { PullJson } from "../../clients/code/pullsApi";
import type { ReviewApi } from "../../clients/code/reviewApi";
import {
  type RemovalJson,
  type RootsApi,
  RootsApiError,
  type SessionRootJson,
  type WorktreeJson,
} from "../../clients/code/rootsApi";
import {
  type FetchJson,
  type HealthJson,
  type HealthWorktreeJson,
  type SyncApi,
  SyncApiError,
} from "../../clients/code/syncApi";
import type { SessionMetadataApi } from "../../clients/conversations/sessionMetadataApi";
import type { BotRow, BotsApi } from "../../clients/messaging/botsApi";
import { blankProfileDocument, type ProfileApi } from "../../clients/profiles/profileApi";
import {
  type ProfileLaunchApi,
  ProfileLaunchApiError,
} from "../../clients/profiles/profileLaunchApi";
import { formatBytes } from "../../components/Data/formatBytes";
import { t } from "../../i18n/t";
import type { Envelope, EventMap, ModelOption } from "../../protocol";
import { resetRoots } from "../../state/sessionRoots";
import type { VaultApi } from "../../state/vaultApi";
import { fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  FAKE_WORKSPACE_ID,
  fakeShellApi,
  inspectionFixture,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";
import { fakePrActionsApi, fakePullsApi, fakeStorageApi, pullJson } from "./testProjects";

const CODE_ID = "55555555-5555-4555-8555-555555555555";
const WORKTREE_ID = "77777777-7777-4777-8777-777777777777";
const NEW_ID = "88888888-8888-4888-8888-888888888888";
const TREE_SESSION = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const MAIN_SESSION = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const VAULT_SESSION = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const OTHER_ID = "66666666-6666-4666-8666-666666666666";
const BOT = "00000000-0000-4000-8000-000000000001";
const PROFILE = "00000000-0000-4000-8000-000000000002";
const BOT_SESSION = "00000000-0000-4000-8000-000000000003";
const AT = "2026-12-04T00:00:00Z";
const CARD = "kanban/fix-login.md";
const MODELS: ModelOption[] = [{ value: "sonnet", label: "Sonnet", description: "" }];

beforeEach(() => {
  window.sessionStorage.clear();
  resetRoots();
});

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  resetRoots();
});

const pending = () => new Promise<never>(() => {});

const codeApi: CodeApi = {
  tree: pending,
  file: pending,
  search: pending,
  changes: pending,
  diff: pending,
  save: pending,
};
const reviewApi: ReviewApi = {
  review: pending,
  view: pending,
  commit: pending,
  integrate: pending,
  push: pending,
  check: pending,
};
const issuesApi: IssuesApi = { list: pending, view: pending };

const worktree: WorktreeJson = {
  worktree_id: WORKTREE_ID,
  workspace_id: CODE_ID,
  branch: "viki/fix-login",
  base_oid: "a".repeat(40),
  path: "C:/home/me/work/app/fix-login",
  state: "ready",
  created_at: AT,
  updated_at: AT,
  origin: "ui",
  name: "fix-login",
  purpose: "Login fails on Safari",
  pinned: false,
  card: { vault_id: FAKE_WORKSPACE_ID, ref: CARD },
};

/** A roots client that lists what `record` was given, as the server does. */
function rootsApi(
  seed: SessionRootJson[] = [],
  tree: WorktreeJson = worktree,
  overrides: Partial<RootsApi> = {},
): RootsApi & { rows: SessionRootJson[] } {
  const rows = [...seed];
  const trees = [tree];
  return {
    rows,
    roots: async () => ({ roots: [...rows], truncated: false }),
    worktrees: async () => ({ worktrees: [...trees], truncated: false }),
    record: vi.fn(async (root: SessionRootJson) => {
      rows.push(root);
      return root;
    }) as RootsApi["record"],
    create: vi.fn(async (workspaceId: string, body: { name?: string }) => {
      const made: WorktreeJson = {
        ...worktree,
        worktree_id: NEW_ID,
        workspace_id: workspaceId,
        name: body.name ?? "",
        branch: `viki/${body.name ?? ""}`,
        purpose: "",
        card: null,
      };
      trees.push(made);
      return made;
    }) as RootsApi["create"],
    done: vi.fn(),
    remove: vi.fn(),
    archives: vi.fn(async () => ({ enabled: false, archives: [] })),
    cleanup: vi.fn(async () => {
      throw new RootsApiError("unavailable");
    }),
    restore: vi.fn(async () => {
      throw new RootsApiError("unavailable");
    }),
    ...overrides,
  };
}

const document_ = blankProfileDocument();
document_.identity.name = "Planner";
const bot: BotRow = {
  bot_id: BOT,
  profile_id: PROFILE,
  workspace_id: FAKE_WORKSPACE_ID,
  chat_session_id: BOT_SESSION,
  state_revision: 1,
  created_at: AT,
  updated_at: AT,
  profile: { revision: 1, archived: false, identity: document_.identity },
  workspace: { name: "My notes", policy: "ordinary", active: true },
  chat: { profile_revision: 1, started: false, archived: false },
  routine_ids: [],
  delivery: { enabled: false, available: false, reason: "not_connected" },
  latest_delivery: null,
};

function botsApi(): BotsApi {
  return {
    groups: vi.fn(),
    removeGroup: vi.fn().mockResolvedValue(undefined),
    threads: vi.fn().mockResolvedValue({ bot_id: BOT, threads: [], has_more: false }),
    list: vi.fn().mockResolvedValue({
      bots: [bot],
      scheduler: { state: "running", attended: true, paused: false },
    }),
    get: vi.fn(),
    create: vi.fn(),
    chat: vi.fn(),
    newChat: vi.fn(),
    setDelivery: vi.fn(),
    remove: vi.fn(),
    reset: vi.fn(),
  } satisfies BotsApi;
}

const profileApi: ProfileApi = {
  list: async () => [],
  get: pending,
  create: pending,
  revise: pending,
  archive: pending,
  duplicate: pending,
  compare: pending,
};
const profileLaunchApi: ProfileLaunchApi = {
  capabilities: vi.fn(),
  models: vi.fn(),
  prepare: vi.fn(),
  inspect: async () => {
    throw new ProfileLaunchApiError(404, "not_found");
  },
};

function vaultApi(): VaultApi {
  return {
    entries: vi.fn().mockResolvedValue({
      entries: [{ ref: CARD, title: "fix-login" }],
      partial: false,
      partial_reasons: [],
      omitted: 0,
    }),
    metadata: vi.fn().mockImplementation(async (_id: string, refs: string[]) => ({
      items: refs.map((ref) => ({
        ref,
        state: "ready",
        reason: null,
        read_bytes: 1,
        display_metadata: {
          state: "ready",
          frontmatter_state: "ready",
          heading_state: "absent",
          display_title: "Fix the login",
          title_source: "title",
          tags: [],
          type: "card",
          status: "todo",
        },
      })),
      partial: false,
      partial_reasons: [],
      read_bytes: refs.length,
      omitted: 0,
    })),
    note: vi.fn(pending),
    backlinks: vi.fn(pending),
    history: vi.fn(pending),
    bookmarks: vi.fn().mockResolvedValue({ bookmarks: [] }),
    recovery: async () => [],
  } as unknown as VaultApi;
}

interface ShellSetup {
  /** Changes to the "app" project's row. */
  code?: Partial<WorkspaceJson>;
  /** More rows after the vault and "app". */
  extra?: WorkspaceJson[];
  settings?: Record<string, unknown>;
  /** Effective values of keys the settings fixture does not list. */
  effective?: Record<string, unknown>;
  readOnly?: boolean;
  inspection?: Partial<PolicyInspection>;
  /** The vault's own surfaces (the Work tab's tiles) instead of the shared scratch's. */
  vaultSurfaces?: boolean;
}

function shellApi({
  code: codeOver = {},
  extra = [],
  settings = {},
  effective = {},
  readOnly = false,
  inspection,
  vaultSurfaces = false,
}: ShellSetup = {}) {
  const vault = workspaceFixture();
  const code = workspaceFixture({
    workspace_id: CODE_ID,
    kind: "code",
    name: "app",
    root: "C:/code/app",
    root_physical_id: "12:34",
    ...codeOver,
  });
  const fixture = settingsFixture({ "onboarding.completed": true, ...settings });
  return fakeShellApi({
    ...(inspection ? { inspection: inspectionFixture(inspection) } : {}),
    settings: {
      ...fixture,
      effective: { ...fixture.effective, ...effective },
      read_only: readOnly,
    },
    capabilities: capabilitiesFixture({
      workspace: {
        active: {
          id: FAKE_WORKSPACE_ID,
          name: vault.name,
          kind: "vault",
          policy: "ordinary",
          source: "created",
          layout: "unknown",
          aliased: false,
          root_available: true,
        },
        chat_only: false,
        selected_id: FAKE_WORKSPACE_ID,
        ...(vaultSurfaces ? { shared_scratch: false } : {}),
      },
    }),
    workspaces: {
      ...listingFixture([vault, code, ...extra]),
      active_id: FAKE_WORKSPACE_ID,
      selected_id: FAKE_WORKSPACE_ID,
      selected_by: "registration",
      chat_only: false,
    },
  });
}

const SEEDED: SessionRootJson[] = [
  { session_id: TREE_SESSION, workspace_id: CODE_ID, worktree_id: WORKTREE_ID },
  { session_id: MAIN_SESSION, workspace_id: CODE_ID, worktree_id: null },
];

function mount(
  over: Partial<AppProps> = {},
  rootsSetup: { tree?: WorktreeJson; overrides?: Partial<RootsApi> } = {},
  shellSetup: ShellSetup = {},
) {
  const { viki, socket } = fakeViki();
  const roots = rootsApi(SEEDED, rootsSetup.tree, rootsSetup.overrides);
  const shell = shellApi(shellSetup);
  const rest = fakeRest({
    sessions: [
      sessionRow({ session_id: TREE_SESSION, title: "Tree chat" }),
      sessionRow({ session_id: MAIN_SESSION, title: "Main chat" }),
      sessionRow({ session_id: VAULT_SESSION, title: "Vault chat" }),
    ],
  });
  render(
    <App
      viki={viki}
      rest={rest}
      durable={fakeDurable()}
      shell={shell}
      codeApi={codeApi}
      rootsApi={roots}
      reviewApi={reviewApi}
      issuesApi={issuesApi}
      botsApi={botsApi()}
      profileApi={profileApi}
      profileLaunchApi={profileLaunchApi}
      vaultApi={vaultApi()}
      {...over}
    />,
  );
  act(() => socket.open());
  return { viki, socket, roots, shell };
}

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
}

const rail = () => within(screen.getByRole("navigation", { name: "Navigation and sessions" }));
const icons = () => within(screen.getByRole("navigation", { name: "Destinations" }));

async function click(element: Element) {
  await act(async () => {
    fireEvent.click(element);
  });
  await settled();
}

async function openChat(id: string) {
  await click(document.querySelector(`.sess[data-session-id="${id}"]`) as Element);
}

/** The right sidebar's tab `name`, opening the sidebar first when it is a drawer. */
async function railTab(name: string): Promise<HTMLElement> {
  if (!screen.queryByRole("tablist", { name: "Right sidebar" }))
    await click(screen.getByRole("button", { name: "VIKI panel" }));
  const tab = within(screen.getByRole("tablist", { name: "Right sidebar" })).getByRole("tab", {
    name,
  });
  await click(tab);
  const panel = document.getElementById(tab.getAttribute("aria-controls") ?? "");
  if (!panel) throw new Error(`no panel for ${name}`);
  return panel;
}

function frame<K extends keyof EventMap>(
  sessionId: string,
  seq: number,
  type: K,
  data: EventMap[K],
): Envelope {
  return {
    v: 2,
    generation: GENERATION,
    request_id: "",
    type,
    session_id: sessionId,
    seq,
    data,
  } as Envelope;
}

/** A live session with a running turn, as Live now's own suite drives one. */
function runLive(socket: FakeSocket, id: string): void {
  for (const seq of [1, 2])
    act(() =>
      socket.receive({
        v: 2,
        generation: GENERATION,
        request_id: "",
        type: "vault.sessions",
        session_id: "",
        seq,
        data: { others: [], live: [id] },
      }),
    );
  act(() =>
    socket.receive(
      frame(id, 1, "session.started", {
        model: "sonnet",
        mode: "auto",
        effort: "low",
        commands: [],
        agents: [],
        models: MODELS,
        cli_version: "2.1.259",
        resumed: true,
      }),
    ),
  );
  act(() => socket.receive(frame(id, 2, "user.message", { text: "go", command: "", at: AT })));
  act(() => socket.receive(frame(id, 3, "text.delta", { block_id: "b3", text: "On it" })));
}

test("AC-1: the icon row reads Chat, Kanban, Projects, Vault, and Projects opens the view", async () => {
  mount();
  await settled();
  const names = icons()
    .getAllByRole("button")
    .map((button) => button.getAttribute("aria-label"));
  expect(names.slice(0, 4)).toEqual(["Chat", "Kanban", "Projects", "Vault"]);
  expect(rail().queryByRole("button", { name: "Code" })).toBeNull();

  await click(icons().getByRole("button", { name: "Projects" }));
  expect(icons().getByRole("button", { name: "Projects" }).getAttribute("aria-current")).toBe(
    "page",
  );
  expect(screen.getByRole("heading", { name: "Projects", level: 1 })).toBeTruthy();
  const tree = screen.getByRole("navigation", { name: "Projects" });
  expect(within(tree).getByRole("button", { name: "app" })).toBeTruthy();
  expect(within(tree).getByRole("button", { name: "fix-login" })).toBeTruthy();
  // D-2: Projects shows no right sidebar, and nothing offers the old workbench.
  expect(screen.queryByRole("tablist", { name: "Right sidebar" })).toBeNull();
  expect(screen.queryByRole("button", { name: "VIKI panel" })).toBeNull();
  expect(screen.queryByText("Open workbench")).toBeNull();
});

test("AC-7: a worktree chat's Work tab shows its name, stage, main button and branch", async () => {
  mount();
  await settled();
  await openChat(TREE_SESSION);
  const work = await railTab("Work");
  const slot = within(work).getByRole("region", { name: "fix-login" });
  expect(within(slot).getByText("Idle")).toBeTruthy();
  expect(within(slot).getByText("viki/fix-login from aaaaaaaaaaaa")).toBeTruthy();
  // Its one chat is this one, so the main button opens it.
  expect(within(slot).getByRole("button", { name: "Open chat" })).toBeTruthy();
  // The card is about the worktree; the branch tree below it has its own main-checkout line.
  expect(slot.textContent).not.toContain("main checkout");

  await click(within(slot).getByRole("button", { name: "fix-login" }));
  expect(screen.getByRole("region", { name: "fix-login" }).querySelector("h2")?.textContent).toBe(
    "fix-login",
  );
});

test("AC-7: a main-checkout chat's Work tab names the project, and Files holds its folder", async () => {
  mount();
  await settled();
  await openChat(MAIN_SESSION);
  const work = await railTab("Work");
  expect(within(work).getByText("app · main checkout")).toBeTruthy();
  expect(within(work).queryByText("Open in Projects")).toBeNull();

  const files = await railTab("Files");
  expect(within(files).getByRole("button", { name: "Open in Projects" })).toBeTruthy();
  await click(within(files).getByRole("button", { name: "Open in Projects" }));
  expect(icons().getByRole("button", { name: "Projects" }).getAttribute("aria-current")).toBe(
    "page",
  );
  expect(screen.getByRole("region", { name: "app" }).querySelector("h2")?.textContent).toBe("app");
});

test("AC-8: a Kanban card a worktree names carries its chip, which opens the worktree page", async () => {
  mount();
  await settled();
  await click(icons().getByRole("button", { name: /^Kanban/ }));
  await settled();
  const chip = await screen.findByRole("button", { name: "fix-login · Idle" });
  expect(chip.closest("li")?.textContent).toContain(CARD);
  await click(chip);
  expect(icons().getByRole("button", { name: "Projects" }).getAttribute("aria-current")).toBe(
    "page",
  );
  expect(screen.getByRole("region", { name: "fix-login" }).querySelector("h2")?.textContent).toBe(
    "fix-login",
  );
});

test("a vault chat that made a worktree names it and its stage in its Live now caption", async () => {
  const { socket } = mount(
    {},
    { tree: { ...worktree, origin: "cli", owner_session: VAULT_SESSION } },
  );
  await settled();
  runLive(socket, VAULT_SESSION);
  await settled();
  const row = document.querySelector(`[data-live-key="session:${VAULT_SESSION}"]`);
  expect(row?.textContent).toContain("fix-login · Working");
});

test("AC-8: a chat in a worktree names it and its stage in its Live now caption", async () => {
  const { socket } = mount();
  await settled();
  runLive(socket, TREE_SESSION);
  await settled();
  const row = document.querySelector(`[data-live-key="session:${TREE_SESSION}"]`);
  expect(row?.textContent).toContain("fix-login · Working");
});

test("New worktree opens a chat in the new tree with the first message unsent", async () => {
  const { viki, roots } = mount();
  const newSession = vi.spyOn(viki.actions, "newSession");
  await settled();
  await click(icons().getByRole("button", { name: "Projects" }));
  await click(screen.getByRole("button", { name: "New worktree" }));
  const dialog = screen.getByRole("dialog", { name: "New worktree" });
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "add-search" } });
  fireEvent.change(within(dialog).getByLabelText("First message (not sent)"), {
    target: { value: "Add search to the header." },
  });
  await click(within(dialog).getByRole("button", { name: "Create worktree" }));
  await settled();

  expect(roots.create).toHaveBeenCalledWith(
    CODE_ID,
    expect.objectContaining({ name: "add-search" }),
  );
  await waitFor(() => expect(newSession).toHaveBeenCalledTimes(1));
  const id = newSession.mock.calls[0]?.[0] ?? "";
  expect(roots.record).toHaveBeenCalledWith(
    expect.objectContaining({ session_id: id, workspace_id: CODE_ID, worktree_id: NEW_ID }),
  );
  expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toBe(
    "Add search to the header.",
  );
});

async function openWorktreePage(): Promise<void> {
  await click(icons().getByRole("button", { name: "Projects" }));
  await click(
    within(screen.getByRole("navigation", { name: "Projects" })).getByRole("button", {
      name: "fix-login",
    }),
  );
}

/** A browser never focuses inside an `inert` subtree and jsdom does: the open menu's focus trap
 * and the confirm card then hand focus back and forth until the stack is gone. */
function focusSkipsInert(): void {
  const focus = HTMLElement.prototype.focus;
  vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (
    this: HTMLElement,
    ...args: Parameters<HTMLElement["focus"]>
  ) {
    if (!this.closest("[inert]")) focus.apply(this, args);
  });
}

async function pressRemove(): Promise<void> {
  focusSkipsInert();
  await click(screen.getByRole("button", { name: "More" }));
  await click(screen.getByRole("menuitem", { name: "Remove worktree…" }));
}

const BOT_COPY: WorktreeJson["bot_copy"] = {
  kind: "task",
  bot_name: "Planner",
  title: null,
  released: false,
};

test("Remove worktree… answered with worktree_in_use says that refusal in its own words", async () => {
  const remove = vi.fn(async () => {
    throw new RootsApiError("worktree_in_use");
  });
  mount({}, { overrides: { remove: remove as RootsApi["remove"] } });
  await settled();
  await openWorktreePage();
  await pressRemove();
  await click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }));

  expect(remove).toHaveBeenCalledTimes(1);
  const note = await screen.findByRole("alert");
  expect(note.textContent).toBe("A chat, check, preview or terminal is using it. Close it first.");
});

test("Remove worktree… for a Bot copy names the worktree and carries the Bot warning", async () => {
  mount({}, { tree: { ...worktree, bot_copy: BOT_COPY } });
  await settled();
  await openWorktreePage();
  await pressRemove();
  const body = screen.getByRole("alertdialog").textContent ?? "";
  expect(body).toContain("The branch viki/fix-login and its commits stay.");
  expect(body).toContain("cannot continue in the copy");
});

test("Remove worktree… for an ordinary worktree carries no Bot warning", async () => {
  mount();
  await settled();
  await openWorktreePage();
  await pressRemove();
  expect(screen.getByRole("alertdialog").textContent).not.toContain("cannot continue in the copy");
});

test("Retry from the project page's Worktrees tab opens the chat with the draft", async () => {
  const { viki, roots } = mount();
  const newSession = vi.spyOn(viki.actions, "newSession");
  vi.mocked(roots.create).mockRejectedValueOnce(new RootsApiError("low_disk"));
  await settled();
  await click(icons().getByRole("button", { name: "Projects" }));
  await click(screen.getByRole("button", { name: "New worktree" }));
  const dialog = screen.getByRole("dialog", { name: "New worktree" });
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "add-search" } });
  fireEvent.change(within(dialog).getByLabelText("First message (not sent)"), {
    target: { value: "Add search to the header." },
  });
  await click(within(dialog).getByRole("button", { name: "Create worktree" }));
  await settled();
  expect(newSession).not.toHaveBeenCalled();

  await click(
    within(screen.getByRole("navigation", { name: "Projects" })).getByRole("button", {
      name: "app",
    }),
  );
  await click(
    within(screen.getByRole("region", { name: "app" })).getByRole("button", { name: "Retry" }),
  );

  await waitFor(() => expect(newSession).toHaveBeenCalledTimes(1));
  expect(roots.create).toHaveBeenCalledTimes(2);
  expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toBe(
    "Add search to the header.",
  );
});

test("a made worktree whose chat cannot start says so and keeps the first message", async () => {
  const record = vi.fn(async () => {
    throw new RootsApiError("too_many_sessions");
  });
  mount({}, { overrides: { record: record as RootsApi["record"] } });
  await settled();
  await click(icons().getByRole("button", { name: "Projects" }));
  await click(screen.getByRole("button", { name: "New worktree" }));
  const dialog = screen.getByRole("dialog", { name: "New worktree" });
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "add-search" } });
  fireEvent.change(within(dialog).getByLabelText("First message (not sent)"), {
    target: { value: "Add search to the header." },
  });
  await click(within(dialog).getByRole("button", { name: "Create worktree" }));
  await settled();

  const note = (await screen.findByRole("alert")).textContent ?? "";
  expect(note).toContain("The worktree add-search was made, but its chat did not start.");
  expect(note).toContain("The most sessions allowed at once are running.");
  // Looking at a project, or leaving to end another chat, keeps the message; so does a reload's
  // question while it is there.
  const project = within(screen.getByRole("navigation", { name: "Projects" }));
  await click(project.getByRole("button", { name: "app" }));
  expect(screen.queryByRole("alert")).toBeNull();
  await click(icons().getByRole("button", { name: "Chat" }));
  await click(icons().getByRole("button", { name: "Projects" }));
  expect(screen.getByText(KEPT)).toBeTruthy();
  expect(reloadIsStopped()).toBe(true);
  await click(within(screen.getByText(KEPT)).getByRole("button", { name: "Dismiss" }));
  expect(reloadIsStopped()).toBe(false);
});

const KEPT = /Your first message: Add search to the header\./;

function reloadIsStopped(): boolean {
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  return leaving.defaultPrevented;
}

test.each(["create", "record"] as const)(
  "leaving Projects while %s runs keeps New worktree's first message there until dismissed",
  async (step) => {
    const made = { ...worktree, worktree_id: NEW_ID, name: "add-search", card: null };
    let finish = () => {};
    const held = <T,>(value: T) =>
      new Promise<T>((resolve) => {
        finish = () => resolve(value);
      });
    const { viki } = mount(
      {},
      {
        overrides: {
          create: async () => (step === "create" ? held(made) : made),
          record: async (root) => (step === "record" ? held(root) : root),
        },
      },
    );
    const newSession = vi.spyOn(viki.actions, "newSession");
    await settled();
    await createAddSearch("Add search to the header.");
    await click(icons().getByRole("button", { name: "Chat" }));
    await act(async () => finish());
    await settled();
    expect(newSession).not.toHaveBeenCalled();
    expect(icons().getByRole("button", { name: "Chat" }).getAttribute("aria-current")).toBe("page");
    // Another page in between and a look at the new worktree do not take it away.
    await openChat(VAULT_SESSION);
    await openWorktreePage();
    const note = screen.getByText(KEPT);
    await click(within(note).getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(KEPT)).toBeNull();
  },
);

test("a chat still being recorded does not open over a New worktree form opened meanwhile", async () => {
  let finish = () => {};
  const { viki } = mount(
    {},
    {
      overrides: {
        record: (root) =>
          new Promise((resolve) => {
            finish = () => resolve(root);
          }),
      },
    },
  );
  const newSession = vi.spyOn(viki.actions, "newSession");
  await settled();
  await createAddSearch("Add search to the header.");
  await typeInNewForm();
  await act(async () => finish());
  await settled();
  expect(newSession).not.toHaveBeenCalled();
  expect(screen.getByLabelText<HTMLInputElement>("Purpose").value).toBe("The next one");
  expect(screen.getByText(KEPT)).toBeTruthy();
});

/** Opens New worktree again and types a purpose in it. */
async function typeInNewForm(): Promise<void> {
  const head = document.querySelector(".projects-tree-pane .page-actions") as HTMLElement;
  await click(within(head).getByRole("button", { name: "New worktree" }));
  fireEvent.change(screen.getByLabelText("Purpose"), { target: { value: "The next one" } });
}

test("a worktree whose chat is refused after the user left Projects keeps its first message", async () => {
  let refuse = () => {};
  mount(
    {},
    {
      overrides: {
        record: () =>
          new Promise((_, reject) => {
            refuse = () => reject(new RootsApiError("too_many_sessions"));
          }),
      },
    },
  );
  await settled();
  await createAddSearch("Add search to the header.");
  await click(icons().getByRole("button", { name: "Chat" }));
  await act(async () => refuse());
  await settled();
  await click(icons().getByRole("button", { name: "Projects" }));
  expect(screen.getByText(KEPT)).toBeTruthy();
});

test("a worktree chat's Files tab holds its project's folder", async () => {
  mount();
  await settled();
  await openChat(TREE_SESSION);
  const files = await railTab("Files");
  expect(within(files).getByRole("button", { name: "Open in Projects" })).toBeTruthy();
});

test("a removal answered after the user left Projects leaves no note behind", async () => {
  let finish: (removal: RemovalJson) => void = () => {};
  const remove = vi.fn(
    () =>
      new Promise<RemovalJson>((resolve) => {
        finish = resolve;
      }),
  );
  mount({}, { overrides: { remove: remove as RootsApi["remove"] } });
  await settled();
  await openWorktreePage();
  await pressRemove();
  await click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }));
  expect(remove).toHaveBeenCalledTimes(1);

  await click(icons().getByRole("button", { name: "Chat" }));
  await act(async () => {
    finish({
      worktree: { ...worktree, state: "removed" },
      outcome: "removed",
      reason: null,
      changes: null,
    });
  });
  await settled();
  await click(icons().getByRole("button", { name: "Projects" }));
  expect(
    screen.queryByText(
      "Removed the worktree, and its scratch folder, if it had one, unless a program still had it open. The branch viki/fix-login stays.",
    ),
  ).toBeNull();
});

test("a removal refused after the user left Projects says so where the user is", async () => {
  const answer = Promise.withResolvers<RemovalJson>();
  mount({}, { overrides: { remove: () => answer.promise } });
  await settled();
  await openWorktreePage();
  await pressRemove();
  await click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }));
  await click(icons().getByRole("button", { name: "Chat" }));
  await act(async () =>
    answer.resolve({ worktree, outcome: "kept", reason: "in_progress", changes: null }),
  );
  await settled();
  expect(
    screen.getByText("Kept the worktree. A merge, rebase, cherry-pick or revert is in progress."),
  ).toBeTruthy();
});

test("a Clean up that fails after the user left Projects says so where the user is", async () => {
  const merged = {
    worktree_id: WORKTREE_ID,
    action: "remove" as const,
    reason: "merged" as const,
    idle_since: null,
    eligible_at: null,
    bytes: null,
  };
  const answer = Promise.withResolvers<typeof merged>();
  mount(
    {},
    { overrides: { cleanup: vi.fn(async () => [merged]), done: vi.fn(() => answer.promise) } },
  );
  await settled();
  await openWorktreePage();
  await settled();
  const tree = screen.getByRole("navigation", { name: "Projects" });
  await click(within(tree).getByRole("button", { name: "Clean up" }));
  await click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Clean up" }));
  await click(icons().getByRole("button", { name: "Chat" }));
  await act(async () => answer.reject(new DOMException("aborted", "AbortError")));
  await settled();
  expect(screen.getByText(t("projects.done.no_answer"))).toBeTruthy();
});

/** A second worktree of "app", for a user who moves on while the first one goes. */
const DARK: WorktreeJson = {
  ...worktree,
  worktree_id: NEW_ID,
  branch: "viki/dark-mode",
  name: "dark-mode",
  path: "C:/home/me/work/app/dark-mode",
  card: null,
};

test("a worktree removed after the user opened another one leaves that page alone", async () => {
  const answer = Promise.withResolvers<RemovalJson>();
  mount(
    {},
    {
      overrides: {
        remove: () => answer.promise,
        worktrees: async () => ({ worktrees: [worktree, DARK], truncated: false }),
      },
    },
  );
  await settled();
  await openWorktreePage();
  await pressRemove();
  await click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }));
  await click(
    within(screen.getByRole("navigation", { name: "Projects" })).getByRole("button", {
      name: "dark-mode",
    }),
  );
  const page = screen.getByRole("region", { name: "dark-mode" });
  await act(async () =>
    answer.resolve({
      worktree: { ...worktree, state: "removed" },
      outcome: "removed",
      reason: null,
      changes: null,
    }),
  );
  await settled();
  expect(screen.getByText(/The branch viki\/fix-login stays\./)).toBeTruthy();
  // The same element: a page drawn again would have lost a commit message typed there.
  expect(screen.getByRole("region", { name: "dark-mode" })).toBe(page);
});

test("a dialog left open by a move out of Projects is gone on the next visit", async () => {
  mount();
  await settled();
  await openWorktreePage();
  const chat = icons().getByRole("button", { name: "Chat" });
  const projects = icons().getByRole("button", { name: "Projects" });
  await pressRemove();
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  await click(chat);
  await click(projects);
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

test.each(["New chat", "Start chat"])("a refused %s on a worktree says why", async (name) => {
  const record = vi.fn(async () => {
    throw new RootsApiError("too_many_sessions");
  });
  mount(
    {},
    {
      tree: { ...worktree, card: null },
      overrides: {
        record: record as RootsApi["record"],
        roots: async () => ({ roots: [], truncated: false }),
      },
    },
  );
  await settled();
  await openWorktreePage();
  const where =
    name === "New chat"
      ? screen.getByRole("region", { name: "fix-login" })
      : screen.getByRole("navigation", { name: "Projects" });
  await click(within(where).getByRole("button", { name }));
  expect(record).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("alert").textContent).toBe(t("worktrees.refusal.too_many_sessions"));
});

async function openProjectPage(): Promise<HTMLElement> {
  await click(icons().getByRole("button", { name: "Projects" }));
  await click(
    within(screen.getByRole("navigation", { name: "Projects" })).getByRole("button", {
      name: "app",
    }),
  );
  return screen.getByRole("region", { name: "app" });
}

function startWith(
  socket: FakeSocket,
  id: string,
  extra: {
    additional_folders?: string[];
    code_copy?: { path: string; folder: string; branch: string };
  },
): void {
  act(() =>
    socket.receive({
      v: 2,
      generation: GENERATION,
      request_id: "",
      type: "vault.sessions",
      session_id: "",
      seq: 1,
      data: { others: [], live: [id] },
    }),
  );
  act(() =>
    socket.receive(
      frame(id, 1, "session.started", {
        model: "sonnet",
        mode: "auto",
        effort: "low",
        commands: [],
        agents: [],
        models: MODELS,
        cli_version: "2.1.259",
        resumed: true,
        ...extra,
      }),
    ),
  );
}

const placeChip = (text: string | RegExp) =>
  screen
    .getAllByRole("button")
    .find(
      (button) =>
        button.classList.contains("chip") &&
        (typeof text === "string"
          ? button.textContent?.startsWith(text)
          : text.test(button.textContent ?? "")),
    );

test("AC-1, AC-7: the App menu's Switch vault opens Settings › Vault, with no project list", async () => {
  mount();
  await settled();
  await click(screen.getByRole("button", { name: "App menu" }));
  expect(screen.queryByRole("menuitem", { name: "Switch workspace" })).toBeNull();
  await click(screen.getByRole("menuitem", { name: "Switch vault" }));
  const page = screen.getByRole("region", { name: "Vault" });
  expect(within(page).getByRole("heading", { name: "Vault", level: 2 })).toBeTruthy();
  expect(within(page).queryByText("app")).toBeNull();
  expect(screen.queryByRole("button", { name: "Add project…" })).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
});

test("AC-2: the project page's Settings tab holds Trust, Share and Remove without an editor handoff", async () => {
  const { socket, shell } = mount();
  await settled();
  const page = await openProjectPage();
  expect(within(page).queryByText("Shared with vault chats")).toBeNull();
  await click(within(page).getByRole("tab", { name: "Settings" }));
  expect(within(page).getByRole("heading", { name: "Trust" })).toBeTruthy();
  expect(within(page).getByRole("button", { name: "Remove from list" })).toBeTruthy();

  await click(within(page).getByRole("switch", { name: "Share with vault chats" }));
  await settled();
  const patch = shell.calls.find((call) => call.method === "patchSettings");
  expect(patch?.args[2]).toEqual({ "chat.workspace_ids": JSON.stringify([CODE_ID]) });
  // The header says so once the setting holds it.
  expect(
    within(screen.getByRole("region", { name: "app" })).getByText("Shared with vault chats"),
  ).toBeTruthy();

  expect(screen.queryByRole("button", { name: "Open in VS Code" })).toBeNull();
  expect(socket.sent.some((message) => message.type === "open.code")).toBe(false);
});

test("a pending vault agent switch survives sharing and unsharing projects", async () => {
  const shell = shellApi({
    extra: [workspaceFixture({ workspace_id: OTHER_ID, kind: "code", root_available: false })],
    effective: { "chat.workspace_ids": JSON.stringify([OTHER_ID]) },
  });
  shell.data.capabilities.features = { codex: true };
  const durable = fakeDurable();
  const { socket, viki } = mount({
    shell,
    durable,
    codexProviderApi: {
      status: async () => ({ state: "ready", models: [], login_pending: false }),
      limits: async () => ({ five_hour_limit: null, weekly_limit: null }),
      startLogin: vi.fn(),
      cancelLogin: vi.fn(),
    },
  });
  await settled();
  await click(screen.getByText("Vault chat", { selector: "span" }));
  runLive(socket, VAULT_SESSION);
  act(() =>
    socket.receive(
      frame(VAULT_SESSION, 4, "turn.done", {
        status: "success",
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_read_tokens: 0,
          cache_creation_tokens: 0,
        },
        context_percent: null,
        duration_ms: 10,
      }),
    ),
  );
  await settled();
  await click(screen.getByRole("button", { name: "Agent: Claude Code" }));
  await click(screen.getByRole("menuitem", { name: /Continue with Codex/ }));
  const send = () => screen.getByRole<HTMLButtonElement>("button", { name: "Send" });
  const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  const opens = () =>
    socket.sent.filter((row) => row.type === "session.open" && row.provider === "codex");
  const toggleShare = async () => {
    const page = await openProjectPage();
    await click(within(page).getByRole("tab", { name: "Settings" }));
    await click(within(page).getByRole("switch", { name: "Share with vault chats" }));
    await click(icons().getByRole("button", { name: "Chat" }));
  };
  fireEvent.change(box(), { target: { value: "Keep going" } });
  expect(send().disabled).toBe(false);
  await toggleShare();
  expect(screen.queryByText(/Codex uses one project folder/)).toBeNull();
  expect(send().disabled).toBe(false);
  expect(box().value).toBe("Keep going");
  expect(opens()).toHaveLength(0);
  expect(durable.submissions).toHaveLength(0);
  await toggleShare();
  expect(box().value).toBe("Keep going");
  expect(send().disabled).toBe(false);
  const synchronize = socket.synchronize.bind(socket);
  vi.spyOn(socket, "synchronize").mockImplementation((id) => {
    synchronize(id);
    socket.receive({
      v: 2,
      type: "session.synced",
      session_id: id,
      generation: GENERATION,
      request_id: "",
      seq: 0,
      data: { mode: "auto", provider: "codex", model: null },
    });
  });
  await click(send());
  expect(opens()).toHaveLength(1);
  expect(durable.submissions).toEqual([
    expect.objectContaining({ session_id: opens()[0]?.session_id, continued: true }),
  ]);
  viki.client.close();
});

test("AC-2: Trust this project lands on the project's Settings tab with its trust button focused", async () => {
  mount(
    {},
    {},
    { code: { policy: "existing_readonly" }, inspection: { policy: "existing_readonly" } },
  );
  await settled();
  await click(icons().getByRole("button", { name: "Projects" }));
  const tree = screen.getByRole("navigation", { name: "Projects" });
  await click(within(tree).getByRole("button", { name: "Trust this project" }));
  await settled();
  const page = screen.getByRole("region", { name: "app" });
  expect(within(page).getByRole("tab", { name: "Settings" }).getAttribute("aria-selected")).toBe(
    "true",
  );
  await waitFor(() => expect(document.activeElement?.textContent).toBe("Trust this folder"));
  expect(page.contains(document.activeElement)).toBe(true);
});

test("AC-3: Add project… opens its dialog over Projects", async () => {
  mount();
  await settled();
  await click(icons().getByRole("button", { name: "Projects" }));
  await click(screen.getByRole("button", { name: "Add project…" }));
  expect(screen.getByRole("dialog", { name: "Add project…" })).toBeTruthy();
  expect(icons().getByRole("button", { name: "Projects" }).getAttribute("aria-current")).toBe(
    "page",
  );
  await click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog", { name: "Add project…" })).toBeNull();

  // Left open by a move out of Projects, it is gone on the next visit too.
  await click(screen.getByRole("button", { name: "Add project…" }));
  await click(icons().getByRole("button", { name: "Chat" }));
  await click(icons().getByRole("button", { name: "Projects" }));
  expect(screen.queryByRole("dialog", { name: "Add project…" })).toBeNull();
});

function alsoInProjects() {
  const other = workspaceFixture({
    workspace_id: OTHER_ID,
    kind: "code",
    name: "lib",
    root: "C:/code/lib",
    root_physical_id: "56:78",
  });
  const startTask = vi.fn(async (body: { session_id: string; name: string }) => ({
    root: {
      session_id: body.session_id,
      workspace_id: CODE_ID,
      worktree_id: NEW_ID,
      additional_workspace_ids: [OTHER_ID],
      additional_worktree_ids: ["99999999-9999-4999-8999-999999999999"],
    },
    worktrees: [
      {
        ...worktree,
        worktree_id: NEW_ID,
        name: "add-search",
        branch: "viki/add-search",
        card: null,
      },
      {
        ...worktree,
        worktree_id: "99999999-9999-4999-8999-999999999999",
        workspace_id: OTHER_ID,
        name: "add-search",
        branch: "viki/add-search",
        card: null,
      },
    ],
  }));
  const overrides = { startTask: startTask as NonNullable<RootsApi["startTask"]> };
  return { startTask, overrides, extra: [other] };
}

async function createAlsoIn() {
  await settled();
  await click(icons().getByRole("button", { name: "Projects" }));
  const head = document.querySelector(".projects-tree-pane .page-actions") as HTMLElement;
  await click(within(head).getByRole("button", { name: "New worktree" }));
  const dialog = screen.getByRole("dialog", { name: "New worktree" });
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "add-search" } });
  fireEvent.change(within(dialog).getByLabelText("First message (not sent)"), {
    target: { value: "Add search everywhere." },
  });
  await click(within(dialog).getByRole("checkbox", { name: "lib" }));
  await click(within(dialog).getByRole("button", { name: "Create worktree" }));
  await settled();
}

test("leaving Projects while Also in runs keeps the first message there", async () => {
  const { startTask, overrides, extra } = alsoInProjects();
  const make = startTask.getMockImplementation();
  if (!make) throw new Error("no Also in answer");
  let finish = () => {};
  startTask.mockImplementationOnce(async (body) => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return make(body);
  });
  mount({}, { overrides }, { extra });
  await createAlsoIn();
  await click(icons().getByRole("button", { name: "Chat" }));
  await act(async () => finish());
  await settled();
  await click(icons().getByRole("button", { name: "Projects" }));
  expect(screen.getByText(/Your first message: Add search everywhere\./)).toBeTruthy();
});

test("Also in that ends while New worktree is open again leaves that form alone", async () => {
  const { startTask, overrides, extra } = alsoInProjects();
  const make = startTask.getMockImplementation();
  if (!make) throw new Error("no Also in answer");
  let finish = () => {};
  startTask.mockImplementationOnce(async (body) => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return make(body);
  });
  const { viki } = mount({}, { overrides }, { extra });
  const newSession = vi.spyOn(viki.actions, "newSession");
  await createAlsoIn();
  await typeInNewForm();
  await act(async () => finish());
  await settled();
  expect(newSession).not.toHaveBeenCalled();
  expect(screen.getByLabelText<HTMLInputElement>("Purpose").value).toBe("The next one");
  expect(screen.getByText(/Your first message: Add search everywhere\./)).toBeTruthy();
});

test("AC-4: Also in makes the worktree in every ticked project and opens one chat with the draft", async () => {
  const { startTask, overrides, extra } = alsoInProjects();
  const { viki, roots } = mount({}, { overrides }, { extra });
  const newSession = vi.spyOn(viki.actions, "newSession");
  await createAlsoIn();

  await waitFor(() => expect(newSession).toHaveBeenCalledTimes(1));
  const id = newSession.mock.calls[0]?.[0] ?? "";
  expect(startTask).toHaveBeenCalledTimes(1);
  expect(startTask.mock.calls[0]?.[0]).toMatchObject({
    session_id: id,
    name: "add-search",
    folders: [
      { workspace_id: CODE_ID, root_physical_id: "12:34" },
      { workspace_id: OTHER_ID, root_physical_id: "56:78" },
    ],
  });
  expect(roots.create).not.toHaveBeenCalled();
  expect(roots.record).not.toHaveBeenCalled();
  expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toBe(
    "Add search everywhere.",
  );
});

function projectDraft(
  provider: "codex" | "claude",
  overrides: Partial<RootsApi>,
  extra: WorkspaceJson[] = [],
  appProps: Partial<AppProps> = {},
) {
  const shell = shellApi({
    extra,
    effective: {
      "chat.default_agent": provider,
      "chat.codex_model": "gpt-project",
      "chat.codex_effort": "high",
    },
  });
  shell.data.capabilities.features = { codex: true };
  const durable = fakeDurable();
  const app = mount(
    {
      shell,
      durable,
      ...appProps,
      organization: organization(),
      codexProviderApi: {
        status: async () => ({
          state: "ready",
          login_pending: false,
          models: [
            {
              value: "gpt-project",
              label: "Project",
              description: "",
              reasoning_efforts: ["high"],
              default_reasoning_effort: "high",
              is_default: true,
            },
          ],
        }),
        limits: async () => ({ five_hour_limit: null, weekly_limit: null }),
        startLogin: vi.fn(),
        cancelLogin: vi.fn(),
      },
    },
    { overrides },
  );
  return { ...app, durable };
}

function singleProject() {
  const startTask = vi.fn<NonNullable<RootsApi["startTask"]>>(async ({ session_id, name }) => ({
    root: { session_id, workspace_id: CODE_ID, worktree_id: NEW_ID },
    worktrees: [{ ...worktree, worktree_id: NEW_ID, name, branch: `viki/${name}`, card: null }],
  }));
  return startTask;
}

async function draftMessage(message: string) {
  const box = screen.getByLabelText<HTMLTextAreaElement>("Message");
  fireEvent.change(box, { target: { value: message } });
  await settled();
  return box;
}

test.each(["codex", "claude"] as const)(
  "New session from a project starts %s in its own worktree on first send",
  async (provider) => {
    const startTask = singleProject();
    const { socket, durable } = projectDraft(provider, { startTask });
    await settled();
    await openChat(TREE_SESSION);
    await click(screen.getByText("New session"));
    const place = screen.getByRole<HTMLSelectElement>("combobox", { name: "Work in" });
    expect(place.value).toBe(CODE_ID);
    expect(place.selectedOptions[0]?.text).toContain("New worktree");
    await draftMessage("Fix sign-in without exposing this text");
    expect(startTask).not.toHaveBeenCalled();
    await click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(durable.submissions).toHaveLength(1));
    expect(startTask).toHaveBeenCalledTimes(1);
    const request = startTask.mock.calls[0]?.[0];
    expect(request?.folders).toMatchObject([{ workspace_id: CODE_ID, root_physical_id: "12:34" }]);
    expect(request?.name).toMatch(/^chat-[a-f0-9]+$/);
    expect(request?.purpose).toBeUndefined();
    const opens = socket.sent.filter(
      (item) => item.type === "session.open" && item.session_id !== TREE_SESSION,
    );
    expect(opens).toHaveLength(1);
    expect(opens[0]?.provider ?? "claude").toBe(provider);
    expect(opens[0]?.session_id).toBe(request?.session_id);
    expect([...durable.commands.values()]).toMatchObject([{ session_id: request?.session_id }]);
    expect(screen.queryByRole("combobox", { name: "Work in" })).toBeNull();
  },
);

test("a project choice alone keeps the landing draft when opening another chat", async () => {
  const startTask = singleProject();
  projectDraft("codex", { startTask });
  await settled();
  fireEvent.change(screen.getByRole("combobox", { name: "Work in" }), {
    target: { value: CODE_ID },
  });
  await settled();
  await openChat(TREE_SESSION);
  await click(screen.getByRole("tab", { name: /^Draft 1/ }));
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Work in" }).value).toBe(CODE_ID);
  expect(startTask).not.toHaveBeenCalled();
});

test("a lost worktree response locks the location until the matching root is recovered", async () => {
  const startTask = singleProject().mockRejectedValueOnce(new Error("connection lost"));
  const { socket, durable, roots } = projectDraft("codex", { startTask });
  await settled();
  const place = screen.getByRole<HTMLSelectElement>("combobox", { name: "Work in" });
  fireEvent.change(place, { target: { value: CODE_ID } });
  await draftMessage("Recover the task");
  await click(screen.getByRole("button", { name: "Send" }));
  expect(place.disabled).toBe(true);
  expect(socket.sent.some((item) => item.type === "session.open")).toBe(false);
  const request = startTask.mock.calls[0]?.[0];
  if (!request) throw new Error("Missing worktree request");
  roots.rows.push({ session_id: request.session_id, workspace_id: CODE_ID, worktree_id: NEW_ID });
  roots.worktrees = async () => ({
    worktrees: [{ ...worktree, worktree_id: NEW_ID, name: request.name }],
    truncated: false,
  });
  await click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(durable.submissions).toHaveLength(1));
  expect(startTask).toHaveBeenCalledTimes(1);
  expect([...durable.commands.values()]).toMatchObject([{ session_id: request.session_id }]);
});

function pendingProject() {
  const startTask = singleProject();
  const make = startTask.getMockImplementation();
  if (!make) throw new Error("No worktree setup");
  let finish = () => {};
  startTask.mockImplementationOnce(async (request) => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return make(request);
  });
  return { startTask, finish: () => finish() };
}

test("worktree creation that finishes after a tab switch cannot send or move focus", async () => {
  const { startTask, finish } = pendingProject();
  const { socket, durable } = projectDraft("codex", { startTask });
  await settled();
  await click(screen.getByText("New session"));
  fireEvent.change(screen.getByRole("combobox", { name: "Work in" }), {
    target: { value: CODE_ID },
  });
  await draftMessage("Keep this pending");
  await click(screen.getByRole("button", { name: "Send" }));
  await click(screen.getByText("New session"));
  await act(async () => finish());
  await settled();
  expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toBe("");
  expect(durable.submissions).toHaveLength(0);
  expect(socket.sent.some((item) => item.type === "session.open")).toBe(false);
  await click(screen.getByRole("tab", { name: /^Draft 1 app › chat-/ }));
  expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toBe("Keep this pending");
  expect(screen.getByRole("alert").textContent).toContain("This message was not sent");
  await click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(durable.submissions).toHaveLength(1));
  expect(startTask).toHaveBeenCalledTimes(1);
});

test("Work ignores another chat's activity even when both use the same worktree", async () => {
  const { socket } = mount(
    {},
    {
      overrides: {
        roots: async () => ({
          roots: [
            ...SEEDED,
            { session_id: VAULT_SESSION, workspace_id: CODE_ID, worktree_id: WORKTREE_ID },
          ],
          truncated: false,
        }),
      },
    },
  );
  await settled();
  await openChat(VAULT_SESSION);
  runLive(socket, VAULT_SESSION);
  await settled();
  await openChat(TREE_SESSION);
  const work = await railTab("Work");
  expect(within(work).getByText("Idle")).toBeTruthy();
  await click(within(work).getByRole("button", { name: "Open chat" }));
  expect(within(work).queryByText("Working")).toBeNull();
  const overview = await railTab("Overview");
  expect(within(overview).getAllByText("Working").length).toBeGreaterThan(0);
});

async function claudeProjectDraft(startTask: ReturnType<typeof singleProject>) {
  const save = vi.fn(async () => ({ model: "sonnet", effort: "max" }));
  const { socket, durable } = projectDraft("claude", { startTask }, [], {
    profileLaunchApi: {
      ...profileLaunchApi,
      models: async () => ({
        provider: "claude",
        adapter_version: "viki-claude-1",
        native_version: "2.1.281",
        observed_at: null,
        catalog_key: null,
        status: "supported",
        models: MODELS,
      }),
    },
    sessionPrefsApi: { get: async () => ({ model: null, effort: "high" }), save },
  });
  await settled();
  fireEvent.change(screen.getByRole("combobox", { name: "Work in" }), {
    target: { value: CODE_ID },
  });
  return { socket, durable, save };
}

test("changing a Claude pick while creating a worktree requires an explicit resend", async () => {
  const { startTask, finish } = pendingProject();
  const { socket, durable, save } = await claudeProjectDraft(startTask);
  const box = await draftMessage("Keep the selected account");
  await click(screen.getByRole("button", { name: "Send" }));
  expect(startTask).toHaveBeenCalledTimes(1);
  await click(document.querySelector(".model-chip") as HTMLElement);
  await click(within(screen.getByRole("menu")).getByText("max"));
  await act(async () => finish());
  await settled();
  expect(save).not.toHaveBeenCalled();
  expect(socket.sent.some((frame) => frame.type === "session.open")).toBe(false);
  expect(durable.submissions).toHaveLength(0);
  expect(box.value).toBe("Keep the selected account");
  expect(screen.getByRole("alert").textContent).toContain("Claude Code settings changed");
  await click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(durable.submissions).toHaveLength(1));
  expect(save).toHaveBeenCalledTimes(1);
  expect(startTask).toHaveBeenCalledTimes(1);
});

test("a refused worktree leaves Claude picks unsaved and the same draft can start with Codex", async () => {
  const startTask = singleProject().mockRejectedValueOnce(new RootsApiError("worktree_limit"));
  const { socket, durable, save } = await claudeProjectDraft(startTask);
  await draftMessage("Keep the same project");
  await click(document.querySelector(".model-chip") as HTMLElement);
  await click(within(screen.getByRole("menu")).getByText("max"));
  expect(document.querySelector(".model-chip")?.textContent).toContain("max");
  await click(screen.getByRole("button", { name: "Send" }));
  expect(startTask).toHaveBeenCalledTimes(1);
  expect(save).not.toHaveBeenCalled();
  expect(socket.sent.some((frame) => frame.type === "session.open")).toBe(false);

  await click(screen.getByRole("button", { name: "Agent: Claude Code" }));
  await click(screen.getByRole("menuitemradio", { name: "Codex" }));
  await click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(durable.submissions).toHaveLength(1));
  expect(startTask).toHaveBeenCalledTimes(2);
  expect(startTask.mock.calls[1]?.[0]).toEqual(startTask.mock.calls[0]?.[0]);
  expect(save).not.toHaveBeenCalled();
  expect(socket.sent.filter((frame) => frame.type === "session.open")).toEqual([
    expect.objectContaining({
      provider: "codex",
      session_id: startTask.mock.calls[0]?.[0].session_id,
    }),
  ]);
});

test("a refused project start keeps the draft and does not launch Codex in the vault", async () => {
  const startTask = singleProject().mockRejectedValueOnce(new RootsApiError("worktree_limit"));
  const { socket, durable } = projectDraft("codex", { startTask });
  await settled();
  const place = screen.getByRole<HTMLSelectElement>("combobox", { name: "Work in" });
  expect(place.value).toBe("");
  fireEvent.change(place, { target: { value: CODE_ID } });
  const box = await draftMessage("Preserve this draft");
  await click(screen.getByRole("button", { name: "Send" }));
  expect(startTask).toHaveBeenCalledTimes(1);
  expect(socket.sent.some((item) => item.type === "session.open")).toBe(false);
  expect(durable.submissions).toHaveLength(0);
  expect(box.value).toBe("Preserve this draft");
  expect(place.value).toBe(CODE_ID);
  expect(screen.getByRole("alert").textContent).toMatch(/worktree/i);
});

test.each(["codex", "claude"] as const)(
  "Also in keeps the %s default and sends once to the recorded projects",
  async (provider) => {
    const { startTask, overrides, extra } = alsoInProjects();
    const { socket, roots, durable } = projectDraft(provider, overrides, extra);
    await createAlsoIn();
    expect(startTask).toHaveBeenCalledTimes(1);
    const id = startTask.mock.calls[0]?.[0].session_id;
    expect(id).toBeTruthy();
    expect(socket.sent.some((frame) => frame.type === "session.open")).toBe(false);
    expect(durable.submissions).toHaveLength(0);
    expect(
      screen.getByRole("button", {
        name: provider === "codex" ? "Agent: Codex" : "Agent: Claude Code",
      }),
    ).toBeTruthy();
    expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toBe(
      "Add search everywhere.",
    );
    expect(
      screen.getByRole("button", {
        name: provider === "codex" ? /^Mode: Full access/ : /^Mode: Manual/,
      }),
    ).toBeTruthy();
    await click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(durable.submissions).toHaveLength(1));
    const opens = socket.sent.filter((frame) => frame.type === "session.open");
    expect(opens).toHaveLength(1);
    expect(opens[0]?.session_id).toBe(id);
    expect(opens[0]?.provider ?? "claude").toBe(provider);
    if (provider === "codex") {
      expect(opens[0]).toMatchObject({ expected_model: "gpt-project", expected_effort: "high" });
    }
    expect([...durable.commands.values()]).toMatchObject([
      { session_id: id, text: "Add search everywhere." },
    ]);
    expect(startTask).toHaveBeenCalledTimes(1);
    expect(roots.record).not.toHaveBeenCalled();
  },
);

test("AC-9: a worktree chat's place chip names it, and Show worktree opens its page", async () => {
  mount();
  await settled();
  await openChat(TREE_SESSION);
  const chip = placeChip("app › fix-login");
  expect(chip).toBeTruthy();
  await click(chip as Element);
  expect(screen.getByRole("menu").textContent).toContain("C:/home/me/work/app/fix-login");
  await click(screen.getByRole("menuitem", { name: "Show worktree" }));
  expect(screen.getByRole("region", { name: "fix-login" }).querySelector("h2")?.textContent).toBe(
    "fix-login",
  );
});

test("AC-9: a main-checkout chat's chip reads project · main checkout", async () => {
  mount();
  await settled();
  await openChat(MAIN_SESSION);
  expect(
    screen.getAllByText("app · main checkout").some((el) => el.classList.contains("chip")),
  ).toBe(true);
});

test("AC-9: a vault chat with a shared project reads 1 project and manages it in Projects", async () => {
  const { socket } = mount();
  await settled();
  startWith(socket, VAULT_SESSION, { additional_folders: ["C:/code/app"] });
  await settled();
  await openChat(VAULT_SESSION);
  const chip = placeChip("1 project");
  expect(chip).toBeTruthy();
  expect(screen.queryByText(/\+1 folder/)).toBeNull();
  await click(chip as Element);
  await click(screen.getByRole("menuitem", { name: "Manage in Projects" }));
  expect(icons().getByRole("button", { name: "Projects" }).getAttribute("aria-current")).toBe(
    "page",
  );
});

test("AC-9: a Bot copy chat's chip reads project · Bot worktree", async () => {
  const { socket } = mount();
  await settled();
  startWith(socket, VAULT_SESSION, {
    code_copy: { path: "C:/home/me/copies/app", folder: "app", branch: "viki/bot" },
  });
  await settled();
  await openChat(VAULT_SESSION);
  expect(screen.getAllByText("app · Bot worktree").length).toBeGreaterThan(0);
});

const OTHER_SESSION = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

test("a vault chat that made a worktree shows it in Work, holds its project in Files and names it in its chip", async () => {
  const rest = fakeRest({
    sessions: [sessionRow({ session_id: VAULT_SESSION, title: "Vault chat" })],
    rails: {
      ...emptyRails(),
      counts: { knowledge: 7, sources: 3, inbox: 1 },
      git: { ...emptyRails().git, state: "known", ref_state: "branch", branch: "main", dirty: 3 },
    },
  });
  mount(
    { rest },
    { tree: { ...worktree, origin: "cli", owner_session: VAULT_SESSION } },
    { vaultSurfaces: true },
  );
  await settled();
  await openChat(VAULT_SESSION);
  const work = await railTab("Work");
  const slot = within(work).getByRole("region", { name: "fix-login" });
  expect(within(slot).getByText("viki/fix-login from aaaaaaaaaaaa")).toBeTruthy();
  expect(work.querySelector(".tile")).toBeNull();
  expect(within(work).queryByText("3 uncommitted")).toBeNull();
  const overview = await railTab("Overview");
  await waitFor(() => expect(overview.querySelector('[data-tile="knowledge"]')).toBeTruthy());
  expect(within(overview).getByText("3 uncommitted")).toBeTruthy();

  const files = await railTab("Files");
  const project = within(files).getByRole("button", { name: "Project" });
  expect(project.getAttribute("aria-disabled")).toBeNull();
  expect(within(files).getByText(/^This chat works in fix-login/)).toBeTruthy();
  expect(placeChip("app › fix-login")).toBeTruthy();
});

test("the worktree a vault chat made counts that chat: Open chat, and Working while it runs", async () => {
  const { socket } = mount(
    {},
    { tree: { ...worktree, origin: "cli", owner_session: VAULT_SESSION } },
  );
  await settled();
  await openChat(VAULT_SESSION);
  const work = await railTab("Work");
  const slot = () => within(work).getByRole("region", { name: "fix-login" });
  expect(within(slot()).getByRole("button", { name: "Open chat" })).toBeTruthy();
  expect(within(slot()).queryByRole("button", { name: "Start chat" })).toBeNull();
  expect(within(slot()).getByText("Idle")).toBeTruthy();

  runLive(socket, VAULT_SESSION);
  await settled();
  await waitFor(() => expect(within(slot()).getByText("Working")).toBeTruthy());
});

test.each([
  ["another chat made it", { owner_session: OTHER_SESSION }],
  ["it was removed", { owner_session: VAULT_SESSION, state: "removed" as const }],
])(
  "a worktree another chat made, or a removed one, leaves a vault chat with no project (%s)",
  async (_why, fields) => {
    mount({}, { tree: { ...worktree, origin: "cli", ...fields } });
    await settled();
    await openChat(VAULT_SESSION);
    const work = await railTab("Work");
    expect(within(work).queryByRole("region", { name: "fix-login" })).toBeNull();
    const files = await railTab("Files");
    expect(within(files).queryByRole("button", { name: "Project" })).toBeNull();
  },
  30_000,
);

test("a main-checkout chat that made a worktree keeps its main checkout", async () => {
  mount({}, { tree: { ...worktree, origin: "cli", owner_session: MAIN_SESSION } });
  await settled();
  await openChat(MAIN_SESSION);
  const work = await railTab("Work");
  expect(within(work).getByText("app · main checkout")).toBeTruthy();
  expect(within(work).queryByRole("region", { name: "fix-login" })).toBeNull();
  expect(
    screen.getAllByText("app · main checkout").some((el) => el.classList.contains("chip")),
  ).toBe(true);
});

/** A session-metadata client with nothing saved: it turns the rows' Session menu on. */
const organization = (): SessionMetadataApi => ({
  list: vi.fn(async () => []),
  patch: vi.fn(),
  remove: vi.fn(),
});

test("AC-10: a worktree chat's row starts a new chat in the same worktree", async () => {
  const { viki, roots } = mount({ organization: organization() });
  const newSession = vi.spyOn(viki.actions, "newSession");
  await settled();
  const row = document.querySelector(`.sess[data-session-id="${TREE_SESSION}"]`) as HTMLElement;
  await click(within(row).getByRole("button", { name: "Session menu" }));
  await click(screen.getByRole("menuitem", { name: "New chat in this worktree" }));
  await waitFor(() => expect(newSession).toHaveBeenCalledTimes(1));
  const id = newSession.mock.calls[0]?.[0] ?? "";
  expect(roots.record).toHaveBeenCalledWith(
    expect.objectContaining({ session_id: id, workspace_id: CODE_ID, worktree_id: WORKTREE_ID }),
  );
});

test("AC-10: a main-checkout chat's row offers New chat in main checkout; a vault chat's none", async () => {
  const { roots } = mount({ organization: organization() });
  await settled();
  const row = (id: string) =>
    document.querySelector(`.sess[data-session-id="${id}"]`) as HTMLElement;
  await click(within(row(MAIN_SESSION)).getByRole("button", { name: "Session menu" }));
  await click(screen.getByRole("menuitem", { name: "New chat in main checkout" }));
  await waitFor(() =>
    expect(roots.record).toHaveBeenCalledWith(
      expect.objectContaining({ workspace_id: CODE_ID, worktree_id: null }),
    ),
  );
  await click(within(row(VAULT_SESSION)).getByRole("button", { name: "Session menu" }));
  expect(screen.queryByRole("menuitem", { name: /^New chat in/ })).toBeNull();
});

test("AC-12: a ready worktree stays in the window", async () => {
  const { socket } = mount();
  await settled();
  await openWorktreePage();
  focusSkipsInert();
  await click(screen.getByRole("button", { name: "More" }));
  expect(screen.queryByRole("menuitem", { name: "Open in VS Code" })).toBeNull();
  expect(socket.sent.some((message) => message.type === "open.code")).toBe(false);
});

test("AC-12: a Bot copy worktree's page offers no Open in VS Code", async () => {
  mount({}, { tree: { ...worktree, bot_copy: BOT_COPY } });
  await settled();
  await openWorktreePage();
  focusSkipsInert();
  await click(screen.getByRole("button", { name: "More" }));
  expect(screen.queryByRole("menuitem", { name: "Open in VS Code" })).toBeNull();
});

test("AC-5, AC-13: a stored root with plain extras resumes as a vault chat, without the old words", async () => {
  // A row recorded before B1b: the vault chat with "app" as an extra folder.
  const stored: SessionRootJson = {
    session_id: VAULT_SESSION,
    workspace_id: FAKE_WORKSPACE_ID,
    worktree_id: null,
    additional_workspace_ids: [CODE_ID],
  };
  const { socket } = mount(
    {},
    { overrides: { roots: async () => ({ roots: [...SEEDED, stored], truncated: false }) } },
  );
  await settled();
  startWith(socket, VAULT_SESSION, { additional_folders: ["C:/code/app"] });
  await settled();
  await openChat(VAULT_SESSION);
  expect(placeChip("1 project")).toBeTruthy();
  const text = document.body.textContent ?? "";
  expect(text).not.toContain("Selected folders provide conversation context");
  expect(text).not.toContain("+1 folder");
});

/** Also in with all three chats live: the window's limit stops the start before anything is made.
 * Returns what a test needs to free a slot and press Retry. */
async function alsoInAtTheLimit() {
  const { startTask, overrides, extra } = alsoInProjects();
  const { socket } = mount({}, { overrides }, { extra });
  await settled();
  const ids = [TREE_SESSION, MAIN_SESSION, VAULT_SESSION];
  const live = (seq: number, now: string[]) =>
    act(() =>
      socket.receive({
        v: 2,
        generation: GENERATION,
        request_id: "",
        type: "vault.sessions",
        session_id: "",
        seq,
        data: { others: [], live: now },
      }),
    );
  live(1, ids);
  for (const id of ids)
    act(() =>
      socket.receive(
        frame(id, 1, "session.started", {
          model: "sonnet",
          mode: "auto",
          effort: "low",
          commands: [],
          agents: [],
          models: MODELS,
          cli_version: "2.1.259",
          resumed: true,
        }),
      ),
    );
  await settled();
  await click(icons().getByRole("button", { name: "Projects" }));
  const head = document.querySelector(".projects-tree-pane .page-actions") as HTMLElement;
  await click(within(head).getByRole("button", { name: "New worktree" }));
  const dialog = screen.getByRole("dialog", { name: "New worktree" });
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "add-search" } });
  await click(within(dialog).getByRole("checkbox", { name: "lib" }));
  await click(within(dialog).getByRole("button", { name: "Create worktree" }));
  await settled();
  return {
    startTask,
    freeASlot: async () => {
      live(2, [TREE_SESSION, MAIN_SESSION]);
      await settled();
    },
  };
}

test("Also in refused at the session limit says so in the limit's words", async () => {
  const { startTask } = await alsoInAtTheLimit();
  expect(startTask).not.toHaveBeenCalled();
  const text = document.body.textContent ?? "";
  expect(text).toContain("The most sessions allowed at once are running.");
  expect(text).not.toContain("The worktree could not be made. Try again.");
});

test("Also in's Retry after a chat slot was freed starts the task once", async () => {
  const { startTask, freeASlot } = await alsoInAtTheLimit();
  expect(startTask).not.toHaveBeenCalled();
  await freeASlot();
  await click(screen.getAllByRole("button", { name: "Retry" })[0] as HTMLElement);
  await settled();
  expect(startTask).toHaveBeenCalledTimes(1);
});

async function moreItems(): Promise<string[]> {
  await openWorktreePage();
  focusSkipsInert();
  await click(screen.getByRole("button", { name: "More" }));
  return screen.getAllByRole("menuitem").map((item) => item.textContent ?? "");
}

test("AC-12: an untrusted project's worktree page offers no Open in VS Code", async () => {
  mount({}, {}, { code: { policy: "existing_readonly" } });
  await settled();
  expect(await moreItems()).not.toContain("Open in VS Code");
});

test("AC-12: a missing project's worktree page offers no Open in VS Code", async () => {
  mount({}, {}, { code: { root_available: false } });
  await settled();
  expect(await moreItems()).not.toContain("Open in VS Code");
});

test("AC-12: a Bot-made worktree page offers no Open in VS Code, even without a copy row", async () => {
  mount({}, { tree: { ...worktree, origin: "bot" } });
  await settled();
  expect(await moreItems()).not.toContain("Open in VS Code");
});

test("AC-12: a trusted project's ready worktree page omits external editors", async () => {
  mount();
  await settled();
  expect(await moreItems()).not.toContain("Open in VS Code");
});

test("AC-10: a removed worktree's chat row offers no New chat in this worktree", async () => {
  mount({ organization: organization() }, { tree: { ...worktree, state: "removed" } });
  await settled();
  const row = document.querySelector(`.sess[data-session-id="${TREE_SESSION}"]`) as HTMLElement;
  await click(within(row).getByRole("button", { name: "Session menu" }));
  expect(screen.getAllByRole("menuitem").length).toBeGreaterThan(0);
  expect(screen.queryByRole("menuitem", { name: /^New chat in/ })).toBeNull();
});

test("AC-2: Remove from list on a missing project lands on its Settings tab with that button focused", async () => {
  mount({}, {}, { code: { root_available: false } });
  await settled();
  await click(icons().getByRole("button", { name: "Projects" }));
  const tree = screen.getByRole("navigation", { name: "Projects" });
  await click(within(tree).getByRole("button", { name: "Remove from list" }));
  await settled();
  const page = screen.getByRole("region", { name: "app" });
  expect(within(page).getByRole("tab", { name: "Settings" }).getAttribute("aria-selected")).toBe(
    "true",
  );
  await waitFor(() =>
    expect(document.activeElement).toBe(
      within(page).getByRole("button", { name: "Remove from list" }),
    ),
  );
});

// B2: git health and the git actions as App wires them (AC-16).

const HEAD = "c".repeat(40);
const MERGED_HEAD = "d".repeat(40);
const BASE_OID = "b".repeat(40);

function healthRow(over: Partial<HealthWorktreeJson> = {}): HealthWorktreeJson {
  return {
    worktree_id: WORKTREE_ID,
    branch: "viki/fix-login",
    head_oid: HEAD,
    changes: 0,
    truncated: false,
    conflicts: 0,
    operation: null,
    base_ahead: 0,
    base_behind: 0,
    remote: { name: "origin", state: "ready", ahead: 0, behind: 0 },
    ...over,
  };
}

/** A sync client whose one worktree row is `state.row`; a test changes it to change what the
 * next read answers. */
function syncApi(row: HealthWorktreeJson, fetched?: FetchJson) {
  const state = { row };
  const api = {
    health: vi.fn(
      async (workspaceId: string, worktreeId?: string | null): Promise<HealthJson> => ({
        workspace_id: workspaceId,
        base: { name: "origin/main", oid: BASE_OID, remote: "origin" },
        main: worktreeId ? null : { branch: "main", changes: 0, truncated: false },
        worktrees: workspaceId === CODE_ID ? [state.row] : [],
      }),
    ),
    fetch: vi.fn(
      async (): Promise<FetchJson> =>
        fetched ?? { outcome: "fetched", base: "origin/main", oid: BASE_OID },
    ),
    update: vi.fn(),
    abort: vi.fn(),
  } satisfies SyncApi;
  return { api, state };
}

/** Project reads (no `?worktree=`) the sync client has answered so far. */
const projectReads = (api: { health: SyncApi["health"] }) =>
  vi.mocked(api.health).mock.calls.filter((call) => !call[1]).length;

const worktreeHead = () =>
  screen.getByRole("region", { name: "fix-login" }).querySelector(".worktree-head")?.textContent;

async function openMore(): Promise<void> {
  focusSkipsInert();
  await click(screen.getByRole("button", { name: "More" }));
}

test("AC-16: tree rows and the project page's table show changes, ahead and behind", async () => {
  const { api } = syncApi(healthRow({ changes: 2, base_ahead: 3, base_behind: 1 }));
  mount({ syncApi: api });
  await settled();
  await click(icons().getByRole("button", { name: "Projects" }));
  await settled();
  const tree = screen.getByRole("navigation", { name: "Projects" });
  expect(tree.textContent).toContain("2 changed ↑3 ↓1");

  const page = await openProjectPage();
  expect(within(page).getByRole("table").textContent).toContain("2 changed ↑3 ↓1");
});

test("AC-16: Update from base on the worktree page merges, then reads health and Changes again", async () => {
  const { api, state } = syncApi(healthRow({ base_behind: 2 }));
  api.update.mockImplementation(async () => {
    state.row = healthRow({ head_oid: MERGED_HEAD, base_ahead: 1 });
    return { outcome: "merged", head_oid: MERGED_HEAD, fetched: true, source: "origin/main" };
  });
  const review = vi.fn(pending);
  mount({ syncApi: api, reviewApi: { ...reviewApi, review } });
  await settled();
  await openWorktreePage();
  await settled();
  expect(screen.getByRole("region", { name: "fix-login" }).textContent).toContain("↓2");
  const reads = projectReads(api);
  const reviews = review.mock.calls.length;

  await openMore();
  await click(screen.getByRole("menuitem", { name: "Update from base" }));
  await settled();

  expect(api.update).toHaveBeenCalledWith(WORKTREE_ID, {
    policy_revision: 1,
    root_physical_id: "12:34",
    head_oid: HEAD,
    source: "base",
  });
  expect(await screen.findByText("Updated from origin/main.")).toBeTruthy();
  await waitFor(() => expect(projectReads(api)).toBeGreaterThan(reads));
  expect(review.mock.calls.length).toBeGreaterThan(reviews);
  await waitFor(() =>
    expect(screen.getByRole("region", { name: "fix-login" }).textContent).not.toContain("↓2"),
  );
});

test("AC-16: a stopped merge shows Needs you, and Fix conflicts in chat drafts in its chat", async () => {
  const { socket } = mount({
    syncApi: syncApi(healthRow({ conflicts: 2, operation: "merge" })).api,
  });
  await settled();
  await click(icons().getByRole("button", { name: "Projects" }));
  await settled();
  const tree = screen.getByRole("navigation", { name: "Projects" });
  expect(tree.querySelector(".projects-row")?.getAttribute("data-stage")).toBe("needs_you");

  await openWorktreePage();
  await settled();
  expect(worktreeHead()).toContain("Needs you");
  await click(
    within(screen.getByRole("region", { name: "fix-login" })).getByRole("button", {
      name: "Fix conflicts in chat",
    }),
  );
  await settled();

  await waitFor(() =>
    expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toBe(
      "A merge into this worktree stopped with 2 conflicts. Resolve them, then commit the merge.",
    ),
  );
  expect(socket.sent.filter((sent) => sent.type === "turn.send")).toEqual([]);
});

test("AC-16: Abort merge asks first, then reads health again and the worktree is Idle", async () => {
  const { api, state } = syncApi(healthRow({ conflicts: 1, operation: "merge" }));
  api.abort.mockImplementation(async () => {
    state.row = healthRow();
    return { outcome: "aborted", head_oid: HEAD };
  });
  mount({ syncApi: api });
  await settled();
  await openWorktreePage();
  await settled();
  expect(worktreeHead()).toContain("Needs you");

  await openMore();
  await click(screen.getByRole("menuitem", { name: "Abort merge…" }));
  const confirm = screen.getByRole("alertdialog");
  expect(confirm.textContent).toContain("Nothing from the base is kept.");
  expect(api.abort).not.toHaveBeenCalled();
  await click(within(confirm).getByRole("button", { name: "Abort merge" }));
  await settled();

  expect(api.abort).toHaveBeenCalledWith(WORKTREE_ID, {
    policy_revision: 1,
    root_physical_id: "12:34",
    head_oid: HEAD,
  });
  expect(await screen.findByText("The merge was aborted.")).toBeTruthy();
  await waitFor(() => expect(worktreeHead()).toContain("Idle"));
});

test("AC-16: the main button pushes its commit count; an unknown answer says so", async () => {
  const { api } = syncApi(
    healthRow({ base_ahead: 2, remote: { name: "origin", state: "ready", ahead: 2, behind: 0 } }),
  );
  const push = vi.fn(async () => ({ outcome: "unknown" as const, remote_oid: null }));
  mount({ syncApi: api, reviewApi: { ...reviewApi, push } });
  await settled();
  await openWorktreePage();
  await settled();
  const reads = projectReads(api);

  await click(
    within(screen.getByRole("region", { name: "fix-login" })).getByRole("button", {
      name: "Push 2 commits",
    }),
  );
  await settled();

  expect(push).toHaveBeenCalledWith(CODE_ID, {
    policy_revision: 1,
    root_physical_id: "12:34",
    remote: "origin",
    branch: "viki/fix-login",
    head_oid: HEAD,
  });
  expect((await screen.findByRole("alert")).textContent).toBe(
    "The push may not have finished. Status was read again.",
  );
  await waitFor(() => expect(projectReads(api)).toBeGreaterThan(reads));
});

test("AC-16: a tree row's Push 2 commits opens that worktree's page and pushes nothing yet", async () => {
  const { api } = syncApi(
    healthRow({ base_ahead: 2, remote: { name: "origin", state: "ready", ahead: 2, behind: 0 } }),
  );
  const push = vi.fn(async () => ({ outcome: "unknown" as const, remote_oid: null }));
  mount({ syncApi: api, reviewApi: { ...reviewApi, push } });
  await settled();
  await click(icons().getByRole("button", { name: "Projects" }));
  await settled();
  const tree = screen.getByRole("navigation", { name: "Projects" });
  expect(screen.queryByRole("region", { name: "fix-login" })).toBeNull();

  await click(within(tree).getByRole("button", { name: "Push 2 commits" }));
  await settled();

  const page = screen.getByRole("region", { name: "fix-login" });
  expect(within(page).getByRole("button", { name: "Push 2 commits" })).toBeTruthy();
  expect(push).not.toHaveBeenCalled();
});

/** Opens New worktree from the tree's head and creates "add-search" from the default start. */
async function createAddSearch(firstMessage = ""): Promise<void> {
  await click(icons().getByRole("button", { name: "Projects" }));
  await settled();
  const head = document.querySelector(".projects-tree-pane .page-actions") as HTMLElement;
  await click(within(head).getByRole("button", { name: "New worktree" }));
  const dialog = screen.getByRole("dialog", { name: "New worktree" });
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "add-search" } });
  fireEvent.change(within(dialog).getByLabelText("First message (not sent)"), {
    target: { value: firstMessage },
  });
  await click(within(dialog).getByRole("button", { name: "Create worktree" }));
  await settled();
}

test("AC-16: New worktree fetches the base first, then creates from the fetched oid", async () => {
  const { api } = syncApi(healthRow());
  const { roots } = mount({ syncApi: api });
  await settled();
  await createAddSearch();

  expect(api.fetch).toHaveBeenCalledWith(CODE_ID, {
    policy_revision: 1,
    root_physical_id: "12:34",
  });
  expect(roots.create).toHaveBeenCalledWith(
    CODE_ID,
    expect.objectContaining({ name: "add-search", base: BASE_OID }),
  );
});

test("AC-16: an offline fetch offers Retry and Use last fetched, which creates from that oid", async () => {
  const { api } = syncApi(healthRow(), { outcome: "offline", base: "origin/main", oid: BASE_OID });
  const { roots } = mount({ syncApi: api });
  await settled();
  await createAddSearch();

  expect(roots.create).not.toHaveBeenCalled();
  const tree = screen.getByRole("navigation", { name: "Projects" });
  expect(tree.textContent).toContain("Fetch origin/main: offline.");
  expect(within(tree).getByRole("button", { name: "Retry" })).toBeTruthy();
  await click(within(tree).getByRole("button", { name: "Use last fetched origin/main" }));
  await settled();

  expect(api.fetch).toHaveBeenCalledTimes(1);
  expect(roots.create).toHaveBeenCalledWith(
    CODE_ID,
    expect.objectContaining({ name: "add-search", base: BASE_OID }),
  );
});

test("AC-16: an older server's 404s read as Git status unknown, and New worktree starts from HEAD", async () => {
  const { api } = syncApi(healthRow());
  api.health.mockRejectedValue(new SyncApiError("not_found"));
  api.fetch.mockRejectedValue(new SyncApiError("not_found"));
  const { roots } = mount({ syncApi: api });
  await settled();
  await openWorktreePage();
  await settled();
  expect(screen.getByRole("region", { name: "fix-login" }).textContent).toContain(
    "Git status unknown.",
  );
  expect(screen.getByRole("navigation", { name: "Projects" }).textContent).toContain(
    "Git status unknown.",
  );

  await createAddSearch();
  expect(api.fetch).toHaveBeenCalledTimes(1);
  expect(roots.create).toHaveBeenCalledTimes(1);
  expect(vi.mocked(roots.create).mock.calls[0]?.[1]).not.toHaveProperty("base");
});

test("AC-16: a chat turn ending in a worktree reads its project's health again", async () => {
  let clock = 1_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  const { api } = syncApi(healthRow());
  const { socket } = mount({ syncApi: api });
  await settled();
  await click(icons().getByRole("button", { name: "Projects" }));
  await settled();
  runLive(socket, TREE_SESSION);
  await settled();
  const reads = projectReads(api);

  clock += 60_000;
  act(() =>
    socket.receive(
      frame(TREE_SESSION, 4, "turn.done", {
        status: "success",
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_read_tokens: 0,
          cache_creation_tokens: 0,
        },
        context_percent: null,
        duration_ms: 1000,
      }),
    ),
  );
  await settled();
  expect(projectReads(api)).toBe(reads + 1);
});

test("a vault chat's turn ending reads the health of the worktree it made again", async () => {
  let clock = 1_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  const { api } = syncApi(healthRow());
  const { socket } = mount(
    { syncApi: api },
    { tree: { ...worktree, origin: "cli", owner_session: VAULT_SESSION } },
  );
  await settled();
  await click(icons().getByRole("button", { name: "Projects" }));
  await settled();
  runLive(socket, VAULT_SESSION);
  await settled();
  const reads = projectReads(api);

  clock += 60_000;
  act(() =>
    socket.receive(
      frame(VAULT_SESSION, 4, "turn.done", {
        status: "success",
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_read_tokens: 0,
          cache_creation_tokens: 0,
        },
        context_percent: null,
        duration_ms: 1000,
      }),
    ),
  );
  await settled();
  expect(projectReads(api)).toBe(reads + 1);
});

// B3: pull requests as App wires them (AC-13), from the props main.tsx passes.

test("AC-13: main.tsx makes the pull request writes client once and hands it to App", () => {
  // `here` stays a variable: Vite rewrites `new URL(literal, import.meta.url)` written inline.
  const here = import.meta.url;
  const source: string = readFileSync(fileURLToPath(new URL("../../main.tsx", here)), "utf-8");
  expect(source.match(/createPrActionsApi\(token, fetch\)/g)).toHaveLength(1);
  expect(source).toContain("prActionsApi={prActionsApi}");
  expect(source).toContain("pullsApi={pullsApi}");
});

const CLEAN_REMOTE = { name: "origin", state: "ready", ahead: 0, behind: 0 } as const;

function mountWithPull(pull: PullJson | null, row: HealthWorktreeJson = healthRow()) {
  const sync = syncApi(row);
  const pulls = fakePullsApi(WORKTREE_ID, pull);
  const prActions = fakePrActionsApi();
  const push = vi.fn(async () => ({ outcome: "pushed" as const, remote_oid: HEAD }));
  const mounted = mount({
    syncApi: sync.api,
    pullsApi: pulls.api,
    prActionsApi: prActions,
    reviewApi: { ...reviewApi, push },
  });
  return { ...mounted, sync, pulls, prActions, push };
}

const worktreePage = () => screen.getByRole("region", { name: "fix-login" });

test("AC-13: a tree row's Merge #41 opens the worktree page and merges nothing yet", async () => {
  const { prActions } = mountWithPull(pullJson(HEAD), healthRow({ remote: CLEAN_REMOTE }));
  await settled();
  await click(icons().getByRole("button", { name: "Projects" }));
  await settled();
  const tree = screen.getByRole("navigation", { name: "Projects" });
  expect(screen.queryByRole("region", { name: "fix-login" })).toBeNull();

  await click(within(tree).getByRole("button", { name: "Merge #41" }));
  await settled();

  expect(within(worktreePage()).getByRole("button", { name: "Merge #41" })).toBeTruthy();
  expect(prActions.merge).not.toHaveBeenCalled();
});

test("Clean up from the tree on the open worktree page lands on its project's page", async () => {
  const merged = {
    worktree_id: WORKTREE_ID,
    action: "remove" as const,
    reason: "merged" as const,
    idle_since: null,
    eligible_at: null,
    bytes: null,
  };
  mount(
    {},
    { overrides: { cleanup: vi.fn(async () => [merged]), done: vi.fn(async () => merged) } },
  );
  await settled();
  await openWorktreePage();
  await settled();
  const tree = screen.getByRole("navigation", { name: "Projects" });

  await click(within(tree).getByRole("button", { name: "Clean up" }));
  await click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Clean up" }));

  expect(screen.queryByRole("region", { name: "fix-login" })).toBeNull();
  expect(screen.getByRole("region", { name: "app" })).toBeTruthy();
});

test("a Clean up from the tree whose answer never came lands where the list then says", async () => {
  const merged = {
    worktree_id: WORKTREE_ID,
    action: "remove" as const,
    reason: "merged" as const,
    idle_since: null,
    eligible_at: null,
    bytes: null,
  };
  const lost = vi.fn().mockRejectedValue(new DOMException("aborted", "AbortError"));
  const { roots } = mount({}, { overrides: { cleanup: vi.fn(async () => [merged]), done: lost } });
  await settled();
  await openWorktreePage();
  await settled();
  roots.worktrees = async () => ({ worktrees: [], truncated: false });
  const tree = screen.getByRole("navigation", { name: "Projects" });
  await click(within(tree).getByRole("button", { name: "Clean up" }));
  await click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Clean up" }));

  expect(screen.getByText(/^The answer did not arrive\./)).toBeTruthy();
  expect(screen.queryByRole("region", { name: "fix-login" })).toBeNull();
  expect(screen.getByRole("region", { name: "app" })).toBeTruthy();
});

test("AC-13: the Merge confirm names the PR and commit, and sends that commit", async () => {
  const { prActions } = mountWithPull(pullJson(HEAD), healthRow({ remote: CLEAN_REMOTE }));
  prActions.merge.mockResolvedValue({ outcome: "queued", number: 41, cleanup: null });
  await settled();
  await openWorktreePage();
  await settled();

  await click(within(worktreePage()).getByRole("button", { name: "Merge #41" }));
  const confirm = screen.getByRole("alertdialog");
  expect(confirm.textContent).toContain('Squash-merge PR #41 "Fix login" into main');
  expect(confirm.textContent).toContain(`at commit ${HEAD.slice(0, 12)}?`);
  expect(prActions.merge).not.toHaveBeenCalled();
  await click(within(confirm).getByRole("button", { name: "Merge #41" }));
  await settled();

  expect(prActions.merge).toHaveBeenCalledTimes(1);
  expect(prActions.merge.mock.calls[0]?.[0]).toBe(WORKTREE_ID);
  expect(prActions.merge.mock.calls[0]?.[1]).toEqual(
    expect.objectContaining({
      policy_revision: 1,
      root_physical_id: "12:34",
      head_oid: HEAD,
      number: 41,
    }),
  );
  expect(await screen.findByText(/PR #41 is in GitHub's merge queue/)).toBeTruthy();
});

test("AC-13: Merge answered merged with cleanup remove lands on the project with the note", async () => {
  const { prActions, pulls } = mountWithPull(pullJson(HEAD), healthRow({ remote: CLEAN_REMOTE }));
  prActions.merge.mockResolvedValue({
    outcome: "merged",
    number: 41,
    cleanup: {
      worktree_id: WORKTREE_ID,
      action: "remove",
      reason: "merged",
      idle_since: null,
      eligible_at: null,
      bytes: null,
    },
  });
  await settled();
  await openWorktreePage();
  await settled();
  const reads = pulls.api.project.mock.calls.length;

  await click(within(worktreePage()).getByRole("button", { name: "Merge #41" }));
  await click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Merge #41" }));
  await settled();

  expect(prActions.merge).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("region", { name: "fix-login" })).toBeNull();
  expect(screen.getByRole("region", { name: "app" }).querySelector("h2")?.textContent).toBe("app");
  expect(document.querySelector(".projects-note")?.textContent).toBe(
    "The worktree and its ignored files are removed. Its scratch folder, if it had one, is deleted too, unless a program still had it open.",
  );
  // The project's pull requests are read again after the write.
  await waitFor(() => expect(pulls.api.project.mock.calls.length).toBeGreaterThan(reads));
});

test("AC-13: Publish draft PR asks first, then pushes, then creates with the shown title", async () => {
  const { prActions, pulls, push } = mountWithPull(
    null,
    healthRow({
      base_ahead: 2,
      remote: { name: "origin", state: "ready", ahead: null, behind: null },
    }),
  );
  prActions.create.mockResolvedValue({
    outcome: "created",
    number: 42,
    url: "https://github.com/o/r/pull/42",
  });
  await settled();
  await openWorktreePage();
  await settled();
  const reads = pulls.api.project.mock.calls.length;

  await click(within(worktreePage()).getByRole("button", { name: "Publish draft PR" }));
  const confirm = screen.getByRole("alertdialog");
  expect(confirm.textContent).toContain('titled "Login fails on Safari"?');
  expect(push).not.toHaveBeenCalled();
  await click(within(confirm).getByRole("button", { name: "Publish draft PR" }));
  await settled();

  expect(push).toHaveBeenCalledWith(CODE_ID, expect.objectContaining({ head_oid: HEAD }));
  expect(prActions.create).toHaveBeenCalledTimes(1);
  expect(prActions.create.mock.calls[0]?.slice(0, 2)).toEqual([
    WORKTREE_ID,
    {
      policy_revision: 1,
      root_physical_id: "12:34",
      head_oid: HEAD,
      title: "Login fails on Safari",
      base: "main",
    },
  ]);
  expect(push.mock.invocationCallOrder[0]).toBeLessThan(
    prActions.create.mock.invocationCallOrder[0] ?? 0,
  );
  expect(await screen.findByText("Draft pull request #42 is open on GitHub.")).toBeTruthy();
  await waitFor(() => expect(pulls.api.project.mock.calls.length).toBeGreaterThan(reads));
});

test("AC-13: Send failures to chat puts the draft in the worktree's chat, unsent", async () => {
  const failed = pullJson(HEAD, {
    checks: [
      { name: "unit", kind: "check_run", status: "COMPLETED", conclusion: "FAILURE", link: null },
    ],
  });
  const { socket, pulls } = mountWithPull(failed, healthRow({ remote: CLEAN_REMOTE }));
  await settled();
  await click(icons().getByRole("button", { name: "Projects" }));
  await settled();
  // The tree row's button opens the page, where the draft is made.
  await click(
    within(screen.getByRole("navigation", { name: "Projects" })).getByRole("button", {
      name: "Send failures to chat",
    }),
  );
  await settled();
  await click(within(worktreePage()).getByRole("button", { name: "Send failures to chat" }));
  await settled();

  expect(pulls.api.status).toHaveBeenCalled();
  await waitFor(() =>
    expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toContain(
      "GitHub pull request #41: Fix login",
    ),
  );
  expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toContain("unit");
  expect(socket.sent.filter((sent) => sent.type === "turn.send")).toEqual([]);
});

test("R2: a tab change on the worktree page reads the project's pull requests, and a review that asked for changes removes Merge", async () => {
  const { pulls } = mountWithPull(pullJson(HEAD), healthRow({ remote: CLEAN_REMOTE }));
  await settled();
  await openWorktreePage();
  await settled();
  expect(within(worktreePage()).getByRole("button", { name: "Merge #41" })).toBeTruthy();
  const reads = pulls.api.project.mock.calls.length;

  // GitHub's answer changes after the store's last read.
  pulls.state.pull = pullJson(HEAD, { review_decision: "CHANGES_REQUESTED" });
  await click(within(worktreePage()).getByRole("tab", { name: "Pull request" }));
  await settled();

  await waitFor(() => expect(pulls.api.project.mock.calls.length).toBeGreaterThan(reads));
  await waitFor(() =>
    expect(within(worktreePage()).queryByRole("button", { name: "Merge #41" })).toBeNull(),
  );
  expect(within(worktreePage()).getByRole("button", { name: "Send review to chat" })).toBeTruthy();
});

const WAITING: [string, string, Partial<PullJson>][] = [
  ["waiting_review", "Waiting for review", { review_decision: "REVIEW_REQUIRED" }],
  [
    "waiting_checks",
    "Waiting for checks",
    {
      checks: [
        { name: "unit", kind: "check_run", status: "IN_PROGRESS", conclusion: null, link: null },
      ],
    },
  ],
];

test.each(WAITING)(
  "R3: the Work tab shows %s as plain text, not a button",
  async (_kind, words, over) => {
    mountWithPull(pullJson(HEAD, over), healthRow({ remote: CLEAN_REMOTE }));
    await settled();
    // The store reads pull requests while Projects is open; the stage is known when the chat opens.
    await click(icons().getByRole("button", { name: "Projects" }));
    await settled();
    await click(icons().getByRole("button", { name: "Chat" }));
    await settled();
    await openChat(TREE_SESSION);
    const work = await railTab("Work");
    const slot = within(work).getByRole("region", { name: "fix-login" });
    expect(within(slot).getByText(words)).toBeTruthy();
    expect(within(slot).queryByRole("button", { name: words })).toBeNull();
  },
  30_000,
);

// B4: storage as App wires it (AC-18), from the props main.tsx passes.

const RECLAIM_TOKEN = "T".repeat(43);
const GB = 1024 ** 3;

test("AC-18: main.tsx makes the storage client once and hands it to App", () => {
  // `here` stays a variable: Vite rewrites `new URL(literal, import.meta.url)` written inline.
  const here = import.meta.url;
  const source: string = readFileSync(fileURLToPath(new URL("../../main.tsx", here)), "utf-8");
  expect(source.match(/createStorageApi\(token\)/g)).toHaveLength(1);
  expect(source).toContain("storageApi={storageApi}");
});

/** App with a storage client, cleanup on, a 20 GB budget and a plan that removes the worktree. */
function mountWithStorage(shellSetup: ShellSetup = {}) {
  const storage = fakeStorageApi(WORKTREE_ID, CODE_ID, RECLAIM_TOKEN);
  const cleanup = vi.fn(async () => [
    {
      worktree_id: WORKTREE_ID,
      action: "remove" as const,
      reason: "merged" as const,
      idle_since: null,
      eligible_at: null,
      bytes: null,
    },
  ]);
  const mounted = mount(
    { storageApi: storage },
    { overrides: { cleanup } },
    {
      effective: { "workbench.worktree_cleanup": true, "code.storage_budget_gb": 20 },
      ...shellSetup,
    },
  );
  return { ...mounted, storage };
}

/** Projects, then the header's Storage button; answers the panel. */
async function openStorage(): Promise<HTMLElement> {
  await click(icons().getByRole("button", { name: "Projects" }));
  await settled();
  await click(screen.getByRole("button", { name: t("projects.header.storage") }));
  await settled();
  return screen.getByRole("region", { name: t("projects.storage.title") });
}

test("AC-18: the header's Storage opens the panel in the page pane, from the store's read, the plan and the settings", async () => {
  const { storage } = mountWithStorage();
  await settled();
  const panel = await openStorage();

  expect(panel.closest(".projects-page-pane")).not.toBeNull();
  expect(storage.read).toHaveBeenCalled();
  expect(panel.textContent).toContain(
    `Work home: ${formatBytes(14 * GB)} of ${formatBytes(20 * GB)} budget · ${formatBytes(61 * GB)} free`,
  );
  // names: the row is labelled project › worktree; decisions: what cleanup does, and the count.
  const row = within(panel).getByRole("rowheader", { name: "app › fix-login" }).closest("tr");
  expect(row?.textContent).toContain(formatBytes(2 * GB));
  expect(row?.textContent).toContain(t("worktrees.action.remove"));
  expect(panel.textContent).toContain(`${t("projects.storage.rule.removed")} matches 1 now`);
  // cleanupOn, budgetGb and canEdit.
  const toggle = within(panel).getByRole<HTMLInputElement>("checkbox", {
    name: t("projects.storage.cleanup_switch"),
  });
  expect(toggle.checked).toBe(true);
  expect(toggle.disabled).toBe(false);
  const budget = within(panel).getByLabelText<HTMLInputElement>("Work home budget (GB)");
  expect(budget.value).toBe("20");
  expect(budget.disabled).toBe(false);
});

test("AC-18: read-only settings leave the panel's switch and budget disabled", async () => {
  mountWithStorage({ readOnly: true });
  await settled();
  const panel = await openStorage();
  expect(
    within(panel).getByRole<HTMLInputElement>("checkbox", {
      name: t("projects.storage.cleanup_switch"),
    }).disabled,
  ).toBe(true);
  expect(within(panel).getByLabelText<HTMLInputElement>("Work home budget (GB)").disabled).toBe(
    true,
  );
});

test("AC-18: Reclaim previews, Delete sends exactly the preview's token, then storage is read again", async () => {
  const { storage } = mountWithStorage();
  await settled();
  const panel = await openStorage();
  const reads = storage.read.mock.calls.length;

  await click(within(panel).getByRole("button", { name: t("projects.storage.reclaim") }));
  await settled();
  const confirm = screen.getByRole("alertdialog");
  expect(storage.preview).toHaveBeenCalledTimes(1);
  expect(confirm.textContent).toContain(`app › fix-login · ${formatBytes(1_900_000_000)}`);
  expect(confirm.textContent).toContain("node_modules/");
  expect(storage.reclaim).not.toHaveBeenCalled();
  await click(within(confirm).getByRole("button", { name: "Delete" }));
  await settled();

  expect(storage.reclaim).toHaveBeenCalledTimes(1);
  expect(storage.reclaim.mock.calls[0]?.[0]).toBe(RECLAIM_TOKEN);
  await waitFor(() => expect(storage.read.mock.calls.length).toBeGreaterThan(reads));
});

test("AC-18: the panel's Budget field patches code.storage_budget_gb", async () => {
  const { shell } = mountWithStorage();
  await settled();
  const panel = await openStorage();
  const budget = within(panel).getByLabelText<HTMLInputElement>("Work home budget (GB)");

  await act(async () => {
    fireEvent.change(budget, { target: { value: "30" } });
    fireEvent.submit(budget.closest("form") as HTMLFormElement);
  });
  await settled();

  const patch = shell.calls.find((call) => call.method === "patchSettings");
  expect(patch?.args[2]).toEqual({ "code.storage_budget_gb": 30 });
});

test("AC-18: the project page's Size column shows each worktree's size from the storage read", async () => {
  mountWithStorage();
  await settled();
  const page = await openProjectPage();
  await settled();
  expect(within(page).getByRole("columnheader", { name: t("projects.table.size") })).toBeTruthy();
  expect(page.querySelector(".wtable-size")?.textContent).toBe(formatBytes(2 * GB));
});
