/**
 * Projects as App wires it: the Projects icon right after Kanban opens the view (AC-1), the right
 * sidebar's Work tab names the chat's worktree or main checkout while Files holds the folder
 * (AC-7), a Kanban card a worktree names carries its chip and the chat's Live now caption says the
 * same (AC-8), and New worktree opens a chat in the new tree with the first message unsent.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import {
  type FakeSocket,
  fakeRest,
  fakeViki,
  GENERATION,
  sessionRow,
} from "../../accept/m3b/fakes";
import type { CodeApi } from "../../clients/code/codeApi";
import type { IssuesApi } from "../../clients/code/issuesApi";
import type { ReviewApi } from "../../clients/code/reviewApi";
import {
  type RemovalJson,
  type RootsApi,
  RootsApiError,
  type SessionRootJson,
  type WorktreeJson,
} from "../../clients/code/rootsApi";
import type { BotRow, BotsApi } from "../../clients/messaging/botsApi";
import { blankProfileDocument, type ProfileApi } from "../../clients/profiles/profileApi";
import {
  type ProfileLaunchApi,
  ProfileLaunchApiError,
} from "../../clients/profiles/profileLaunchApi";
import type { Envelope, EventMap, ModelOption } from "../../protocol";
import { resetRoots } from "../../state/sessionRoots";
import type { VaultApi } from "../../state/vaultApi";
import { fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  FAKE_WORKSPACE_ID,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";

const CODE_ID = "55555555-5555-4555-8555-555555555555";
const WORKTREE_ID = "77777777-7777-4777-8777-777777777777";
const NEW_ID = "88888888-8888-4888-8888-888888888888";
const TREE_SESSION = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const MAIN_SESSION = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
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

/** One Kanban card in To do, the one the worktree names. */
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

function shellApi() {
  const vault = workspaceFixture();
  const code = workspaceFixture({
    workspace_id: CODE_ID,
    kind: "code",
    name: "app",
    root: "C:/code/app",
    root_physical_id: "12:34",
  });
  return fakeShellApi({
    settings: settingsFixture({ "onboarding.completed": true }),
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
      },
    }),
    workspaces: {
      ...listingFixture([vault, code]),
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
) {
  const { viki, socket } = fakeViki();
  const roots = rootsApi(SEEDED, rootsSetup.tree, rootsSetup.overrides);
  const rest = fakeRest({
    sessions: [
      sessionRow({ session_id: TREE_SESSION, title: "Tree chat" }),
      sessionRow({ session_id: MAIN_SESSION, title: "Main chat" }),
    ],
  });
  render(
    <App
      viki={viki}
      rest={rest}
      durable={fakeDurable()}
      shell={shellApi()}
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
  return { viki, socket, roots };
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
  expect(work.textContent).not.toContain("main checkout");

  // The name opens the worktree's page in Projects.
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

/** The worktree page of fix-login, opened from the tree. */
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
  expect(note.textContent).toBe("A chat runs there. Close it first.");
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
  expect(note).toContain("Your first message: Add search to the header.");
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
  expect(screen.queryByText("Removed the worktree. The branch viki/fix-login stays.")).toBeNull();
});
